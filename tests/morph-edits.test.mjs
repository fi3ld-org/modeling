import assert from 'node:assert/strict';
import test from 'node:test';
import { editProject, emptyProject, readProject } from '../src/project.ts';
import { ProjectCompiler } from '../src/compile.ts';
import { packProject } from '../src/pack.ts';
import { validateShapeTopology } from '../src/shapes.ts';

test('a change of weight skips all index reads, changing either recipe checks the pair again', async () => {
    const project = editProject(sail(), [copy, blow, link]);
    const { meshes } = await new ProjectCompiler().compile(project);
    let reads = 0;
    const watched = {
        ...meshes,
        fabric: new Proxy(meshes.fabric, {
            get(value, key) {
                if (key === 'indices') reads++;
                return Reflect.get(value, key);
            },
        }),
    };
    const first = validateShapeTopology(project, watched);
    assert.ok(reads > 0);
    reads = 0;
    project.models.boat.nodes.sail.morph.weights[0] = 0.9;
    const second = validateShapeTopology(project, watched, first);
    assert.equal(reads, 0);
    for (const name of ['fabric', 'wind']) {
        const broken = structuredClone(meshes[name]);
        broken.indices = broken.indices.slice(3);
        assert.throws(
            () => validateShapeTopology(project, { ...watched, [name]: broken }, second),
            /Invalid simulation/
        );
    }
});

function sail() {
    const p = emptyProject();
    p.meshes.fabric = {
        kind: 'cage',
        levels: 2,
        positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
        quads: [0, 1, 2, 3],
        cornerUVs: [0, 1, 1, 1, 1, 0, 0, 0],
    };
    p.models.boat = {
        nodes: { mast: {}, sail: { mesh: 'fabric', parent: 'mast', position: [0, 1.5, 0] } },
    };
    p.scenes.main.nodes = {
        port: { model: 'boat' },
        starboard: { model: 'boat', position: [4, 0, 0] },
    };
    return p;
}
const copy = { op: 'copyMesh', id: 'wind', from: 'fabric' };
const blow = { op: 'shapeCage', id: 'wind', points: [1, 2], move: [0, 0, 0.25] };
const link = {
    op: 'morph',
    id: 'sail',
    model: 'boat',
    value: { targets: ['wind'], weights: [0.3] },
};
const track = {
    node: 'sail',
    property: 'weights',
    keys: [
        [0, 0],
        [1, 1],
    ],
};
const animate = [
    { op: 'put', collection: 'clips', id: 'tack', value: { duration: 1, tracks: [track] } },
    { op: 'model', id: 'boat', value: { clips: ['tack'] } },
];

test('copy and sculpt by ID, bind and animate, reload, and remove without disturbing the live base', async () => {
    const project = sail();
    const saved = editProject(project, [copy, blow, link, ...animate]);
    const opened = readProject(JSON.stringify(saved));
    assert.deepEqual(opened, saved);
    assert.deepEqual(project, sail());
    assert.deepEqual(saved.models.boat.nodes.sail, {
        ...project.models.boat.nodes.sail,
        morph: link.value,
    });
    assert.deepEqual(saved.meshes.fabric, project.meshes.fabric);
    assert.equal(saved.meshes.wind.positions[5], 0.25);
    assert.equal(saved.meshes.wind.positions[8], 0.25);
    assert.notEqual(saved.meshes.fabric.cornerUVs, saved.meshes.wind.cornerUVs);
    const compiler = new ProjectCompiler();
    const original = await compiler.compile(project);
    const animated = await compiler.compile(opened);
    assert.deepEqual(
        animated.scenes.main.channels.map((t) => t.node),
        ['port/sail', 'starboard/sail']
    );
    assert.equal(packProject(animated, original).meshes.fabric, null);
    const moved = editProject(saved, [blow]);
    const next = await compiler.compile(moved);
    const delta = packProject(next, animated);
    assert.equal(delta.meshes.fabric, null);
    assert.ok(delta.meshes.wind);
    assert.equal(delta.scenes.main.nodes, null);
    assert.equal(delta.scenes.main.channels, null);
    assert.equal(next.meshes.fabric, animated.meshes.fabric);
    assert.notEqual(next.meshes.wind, animated.meshes.wind);
    const restored = editProject(moved, [
        { op: 'removeMorph', model: 'boat', id: 'sail' },
        { op: 'model', id: 'boat', remove: ['clips'] },
        { op: 'remove', collection: 'meshes', id: 'wind' },
        { op: 'remove', collection: 'clips', id: 'tack' },
    ]);
    assert.deepEqual(restored, project);
});

test('reject ambiguous ownership and invalid copies, even if a later edit would remove them', () => {
    const project = sail();
    for (const edits of [
        [copy, copy],
        [{ ...copy, id: 'fabric' }],
        [{ ...copy, from: 'ghost' }],
        [{ ...copy, from: '__proto__' }],
        [{ ...copy, extra: true }],
        [copy, { ...link, scene: 'main' }],
        [copy, { ...link, model: 'ghost' }],
        [copy, { ...link, value: {} }],
        [{ op: 'removeMorph', model: 'boat', id: 'sail' }],
        [copy, link, ...animate, { op: 'removeMorph', model: 'boat', id: 'sail' }],
        [copy, link, ...animate, { op: 'remove', collection: 'meshes', id: 'wind' }],
    ])
        assert.throws(() => editProject(project, edits), /Invalid simulation/);
    const large = sail();
    large.meshes.fabric.modifiers = Array.from({ length: 5 }, () => ({
        kind: 'projectUV',
        projection: 'planar',
        axis: 'z',
    }));
    const steps = Array.from({ length: 256 }, () => [
        copy,
        { op: 'remove', id: 'wind', collection: 'meshes' },
    ]).flat();
    // Large legal batches can delete a copy and reuse its name.
    assert.deepEqual(editProject(large, steps), large);
    const many = Array.from({ length: 1500 }, (_, i) => [i * 2, i * 3, 0]).flat();
    const bigger = { ...large.meshes.fabric, positions: many };
    assert.throws(
        () =>
            editProject(large, [
                { op: 'put', collection: 'meshes', id: 'fabric', value: bigger },
                ...steps.slice(0, -2),
            ]),
        /mesh copy budget/
    );
    assert.deepEqual(project, sail());
});

test('rest weights belong to a scene node, and invalidating a target cannot poison the last good cache', async () => {
    const source = sail();
    source.scenes.main.nodes.banner = { mesh: 'fabric' };
    const p = editProject(source, [
        copy,
        blow,
        { op: 'morph', scene: 'main', id: 'banner', value: { targets: ['wind'] } },
    ]);
    const compiler = new ProjectCompiler();
    const first = await compiler.compile(p);
    const invalid = editProject(p, [{ op: 'cutLoop', id: 'wind', edge: [0, 1], fractions: [0.5] }]);
    await assert.rejects(compiler.compile(invalid), /Invalid simulation/);
    const second = await compiler.compile(p);
    assert.equal(first.meshes.fabric, second.meshes.fabric);
    assert.equal(first.meshes.wind, second.meshes.wind);
    assert.deepEqual(
        editProject(p, [{ op: 'removeMorph', scene: 'main', id: 'banner' }]).scenes,
        source.scenes
    );
});
