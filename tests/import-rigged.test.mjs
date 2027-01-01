import assert from 'node:assert/strict';
import test from 'node:test';
import { importGlb } from '../src/import/index.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { compileProject } from '../src/compile.ts';
import { Binary, VERTEX, INDEX } from '../src/gltf/binary.ts';
import { valuesAt } from '../src/gltf/animation.ts';
import { SurfaceIndex } from '../src/geometry/proximity.ts';
import { exportGlb } from '../src/gltf.ts';

function sleeve({ bones = 2, sides = 48, damage } = {}) {
    const bin = new Binary();
    const nodes = [
        { mesh: 0, skin: 0, name: 'sleeve' },
        { name: 'arm', children: [] },
    ];
    for (let i = 1; i < bones; i++) {
        nodes[1].children.push(i + 1);
        nodes.push({ name: 'joint' + i });
    }
    const p = [],
        n = [],
        uv = [],
        indices = [],
        weights = [],
        joints = [];
    const stride = sides + 1;
    for (let row = 0; row <= 128; row++) {
        const y = row / 64 - 1;
        const t = Math.max(0, Math.min(1, 0.5 + y / 0.64)),
            w = t * t * (3 - 2 * t);
        for (let side = 0; side <= sides; side++) {
            const angle = (2 * Math.PI * (side % sides)) / sides;
            const x = Math.cos(angle),
                z = Math.sin(angle);
            p.push(0.21 * x, y, 0.21 * z);
            n.push(x, 0, z);
            uv.push(side / sides, row / 128);
            joints.push(0, bones - 1, 0, 0);
            weights.push(1 - w, w, 0, 0);
            if (side < sides && row < 128) {
                const i = row * stride + side;
                indices.push(i, i + stride, i + 1, i + 1, i + stride, i + stride + 1);
            }
        }
    }
    damage?.({ p, n, joints, weights, stride });
    const attributes = {
        POSITION: bin.accessor(p, 'VEC3', VERTEX),
        NORMAL: bin.accessor(n, 'VEC3', VERTEX),
        TEXCOORD_0: bin.accessor(uv, 'VEC2', VERTEX),
        JOINTS_0: bin.accessor(Uint8Array.from(joints), 'VEC4', VERTEX),
        WEIGHTS_0: bin.accessor(weights, 'VEC4', VERTEX),
    };
    const animation = {
        channels: [{ sampler: 0, target: { node: bones, path: 'rotation' } }],
        samplers: [
            {
                input: bin.accessor([0, 1], 'SCALAR'),
                output: bin.accessor([0, 0, 0, 1, 0, 0, Math.sin(0.55), Math.cos(0.55)], 'VEC4'),
            },
        ],
    };
    const bytes = bin.glb({
        nodes,
        meshes: [{ primitives: [{ attributes, indices: bin.accessor(indices, 'SCALAR', INDEX) }] }],
        skins: [{ joints: Array.from({ length: bones }, (_, i) => i + 1) }],
        animations: [animation],
    });
    return { p: p.map(Math.fround), weights, bytes };
}

function deformed(p, i, angle, w) {
    const x = p[3 * i],
        y = p[3 * i + 1],
        z = p[3 * i + 2];
    const c = Math.cos(angle),
        s = Math.sin(angle);
    return [x + w * (x * c - y * s - x), y + w * (x * s + y * c - y), z];
}

async function compiled(bytes, maxTriangles) {
    const r = await importGlb(bytes, { id: 'pose', maxTriangles });
    const p = editProject(emptyProject(), [
        ...r.edits,
        { op: 'node', scene: 'main', id: 's', value: { model: r.model } },
    ]);
    return { r, q: await compileProject(p) };
}

