import test from 'node:test';
import assert from 'node:assert/strict';
import { finiteJson, fitsUtf8 } from '../src/checks.ts';
import { emptyProject, editProject } from '../src/project.ts';
import { buildMesh } from '../src/geometry/index.ts';
import { encodeBufferMesh } from '../src/buffer.ts';

test('byte checks match exact UTF-8 limits for large ASCII payloads and mixed Unicode', () => {
    for (const text of [
        'X'.repeat(8192),
        'X'.repeat(8192) + 'Málaga 🚲',
        '台北',
        'é'.repeat(250),
        'Aα'.repeat(1030),
        '🙂'.repeat(350),
        '\ud800 and \udfff',
        '\n"\\',
    ]) {
        const n = Buffer.byteLength(text);
        assert.equal(fitsUtf8(text, n), true);
        assert.equal(fitsUtf8(text, n - 1), false);
        const data = text.match(/[\s\S]{1,1024}/g);
        const size = Buffer.byteLength(JSON.stringify(data));
        finiteJson(data, size);
        assert.throws(() => finiteJson(data, size - 1), /byte budget/);
    }
    const data = {};
    Object.defineProperty(data, 'toJSON', { value: () => 'é'.repeat(1024) });
    assert.throws(() => finiteJson(data, 1024), /byte budget/);
});

test('camera edits detach the complete project and recheck changed and inactive assets', () => {
    const p = emptyProject();
    p.meshes.prop = encodeBufferMesh(buildMesh({ kind: 'box', size: [1, 1, 1] }));
    p.materials.paint = { color: '#113355' };
    p.models.row = {
        nodes: {},
        generator: {
            kind: 'field',
            source: { kind: 'grid', count: [2, 1], spacing: [2, 2] },
            prototypes: [{ mesh: 'prop', material: 'paint' }],
        },
    };
    const camera = { ...p.scenes.main.camera, fov: 53.125 };
    const patch = { op: 'scene', id: 'main', value: { camera } };
    const prior = structuredClone(p);
    const result = editProject(p, [patch]);
    assert.deepEqual(result, { ...p, scenes: { main: { ...p.scenes.main, camera } } });
    result.meshes.prop.data[0] = 'invalid';
    result.models.row.generator.prototypes[0].mesh = 'other';
    result.scenes.main.camera.position[0] += 10;
    assert.deepEqual(p, prior);
    assert.deepEqual(camera.position, prior.scenes.main.camera.position);
    const remove = { op: 'remove', collection: 'meshes', id: 'prop' };
    assert.throws(() => editProject(p, [patch, remove]), /prop/);
    p.meshes.prop.data[0] = 'invalid';
    assert.throws(() => editProject(p, [patch]), /buffer/);
});

test('node diagnostics name the surviving write without disclosing invalid IDs', () => {
    const p = emptyProject();
    p.models.quay = { nodes: {} };
    const first = { op: 'node', id: 'root', model: 'quay', value: {} };
    const wrong = { ...first, id: 'post', value: { parent: 938421 } };
    assert.throws(
        () => editProject(p, [first, wrong]),
        (error) => {
            assert.match(error.message, /edits\[1\] node models\.quay\.nodes\.post\.parent/);
            assert.doesNotMatch(error.message, /938421/);
            return true;
        }
    );
    const fixed = { ...wrong, value: { parent: 'root' } };
    const result = editProject(p, [wrong, fixed, first]);
    assert.deepEqual(result.models.quay.nodes.post, fixed.value);
    const bad = 'invalid ID value!';
    for (const step of [
        { ...first, id: bad },
        { ...first, model: bad },
        { op: 'node', scene: 'main', id: 'pier', value: { mesh: bad } },
    ]) {
        assert.throws(
            () => editProject(p, [first, step]),
            (error) => {
                assert.match(error.message, /edits\[1\]/);
                assert.equal(error.message.includes(bad), false);
                return true;
            }
        );
    }
    assert.deepEqual(p.models.quay.nodes, {});
});
