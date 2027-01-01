import assert from 'node:assert/strict';
import test from 'node:test';
import { importGlb } from '../src/import/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { compileProject } from '../src/compile.ts';
import { Binary, VERTEX, INDEX } from '../src/gltf/binary.ts';
import { decodeBufferMesh } from '../src/buffer.ts';
import { buildMesh } from '../src/geometry/index.ts';
import { exportGlb } from '../src/gltf.ts';

function example(change = () => {}) {
    const bin = new Binary();
    const primitive = {
        attributes: {
            POSITION: bin.accessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', VERTEX),
            NORMAL: bin.accessor([0, 0, 1, 0, 0, 1, 0, 0, 1], 'VEC3', VERTEX),
            TEXCOORD_0: bin.accessor([0, 0, 1, 0, 0, 1], 'VEC2', VERTEX),
        },
        indices: bin.accessor([0, 1, 2], 'SCALAR', INDEX),
    };
    const scene = { nodes: [{ name: 'leaf', mesh: 0 }], meshes: [{ primitives: [primitive] }] };
    change({ bin, scene, primitive });
    return bin.glb(scene);
}
const read = (file, settings = {}) => importGlb(file, { id: 'clock', ...settings });
const apply = (r) =>
    editProject(emptyProject(), [
        ...r.edits,
        { op: 'node', id: 'time', scene: 'main', value: { model: r.model } },
    ]);

test('models keep hierarchy, mirrored parents, named pieces, primitive pivots and instancing', async () => {
    const file = example(({ scene, primitive }) => {
        scene.nodes = [
            {
                name: 'body',
                matrix: [0, 2, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 3, 4, 0, 1],
                children: [1, 2],
            },
            { name: 'minute', mesh: 0 },
            { name: 'minute', mesh: 0, translation: [2, 0, 0] },
            { name: 'root', scale: [-1, 1, 1], children: [4] },
            { name: 'camera', mesh: 0, translation: [1, 0, 0] },
            { name: 'off', mesh: 0 },
        ];
        scene.scene = 1;
        scene.scenes = [{ nodes: [5] }, { nodes: [0, 3] }];
        scene.meshes[0].primitives.push({ ...primitive, material: 0 });
        scene.materials = [
            {
                pbrMetallicRoughness: {
                    baseColorFactor: [1, 0, 0.5, 1],
                    metallicFactor: 0.7,
                    roughnessFactor: 0.4,
                },
            },
        ];
    });
    const r = await read(file);
    const p = apply(r);
    const nodes = p.models.clock.nodes;
    assert.equal(nodes.body.parent, 'root');
    assert.equal(nodes.minute.parent, 'body');
    assert.equal(nodes.minute_p0.parent, 'minute');
    assert.ok(Math.abs(nodes.body.rotation[2] - Math.PI / 2) < 1e-10);
    assert.deepEqual(nodes.body.scale, [2, 1, 1]);
    assert.deepEqual(r.report.bounds, { min: [-2, 0, 0], max: [3, 10, 0] });
    assert.equal(r.report.scene, 1);
    assert.equal(r.report.meshes, 4);
    assert.equal(r.report.triangles, 4);
    assert.equal(nodes.off, undefined);
    assert.equal(nodes.camera, undefined);
    const reversed = decodeBufferMesh(p.meshes.clock_mesh2);
    assert.deepEqual(reversed.indices, [0, 2, 1]);
    assert.equal(reversed.positions[3], -1);
    assert.deepEqual(reversed.uvs, [0, 0, 1, 0, 0, 1]);
    assert.equal(p.materials.clock_mat1.color, '#ff00bc');
    assert.equal(p.materials.clock_mat1.metallic, 0.7);
    assert.ok(r.edits.every((e) => e.createOnly));
    assert.throws(() => editProject(p, r.edits));
    const q = await compileProject(p);
    assert.equal(q.scenes.main.nodes.filter((n) => n.mesh).length, 6);
    assert.ok(exportGlb(q).byteLength > 500);
    const fitted = await read(file, { fit: 2, origin: 'center' });
    assert.deepEqual(fitted.report.bounds, { min: [-0.5, -1, 0], max: [0.5000000000000001, 1, 0] });
    assert.equal(fitted.report.scale, 0.2);
    const selection = await read(file, { scene: 0, origin: 'floor', fit: 4 });
    assert.deepEqual(selection.report.bounds, { min: [-2, 0, 0], max: [2, 4, 0] });
    assert.equal(
        selection.report.bytes,
        new TextEncoder().encode(JSON.stringify(selection.edits)).length
    );
    assert.deepEqual(await read(file), r);
});

