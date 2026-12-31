import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import {
    ProjectCompiler,
    compileProject,
    emptyProject,
    editProject,
    exportGlb,
    pickMesh,
    surfaceAtHit,
    packProject,
    readProject,
} from '../src/index.ts';

function paintedPanel() {
    const doc = emptyProject();
    doc.textures.cloth = { kind: 'grain', colors: ['#113355', '#113355'], size: 64 };
    doc.materials.ink = { color: '#ffffff', texture: 'cloth' };
    doc.meshes.flag = {
        kind: 'cage',
        levels: 0,
        positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
        quads: [0, 1, 2, 3],
        cornerUVs: [0, 1, 1, 1, 1, 0, 0, 0],
    };
    doc.scenes.main.nodes.panel = { mesh: 'flag', material: 'ink' };
    return doc;
}

function mapHit(p, x = 0.3125, y = 0.4375) {
    const hit = pickMesh(p.meshes.flag, [x, y, 1], [0, 0, -1]);
    return { ...hit, mesh: 'flag', material: 'ink', localPoint: hit.point };
}

function pixelsOfGlb(project) {
    const glb = Buffer.from(exportGlb(project));
    const end = 20 + glb.readUInt32LE(12);
    const json = JSON.parse(glb.toString('utf8', 20, end));
    const view = json.bufferViews[json.images[0].bufferView];
    const png = glb.subarray(
        end + 8 + (view.byteOffset ?? 0),
        end + 8 + (view.byteOffset ?? 0) + view.byteLength
    );
    assert.equal(png.toString('ascii', 12, 16), 'IHDR');
    const size = png.readUInt32BE(16);
    const compressed = [];
    for (let i = 8; i < png.length; ) {
        const len = png.readUInt32BE(i);
        if (png.toString('ascii', i + 4, i + 8) === 'IDAT')
            compressed.push(png.subarray(i + 8, i + 8 + len));
        i += len + 12;
    }
    const raw = inflateSync(Buffer.concat(compressed)),
        stride = 1 + 3 * size;
    return Buffer.concat(
        Array.from({ length: size }, (_, i) => {
            assert.equal(raw[i * stride], 0);
            return raw.subarray(i * stride + 1, (i + 1) * stride);
        })
    );
}

test('paint an exact hit, serialize, update only the texture, compare standalone GLB bytes, and undo', async () => {
    const source = paintedPanel();
    const compiler = new ProjectCompiler();
    const first = await compiler.compile(source);
    const hit = mapHit(first);
    const at = surfaceAtHit(first, { ...hit, barycentric: undefined });
    assert.deepEqual(at.uv, hit.uv);
    assert.deepEqual(at.barycentric, hit.barycentric);
    assert.deepEqual(at.texel, { x: 42, y: 18, size: 64, color: '#113355' });
    const stroke = {
        op: 'stroke',
        id: 'cloth',
        value: { radius: 0.06, points: [at.textureUV], color: '#dbc004' },
    };
    const edited = editProject(source, [stroke]);
    const second = await compiler.compile(JSON.stringify(edited));
    assert.equal(surfaceAtHit(second, hit).texel.color, '#dbc004');
    assert.equal(surfaceAtHit(first, hit).texel.color, '#113355');
    const delta = packProject(second, first);
    assert.equal(delta.meshes.flag, null);
    assert.ok(delta.textures.cloth.data);
    assert.deepEqual(Buffer.from(delta.textures.cloth.data, 'base64'), pixelsOfGlb(second));
    const replaced = editProject(edited, [
        { ...stroke, index: 0, value: { ...stroke.value, color: '#20cdee' } },
    ]);
    assert.equal(surfaceAtHit(await compiler.compile(replaced), hit).texel.color, '#20cdee');
    assert.deepEqual(
        editProject(replaced, [{ op: 'removeStroke', id: 'cloth', index: 0 }]),
        source
    );
});

test('pick uses the live triangle and chart even on a seam, and scales and wraps the sampled UV', async () => {
    const src = paintedPanel();
    src.meshes.flag = {
        kind: 'mesh',
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0],
        indices: [0, 1, 2, 3, 4, 5],
        uvs: [0, 0, 0.5, 0, 0, 0.5, 1.5, -0.5, 1.25, 0, 1.5, 0],
    };
    src.materials.ink.uvScale = 2;
    const project = await compileProject(src);
    const hit = { mesh: 'flag', material: 'ink', triangle: 0, localPoint: [0.5, 0.5, 0] };
    assert.deepEqual(surfaceAtHit(project, hit).textureUV, [0.5, 0.5]);
    const other = surfaceAtHit(project, { ...hit, triangle: 1 });
    assert.deepEqual(other.uv, [1.375, -0.25]);
    assert.deepEqual(other.textureUV, [0.75, 0.5]);
    const animated = surfaceAtHit(project, { ...hit, barycentric: [0, 0, 1] });
    assert.deepEqual(animated.uv, [0, 0.5]);
    assert.deepEqual(animated.textureUV, [0, 0]);
    assert.equal(surfaceAtHit(project, { ...hit, material: undefined }).texel, undefined);
    for (const bad of [
        { mesh: 'gone' },
        { triangle: -1 },
        { triangle: 0.5 },
        { triangle: 10 },
        { localPoint: [2, 2, 0] },
        { barycentric: [0, 0, 0] },
        { barycentric: [1, NaN, 0] },
    ])
        assert.throws(() => surfaceAtHit(project, { ...hit, ...bad }));
});

test('validate strokes and their combined raster cost before producing any bytes', () => {
    const doc = paintedPanel(),
        before = structuredClone(doc);
    const value = { points: [[0.5, 0.5]], color: '#112233', radius: 0.5 };
    const stroke = { op: 'stroke', id: 'cloth', value };
    for (const bad of [
        { ...stroke, index: 0 },
        { ...stroke, unknown: 1 },
        { ...stroke, id: 'other' },
        { ...stroke, value: { ...value, radius: 1 } },
        { op: 'removeStroke', id: 'cloth' },
        { op: 'removeStroke', id: 'cloth', index: -1 },
    ]) {
        assert.throws(() => editProject(doc, [bad]));
        assert.deepEqual(doc, before);
    }
    for (let i = 0; i < 5; i++)
        doc.textures['c' + i] = {
            ...doc.textures.cloth,
            size: 512,
            strokes: [value, value, value],
        };
    assert.throws(() => readProject(JSON.stringify(doc)), /stroke budget/);
});

test('shape by distance in an edit batch and attach ink without changing the UV chart', async () => {
    const src = paintedPanel();
    const next = editProject(src, [
        {
            op: 'shapeCage',
            id: 'flag',
            points: [0],
            move: [0, 0, 0.5],
            radius: 3,
            falloff: 'linear',
        },
        {
            op: 'stroke',
            id: 'cloth',
            value: {
                radius: 0.04,
                points: [
                    [0.2, 0.2],
                    [0.8, 0.8],
                ],
                color: '#f59d66',
            },
        },
    ]);
    const p = next.meshes.flag.positions;
    assert.equal(p[2], 0.5);
    assert.ok(Math.abs(p[5] - 1 / 6) < 1e-8);
    assert.equal(p[8], 0);
    assert.deepEqual(next.meshes.flag.cornerUVs, src.meshes.flag.cornerUVs);
    const compiled = await compileProject(next);
    const hit = mapHit(compiled, 0.1, -0.1);
    assert.equal(surfaceAtHit(compiled, hit).texel.color, '#f59d66');
    assert.equal(src.meshes.flag.positions[2], 0);
});
