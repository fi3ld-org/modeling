import type { CompiledProject, CompiledMesh, Stage } from './compile.ts';
function base64(input: ArrayBufferView) {
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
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
    return {
        vertices: base64(new Float32Array(m.positions)),
        normals: base64(new Float32Array(m.normals)),
        uv: base64(new Float32Array(m.uvs)),
        indices: clockwise(m.indices),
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
    'entry' | 'materials' | 'takes'
> & {
    scenes: Record<
        string,
        Omit<Stage, 'nodes' | 'channels'> & {
            nodes: Stage['nodes'] | Reuse;
            channels: Stage['channels'] | Reuse;
        }
    >;
    meshes: Record<string, ReturnType<typeof packedMesh> | Reuse>;
    textures: Record<string, { size: number; data: string } | Reuse>;
};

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
                t === acknowledged?.textures[k] ? null : { size: t.size, data: base64(t.data) },
            ])
        ),
    };
}
