import type { ImagePlane } from './image.ts';
import { decodeChunks } from './pbr/raster/chunks.ts';
import { check, only } from './checks.ts';
import type { BuiltPart, CompiledProject } from './compile.ts';
import type { Material, Vec3 } from './types.ts';
import { bounds } from './geometry/math.ts';

import { Binary, VERTEX, INDEX, png, present } from './gltf/binary.ts';
import { animation, quaternion, lookAt } from './gltf/animation.ts';
import { cameraMotion } from './gltf/camera.ts';
import { clothWriter, type ClothFrames, type ClothDraw } from './gltf/cloth.ts';
import { bakeMotion } from './gltf/motion.ts';
import { skinAttributes, skinBindings } from './gltf/skin.ts';
import { shapeTargets, type ShapeNode } from './gltf/shapes.ts';

function linear(hex: string) {
    return [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
}

type Maps = {
    ao?: number;
    occlusion?: number;
    base?: number;
    orm?: number;
    normal?: number;
    alpha?: boolean;
};
function materialData(m: Material, texture: Maps) {
    const { opacity = 1, energy = 1, uvScale = 1 } = m;
    const info = (index?: number) =>
        index === undefined
            ? undefined
            : {
                  index,
                  ...(uvScale === 1
                      ? {}
                      : { extensions: { KHR_texture_transform: { scale: [uvScale, uvScale] } } }),
              };
    const extensions: Record<string, object> = {};
    if (m.unlit) extensions.KHR_materials_unlit = {};
    if (m.transmission !== undefined)
        extensions.KHR_materials_transmission = { transmissionFactor: m.transmission };
    if (m.ior !== undefined) extensions.KHR_materials_ior = { ior: m.ior };
    if (m.coat !== undefined)
        extensions.KHR_materials_clearcoat = {
            clearcoatFactor: m.coat,
            clearcoatRoughnessFactor: m.coatRoughness ?? 0.16,
        };
    if (!m.unlit && m.emission && energy > 1)
        extensions.KHR_materials_emissive_strength = { emissiveStrength: energy };
    return {
        pbrMetallicRoughness: {
            baseColorFactor: [...linear(m.color), opacity],
            metallicFactor: m.metallic ?? (texture.orm === undefined ? 0 : 1),
            roughnessFactor: m.roughness ?? (texture.orm === undefined ? 0.7 : 1),
            baseColorTexture: info(texture.base),
            metallicRoughnessTexture: info(texture.orm),
        },
        occlusionTexture:
            texture.occlusion === 0
                ? undefined
                : texture.occlusion === undefined
                  ? info(texture.ao ?? texture.orm)
                  : { ...info(texture.ao ?? texture.orm), strength: texture.occlusion },
        normalTexture:
            texture.normal === undefined
                ? undefined
                : { ...info(texture.normal), scale: m.normalScale ?? 1 },
        alphaMode:
            m.alphaCutoff !== undefined
                ? 'MASK'
                : opacity < 1 || texture.alpha
                  ? 'BLEND'
                  : undefined,
        alphaCutoff: m.alphaCutoff,
        doubleSided: m.water ? true : m.doubleSided,
        emissiveFactor:
            !m.unlit && m.emission
                ? linear(m.emission).map((v) => v * Math.min(energy, 1))
                : undefined,
        extensions: Object.keys(extensions).length ? extensions : undefined,
    };
}

type Node = {
    name: string;
    mesh?: number;
    skin?: number;
    weights?: number[];
    children?: number[];
    camera?: number;
    translation?: Vec3;
    rotation?: number[];
    scale?: Vec3;
    extensions?: object;
};

/**
 * Export the visible nodes of one compiled stage, sharing mesh buffers across materials.
 * By default, includes one pass of keyed transforms, camera motion and shape weights.
 * Set sampleRate (1–240 Hz) to bake curves for importers that change cubic tangents.
 * Set motionDuration (0.001–240 s) to sample timed motion and looped clips together
 * from time zero. This mode defaults to 120 Hz. Optional recorded cloth
 * follows the same clock. Other live simulation dependencies are rejected.
 */
export function exportGlb(
    project: CompiledProject,
    scene: string = project.entry,
    options: { sampleRate?: number; motionDuration?: number; cloth?: ClothFrames } = {}
): Uint8Array {
    only(options, 'sampleRate motionDuration cloth', 'glTF options');
    const { sampleRate, motionDuration } = options;
    if (motionDuration !== undefined)
        check(
            Number.isFinite(motionDuration) && motionDuration >= 0.001 && motionDuration <= 240,
            'glTF motionDuration'
        );
    if (sampleRate !== undefined)
        check(
            Number.isInteger(sampleRate) && sampleRate >= 1 && sampleRate <= 240,
            'glTF sampleRate'
        );
    project = {
        ...project,
        meshes: Object.fromEntries(
            Object.entries(project.meshes).map(([id, m]) => [id, m.draw ?? m])
        ),
    };
    check(typeof scene === 'string' && Object.hasOwn(project.scenes, scene), 'export scene');
    const stage = project.scenes[scene],
        bin = new Binary();
    const cloth =
        options.cloth === undefined
            ? undefined
            : clothWriter(stage, project.meshes, options.cloth, motionDuration, bin);
    const meshes: object[] = [],
        materials: object[] = [],
        images: object[] = [],
        textures: object[] = [],
        lights: object[] = [];
    const used = new Set<string>();
    const materialIds = new Map<string, number>(),
        textureIds = new Map<string, Maps>(),
        meshIds = new Map<string, number>();
    const buffers = new Map<string, { attributes: Record<string, number>; indices: number }>();
    const influences = new Map<string, ReturnType<typeof skinAttributes>>();
    const target = shapeTargets(project.meshes, bin);
    const shapeNodes = new Map<string, ShapeNode>();

    function material(name?: string) {
        const key = name ?? '';
        const found = materialIds.get(key);
        if (found !== undefined) return found;
        const m: Material = name ? project.materials[name] : { color: '#ffffff' };
        let texture: Maps | undefined;
        if (m.texture) {
            texture = textureIds.get(m.texture);
            if (texture === undefined) {
                const pixels = project.textures[m.texture];
                const save = (data: Uint8Array | ImagePlane, name: string, alpha?: Uint8Array) => {
                    const raw = data instanceof Uint8Array;
                    const bufferView = bin.add(
                        raw
                            ? png({ size: pixels.size, data, alpha })
                            : decodeChunks(data.data, data.bytes)
                    );
                    const source =
                        images.push({
                            name,
                            bufferView,
                            mimeType: raw ? 'image/png' : data.mimeType,
                        }) - 1;
                    return textures.push({ source }) - 1;
                };
                texture = {
                    base:
                        'kind' in pixels
                            ? save(pixels.base, m.texture)
                            : save(pixels.data, m.texture, pixels.alpha),
                    ...('kind' in pixels &&
                        pixels.ao && { ao: save(pixels.ao, m.texture + ' AO') }),
                    ...('kind' in pixels &&
                        pixels.occlusion !== undefined && { occlusion: pixels.occlusion }),
                    alpha: !!pixels.alpha,
                    ...(pixels.orm && { orm: save(pixels.orm, m.texture + ' ORM') }),
                    ...(pixels.normal && { normal: save(pixels.normal, m.texture + ' Normal') }),
                };
                textureIds.set(m.texture, texture);
            }
            if (m.uvScale !== undefined && m.uvScale !== 1) used.add('KHR_texture_transform');
        }
        const data = materialData(m, texture ?? {});
        for (const extension of Object.keys(data.extensions ?? {})) used.add(extension);
        const id = materials.push({ name, ...data }) - 1;
        materialIds.set(key, id);
        return id;
    }

    function mesh(
        name: string,
        style?: string,
        jointCount = 0,
        targetNames?: string[],
        fabric?: ClothDraw
    ) {
        const variant = name + '/' + jointCount;
        const key = variant + '/' + (style ?? '') + '/' + (targetNames?.join(',') ?? '');
        const found = fabric ? undefined : meshIds.get(key);
        if (found !== undefined) return found;
        let primitive = buffers.get(name);
        if (!primitive) {
            const m = project.meshes[name];
            const { min, max } = bounds(m.positions);
            primitive = {
                attributes: {
                    POSITION: bin.accessor(m.positions, 'VEC3', VERTEX, { min, max }),
                    NORMAL: bin.accessor(m.normals, 'VEC3', VERTEX),
                    TEXCOORD_0: bin.accessor(m.uvs, 'VEC2', VERTEX),
                    ...(m.tangents && { TANGENT: bin.accessor(m.tangents, 'VEC4', VERTEX) }),
                },
                indices: bin.accessor(m.indices, 'SCALAR', INDEX),
            };
            buffers.set(name, primitive);
        }
        if (jointCount) {
            let skin = influences.get(variant);
            if (!skin) {
                skin = skinAttributes(project.meshes[name], jointCount, bin);
                influences.set(variant, skin);
            }
            primitive = { ...primitive, attributes: { ...primitive.attributes, ...skin } };
        }
        const targets = fabric?.targets ?? targetNames?.map((t) => target(name, t));
        const names = fabric?.names ?? targetNames;
        const id =
            meshes.push({
                name,
                primitives: [{ ...primitive, material: material(style), targets }],
                extras: names ? { targetNames: names } : undefined,
            }) - 1;
        if (!fabric) meshIds.set(key, id);
        return id;
    }

    const nodes: Node[] = [],
        roots: number[] = [],
        skins: object[] = [],
        pending: BuiltPart[] = [],
        ids = new Map<string, number>();
    function draw(part: BuiltPart, index: number) {
        const { mesh: name, joints, material, morph } = part;
        check(name, 'glTF draw mesh');
        const node = nodes[index];
        const fabric = cloth?.draw(part.id, project.meshes[name], index);
        node.mesh = mesh(name, material, joints?.length, morph?.targets, fabric);
        if (fabric) node.weights = fabric.initial;
        else if (morph) {
            node.weights = morph.weights ?? morph.targets.map(() => 0);
            shapeNodes.set(part.id, { node: index, count: morph.targets.length });
        }
    }
    for (const part of stage.nodes) {
        const parent = part.parent ? ids.get(part.parent) : undefined;
        if (part.hidden || (part.parent && parent === undefined)) continue;
        const node: Node = {
            name: part.id,
            translation: part.position,
            rotation: part.rotation ? quaternion(part.rotation) : undefined,
            scale: part.scale,
        };
        const index = nodes.push(node) - 1;
        if (part.joints) pending.push(part);
        else if (part.mesh) draw(part, index);
        if (part.light) {
            const { color, range, energy, spot } = part.light;
            const light =
                lights.push({
                    type: spot === undefined ? 'point' : 'spot',
                    color: linear(color),
                    range,
                    intensity: energy,
                    ...(spot !== undefined && { spot: { outerConeAngle: (spot * Math.PI) / 180 } }),
                }) - 1;
            node.extensions = { KHR_lights_punctual: { light } };
        }
        ids.set(part.id, index);
        if (parent === undefined) roots.push(index);
        else (nodes[parent].children ??= []).push(index);
    }
    if (pending.length) {
        // Joints can appear after the mesh. Keep its original pivot, children
        // and animation channels, but draw on an untransformed scene root:
        // glTF applies only the joint hierarchy to skinned geometry.
        const bind = skinBindings(stage.nodes, ids, bin);
        for (const piece of pending) {
            check(piece.joints, 'glTF skin joints');
            const skin = skins.push(bind(piece, piece.joints)) - 1;
            const index = nodes.push({ name: piece.id + '#skin', skin }) - 1;
            draw(piece, index);
            roots.push(index);
        }
    }
    const { camera, environment } = stage;
    const half = (camera.orthographic ?? 0) / 2;
    const projection = half
        ? {
              type: 'orthographic',
              orthographic: {
                  xmag: half,
                  ymag: half,
                  znear: camera.near ?? 0.07,
                  zfar: camera.far ?? 4500,
              },
          }
        : {
              type: 'perspective',
              perspective: {
                  yfov: ((camera.fov ?? 55) * Math.PI) / 180,
                  znear: camera.near ?? 0.07,
                  zfar: camera.far ?? 4500,
              },
          };
    const timeline =
        motionDuration === undefined
            ? stage
            : bakeMotion(stage, ids, project.materials, motionDuration, sampleRate ?? 120, cloth);
    const view = cameraMotion(timeline);
    ids.set('camera', nodes.length);
    roots.push(
        nodes.push({
            name: 'camera',
            camera: 0,
            translation: view.position,
            rotation: view.rotation,
        }) - 1
    );
    const sun =
        lights.push({
            type: 'directional',
            color: linear(environment?.sun ?? '#ffe7c0'),
            intensity: environment?.energy ?? 1.5,
        }) - 1;
    roots.push(
        nodes.push({
            name: 'sun',
            rotation: lookAt([0, 0, 0], environment?.direction ?? [-0.5, -0.75, -0.48]),
            extensions: { KHR_lights_punctual: { light: sun } },
        }) - 1
    );
    used.add('KHR_lights_punctual');
    return bin.glb({
        scene: 0,
        scenes: [{ name: scene, nodes: roots }],
        nodes,
        meshes: present(meshes),
        skins: present(skins),
        materials: present(materials),
        images: present(images),
        textures: present(textures),
        cameras: [projection],
        extensionsUsed: [...used],
        extensions: { KHR_lights_punctual: { lights } },
        animations: animation(timeline, ids, shapeNodes, bin, view.samples, sampleRate, cloth),
    });
}
