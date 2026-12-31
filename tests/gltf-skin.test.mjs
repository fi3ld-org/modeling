import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject } from '../src/compile.ts';
import { emptyProject } from '../src/project.ts';
import { exportGlb } from '../src/gltf.ts';

function flock() {
    const p = emptyProject();
    p.meshes.wing = { kind: 'plane', size: [2, 1], segments: 8, rings: 2 };
    p.skins = {
        wing: {
            bones: [
                { start: [-0.25, 0, 0], radius: 1 },
                { start: [0.25, 0, 0], radius: 0.8 },
            ],
            paint: [
                {
                    vertices: [0],
                    weights: [
                        [1, 3],
                        [0, 1],
                    ],
                },
            ],
        },
    };
    p.clips.flap = {
        duration: 1,
        tracks: [
            {
                node: 'tip',
                property: 'rotation',
                keys: [
                    [0, 0, 0, Math.PI / 2],
                    [1, 0, 0, -Math.PI / 2],
                ],
            },
        ],
    };
    p.models.bird = {
        nodes: {
            body: {
                mesh: 'wing',
                joints: ['root', 'tip'],
                position: [0.4, 0.8, -0.25],
                scale: [0.5, 0.5, 0.5],
                rotation: [0.3, 0.4, -0.2],
            },
            root: { parent: 'body', position: [0.25, 0, 0] },
            bridge: { parent: 'root', position: [0.25, 0, 0] },
            tip: { parent: 'bridge', position: [0.25, 0, 0] },
        },
        clips: ['flap'],
    };
    p.scenes.main.nodes = {
        group: { position: [-100, 200, 45], rotation: [0.3, -1.2, 0.7], scale: [1.5, 1.5, 1.5] },
        flock: {
            parent: 'group',
            model: 'bird',
            repeat: { kind: 'line', count: 2, step: [4, 2, -1], rotation: [0.1, 0.2, -0.25] },
        },
        hidden: { hidden: true, model: 'bird' },
        still: { mesh: 'wing' },
    };
    return p;
}

function decode(bytes) {
    const file = Buffer.from(bytes);
    const end = 20 + file.readUInt32LE(12);
    const doc = JSON.parse(file.subarray(20, end).toString());
    const bin = file.subarray(end + 8);
    const parents = new Map();
    doc.nodes.forEach(({ children }, i) => children?.forEach((child) => parents.set(child, i)));
    function get(i) {
        const { componentType, bufferView, type, count } = doc.accessors[i];
        const { byteOffset, byteLength } = doc.bufferViews[bufferView];
        assert.equal(byteOffset % 4, 0);
        const size = { VEC3: 3, VEC4: 4, MAT4: 16 }[type] * count;
        if (componentType === 5121) {
            assert.equal(byteLength, size);
            return [...bin.subarray(byteOffset, byteOffset + size)];
        }
        assert.equal(componentType, 5126);
        assert.equal(byteLength, size * 4);
        return Array.from({ length: size }, (_, k) => bin.readFloatLE(byteOffset + 4 * k));
    }

    // Independent reader: apply each node's TRS by rotating points directly.
    function world(id, point, pose = new Map()) {
        const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
        while (id !== undefined) {
            const node = doc.nodes[id];
            const q = pose.get(id) ?? node.rotation ?? [0, 0, 0, 1];
            const v = point.map((n, k) => n * (node.scale?.[k] ?? 1));
            const r = cross(q, v),
                s = cross(q, r);
            point = v.map((n, k) => n + 2 * (q[3] * r[k] + s[k]) + (node.translation?.[k] ?? 0));
            id = parents.get(id);
        }
        return point;
    }
    return { doc, get, world };
}

function near(actual, expected) {
    for (let i = 0; i < 3; i++)
        assert.ok(Math.abs(actual[i] - expected[i]) < 1e-5, actual + ' differs from ' + expected);
}

function transform(matrix, point) {
    return [0, 1, 2].map(
        (k) =>
            matrix[k] * point[0] +
            matrix[k + 4] * point[1] +
            matrix[k + 8] * point[2] +
            matrix[k + 12]
    );
}

