import { check } from './checks.ts';
import type { CompiledProject } from './compile.ts';
import type { Material, Vec3 } from './types.ts';
import { bounds } from './geometry/math.ts';

import { Binary, VERTEX, INDEX, png, present } from './gltf/binary.ts';
import { animation, quaternion, lookAt } from './gltf/animation.ts';

function linear(hex: string) {
    return [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
}

function materialData(m: Material, texture: number | undefined) {
    const { opacity = 1, energy = 1, uvScale = 1 } = m;
    const extensions: Record<string, object> = {};
    if (m.unlit) extensions.KHR_materials_unlit = {};
    if (!m.unlit && m.emission && energy > 1)
        extensions.KHR_materials_emissive_strength = { emissiveStrength: energy };
    return {
        pbrMetallicRoughness: {
            baseColorFactor: [...linear(m.color), opacity],
            metallicFactor: m.metallic ?? 0,
            roughnessFactor: m.roughness ?? 0.7,
            baseColorTexture:
                texture === undefined
                    ? undefined
                    : {
                          index: texture,
                          extensions:
                              uvScale === 1
                                  ? undefined
                                  : { KHR_texture_transform: { scale: [uvScale, uvScale] } },
                      },
        },
        alphaMode: opacity < 1 ? 'BLEND' : undefined,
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
    children?: number[];
    camera?: number;
    translation?: Vec3;
    rotation?: number[];
    scale?: Vec3;
    extensions?: object;
};

/**
 * Export the visible nodes of one compiled stage, sharing mesh buffers across materials.
 * Includes a fixed camera and one pass of keyed node transforms. Rotation curves use up to 16
 * samples per interval. Game rules, physics, shader motion, environment effects, procedural
 * oscillation and camera tracking stay in the editable project.
 */
export function exportGlb(project: CompiledProject, scene: string = project.entry): Uint8Array {
    check(typeof scene === 'string' && Object.hasOwn(project.scenes, scene), 'export scene');
    const stage = project.scenes[scene],
        bin = new Binary();
    const meshes: object[] = [],
        materials: object[] = [],
        images: object[] = [],
        textures: object[] = [],
        lights: object[] = [];
    const used = new Set<string>();
    const materialIds = new Map<string, number>(),
        textureIds = new Map<string, number>(),
        meshIds = new Map<string, number>();
    const buffers = new Map<string, object>();

    function material(name?: string) {
        const key = name ?? '';
        const found = materialIds.get(key);
        if (found !== undefined) return found;
        const m: Material = name ? project.materials[name] : { color: '#ffffff' };
        let texture: number | undefined;
        if (m.texture) {
            texture = textureIds.get(m.texture);
            if (texture === undefined) {
                const bufferView = bin.add(png(project.textures[m.texture]));
                const source =
                    images.push({ name: m.texture, bufferView, mimeType: 'image/png' }) - 1;
                texture = textures.push({ source }) - 1;
                textureIds.set(m.texture, texture);
            }
            if (m.uvScale !== undefined && m.uvScale !== 1) used.add('KHR_texture_transform');
        }
        const data = materialData(m, texture);
        for (const extension of Object.keys(data.extensions ?? {})) used.add(extension);
        const id = materials.push({ name, ...data }) - 1;
        materialIds.set(key, id);
        return id;
    }

    function mesh(name: string, style?: string) {
        const key = name + '/' + (style ?? '');
        const found = meshIds.get(key);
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
                },
                indices: bin.accessor(m.indices, 'SCALAR', INDEX),
            };
            buffers.set(name, primitive);
        }
        const id =
            meshes.push({ name, primitives: [{ ...primitive, material: material(style) }] }) - 1;
        meshIds.set(key, id);
        return id;
    }

    const nodes: Node[] = [],
        roots: number[] = [],
        ids = new Map<string, number>();
    for (const part of stage.nodes) {
        const parent = part.parent ? ids.get(part.parent) : undefined;
        if (part.hidden || (part.parent && parent === undefined)) continue;
        const node: Node = {
            name: part.id,
            translation: part.position,
            rotation: part.rotation ? quaternion(part.rotation) : undefined,
            scale: part.scale,
            mesh: part.mesh ? mesh(part.mesh, part.material) : undefined,
        };
        if (part.light) {
            const { color, range, energy } = part.light;
            const light =
                lights.push({ type: 'point', color: linear(color), range, intensity: energy }) - 1;
            node.extensions = { KHR_lights_punctual: { light } };
        }
        const index = nodes.push(node) - 1;
        ids.set(part.id, index);
        if (parent === undefined) roots.push(index);
        else (nodes[parent].children ??= []).push(index);
    }
    const { camera, environment } = stage;
    const half = (camera.orthographic ?? 0) / 2;
    const projection = half
        ? {
              type: 'orthographic',
              orthographic: { xmag: half, ymag: half, znear: 0.07, zfar: 4500 },
          }
        : {
              type: 'perspective',
              perspective: { yfov: ((camera.fov ?? 55) * Math.PI) / 180, znear: 0.07, zfar: 4500 },
          };
    roots.push(
        nodes.push({
            name: 'camera',
            camera: 0,
            translation: camera.position,
            rotation: lookAt(camera.position, camera.target),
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
        materials: present(materials),
        images: present(images),
        textures: present(textures),
        cameras: [projection],
        extensionsUsed: [...used],
        extensions: { KHR_lights_punctual: { lights } },
        animations: animation(stage, ids, bin),
    });
}
