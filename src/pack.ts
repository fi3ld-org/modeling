import type { CompiledProject, CompiledMesh, Stage } from './compile.ts';
import { packedSky } from './panorama.ts';
import type { ImagePlane, ImageSource } from './image.ts';
import { rgba } from './rgba.ts';
export function base64(input: ArrayBufferView) {
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    // Avoid allocating an argument and a UTF-16 code unit per byte on large
    // texture/mesh transfers. Keep the fallback for older browser engines.
    if ('toBase64' in bytes && typeof bytes.toBase64 === 'function')
        return bytes.toBase64() as string;
    const node = (
        globalThis as {
            Buffer?: {
                from(
                    a: ArrayBufferLike,
                    start: number,
                    length: number
                ): { toString(encoding: 'base64'): string };
            };
        }
    ).Buffer;
    if (node) return node.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 16384)
        s += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(s);
}
function clockwise(indices: number[] | Uint32Array) {
    const winding = new Uint32Array(indices);
    // Godot uses clockwise front faces. The editable mesh and GLB remain CCW.
    for (let i = 0; i < winding.length; i += 3) {
        const j = winding[i + 1];
        winding[i + 1] = winding[i + 2];
        winding[i + 2] = j;
    }
    return base64(winding);
}
export function packedMesh(m: CompiledMesh) {
    m = m.draw ?? m;
    return {
        vertices: base64(new Float32Array(m.positions)),
        normals: base64(new Float32Array(m.normals)),
        uv: base64(new Float32Array(m.uvs)),
        indices: clockwise(m.indices),
        ...(m.tangents && { tangents: base64(m.tangents) }),
        ...(m.skin && { skin: { bones: base64(m.skin.bones), weights: base64(m.skin.weights) } }),
        ...(m.levels?.length && {
            levels: m.levels.map(({ threshold, indices }) => ({
                threshold,
                indices: clockwise(indices),
            })),
        }),
    };
}
export type PackedProject<Reuse extends null = never> = Pick<
    CompiledProject,
    'entry' | 'materials' | 'takes' | 'optics'
> & {
    scenes: Record<
        string,
        Omit<Stage, 'nodes' | 'channels'> & {
            nodes: Stage['nodes'] | Reuse;
            channels: Stage['channels'] | Reuse;
        }
    >;
    meshes: Record<string, ReturnType<typeof packedMesh> | Reuse>;
    panoramas?: Record<string, { width: number; data: string } | Reuse>;
    textures: Record<
        string,
        | {
              size: number;
              data: string;
              rgba?: boolean;
              encoded?: boolean;
              ao?: string;
              occlusion?: number;
              normal?: string;
              orm?: string;
              height?: string;
          }
        | Reuse
    >;
};

function packedImage(t: ImageSource) {
    // Chunks are unpadded and can use the legacy URL-safe alphabet.
    const wire = (plane: ImagePlane) =>
        plane.data.join('').replaceAll('-', '+').replaceAll('_', '/') +
        '='.repeat((3 - (plane.bytes % 3)) % 3);
    return {
        encoded: true,
        size: t.size,
        data: wire(t.base),
        ...(t.alpha && { rgba: true }),
        ...(t.normal && { normal: wire(t.normal) }),
        ...(t.orm && { orm: wire(t.orm) }),
        ...(t.ao && { ao: wire(t.ao) }),
        ...(t.height && { height: wire(t.height) }),
        ...(t.occlusion !== undefined && { occlusion: t.occlusion }),
    };
}

// A small recipe may expand into thousands of repeated instances or tracks.
// Compare the exact wire data for large lists. An unchanged camera or color
// can then skip the interop round trip and the engine's full JSON decode.
function changes<T>(items: T[], previous?: T[]) {
    if (
        previous &&
        items.length === previous.length &&
        items.length > 0 &&
        (items === previous || JSON.stringify(items) === JSON.stringify(previous))
    )
        return null;
    return items;
}

/** Pass only the last project acknowledged by this exact player. A null value
 * retains the resource under that name. Missing names remove old resources. */
export function packProject(p: CompiledProject): PackedProject;
export function packProject(
    p: CompiledProject,
    acknowledged?: CompiledProject
): PackedProject<null>;
export function packProject(
    p: CompiledProject,
    acknowledged?: CompiledProject
): PackedProject<null> {
    return {
        entry: p.entry,
        ...(p.takes && { takes: p.takes }),
        ...(p.optics && { optics: p.optics }),
        ...(p.panoramas && {
            panoramas: Object.fromEntries(
                Object.entries(p.panoramas).map(([id, image]) => {
                    const old = acknowledged?.panoramas?.[id];
                    const same =
                        old &&
                        old.width === image.width &&
                        image.data.every((v, i) => old.data[i] === v);
                    return [
                        id,
                        same ? null : { width: image.width, data: base64(packedSky(image)) },
                    ];
                })
            ),
        }),
        scenes: !acknowledged
            ? p.scenes
            : Object.fromEntries(
                  Object.entries(p.scenes).map(([k, v]) => {
                      const earlier = acknowledged.scenes[k];
                      if (!earlier || (v.nodes.length < 16 && v.channels.length === 0))
                          return [k, v];
                      return [
                          k,
                          {
                              ...v,
                              nodes: changes(v.nodes, earlier.nodes),
                              channels: changes(v.channels, earlier.channels),
                          },
                      ];
                  })
              ),
        materials: p.materials,
        meshes: Object.fromEntries(
            Object.entries(p.meshes).map(([k, v]) => [
                k,
                v === acknowledged?.meshes[k] ? null : packedMesh(v),
            ])
        ),
        textures: Object.fromEntries(
            Object.entries(p.textures).map(([k, t]) => [
                k,
                t === acknowledged?.textures[k]
                    ? null
                    : 'kind' in t
                      ? packedImage(t)
                      : {
                            size: t.size,
                            data: base64(t.alpha ? rgba(t.data, t.alpha) : t.data),
                            ...(t.alpha && { rgba: true }),
                            ...(t.normal && { normal: base64(t.normal) }),
                            ...(t.orm && { orm: base64(t.orm) }),
                            ...(t.height && { height: base64(t.height) }),
                        },
            ])
        ),
    };
}
