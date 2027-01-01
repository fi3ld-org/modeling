import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { importGlb } from '../src/import/index.ts';
import { decodeBufferMesh } from '../src/buffer.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { Binary, INDEX, VERTEX } from '../src/gltf/binary.ts';

const feature = 'EXT_meshopt_compression';
const positions = [0, 0, 0, 2, 0, 0, 0, 1, 0];
const align = (n) => Math.ceil(n / 4) * 4;

function file(json, bytes) {
    const body = Buffer.from(JSON.stringify(json));
    const end = 20 + align(body.length);
    const out = Buffer.alloc(end + 8 + align(bytes.length));
    [0x46546c67, 2, out.length, end - 20, 0x4e4f534a].forEach((v, i) =>
        out.writeUInt32LE(v, 4 * i)
    );
    out.fill(32, 20, end);
    out.set(body, 20);
    out.writeUInt32LE(out.length - end - 8, end);
    out.writeUInt32LE(0x004e4942, end + 4);
    out.set(bytes, end + 8);
    return out;
}

async function fixture({ mode = 'TRIANGLES', filter = false, optional = false, change } = {}) {
    await MeshoptEncoder.ready;
    const src = new Binary();
    const p = src.accessor(positions, 'VEC3', VERTEX);
    const i = src.accessor([0, 1, 2], 'SCALAR', INDEX);
    const n = src.accessor([0, 0, 1, 0, 0, 1, 0, 0, 1], 'VEC3', VERTEX);
    const raw = Buffer.alloc(src.size);
    src.views.forEach((v, j) => raw.set(src.chunks[j], v.byteOffset));
    const parts = [optional ? raw : Buffer.from(src.chunks[2])];
    let offset = parts[0].length;
    const views = src.views;
    const refs = [];
    for (const j of [0, 1]) {
        const stride = j === 0 ? 12 : 2;
        const type = j === 0 ? 'ATTRIBUTES' : mode;
        const raw =
            filter && j === 0
                ? MeshoptEncoder.encodeFilterExp(Float32Array.from(positions), 3, stride, 16)
                : src.chunks[j];
        const encoded = MeshoptEncoder.encodeGltfBuffer(raw, 3, stride, type);
        const ref = {
            buffer: 0,
            byteOffset: offset,
            byteLength: encoded.length,
            byteStride: stride,
            count: 3,
            mode: type,
        };
        if (filter && j === 0) ref.filter = 'EXPONENTIAL';
        views[j].buffer = optional ? 0 : 1;
        views[j].extensions = { [feature]: ref };
        offset += encoded.length;
        parts.push(encoded);
        refs.push(ref);
    }
    if (!optional) views[2].byteOffset = 0;
    const bytes = Buffer.concat(parts);
    const manifest = {
        asset: { version: '2.0' },
        extensionsUsed: [feature],
        extensionsRequired: optional ? [] : [feature],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: p, NORMAL: n }, indices: i }] }],
        buffers: [{ byteLength: bytes.length }],
        accessors: src.accessors,
        bufferViews: views,
    };
    if (!optional)
        manifest.buffers.push({
            byteLength: src.size,
            extensions: { [feature]: { fallback: true } },
        });
    change?.({ manifest, bytes, views, vertex: refs[0], index: refs[1] });
    return file(manifest, bytes);
}