test('reduced sleeves keep the exact influence IDs and normalized weights through welded UV copies, at rest and in motion', async () => {
    for (const bones of [2, 64]) {
        const source = sleeve({ bones });
        await assert.rejects(compiled(source.bytes), /4096/);
        const { r, q } = await compiled(source.bytes, 1024);
        assert.equal(r.report.sourceTriangles, 12288);
        assert.ok(r.report.triangles <= 1024);
        assert.match(r.report.warnings.join(' '), /influences/);
        const mesh = q.meshes.pose_mesh0;
        const skin = mesh.skin;
        assert.ok(skin.painted < 4096 && skin.painted < mesh.positions.length / 3);
        assert.equal(skin.uncovered, 0);
        const original = new Map();
        for (let i = 0; i < source.p.length; i += 3)
            original.set(source.p.slice(i, i + 3).join(','), i / 3);
        const weights = [];
        for (let i = 0; i < mesh.positions.length; i += 3) {
            const saved = original.get(mesh.positions.slice(i, i + 3).join(','));
            assert.ok(saved !== undefined);
            let weight = 0;
            for (let j = 4 * (i / 3); j < 4 * (i / 3) + 4; j++) {
                if (skin.bones[j] === bones - 1) weight += skin.weights[j];
                else assert.equal(skin.bones[j], 0);
            }
            assert.ok(Math.abs(weight - source.weights[4 * saved + 1]) < 1e-6);
            weights.push(weight);
        }
        const [turn] = q.scenes.main.channels;
        for (const t of [0, 0.5, 1]) {
            const angle = valuesAt(turn, t)[2];
            const positions = weights.flatMap((w, i) => deformed(mesh.positions, i, angle, w));
            const surface = new SurfaceIndex({ ...mesh, positions });
            const errors = [];
            for (let i = 0; i < source.p.length / 3; i++) {
                const exact = deformed(source.p, i, t * 1.1, source.weights[4 * i + 1]);
                errors.push(surface.closest(exact).distance);
            }
            errors.sort((a, b) => a - b);
            assert.ok(errors[Math.floor(0.95 * errors.length)] < 0.006);
            assert.ok(errors.at(-1) < 0.02);
        }
        assert.ok(exportGlb(q).byteLength > 0);
    }
});

test('weight channels are checked before reduction, including collapsed-away vertices', async () => {
    const options = { id: 'sleeve', maxTriangles: 1024 };
    const file = (damage) => sleeve({ damage }).bytes;
    await assert.rejects(
        importGlb(
            file(({ joints }) => (joints[9] = 64)),
            options
        ),
        /joint or weight/
    );
    await assert.rejects(
        importGlb(
            file(({ weights }) => (weights[8] = 0.5)),
            options
        ),
        /sum/
    );
    await assert.rejects(
        importGlb(
            file(({ joints, stride }) => (joints[64 * stride * 4 + 1] = 0)),
            options
        ),
        /repeated joint/
    );
    const drift = file(({ weights, stride }) => {
        weights[4 * stride * 64] = 0.50012;
    });
    const r = await importGlb(drift, options);
    assert.match(r.report.warnings.join(' '), /normalized/);
    const conflict = sleeve({
        sides: 12,
        damage: ({ weights, stride }) => {
            weights[64 * stride * 4] = 0.4;
            weights[64 * stride * 4 + 1] = 0.6;
        },
    });
    await assert.rejects(compiled(conflict.bytes), /conflicting skin weights/);
});

test('skin reduction reserves the entire attribute matrix before calling the simplifier', async () => {
    const bin = new Binary();
    const count = 210000;
    const positions = new Float32Array(count * 3);
    const weights = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
        positions[i * 3] = i % 3 === 1 ? 1 : 0;
        positions[i * 3 + 1] = i % 3 === 2 ? 1 : 0;
        weights[i * 4] = 255;
    }
    const attributes = {
        POSITION: bin.accessor(positions, 'VEC3', VERTEX),
        JOINTS_0: bin.accessor(new Uint8Array(count * 4), 'VEC4', VERTEX),
        WEIGHTS_0: bin.accessor(weights, 'VEC4', VERTEX),
    };
    bin.accessors[attributes.WEIGHTS_0].normalized = true;
    const joints = Array.from({ length: 24 }, (_, i) => i + 1);
    const bytes = bin.glb({
        nodes: [
            { mesh: 0, skin: 0 },
            { children: joints.slice(1) },
            ...joints.slice(1).map(() => ({})),
        ],
        meshes: [{ primitives: [{ attributes }] }],
        skins: [{ joints }],
    });
    await assert.rejects(compiled(bytes, 1024), /reduction work budget/);
});
