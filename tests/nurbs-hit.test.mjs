import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildMesh,
    compileProject,
    editProject,
    emptyProject,
    exportGlb,
    inspectNurbs,
    nurbsAtHit,
    pickMesh,
    surfaceAtHit,
} from '../src/index.ts';

function panel() {
    return {
        kind: 'nurbs',
        columns: 3,
        rows: 3,
        segments: [3, 2],
        positions: [
            0, 0, 0, 1.5, 0, 0, 3, 0, 0, 0, 1, 0, 1.5, 1, 0, 3, 1, 0, 0, 2, 0, 1.5, 2, 0, 3, 2, 0,
        ],
    };
}
function near(a, b, epsilon = 1e-8) {
    assert.equal(a.length, b.length);
    assert.ok(
        a.every((x, i) => Math.abs(x - b[i]) < epsilon),
        JSON.stringify({ a, b })
    );
}

test('reprojected UV seams leave source points and analytic normals attached to both triangles of each cell', () => {
    const src = panel(),
        plain = buildMesh(src);
    const texture = {
        ...src,
        modifiers: [
            {
                kind: 'projectUV',
                projection: 'planar',
                axis: 'z',
                faces: [0, 3, 5, 8, 11],
                offset: [1.2, -2.6],
                scale: [2, 3],
            },
        ],
    };
    const mesh = buildMesh(texture);
    assert.ok(mesh.positions.length > plain.positions.length);
    for (let i = 0; i < mesh.normals.length; i += 3) near(mesh.normals.slice(i, i + 3), [0, 0, 1]);
    for (let j = 0; j < 2; j++)
        for (let i = 0; i < 3; i++)
            for (const [x, y] of [
                [0.27, 0.64],
                [0.83, 0.41],
            ]) {
                const position = [i + x, j + y, 0];
                const hit = pickMesh(mesh, [i + x, j + y, 2], [0, 0, -1]);
                const triangle = (j * 3 + i) * 2 + Number(y > x);
                assert.equal(hit.triangle, triangle);
                const point = nurbsAtHit(texture, hit.triangle, hit.barycentric);
                near(point.uv, [(i + x) / 3, (j + y) / 2]);
                near(point.basePosition, position);
                near(point.baseNormal, [0, 0, 1]);
                assert.equal(point.count, 9);
                const [u, v] = point.uv;
                if (texture.modifiers[0].faces.includes(triangle))
                    near(hit.uv, [2 * u + 0.7, 3 * v - 3.6]);
                else near(hit.uv, point.uv);
            }
});

test('patch controls refer to the base under morph animation and a painted texture', async () => {
    const base = emptyProject();
    base.meshes.panel = { ...panel(), segments: [12, 12] };
    base.textures.paint = { kind: 'clouds', colors: ['#421276', '#d39211'] };
    base.materials.weave = { color: '#ffffff', texture: 'paint', uvScale: 3 };
    base.scenes.main.nodes.cloth = { mesh: 'panel', material: 'weave' };
    const p = editProject(base, [
        { op: 'copyMesh', id: 'billow', from: 'panel' },
        { op: 'insertKnot', id: 'billow', axis: 'v', parameter: 0.53 },
        { op: 'pullSurface', id: 'billow', uv: [0.5, 0.5], move: [0, 0, 0.4], pinBoundary: true },
        {
            op: 'morph',
            id: 'cloth',
            scene: 'main',
            value: { targets: ['billow'], weights: [0.35] },
        },
    ]);
    const result = await compileProject(JSON.parse(JSON.stringify(p)));
    const ray = pickMesh(result.meshes.panel, [1.5, 1, 1], [0, 0, -1]);
    const paint = surfaceAtHit(result, {
        mesh: 'panel',
        triangle: ray.triangle,
        material: 'weave',
        localPoint: ray.point,
    });
    const hit = nurbsAtHit(base.meshes.panel, ray.triangle, paint.barycentric);
    near(hit.uv, [0.5, 0.5]);
    near(hit.basePosition, [1.5, 1, 0]);
    const lifted = inspectNurbs(p.meshes.billow, { uv: hit.uv });
    near(lifted.sample.position, [1.5, 1, 0.4]);
    assert.deepEqual(result.meshes.panel.indices, result.meshes.billow.indices);
    assert.deepEqual(result.meshes.panel.uvs, result.meshes.billow.uvs);
    assert.equal(Buffer.from(exportGlb(result)).toString('ascii', 0, 4), 'glTF');
    assert.equal(base.meshes.billow, undefined);
});

test('a surface pick stays bounded and does not invent a correspondence after topology changes', () => {
    const recipe = panel();
    near(nurbsAtHit(recipe, 0, [1.0001, 0, -0.0001]).uv, [0, 0]);
    near(nurbsAtHit(recipe, 11, [0, 1, 0]).uv, [1, 1]);
    assert.equal(
        nurbsAtHit({ ...recipe, modifiers: [{ kind: 'loop', levels: 1 }] }, 1, [1, 0, 0]),
        undefined
    );
    assert.equal(nurbsAtHit({ kind: 'box', size: [1, 1, 1] }, 1, [1, 0, 0]), undefined);
    for (const i of [12, 1.5, -1, Number.NaN])
        assert.throws(() => nurbsAtHit(recipe, i, [1, 0, 0]));
    for (const b of [
        [0, 0, 0],
        [1, 1, -1],
        [Infinity, 0, 0],
    ])
        assert.throws(() => nurbsAtHit(recipe, 0, b));
});
