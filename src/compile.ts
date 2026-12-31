import { check } from './checks.ts';
import { parseProject } from './project.ts';
import { GeneratorCache, type GeneratorPass } from './generators.ts';
import { buildMesh, type Mesh } from './geometry/index.ts';
import { booleanMesh, type SolidEngine } from './solid.ts';
import { randomSource, texturePixels } from './texture.ts';
import type { Clip, Model, Part, Project, Repeat, Scene, Track, Transform, Vec3 } from './types.ts';
import { MAX_EXTRA_TRIANGLES, MAX_SHAPE_VERTICES, checkedCompilation } from './validate.ts';
import { generateLevels, type MeshLevel, type SkippedLevel } from './levels.ts';
import { bindSkin, skinBoneCount, type SkinWeights } from './skin.ts';
import { compileSkinLinks, type SkinLinkCache } from './skin/compile.ts';
import type { TransferSkinReport } from './skin/transfer.ts';
import { validateShapeTopology, type ShapePairs } from './shapes.ts';
import { MAX_FABRIC_VERTICES } from './fabric.ts';
import { attachTangents, type TangentCache } from './tangents.ts';

export type Channel = Track & Pick<Clip, 'duration' | 'loop'>;
export type BuiltPart = Part & { id: string; phaseIndex?: number };
export type Stage = Omit<Scene, 'nodes' | 'clips'> & { nodes: BuiltPart[]; channels: Channel[] };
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
    materials: Project['materials'];
    textures: Record<string, ReturnType<typeof texturePixels>>;
    scenes: Record<string, Stage>;
    takes?: Project['takes'];
    entry: string;
};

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

export type CompileOptions = { loadSolids?: SolidEngine; signal?: AbortSignal };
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
    private textures = new Map<string, Resource<ReturnType<typeof texturePixels>>>();
    private shapePairs?: ShapePairs;
    private tangentCache?: TangentCache;
    private layoutInputs?: string;
    private layouts = new Map<string, Resource<ReturnType<typeof layout>>>();
    async compile(input: Project | string, options: CompileOptions = {}): Promise<CompiledProject> {
        options.signal?.throwIfAborted();
        const pass: GeneratorPass = { previous: this.#generators, next: new GeneratorCache() };
        const p = snapshot(input, pass);
        const meshes: CompiledProject['meshes'] = {},
            textures: CompiledProject['textures'] = {},
            scenes: CompiledProject['scenes'] = {};
        const next = new Map<string, GeometryResource>(),
            maps = new Map<string, Resource<ReturnType<typeof texturePixels>>>();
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
                const base =
                    old?.key === key
                        ? old.base
                        : recipe.kind === 'solid'
                          ? await booleanMesh(recipe, meshes, options.loadSolids)
                          : buildMesh(recipe);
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
        for (const [name, recipe] of Object.entries(p.textures)) {
            const key = JSON.stringify(recipe),
                old = this.textures.get(name);
            const value = old?.key === key ? old.value : texturePixels(recipe);
            textures[name] = value;
            maps.set(name, { key, value });
        }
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
            const built = { ...settings, ...value };
            count += built.nodes.length;
            check(count <= 32768, 'expanded project');
            scenes[name] = built;
        }
        const tangents = await attachTangents(p, meshes, this.tangentCache, options.signal);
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
            materials: p.materials,
            textures,
            scenes,
            entry: p.entry,
            ...(p.takes && { takes: p.takes }),
        };
    }
}

export function compileProject(project: Project, options?: CompileOptions) {
    return new ProjectCompiler().compile(project, options);
}
