import test from 'node:test';
import assert from 'node:assert/strict';
import { importGlb } from '../src/import/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { compileProject } from '../src/compile.ts';
import { buildMesh } from '../src/geometry/index.ts';
import { decodeBufferMesh } from '../src/buffer.ts';
import { Binary, INDEX, VERTEX } from '../src/gltf/binary.ts';
import { scheduledGeometry } from '../src/import/rebalance.ts';

function leaves(count) {
    const positions = [],
        indices = [],
        normals = [],
        uvs = [];
    for (let i = 0; i < count; i++) {
        const x = i % 16,
            z = Math.floor(i / 16);
        positions.push(x, 1, z, x, 1, z + 0.8, x + 0.8, 1, z);
        indices.push(i * 3, i * 3 + 1, i * 3 + 2);
        normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        uvs.push(0, 0, 0, 1, 1, 0);
    }
    return { positions, indices, normals, uvs };
}

function plant(order) {
    const bin = new Binary();
    const meshes = {
        leaves: leaves(160),
        soil: buildMesh({ kind: 'plane', size: [6, 6], segments: 24, rings: 24 }),
        pot: buildMesh({ kind: 'plane', size: [3, 3], segments: 12, rings: 12 }),
        shape: buildMesh({ kind: 'plane', size: [4, 4], segments: 10, rings: 10 }),
    };
    const primitives = order.map((key, i) => {
        const mesh = meshes[key];
        const primitive = {
            material: i,
            indices: bin.accessor(mesh.indices, 'SCALAR', INDEX),
            attributes: {
                POSITION: bin.accessor(mesh.positions, 'VEC3', VERTEX),
                NORMAL: bin.accessor(mesh.normals, 'VEC3', VERTEX),
                TEXCOORD_0: bin.accessor(mesh.uvs, 'VEC2', VERTEX),
            },
        };
        if (key === 'shape')
            primitive.targets = [
                {
                    POSITION: bin.accessor(
                        mesh.positions.map((_, j) => (j % 3 === 1 ? 0.5 : 0)),
                        'VEC3',
                        VERTEX
                    ),
                },
            ];
        return primitive;
    });
    return bin.glb({
        materials: order.map(() => ({})),
        nodes: primitives.map((_, mesh) => ({ name: order[mesh], mesh })),
        meshes: primitives.map((p) => ({ primitives: [p] })),
    });
}

async function ingest(file, maxTriangles) {
    const result = await importGlb(file, {
        id: 'ivy',
        ...(maxTriangles && { maxTriangles, maxError: 0.042 }),
    });
    const p = editProject(emptyProject(), [
        ...result.edits,
        { op: 'node', id: 'shelf', scene: 'main', value: { model: result.model } },
    ]);
    await compileProject(p);
    const get = (name) => decodeBufferMesh(p.meshes[p.models.ivy.nodes[name].mesh]);
    return { ...result, p, get };
}

test('reassign excess in either source order, preserving the locked leaves and soil border', async () => {
    for (const order of [
        ['soil', 'leaves'],
        ['leaves', 'soil'],
        ['soil', 'pot', 'leaves'],
    ]) {
        const src = plant(order);
        const limit = order.length === 2 ? 400 : 520;
        const full = await ingest(src);
        const reduced = await ingest(src, limit);
        assert.deepEqual(reduced.report.bounds, full.report.bounds);
        assert.deepEqual(reduced.get('leaves'), full.get('leaves'));
        assert.ok(reduced.report.triangles <= limit && reduced.report.triangles > limit - 12);
        assert.match(reduced.report.warnings.join(' '), /redistributed/);
        for (const [i, name] of order.entries()) {
            const node = reduced.p.models.ivy.nodes[name];
            assert.equal(node.mesh, 'ivy_mesh' + i);
            assert.equal(node.material, 'ivy_mat' + i);
        }
        const boundary = (mesh) => {
            const set = new Set();
            for (let i = 0; i < mesh.positions.length; i += 3) {
                const x = mesh.positions[i],
                    z = mesh.positions[i + 2];
                if (Math.abs(x) === 3 || Math.abs(z) === 3) set.add(x + ',' + z);
            }
            return set;
        };
        assert.deepEqual(boundary(reduced.get('soil')), boundary(full.get('soil')));
        assert.deepEqual(reduced.edits, (await ingest(src, limit)).edits);
    }
});

test('a morph reserves its entire fixed topology and can coexist with reductions elsewhere', async () => {
    const src = plant(['shape', 'soil']);
    const full = await ingest(src);
    const reduced = await ingest(src, 500);
    assert.deepEqual(reduced.get('shape'), full.get('shape'));
    assert.equal(reduced.p.models.ivy.nodes.shape.morph.targets.length, 1);
    assert.ok(reduced.report.triangles <= 500);
    assert.equal(reduced.get('shape').indices.length, 600);
    await assert.rejects(ingest(src, 150), /morphing primitives/);
});

test('reject impossible budgets rather than relaxing the error limit or collapsing protected leaves', async () => {
    const src = plant(['leaves', 'soil']);
    await assert.rejects(
        ingest(src, 220),
        /GLB simplification retained \d+ triangles.*Increase maxTriangles/
    );
    const easy = await ingest(plant(['soil', 'pot']), 1050);
    assert.ok(!easy.report.warnings.some((w) => w.includes('redistributed')));
});

test('a repeated endpoint in a morph strip only consumes the nondegenerate face budget', async () => {
    const bin = new Binary();
    const p = bin.accessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', VERTEX);
    const source = bin.glb({
        nodes: [{ name: 'shape', mesh: 0 }],
        meshes: [
            {
                primitives: [
                    {
                        mode: 5,
                        indices: bin.accessor([0, 1, 2, 2], 'SCALAR', INDEX),
                        attributes: { POSITION: p },
                        targets: [{ POSITION: p }],
                    },
                ],
            },
        ],
    });
    const imported = await ingest(source, 1);
    assert.equal(imported.report.triangles, 1);
    assert.equal(imported.report.sourceTriangles, 2);
});

test('large multi-mesh jobs stream one primitive at a time without retaining a retry batch', async () => {
    const tasks = [0, 1].map((id) => ({
        id,
        vertices: 180000,
        faces: 300000,
        quota: 4000,
        targets: [],
        draws: [{ visit: { source: {} } }],
    }));
    const events = [];
    const prepare = async (task) => {
        events.push('prepare' + task.id);
        return {
            task,
            reduction: {
                indices: new Uint32Array(15000),
                retry: () => assert.fail('retry over budget'),
            },
        };
    };
    for await (const p of scheduledGeometry(tasks, 8000, prepare, () =>
        assert.fail('unexpected retry')
    )) {
        events.push('commit' + p.task.id);
    }
    assert.deepEqual(events, ['prepare0', 'commit0', 'prepare1', 'commit1']);
});
