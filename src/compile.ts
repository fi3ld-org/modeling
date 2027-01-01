import { check, failAt } from './checks.ts';
import { parseProject } from './project.ts';
import { GeneratorCache, type GeneratorPass } from './generators.ts';
import { buildMesh, type Mesh } from './geometry/index.ts';
import { opticalProfile, type OpticalProfile } from './geometry/optics.ts';
import { booleanMesh, type SolidEngine } from './solid.ts';
import type { ImageSource, ImageSize } from './image.ts';
import { randomSource, type PixelMaps } from './texture.ts';
import { compileTextures, type TextureCache } from './projectTextures.ts';
import type { Clip, Model, Part, Project, Repeat, Scene, Track, Transform, Vec3 } from './types.ts';
import { MAX_EXTRA_TRIANGLES, MAX_SHAPE_VERTICES, checkedCompilation } from './validate.ts';
import { generateLevels, type MeshLevel, type SkippedLevel } from './levels.ts';
import { bindSkin, skinBoneCount, type SkinWeights } from './skin.ts';
import { compileSkinLinks, type SkinLinkCache } from './skin/compile.ts';
import type { TransferSkinReport } from './skin/transfer.ts';
import { validateShapeTopology, type ShapePairs } from './shapes.ts';
import { MAX_FABRIC_VERTICES } from './fabric.ts';
import { compileMixers } from './story/bindings.ts';
import { attachTangents, type TangentCache } from './tangents.ts';

export type Channel = Track & Pick<Clip, 'duration' | 'loop'>;
export type BuiltPart = Part & { id: string; phaseIndex?: number };
export type Stage = Omit<Scene, 'nodes' | 'clips'> & {
    nodes: BuiltPart[];
    channels: Channel[];
    mixers?: Record<string, Channel[][]>;
};
export type CompiledMesh = Mesh & {
    levels?: MeshLevel[];
    skippedLevels?: SkippedLevel[];
    skin?: SkinWeights;
    /** Diagnostics of a derived skin, using welded recipient points. */
    transfer?: TransferSkinReport;
    /** GPU-only duplicate seam vertices. All authoring keeps the original mesh. */
    draw?: CompiledMesh & { tangents: Float32Array };
    tangents?: Float32Array;
};
export type CompiledProject = {
    meshes: Record<string, CompiledMesh>;
    /** Derived only for active, transmissive solids. Omitted from saved source. */
    optics?: { profiles: Record<string, OpticalProfile>; materials: string[] };
    materials: Project['materials'];
    textures: Record<string, PixelMaps | (ImageSource & { wrap?: never })>;
    scenes: Record<string, Stage>;
    takes?: Project['takes'];
    panoramas?: Project['panoramas'];
    entry: string;
};

function refractors(p: Project, scenes: CompiledProject['scenes']) {
    const clear = new Set(
        Object.keys(p.materials).filter((id) => {
            const m = p.materials[id];
            return (
                (m.transmission ?? 0) > 0 &&
                !m.texture &&
                !m.water &&
                !m.emission &&
                !m.doubleSided &&
                !m.coat &&
                !m.metallic &&
                (m.opacity ?? 1) === 1
            );
        })
    );
    if (!clear.size) return {};
    const seen = new Set<string>();
    const optics: Record<string, OpticalProfile> = {};
    for (const scene of Object.values(scenes))
        for (const n of scene.nodes) {
            if (!n.mesh || !n.material || seen.has(n.mesh) || n.morph || n.joints || n.fabric)
                continue;
            if (!clear.has(n.material)) continue;
            seen.add(n.mesh);
            const profile = opticalProfile(p.meshes[n.mesh]);
            if (profile) optics[n.mesh] = profile;
        }
    return Object.keys(optics).length
        ? { optics: { profiles: optics, materials: [...clear] } }
        : {};
}

function copies(n: Part, r: Repeat): Transform[] {
    const random = randomSource(r.kind === 'scatter' ? r.seed : 1);
    const p = n.position ?? [0, 0, 0],
        a = n.rotation ?? [0, 0, 0],
        s = n.scale ?? [1, 1, 1];
    return Array.from({ length: r.count }, (_, i) => {
        const position: Vec3 = [...p],
            rotation: Vec3 = [...a],
            scale: Vec3 = [...s];
        if (r.kind === 'line') {
            for (let j = 0; j < 3; j++) {
                position[j] += r.step[j] * i;
                rotation[j] += (r.rotation?.[j] ?? 0) * i;
            }
        } else if (r.kind === 'radial') {
            const theta = (r.start ?? 0) + ((r.arc ?? Math.PI * 2) * i) / r.count;
            position[0] += Math.sin(theta) * r.radius;
            position[2] += Math.cos(theta) * r.radius;
            if (r.orient !== false) rotation[1] += theta;
        } else {
            const factor = 1 + (2 * random() - 1) * (r.scale ?? 0);
            for (let j = 0; j < 3; j++) {
                position[j] += r.extent[j] * (random() - 0.5);
                scale[j] *= factor;
            }
            rotation[1] += (random() - 0.5) * 2 * (r.yaw ?? Math.PI);
        }
        return { position, rotation, scale };
    });
}