test('two animated copies keep distinct joints, share buffers and bind before the first key', async () => {
    const compiled = await compileProject(flock());
    const original = structuredClone(compiled);
    const bytes = exportGlb(compiled);
    assert.deepEqual(compiled, original);
    assert.deepEqual(exportGlb(compiled), bytes);
    const { doc, get, world } = decode(bytes);
    assert.equal(doc.skins.length, 2);
    assert.equal(doc.meshes.length, 2);
    assert.ok(doc.nodes.every((n) => !n.name.includes('hidden')));
    const rigid = doc.meshes[doc.nodes.find((n) => n.name === 'still').mesh].primitives[0];
    assert.equal(rigid.attributes.JOINTS_0, undefined);
    assert.equal(rigid.attributes.WEIGHTS_0, undefined);
    const draws = doc.nodes.filter((n) => n.skin !== undefined);
    assert.equal(draws.length, 2);
    assert.equal(draws[0].mesh, draws[1].mesh);
    assert.equal(doc.skins[0].inverseBindMatrices, doc.skins[1].inverseBindMatrices);
    const { attributes, indices } = doc.meshes[draws[0].mesh].primitives[0];
    const { JOINTS_0, WEIGHTS_0, ...geometry } = attributes;
    assert.deepEqual(geometry, rigid.attributes);
    assert.equal(indices, rigid.indices);
    for (const attr of [JOINTS_0, WEIGHTS_0]) {
        const a = doc.accessors[attr];
        assert.equal(a.type, 'VEC4');
        assert.equal(a.count, doc.accessors[geometry.POSITION].count);
        assert.equal(doc.bufferViews[a.bufferView].target, 34962);
    }
    assert.equal(doc.accessors[JOINTS_0].componentType, 5121);
    assert.deepEqual(get(JOINTS_0), [...compiled.meshes.wing.skin.bones]);
    assert.deepEqual(get(WEIGHTS_0), [...compiled.meshes.wing.skin.weights]);
    const point = get(geometry.POSITION).slice(0, 3);
    const bones = get(JOINTS_0).slice(0, 4);
    const weights = get(WEIGHTS_0).slice(0, 4);
    assert.deepEqual(weights, [0.75, 0.25, 0, 0]);
    const [{ channels, samplers }] = doc.animations;
    assert.equal(samplers.length, 1);
    assert.equal(channels.length, 2);
    const first = get(samplers[0].output).slice(0, 4);
    for (const [i, draw] of draws.entries()) {
        const prefix = 'flock@' + i + '/';
        const pivot = doc.nodes.findIndex((n) => n.name === prefix + 'body');
        assert.equal(doc.nodes[pivot].mesh, undefined);
        assert.ok(doc.scenes[0].nodes.includes(doc.nodes.indexOf(draw)));
        assert.ok(!draw.rotation && !draw.scale && !draw.translation && !draw.matrix);
        const { joints, skeleton, inverseBindMatrices } = doc.skins[draw.skin];
        assert.equal(skeleton, joints[0]);
        assert.deepEqual(
            joints.map((id) => doc.nodes[id].name),
            [prefix + 'root', prefix + 'tip']
        );
        const accessor = doc.accessors[inverseBindMatrices];
        assert.equal(accessor.type, 'MAT4');
        assert.equal(accessor.count, joints.length);
        assert.equal(doc.bufferViews[accessor.bufferView].target, undefined);
        const matrices = get(inverseBindMatrices);
        assert.deepEqual(channels[i].target, { node: joints[1], path: 'rotation' });
        const pose = new Map([[joints[1], first]]);
        const actual = [0, 0, 0];
        for (let slot = 0; slot < 4; slot++) {
            const bone = bones[slot];
            const local = transform(matrices.slice(bone * 16), point);
            near(world(joints[bone], local), world(pivot, point));
            const current = world(joints[bone], local, pose);
            for (let k = 0; k < 3; k++) actual[k] += weights[slot] * current[k];
        }
        // The first key rotates the tip 90° around Z at x=.75.
        const [x, y, z] = point;
        near(actual, world(pivot, [0.25 * x + 0.75 * (0.75 - y), 0.25 * y + 0.75 * (x - 0.75), z]));
    }
});

