import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject, emptyProject } from '../src/index.ts';
import { capturePose, stillPose } from '../scripts/pose.mjs';
import { staticPose } from '../scripts/staticPose.mjs';

const options = { scene: 'main', time: 4.25, width: 924, height: 701 };
const native = { skip: !process.env.GODOT };

function source() {
    const p = emptyProject();
    p.meshes.cube = { kind: 'box', size: [0.3, 0.7, 0.5] };
    p.scenes.main.nodes = {
        group: { position: [1, 2, 3], rotation: [0, Math.PI / 2, 0], scale: [2, 3, 4] },
        a: { parent: 'group', position: [0.5, 1, 1.5], mesh: 'cube' },
        hidden: { hidden: true, mesh: 'cube' },
        child: { parent: 'hidden', mesh: 'cube' },
        lamp: {
            parent: 'a',
            position: [0, 1, 0],
            light: { color: '#fedcb2', energy: 5, range: 2 },
        },
    };
    return p;
}

test('a static still keeps hierarchy, nonuniform scale, visibility and the camera without a player process', async () => {
    const p = await compileProject(source()),
        before = structuredClone(p);
    const { pose, source: kind } = stillPose(p, options);
    assert.equal(kind, 'static');
    assert.equal(pose.time, options.time);
    assert.equal(pose.scene, options.scene);
    assert.deepEqual(
        pose.nodes.map((n) => n.id),
        ['group', 'a', 'lamp']
    );
    close(pose.nodes[1].matrix.slice(12), [7, 5, 2, 1]);
    close(pose.nodes[2].matrix.slice(12), [7, 8, 2, 1]);
    assert.equal(pose.camera.fov, 55);
    assert.deepEqual(pose.camera.matrix.slice(12), [5, 3, 7, 1]);
    assert.deepEqual(p, before);
});

test('static classification is closed over visible and hidden nodes, camera, stages, takes and future fields', async () => {
    const original = await compileProject(source());
    const skip = (mutate) => {
        const p = structuredClone(original);
        mutate(p.scenes.main, p);
        assert.equal(staticPose(p, options), undefined);
    };
    for (const key of ['motion', 'body', 'morph', 'ik', 'aim', 'joints', 'fabric', 'future'])
        skip((s) => (s.nodes[2][key] = []));
    for (const key of ['follow', 'chase', 'smoothing', 'track'])
        skip((s) => (s.camera[key] = true));
    for (const key of ['cues', 'game', 'future']) skip((s) => (s[key] = {}));
    skip((s) => s.channels.push({}));
    skip((s) => (s.camera.position = [0, 5, 0.05]));
    skip((s) => (s.camera.position = [0, 0.0001, 0.0001]));
    skip((s) => (s.camera = { position: [9000, 0, 0], target: [9000.01, 0, 0] }));
    skip((s, p) => {
        p.materials.pond = { water: {} };
        s.nodes[1].material = 'pond';
    });
    assert.equal(staticPose(original, { take: 'idle', tick: 0 }), undefined);
    for (const bad of [
        { scene: 'missing' },
        { scene: '__proto__' },
        { time: NaN },
        { width: 0 },
        { tick: 2 },
        { take: 'unknown' },
        { wrong: 'option' },
    ])
        assert.throws(() => stillPose(original, bad));
    original.takes = { invalid: { scene: 'missing', sequence: [{ steps: 3 }] } };
    assert.throws(() => stillPose(original, {}), /scene/);
});

function close(a, b) {
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i++) {
        const tolerance = 0.000005 * Math.max(1, Math.abs(b[i]));
        assert.ok(Math.abs(a[i] - b[i]) < tolerance, a[i] + ' vs ' + b[i]);
    }
}

test(
    'compare analytical and player snapshots for repeated YXZ transforms and perspective and orthographic cameras',
    native,
    async () => {
        const s = source();
        for (let i = 0; i < 64; i++) {
            s.scenes.main.nodes['part' + i] = {
                parent: i % 2 ? 'a' : 'group',
                mesh: 'cube',
                rotation: [Math.sin(i) * 2.1, Math.cos(i) * 8.4, i / 17],
                position: [(i % 8) * 0.7, 0.2, Math.floor(i / 8) * 0.7],
                scale: [0.05 + 0.12 * (i % 6), 1, 1.1],
            };
        }
        s.scenes.main.nodes.arc = {
            mesh: 'cube',
            parent: 'group',
            repeat: { kind: 'line', count: 5, step: [1, 0, 0] },
        };
        const p = await compileProject(s);
        for (const camera of [
            { position: [1.1, 10.4, 5.5], target: [0, 0.25, -0.2], fov: 36 },
            { position: [0.5, -2, 1], target: [-0.81, -0.4, -1], orthographic: 3.1 },
            { position: [0, 0, -1], target: [0, 0, 0] },
            { position: [1, 4, 0], target: [0, 0, 0], fov: 49.5 },
            { position: [-0.5, 8, 0], target: [0, 0, 0] },
        ]) {
            p.scenes.main.camera = camera;
            const { pose, source: kind } = stillPose(p, options),
                exact = capturePose(p, options);
            assert.equal(kind, 'static');
            assert.equal(pose.camera.fov, exact.camera.fov);
            assert.equal(pose.camera.size, exact.camera.size);
            close(pose.camera.matrix, exact.camera.matrix);
            assert.deepEqual(
                pose.nodes.map((n) => n.id),
                exact.nodes.map((n) => n.id)
            );
            for (let i = 0; i < pose.nodes.length; i++)
                close(pose.nodes[i].matrix, exact.nodes[i].matrix);
        }
    }
);

test('a moving parent and a replay use the native player', native, async () => {
    const s = source();
    s.scenes.main.nodes.group.motion = [
        { property: 'rotation', wave: 'spin', amount: [0, 1, 0], period: 4 },
    ];
    s.takes = { recording: { scene: 'main', sequence: [{ steps: 12 }] } };
    const p = await compileProject(s);
    const { source: kind, pose } = stillPose(p, options);
    assert.equal(kind, 'godot');
    assert.deepEqual(pose, capturePose(p, options));
    const replay = stillPose(p, { take: 'recording', tick: 10 });
    assert.equal(replay.source, 'godot');
    assert.ok(Math.abs(replay.pose.time - 10 / 60) < 1e-6);
    assert.deepEqual(replay.pose, capturePose(p, { take: 'recording', tick: 10 }));
});