function layout(p: Project, s: Scene, meshes: Record<string, Mesh>) {
    const nodes: BuiltPart[] = [];
    const channels: Channel[] = [];
    let faces = 0,
        particles = 0,
        jointCount = 0,
        skinVertices = 0,
        shapeVertices = 0,
        keys = 0;
    function instantiate(model: Model, root: string, inherited: number, depth: number) {
        check(depth < 13 && nodes.length <= 8192, 'instance depth or count');
        const prefix = root ? root + '/' : '';
        const done = new Set<string>();
        function visit(key: string, parentDepth = 0) {
            if (done.has(key)) return;
            check(parentDepth < 33, 'parent depth');
            const { model: child, repeat, parent, ...n } = model.nodes[key];
            if (parent) visit(parent, parentDepth + 1);
            done.add(key);
            const parentId = parent ? prefix + parent : root;
            const instances = repeat ? copies(n, repeat) : [{}];
            for (const [i, t] of instances.entries()) {
                const id = prefix + key + (repeat ? '@' + i : '');
                if (n.mesh) faces += meshes[n.mesh].indices.length / 3;
                if (n.fabric && n.mesh) {
                    particles += meshes[n.mesh].positions.length / 3;
                    check(particles <= MAX_FABRIC_VERTICES, 'expanded fabric budget');
                }
                if (n.mesh && n.morph) {
                    shapeVertices += (meshes[n.mesh].positions.length / 3) * n.morph.targets.length;
                    check(shapeVertices <= MAX_SHAPE_VERTICES, 'expanded shape budget');
                }
                if (n.joints && n.mesh) {
                    jointCount += n.joints.length;
                    skinVertices += meshes[n.mesh].positions.length / 3;
                    check(jointCount <= 4096 && skinVertices <= 350000, 'animated mesh budget');
                }
                check(faces <= 2500000 && nodes.length < 8192, 'expanded geometry');
                const phaseIndex = repeat ? i : inherited;
                nodes.push({
                    ...n,
                    ...t,
                    id,
                    ...(n.joints && { joints: n.joints.map((name) => prefix + name) }),
                    ...(n.aim && { aim: { ...n.aim, target: prefix + n.aim.target } }),
                    ...(n.ik && {
                        ik: {
                            joint: prefix + n.ik.joint,
                            tip: prefix + n.ik.tip,
                            target: prefix + n.ik.target,
                            pole: prefix + n.ik.pole,
                        },
                    }),
                    ...(parentId ? { parent: parentId } : {}),
                    ...(phaseIndex ? { phaseIndex } : {}),
                });
                if (child) instantiate(p.models[child], id, phaseIndex, depth + 1);
            }
        }
        for (const name of Object.keys(model.nodes)) visit(name);
        for (const cid of model.clips ?? []) {
            const clip = p.clips[cid];
            for (const track of clip.tracks) {
                keys += track.keys.length;
                check(keys <= 65536, 'expanded clip budget');
                channels.push({
                    ...track,
                    node: prefix + track.node,
                    duration: clip.duration,
                    loop: clip.loop ?? false,
                });
            }
        }
    }
    instantiate(s, '', 0, 0);
    return { nodes, channels };
}

export type CompileOptions = {
    loadSolids?: SolidEngine;
    signal?: AbortSignal;
    /** Cap image upload dimensions for a preview without editing the original or changing GLB output. */
    imageSizeLimit?: ImageSize;
};
type Resource<T> = { key: string; value: T };
type GeometryResource = Resource<CompiledMesh> & { base: Mesh; quality?: string };

function snapshot(input: Project | string, pass: GeneratorPass) {
    if (typeof input === 'string') return checkedCompilation(parseProject(input), pass);
    // Snapshot live data before the first await. Only the private generated
    // mesh recipes can be shared directly. buildMesh copies their buffers.
    const expanded = checkedCompilation(input, pass);
    if (!pass.next.models.size) return structuredClone(expanded);
    const copy = structuredClone({ ...expanded, meshes: input.meshes });
    for (const { product } of pass.next.models.values()) Object.assign(copy.meshes, product.meshes);
    return copy;
}

