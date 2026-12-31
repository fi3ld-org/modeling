import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyProject, packProject, ProjectCompiler } from '../src/index.ts';

function example() {
    const p = emptyProject();
    p.meshes.hull = { kind: 'box', size: [2, 1, 6] };
    p.meshes.post = { kind: 'cylinder', height: 3, radius: 0.1 };
    p.textures.paint = { kind: 'tiles', size: 128, colors: ['#ffcc88', '#667788'] };
    p.materials.coat = { color: '#ffffff', texture: 'paint' };
    p.scenes.main.nodes.hull = { mesh: 'hull', material: 'coat' };
    return p;
}

test('transform and material edits send fresh scene state without resending binary resources', async () => {
    const compiler = new ProjectCompiler();
    const p = example();
    const initial = await compiler.compile(p);
    const full = packProject(initial);
    p.scenes.main.nodes.hull.position = [3, 0, 0];
    p.materials.coat.color = '#aabbcc';
    const moved = await compiler.compile(p);
    const update = packProject(moved, initial);
    assert.deepEqual(update.meshes, { hull: null, post: null });
    assert.deepEqual(update.textures, { paint: null });
    assert.deepEqual(update.scenes.main.nodes[0].position, [3, 0, 0]);
    assert.equal(update.materials.coat.color, '#aabbcc');
    assert.ok(JSON.stringify(update).length < JSON.stringify(full).length / 50);
    assert.deepEqual(packProject(moved).meshes, full.meshes);
    assert.deepEqual(packProject(moved).textures, full.textures);
});

test('resource reuse requires the same key and identity and never preserves dropped keys', async () => {
    const compiler = new ProjectCompiler();
    const p = example();
    const initial = await compiler.compile(p);
    const separate = await new ProjectCompiler().compile(p);
    assert.deepEqual(packProject(separate, initial), packProject(separate));
    p.meshes.hull.size[1] = 4;
    delete p.meshes.post;
    p.textures.paint.colors[0] = '#000000';
    const edited = await compiler.compile(p);
    const changed = packProject(edited, initial);
    assert.deepEqual(changed, packProject(edited));
    assert.deepEqual(Object.keys(changed.meshes), ['hull']);
    const rename = packProject(
        {
            ...edited,
            meshes: { keel: edited.meshes.hull },
            textures: { top: edited.textures.paint },
        },
        edited
    );
    assert.deepEqual(rename.meshes.keel, changed.meshes.hull);
    assert.deepEqual(rename.textures.top, changed.textures.paint);
});

test('editing one primitive also repacks booleans derived from it', async () => {
    const compiler = new ProjectCompiler();
    const p = example();
    p.meshes.joint = {
        kind: 'solid',
        operation: 'subtract',
        pieces: [{ mesh: 'hull' }, { mesh: 'post' }],
    };
    const initial = await compiler.compile(p);
    p.meshes.post.radius = 0.3;
    const edited = await compiler.compile(p);
    const update = packProject(edited, initial);
    assert.equal(update.meshes.hull, null);
    assert.equal(update.textures.paint, null);
    assert.ok(update.meshes.joint.indices);
    assert.ok(update.meshes.post.vertices);
    assert.notEqual(update.meshes.joint.vertices, packProject(initial).meshes.joint.vertices);
});

test('camera edits preserve expanded instance lists and new child changes replace them', async () => {
    const p = example();
    p.models.rack = { nodes: { bar: { mesh: 'post' } } };
    p.scenes.main.nodes.row = {
        model: 'rack',
        repeat: { kind: 'line', count: 50, step: [1, 0, 0] },
    };
    const c = new ProjectCompiler();
    const first = await c.compile(p);
    p.scenes.main.camera.position = [0, 5, 8];
    const moved = await c.compile(p);
    const delta = packProject(moved, first);
    assert.deepEqual(delta.scenes.main.camera.position, [0, 5, 8]);
    assert.equal(delta.scenes.main.nodes, null);
    assert.ok(packProject(moved).scenes.main.nodes.length > 100);
    p.models.rack.nodes.bar.position = [0, 4, 0];
    const modified = await c.compile(p);
    const changed = packProject(modified, moved);
    assert.deepEqual(changed.scenes.main.nodes, modified.scenes.main.nodes);
});
