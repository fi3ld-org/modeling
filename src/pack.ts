import type { CompiledProject } from './compile.ts';
import type { Mesh } from './geometry/types.ts';
function base64(input: ArrayBufferView) {
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    let s = '';
    for (let i = 0; i < bytes.length; i += 16384)
        s += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(s);
}
export function packedMesh(m: Mesh) {
    const winding = new Uint32Array(m.indices);
    // Godot uses clockwise front faces. The editable mesh and GLB remain CCW.
    for (let i = 0; i < winding.length; i += 3) {
        const j = winding[i + 1];
        winding[i + 1] = winding[i + 2];
        winding[i + 2] = j;
    }
    return {
        vertices: base64(new Float32Array(m.positions)),
        normals: base64(new Float32Array(m.normals)),
        uv: base64(new Float32Array(m.uvs)),
        indices: base64(winding),
    };
}
export type PackedProject = ReturnType<typeof packProject>;
export function packProject(p: CompiledProject) {
    return {
        entry: p.entry,
        scenes: p.scenes,
        materials: p.materials,
        meshes: Object.fromEntries(Object.entries(p.meshes).map(([k, v]) => [k, packedMesh(v)])),
        textures: Object.fromEntries(
            Object.entries(p.textures).map(([k, t]) => [k, { size: t.size, data: base64(t.data) }])
        ),
    };
}
