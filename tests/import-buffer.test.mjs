import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeBufferMesh, decodeBufferMesh, validateBufferMesh } from '../src/buffer.ts';
import { buildMesh, estimateMesh } from '../src/geometry/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { encodeChunks } from '../src/pbr/raster/chunks.ts';

function triangle() {
    return {
        positions: [0, 0, 0, 1.25, 0, 0, 0, 1, 0],
        normals: [0, 0.8, 0.6, 0, 0, 1, 0, 0, 1],
        uvs: [0, 0, 1, 0, 0, 1],
        indices: [0, 1, 2],
    };
}

test('float32 buffer is canonical, little-endian, detached and preserves custom shading', () => {
    const input = triangle();
    const recipe = encodeBufferMesh(input);
    validateBufferMesh(recipe);
    const bytes = Buffer.from(recipe.data.join(''), 'base64url');
    assert.equal(bytes.length, 3 * 32 + 3 * 2);
    assert.equal(bytes.readFloatLE(16), Math.fround(0.8));
    assert.equal(bytes.readFloatLE(32), 1.25);
    assert.equal(bytes.readFloatLE(32 + 24), 1);
    assert.equal(bytes.readUInt16LE(100), 2);
    assert.deepEqual(estimateMesh(recipe), { vertices: 3, triangles: 1, bytes: 108 });
    const mesh = decodeBufferMesh(JSON.parse(JSON.stringify(recipe)));
    assert.deepEqual(mesh, { ...input, normals: input.normals.map(Math.fround) });
    assert.deepEqual(encodeBufferMesh(mesh), recipe);
    mesh.positions[0] = 42;
    input.normals[1] = 0;
    assert.equal(buildMesh(recipe).positions[0], 0);
    assert.ok(Math.abs(buildMesh(recipe).normals[1] - 0.8) < 1e-6);
});

test('geometry edits recompute normals while UV cuts preserve source normal copies', () => {
    const base = buildMesh({ kind: 'plane', size: [2, 2], segments: 2, rings: 2 });
    for (let i = 0; i < base.normals.length; i += 3) base.normals.splice(i, 3, 0.6, 0.8, 0);
    const recipe = encodeBufferMesh(base);
    const cut = { kind: 'projectUV', projection: 'planar', axis: 'y', faces: [0], offset: [1, 0] };
    const uv = buildMesh({ ...recipe, modifiers: [cut] });
    assert.ok(uv.positions.length > base.positions.length);
    for (let i = 0; i < uv.normals.length; i += 3) assert.ok(Math.abs(uv.normals[i] - 0.6) < 1e-6);
    const move = {
        kind: 'transformSelection',
        selection: { kind: 'vertex', ids: [4] },
        translation: [0, 1, 0],
    };
    const out = buildMesh({ ...recipe, modifiers: [cut, move] });
    assert.ok(out.normals.some((x, i) => i % 3 === 0 && x < -0.001));
    assert.equal(Math.max(...out.positions.filter((_, i) => i % 3 === 1)), 1);
    assert.deepEqual(
        decodeBufferMesh({ ...recipe, modifiers: [cut, move] }),
        decodeBufferMesh(recipe)
    );
});

test('malformed binary channels and dimensions are refused by validation, estimation and build', () => {
    const valid = encodeBufferMesh(triangle());
    const broken = [
        { vertices: 4 },
        { vertices: 65537 },
        { triangles: 131073 },
        { vertices: '3' },
        { data: ['*'] },
        { modifiers: null },
        { modifiers: [{ kind: 'unknown' }] },
        { uri: 'file' },
    ];
    for (const mutate of [
        (b) => b.writeFloatLE(NaN, 0),
        (b) => b.writeFloatLE(100001, 0),
        (b) => b.writeFloatLE(0, 20),
        (b) => b.writeFloatLE(Infinity, 24),
        (b) => b.writeUInt16LE(3, 100),
        (b) => b.writeFloatLE(0, 68),
    ]) {
        const bytes = Buffer.from(valid.data.join(''), 'base64url');
        mutate(bytes);
        broken.push({ data: encodeChunks(bytes) });
    }
    for (const changes of broken) {
        const bad = { ...valid, ...changes };
        for (const fn of [estimateMesh, buildMesh, decodeBufferMesh, validateBufferMesh])
            assert.throws(() => fn(bad));
    }
    assert.throws(() => encodeBufferMesh({ ...triangle(), indices: [0, 1, 65536] }));
    assert.throws(
        () => encodeBufferMesh({ ...triangle(), positions: [0, 0, 0, 1, 0, 0, 0, 1e-60, 0] }),
        /Degenerate/
    );
    const extra = triangle();
    extra.positions.push(0, 0, 1);
    extra.normals.push(0, 0, 1);
    extra.uvs.push(0, 0);
    assert.throws(() => encodeBufferMesh(extra), /Unused/);
});

test('the 65536th vertex survives uint32 storage within the project structure budget', () => {
    const count = 65536,
        positions = [],
        normals = [],
        uvs = [],
        indices = [];
    for (let i = 0; i < count; i++) {
        positions.push(i % 256, Math.floor(i / 256), 0);
        normals.push(0, 0, 1);
        uvs.push(0, 0);
        if (i % 256 && i >= 256) indices.push(i - 257, i - 256, i, i - 257, i, i - 1);
    }
    const recipe = encodeBufferMesh({ positions, normals, uvs, indices });
    assert.equal(recipe.vertices, 65536);
    assert.ok(recipe.data.every((chunk) => chunk.length <= 1024));
    assert.equal(
        Buffer.from(recipe.data.join(''), 'base64url').length,
        32 * count + 4 * indices.length
    );
    const p = editProject(emptyProject(), [
        { op: 'put', collection: 'meshes', id: 'dense', value: recipe },
    ]);
    const mesh = decodeBufferMesh(p.meshes.dense);
    assert.equal(mesh.indices.at(-2), 65535);
    assert.deepEqual(mesh.positions.slice(-3), [255, 255, 0]);
});