/** One cache per open document. An invalid edit never replaces any previous resources. */
export class ProjectCompiler {
    #generators = new GeneratorCache();
    private meshes = new Map<string, GeometryResource>();
    private skinLinks?: SkinLinkCache;
    private textures: TextureCache = new Map();
    private shapePairs?: ShapePairs;
    private tangentCache?: TangentCache;
    private layoutInputs?: string;
    private layouts = new Map<string, Resource<ReturnType<typeof layout>>>();
    async compile(input: Project | string, options: CompileOptions = {}): Promise<CompiledProject> {
        options.signal?.throwIfAborted();
        const pass: GeneratorPass = { previous: this.#generators, next: new GeneratorCache() };
        const p = snapshot(input, pass);
        const meshes: CompiledProject['meshes'] = {},
            scenes: CompiledProject['scenes'] = {};
        const next = new Map<string, GeometryResource>();
        let total = 0,
            pairs = 0,
            extra = 0;
        for (const solid of [false, true])
            for (const [name, recipe] of Object.entries(p.meshes)) {
                if ((recipe.kind === 'solid') !== solid) continue;
                // Only unchanged, privately generated recipes can retain
                // identity. Solids still depend on every operand's contents.
                const key =
                    recipe.kind === 'solid'
                        ? JSON.stringify(recipe) +
                          JSON.stringify(recipe.pieces.map((x) => p.meshes[x.mesh]))
                        : (pass.next.meshes.get(recipe)?.key ?? JSON.stringify(recipe));
                const old = this.meshes.get(name);
                let base: Mesh;
                try {
                    base =
                        old?.key === key
                            ? old.base
                            : recipe.kind === 'solid'
                              ? await booleanMesh(recipe, meshes, options.loadSolids)
                              : buildMesh(recipe);
                } catch (reason) {
                    failAt('meshes.' + name, reason);
                }
                options.signal?.throwIfAborted();
                total += base.positions.length / 3;
                check(total <= 350000, 'vertex count');
                const settings = p.levels?.[name];
                const binding = p.skins?.[name];
                const quality =
                    binding && !('from' in binding)
                        ? JSON.stringify(binding)
                        : settings && JSON.stringify(settings);
                let value: CompiledMesh = base;
                if (binding) {
                    pairs += (base.positions.length / 3) * skinBoneCount(p.skins, name)!;
                    check(pairs <= 8_000_000, 'skin envelope budget');
                    // A recipient can precede its donor or be used in a
                    // solid. Build its rest shape here and bind it below.
                    if (!('from' in binding))
                        value =
                            old?.base === base && old.quality === quality
                                ? old.value
                                : { ...base, skin: bindSkin(base, binding) };
                } else if (settings) {
                    extra += (base.indices.length / 3) * settings.length;
                    check(extra <= MAX_EXTRA_TRIANGLES, 'detail triangle budget');
                    if (old?.base === base && old.quality === quality) value = old.value;
                    else {
                        const { levels, skipped } = await generateLevels(base, settings);
                        options.signal?.throwIfAborted();
                        value = { ...base, levels, skippedLevels: skipped };
                    }
                }
                next.set(name, { key, value, base, quality });
                meshes[name] = value;
            }
        const skinLinks = compileSkinLinks(p.skins, meshes, this.skinLinks, options.signal);
        const shapePairs = validateShapeTopology(p, meshes, this.shapePairs);
        const { textures, maps } = await compileTextures(
            p.textures,
            next,
            this.textures,
            options.signal,
            options.imageSizeLimit
        );
        // All local inputs are validated above. Expansion reads the models,
        // animation tracks and mesh counts, but never a material or a camera.
        // Hold one generation, and never cache a failed or aborted compilation.
        const shared = JSON.stringify([
            p.models,
            p.clips,
            Object.entries(meshes).map(([id, mesh]) => [
                id,
                mesh.positions.length,
                mesh.indices.length,
            ]),
        ]);
        const layouts = new Map<string, Resource<ReturnType<typeof layout>>>();
        let borrowed = typeof input === 'string' && pass.next.models.size > 0;
        let count = 0;
        for (const [name, s] of Object.entries(p.scenes)) {
            const { nodes, clips, ...settings } = s;
            const key = JSON.stringify([nodes, clips]);
            const old = this.layoutInputs === shared ? this.layouts.get(name) : undefined;
            const cached = old?.key === key ? old.value : undefined;
            if (borrowed && !cached) {
                // Parsed input is private except for generator products.
                // Detach their mutable keys and transforms only when laying
                // out a scene that would expose them to the caller.
                for (const [id, { product }] of pass.next.models) {
                    p.models[id] = structuredClone(p.models[id]);
                    if (product.clip) p.clips[id] = structuredClone(product.clip);
                }
                borrowed = false;
            }
            const value = cached ?? layout(p, s, meshes);
            layouts.set(name, { key, value });
            const built = {
                ...settings,
                nodes: value.nodes,
                ...compileMixers(s.story, p, value.channels),
            };
            count += built.nodes.length;
            check(count <= 32768, 'expanded project');
            scenes[name] = built;
        }
        const tangents = await attachTangents(p, meshes, this.tangentCache, options.signal);
        const optics = refractors(p, scenes);
        options.signal?.throwIfAborted();
        this.#generators = pass.next;
        this.tangentCache = tangents;
        this.layoutInputs = shared;
        this.layouts = layouts;
        this.meshes = next;
        this.skinLinks = skinLinks;
        this.textures = maps;
        this.shapePairs = shapePairs;
        return {
            meshes,
            ...optics,
            materials: p.materials,
            textures,
            scenes,
            entry: p.entry,
            ...(p.takes && { takes: p.takes }),
            ...(p.panoramas && { panoramas: p.panoramas }),
        };
    }
}

export function compileProject(project: Project, options?: CompileOptions) {
    return new ProjectCompiler().compile(project, options);
}