test('meshopt handles optional and virtual buffers, both index modes and filtered attributes mixed with raw views', async () => {
    for (const config of [{}, { mode: 'INDICES' }, { optional: true, filter: true }]) {
        const src = await fixture(config);
        const pending = importGlb(src, { id: 'fold' });
        src.fill(0);
        const result = await pending;
        const p = editProject(emptyProject(), result.edits);
        const m = decodeBufferMesh(p.meshes.fold_mesh0);
        assert.deepEqual(m.positions, positions);
        assert.deepEqual(m.indices, [0, 1, 2]);
        assert.deepEqual(m.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
        assert.deepEqual(result.report.warnings, []);
    }
});

test('octahedral normals and quaternion rotations use normalized integer streams', async () => {
    await MeshoptEncoder.ready;
    const bin = new Binary();
    const p = bin.accessor(positions, 'VEC3', VERTEX);
    const times = bin.accessor([0, 2], 'SCALAR');
    const normal = MeshoptEncoder.encodeFilterOct(
        Float32Array.from([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]),
        3,
        4,
        8
    );
    const turn = MeshoptEncoder.encodeFilterQuat(
        Float32Array.from([0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2]),
        2,
        8,
        14
    );
    function filtered(input, count, stride, filter) {
        const mode = 'ATTRIBUTES';
        const data = MeshoptEncoder.encodeGltfBuffer(input, count, stride, mode);
        const start = bin.size;
        const view = bin.add(data);
        const spec = {
            buffer: 0,
            byteOffset: start,
            byteLength: data.length,
            byteStride: stride,
            count,
            mode,
            filter,
        };
        const vertex = filter === 'OCTAHEDRAL';
        bin.views[view] = {
            buffer: 0,
            byteOffset: start,
            byteLength: count * stride,
            ...(vertex && { byteStride: stride, target: VERTEX }),
            extensions: { [feature]: spec },
        };
        return (
            bin.accessors.push({
                bufferView: view,
                count,
                normalized: true,
                type: vertex ? 'VEC3' : 'VEC4',
                componentType: vertex ? 5120 : 5122,
            }) - 1
        );
    }
    const n = filtered(normal, 3, 4, 'OCTAHEDRAL');
    const rotation = filtered(turn, 2, 8, 'QUATERNION');
    const bytes = bin.glb({
        extensionsRequired: [feature, 'KHR_mesh_quantization'],
        extensionsUsed: [feature, 'KHR_mesh_quantization'],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: p, NORMAL: n } }] }],
        animations: [
            {
                samplers: [{ input: times, output: rotation }],
                channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }],
            },
        ],
    });
    const r = await importGlb(bytes, { id: 'pose' });
    const project = editProject(emptyProject(), r.edits);
    const m = decodeBufferMesh(project.meshes.pose_mesh0);
    assert.deepEqual(m.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const end = project.clips[r.report.clip].tracks[0].keys.at(-1);
    assert.ok(Math.abs(end[3] - Math.PI / 2) < 0.0002);
});

test('meshopt rejects invalid buffer topology, hostile codec descriptors and malformed streams', async () => {
    for (const change of [
        ({ manifest }) => (manifest.buffers[1].uri = 'file:///missing'),
        ({ manifest }) => (manifest.extensionsRequired = []),
        ({ manifest }) => (manifest.buffers[1].extensions[feature].fallback = false),
        ({ views }) => delete views[0].extensions,
        ({ views }) => (views[2].byteOffset = 500),
        ({ views }) => (views[0].byteStride = 8),
        ({ views }) => (views[1].target = VERTEX),
        ({ vertex }) => (vertex.buffer = 1),
        ({ vertex }) => (vertex.byteOffset = -1),
        ({ vertex }) => (vertex.count = 3_000_001),
        ({ vertex }) => (vertex.byteStride = 16),
        ({ vertex }) => (vertex.filter = 'QUATERNION'),
        ({ vertex }) => (vertex.filter = 'OCTAHEDRAL'),
        ({ vertex }) => (vertex.filter = 'COLOR'),
        ({ index }) => (index.mode = 'unknown'),
        ({ index }) => (index.filter = 'EXPONENTIAL'),
        ({ index }) => (index.byteLength = 3),
        ({ index }) => (index.byteOffset = 999),
        ({ bytes, vertex }) => (bytes[vertex.byteOffset] = 0),
    ]) {
        const bytes = await fixture({ change });
        await assert.rejects(importGlb(bytes, { id: 'fold' }), /meshopt/, String(change));
    }
    const undeclared = await fixture({
        optional: true,
        change: ({ manifest }) => (manifest.extensionsUsed = []),
    });
    await assert.rejects(importGlb(undeclared, { id: 'fold' }), /undeclared meshopt/);
});

test('meshopt charges repeated aliases before asking the WASM decoder to touch them', async () => {
    const bytes = await fixture({
        change: ({ manifest, views, vertex, bytes }) => {
            manifest.buffers[1].byteLength = 16 * 1024 * 1024;
            views[0].byteLength = vertex.byteStride * 1_000_000;
            vertex.count = 1_000_000;
            // Fail with the aggregate budget, even though the first stream is invalid.
            bytes[vertex.byteOffset] = 0;
            views.push(views[0], views[0]);
        },
    });
    await assert.rejects(importGlb(bytes, { id: 'fold' }), /meshopt byte budget/);
});