test('sparse accessors substitute before indexing and interleaved integer attributes are normalized', async () => {
    const file = example(({ bin, primitive, scene }) => {
        const values = new Uint8Array(48);
        const view = new DataView(values.buffer);
        for (let i = 0; i < 3; i++) {
            values.set([0, 0, 127], 16 * i + 8);
            values.set([i === 1 ? 255 : 0, i === 2 ? 255 : 0], 16 * i + 12);
            view.setInt16(i * 16, i === 1 ? 2 : 0, true);
        }
        const bufferView = bin.add(values, VERTEX);
        bin.views[bufferView].byteStride = 16;
        const sparse = {
            count: 1,
            indices: { bufferView: bin.add(Uint8Array.of(2)), componentType: 5121 },
            values: { bufferView: bin.add(Uint8Array.of(0, 0, 7, 0, 0, 0)) },
        };
        const attr = { bufferView, count: 3, type: 'VEC3' };
        bin.accessors[primitive.attributes.POSITION] = { ...attr, componentType: 5122, sparse };
        bin.accessors[primitive.attributes.NORMAL] = {
            ...attr,
            componentType: 5120,
            normalized: true,
            byteOffset: 8,
        };
        bin.accessors[primitive.attributes.TEXCOORD_0] = {
            ...attr,
            type: 'VEC2',
            componentType: 5121,
            normalized: true,
            byteOffset: 12,
        };
        scene.extensionsRequired = scene.extensionsUsed = ['KHR_mesh_quantization'];
    });
    const p = apply(await read(file));
    const mesh = decodeBufferMesh(p.meshes.clock_mesh0);
    assert.deepEqual(mesh.positions, [0, 0, 0, 2, 0, 0, 0, 7, 0]);
    assert.deepEqual(mesh.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
    assert.deepEqual(mesh.uvs, [0, 0, 1, 0, 0, 1]);
});

test('non-indexed strips and fans preserve CCW and split flat-shaded corners', async () => {
    for (const mode of [5, 6]) {
        const bytes = example(({ bin, primitive }) => {
            const p =
                mode === 5
                    ? [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]
                    : [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
            primitive.attributes = { POSITION: bin.accessor(p, 'VEC3', VERTEX) };
            delete primitive.indices;
            primitive.mode = mode;
        });
        const r = await read(bytes);
        const mesh = decodeBufferMesh(apply(r).meshes.clock_mesh0);
        assert.equal(r.report.vertices, 6);
        assert.ok(mesh.normals.every((v, i) => v === (i % 3 === 2 ? 1 : 0)));
        assert.ok(mesh.uvs.every((v) => v === 0));
    }
});

test('only zero-area triangles are dropped, visibly, without moving the others', async () => {
    const bytes = example(({ bin, primitive }) => {
        primitive.indices = bin.accessor([1, 1, 1, 0, 1, 2], 'SCALAR', INDEX);
    });
    const r = await read(bytes);
    assert.equal(r.report.sourceTriangles, 2);
    assert.equal(r.report.triangles, 1);
    assert.match(r.report.warnings.join(' '), /Zero-area/);
});

test('explicit, attribute-aware simplification compacts the surviving positions and keeps borders', async () => {
    const original = buildMesh({ kind: 'plane', size: [4, 3], segments: 48, rings: 48 });
    const bytes = example(({ bin, primitive }) => {
        primitive.attributes = {
            POSITION: bin.accessor(original.positions, 'VEC3', VERTEX),
            NORMAL: bin.accessor(original.normals, 'VEC3', VERTEX),
            TEXCOORD_0: bin.accessor(original.uvs, 'VEC2', VERTEX),
        };
        primitive.indices = bin.accessor(original.indices, 'SCALAR', INDEX);
    });
    const source = await read(bytes);
    const reduced = await read(bytes, { maxTriangles: 700 });
    assert.equal(source.report.triangles, 4608);
    assert.deepEqual(reduced.report.bounds, source.report.bounds);
    assert.ok(reduced.report.triangles <= 700);
    assert.ok(reduced.report.bytes < source.report.bytes / 4);
    assert.match(reduced.report.warnings.join(' '), /simplified/);
    const mesh = decodeBufferMesh(apply(reduced).meshes.clock_mesh0);
    assert.equal(new Set(mesh.indices).size, reduced.report.vertices);
    for (let i = 0; i < mesh.positions.length; i += 3) assert.equal(mesh.positions[i + 1], 0);
    await assert.rejects(read(bytes, { maxTriangles: 1 }), /Increase maxTriangles/);
});

test('root filters select a single LOD in authored order and reject missing or nested node IDs', async () => {
    const bytes = example(({ scene }) => {
        scene.nodes = [
            { name: 'high', mesh: 0 },
            { name: 'low', mesh: 0, translation: [10, 0, 0] },
            { name: 'armature', children: [3] },
            { name: 'head' },
        ];
        scene.scenes = [{ nodes: [0, 1, 2] }];
    });
    const r = await read(bytes, { roots: [2, 0] });
    assert.deepEqual(Object.keys(apply(r).models.clock.nodes), [
        'root',
        'high',
        'armature',
        'head',
    ]);
    assert.equal(r.report.bounds.max[0], 1);
    for (const roots of [[], [0, 0], [0, 3], [0, 4], [-1], ['0']])
        await assert.rejects(read(bytes, { roots }), /root/);
});

test('a source over the render slot limit requires explicit simplification', async () => {
    const file = example(({ bin, primitive }) => {
        const n = 257,
            p = [],
            normals = [],
            indices = [];
        for (let i = 0; i < n * n; i++) {
            p.push(i % n, Math.floor(i / n), 0);
            normals.push(0, 0, 1);
            if (i >= n && i % n) indices.push(i - n - 1, i - n, i, i - n - 1, i, i - 1);
        }
        primitive.attributes = {
            POSITION: bin.accessor(p, 'VEC3', VERTEX),
            NORMAL: bin.accessor(normals, 'VEC3', VERTEX),
        };
        primitive.indices = bin.accessor(indices, 'SCALAR', INDEX);
    });
    await assert.rejects(read(file), /vertex limit.*maxTriangles/);
    const reduced = await read(file, { maxTriangles: 6500 });
    assert.ok(reduced.report.triangles <= 6500);
    assert.equal(reduced.report.sourceTriangles, 131072);
    assert.deepEqual(reduced.report.bounds, { min: [0, 0, 0], max: [256, 256, 0] });
});

test('hostile containers, extension requirements and invalid topology are rejected with no partial result', async () => {
    for (const mutation of [
        (bytes) => (bytes[0] = 0),
        (bytes) => (bytes[4] = 1),
        (bytes) => (bytes[8] = 0),
        (bytes) => (bytes[12] = 1),
        (bytes) => (bytes[20] = 255),
    ]) {
        const bytes = example();
        mutation(bytes);
        await assert.rejects(read(bytes));
    }
    const cases = [
        [({ scene }) => (scene.nodes[0].children = [0]), /cycle/],
        [({ scene }) => (scene.nodes[0].scale = [0, 1, 1]), /scale/],
        [
            ({ scene }) =>
                (scene.nodes[0].matrix = [1, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
            /sheared/,
        ],
        [
            ({ scene }) => (scene.extensionsRequired = scene.extensionsUsed = ['GLB_unknown']),
            /required/,
        ],
        [({ primitive }) => (primitive.mode = 1), /mode/],
        [({ primitive }) => (primitive.attributes.POSITION = -1), /accessor/],
        [({ bin }) => (bin.accessors[0].count = 1000001), /geometry budget/],
        [({ bin }) => (bin.accessors[0].byteOffset = 2), /alignment/],
        [({ bin }) => (bin.views[0].byteStride = 8), /stride/],
        [({ bin }) => (bin.views[0].byteLength = 4), /range/],
        [({ bin }) => (bin.views[0].byteOffset = 999999), /offset/],
        [
            ({ bin }) =>
                (bin.accessors[0].sparse = {
                    count: 2,
                    indices: { bufferView: bin.add(Uint8Array.of(0, 0)), componentType: 5121 },
                    values: { bufferView: bin.add(new Uint8Array(24)) },
                }),
            /sparse index/,
        ],
        [
            ({ bin, primitive }) => (primitive.indices = bin.accessor([0, 1, 10], 'SCALAR', INDEX)),
            /index out of range/,
        ],
        [
            ({ bin, primitive }) => (primitive.indices = bin.accessor([0, 1, 1], 'SCALAR', INDEX)),
            /non-degenerate/,
        ],
        [({ bin }) => bin.chunks[0].set([0, 0, 128, 127]), /non-finite/],
    ];
    for (const [mutate, reason] of cases) await assert.rejects(read(example(mutate)), reason);
    for (const bad of [
        { id: '__proto__' },
        { id: 'a'.repeat(53) },
        { scene: 1 },
        { fit: 0 },
        { fit: NaN },
        { origin: 'custom' },
        { maxTriangles: 1.75 },
        { maxError: 0.01 },
        { textures: 'mystery' },
        { credit: '../foo' },
        { someKey: true },
    ]) {
        await assert.rejects(read(example(), bad));
    }
});
