import test from 'node:test';
import assert from 'node:assert/strict';
import { example, labs } from '../examples/index.ts';
import { compileProject, editProject, exportGlb, inspectMesh, readProject } from '../src/index.ts';

test('lab names resolve to independent editable project data', () => {
    assert.deepEqual(labs, [
        'modeling',
        'materials',
        'optics',
        'animation',
        'physics',
        'rendering',
        'game',
        'simulation',
    ]);
    assert.throws(() => example('constructor'));
    for (const lab of labs) {
        const a = example(lab),
            b = example(lab);
        assert.deepEqual(a, b);
        assert.notEqual(a.meshes, b.meshes);
        assert.notEqual(a.scenes.main.nodes, b.scenes.main.nodes);
        assert.deepEqual(readProject(JSON.stringify(a)), a);
        JSON.stringify(a, (_key, value) => {
            if (typeof value === 'number') assert.equal(value, Math.round(value * 1e9) / 1e9);
            return value;
        });
    }
});

for (const lab of labs) {
    test(
        lab + ' compiles every scene through the public compiler and exports a standalone GLB',
        async () => {
            const project = await compileProject(example(lab));
            assert.equal(project.entry, 'main');
            for (const [name, stage] of Object.entries(project.scenes)) {
                const ids = new Set();
                for (const node of stage.nodes) {
                    if (node.parent) assert.ok(ids.has(node.parent));
                    assert.equal(ids.has(node.id), false);
                    ids.add(node.id);
                }
                assert.ok(stage.nodes.some((node) => node.mesh));
                for (const track of stage.channels)
                    assert.ok(track.node === 'camera' || ids.has(track.node));
                const binary = exportGlb(project, name);
                assert.equal(Buffer.from(binary.subarray(0, 4)).toString(), 'glTF');
            }
        }
    );
}

test('the leather jacket has a through hole and a single connected shell', async () => {
    const result = await compileProject(example('modeling'));
    const bore = inspectMesh(result.meshes.wrap);
    assert.ok(bore.closed);
    assert.equal(bore.components, 1);
    assert.equal(bore.eulerCharacteristic, 0);
    assert.ok(bore.signedVolume < inspectMesh(result.meshes.jacket).signedVolume);
});

test('the drop board starts with separated balls and a collidable static field', async () => {
    const board = (await compileProject(example('physics'))).scenes.main;
    const balls = board.nodes.filter((node) => node.body?.kind === 'rigid');
    const pins = board.nodes.filter((node) => node.id.startsWith('stud'));
    assert.equal(pins.length, 51);
    assert.equal(balls.length, 15);
    assert.ok(pins.every((p) => p.body?.kind === 'static'));
    assert.ok(balls.every((b) => b.position[1] > pins[0].position[1] + 0.3));
    for (let i = 1; i < balls.length; i++) {
        assert.ok(balls[i].position[0] - balls[i - 1].position[0] > 0.35);
    }
});

test('the courier can reach three objective zones and the exit on the same path', () => {
    const game = example('game').scenes.main;
    const { nodes, cues } = game;
    assert.deepEqual(cues.open.after, ['lantern0', 'lantern1', 'lantern2']);
    assert.deepEqual(cues.arrive.after, ['open']);
    assert.equal(cues.arrive.next, 'summit');
    let z = nodes.player.position[2];
    for (const cue of [...cues.open.after, 'arrive']) {
        const [x, y, next] = nodes[cues[cue].near].position;
        assert.ok(next < z && next >= game.game.bounds[1]);
        assert.ok(Math.hypot(x, y) < cues[cue].radius);
        z = next;
    }
});

test('editing one shared model updates the launch, orbital flight and landing together', async () => {
    const p = example('simulation');
    const revised = editProject(p, [
        { op: 'transform', model: 'ship', id: 'hatch', value: { position: [0, 0.51, 0.75] } },
    ]);
    const compiled = await compileProject(revised);
    const sequence = ['main', 'orbit', 'outpost'];
    sequence.forEach((name, i) => {
        const scene = compiled.scenes[name];
        const node = scene.nodes.find((n) => n.id === 'ship/hatch');
        assert.deepEqual(node.position, [0, 0.51, 0.75]);
        assert.ok(Object.values(scene.cues).some((c) => c.next === sequence[(i + 1) % 3]));
    });
    assert.notDeepEqual(p.models.ship.nodes.hatch.position, [0, 0.51, 0.75]);
});