test('sibling meshes with different bind offsets and materials share only matching data', async () => {
    const p = flock();
    p.materials.other = { color: '#88ddff' };
    const nodes = p.models.bird.nodes;
    nodes.root = { position: [0.8, -1, 2], rotation: [0.3, -0.25, 0.25], scale: [2, 2, 2] };
    nodes.bridge.rotation = [-0.6, 0.3, 0.85];
    nodes.bridge.scale = [0.75, 0.75, 0.75];
    nodes.tip.rotation = [0.6, -0.2, 1.3];
    nodes.extra = { ...nodes.body, position: [0, 1.8, -0.4], material: 'other' };
    const { doc, get, world } = decode(exportGlb(await compileProject(p)));
    const draws = doc.nodes.filter((n) => n.skin !== undefined);
    assert.equal(draws.length, 4);
    assert.equal(new Set(doc.skins.map((s) => s.inverseBindMatrices)).size, 2);
    const primitives = draws.map((draw) => doc.meshes[draw.mesh].primitives[0]);
    assert.equal(new Set(primitives.map((m) => m.material)).size, 2);
    for (const [i, draw] of draws.entries()) {
        assert.deepEqual(primitives[i].attributes, primitives[0].attributes);
        const pivot = doc.nodes.findIndex((n) => n.name + '#skin' === draw.name);
        const { joints, inverseBindMatrices } = doc.skins[draw.skin];
        const matrices = get(inverseBindMatrices);
        for (const [j, id] of joints.entries()) {
            const m = matrices.slice(16 * j, 16 * (j + 1));
            assert.deepEqual([m[3], m[7], m[11], m[15]], [0, 0, 0, 1]);
            // Prove the entire affine map, including the off-axis scaled basis.
            for (const v of [
                [0, 0, 0],
                [1, 0, 0],
                [0, 1, 0],
                [0, 0, 1],
            ])
                near(world(id, transform(m, v)), world(pivot, v));
        }
    }
});

test('a rigid-only scene emits no skin data, even with a hidden rig and bound geometry', async () => {
    const p = flock();
    delete p.scenes.main.nodes.flock;
    const { doc } = decode(exportGlb(await compileProject(p)));
    assert.equal(doc.skins, undefined);
    assert.equal(doc.animations, undefined);
    assert.equal(doc.accessors.length, 4);
    assert.ok(doc.nodes.every((n) => n.skin === undefined));
});

test('four painted influences address the full local palette regardless of scene node IDs', async () => {
    const p = flock();
    const names = Array.from({ length: 64 }, (_, i) => 'joint' + i);
    p.skins.wing = {
        bones: names.map(() => ({ start: [0, 0, 0], radius: 1 })),
        paint: [
            {
                vertices: [0],
                weights: [
                    [63, 4],
                    [32, 3],
                    [5, 2],
                    [0, 1],
                ],
            },
        ],
    };
    const nodes = { body: { mesh: 'wing', joints: names } };
    for (const id of names) nodes[id] = { parent: id === names[0] ? 'body' : names[0] };
    p.models.bird = { nodes };
    p.scenes.main.nodes.flock.repeat.count = 5;
    const { doc, get } = decode(exportGlb(await compileProject(p)));
    const last = doc.skins.at(-1);
    assert.equal(last.joints.length, 64);
    assert.ok(last.joints[63] > 255);
    const { attributes } = doc.meshes.find((m) => m.primitives[0].attributes.JOINTS_0 !== undefined)
        .primitives[0];
    assert.deepEqual(get(attributes.JOINTS_0).slice(0, 4), [63, 32, 5, 0]);
    assert.deepEqual(get(attributes.WEIGHTS_0).slice(0, 4), [0.4, 0.3, 0.2, 0.1].map(Math.fround));
});

test('invalid compiled skin data fails instead of truncating IDs or losing a joint', async () => {
    const compiled = await compileProject(flock());
    for (const damage of [
        ({ bones }) => {
            bones[0] = 256;
        },
        ({ bones }) => {
            bones[0] = bones[1];
        },
        ({ weights }) => {
            weights[0] = NaN;
        },
        ({ weights }) => {
            weights[0] = -0.5;
        },
        ({ weights }) => {
            weights[0] = 0;
        },
        (skin) => {
            skin.bones = skin.bones.slice(4);
        },
    ]) {
        const broken = structuredClone(compiled);
        damage(broken.meshes.wing.skin);
        assert.throws(() => exportGlb(broken), /glTF skin/);
    }
    const short = structuredClone(compiled);
    short.scenes.main.nodes.find((n) => n.id === 'flock@1/body').joints.pop();
    assert.throws(() => exportGlb(short), /glTF skin influence/);
    compiled.scenes.main.nodes.find((n) => n.id === 'flock@0/tip').hidden = true;
    assert.throws(() => exportGlb(compiled), /missing glTF joint/);
});
