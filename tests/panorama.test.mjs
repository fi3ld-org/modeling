import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyProject,
    editProject,
    compileProject,
    readProject,
    encodePanorama,
    decodePanorama,
    packProject,
    MAX_PROJECT_BYTES,
    sequenceSteps,
} from '../src/index.ts';

function sky(width = 128) {
    const rgbe = new Uint8Array(2 * width * width);
    rgbe.set([128, 64, 32, 129, 255, 254, 253, 255, 200, 200, 200, 0, 0, 16, 144, 112]);
    return { width, height: width / 2, credit: 'Original studio', rgbe };
}
const link = (image) =>
    editProject(emptyProject(), [
        { op: 'put', collection: 'panoramas', id: 'light', value: image },
        {
            op: 'scene',
            id: 'main',
            value: { environment: { panorama: 'light', skyRotation: 2.5, skyEnergy: 0.6 } },
        },
    ]);
test('panoramas round-trip the original HDR, pack bounded RGB9E5 and reuse only identical images', async () => {
    const source = sky(1024);
    const p = link(encodePanorama(source));
    const text = JSON.stringify(p);
    assert.ok(text.length > 2_000_000 && text.length < MAX_PROJECT_BYTES);
    const copy = readProject(text);
    assert.deepEqual(decodePanorama(copy.panoramas.light), source);
    const compiled = await compileProject(copy);
    const packed = packProject(compiled).panoramas.light;
    assert.equal(packed.width, 1024);
    const pixels = Buffer.from(packed.data, 'base64');
    assert.equal(pixels.length, source.rgbe.length);
    assert.equal(pixels.readUInt32LE(0), 16 * 2 ** 27 + 64 * 2 ** 18 + 128 * 2 ** 9 + 256);
    assert.equal(pixels.readUInt32LE(4), 0xffffffff);
    assert.equal(pixels.readUInt32LE(8), 0);
    assert.equal(pixels.readUInt32LE(12), 144 * 2 ** 18 + 16 * 2 ** 9);
    p.scenes.main.environment.skyEnergy = 1.1;
    const brighter = await compileProject(p);
    assert.equal(packProject(brighter, compiled).panoramas.light, null);
    source.rgbe.fill(0, 0, 4);
    assert.notEqual(
        packProject(await compileProject(link(encodePanorama(source))), brighter).panoramas.light,
        null
    );
    assert.throws(
        () => editProject(copy, [{ op: 'remove', collection: 'panoramas', id: 'light' }]),
        /panorama/
    );
    const removed = editProject(copy, [
        { op: 'scene', id: 'main', remove: ['environment'] },
        { op: 'remove', collection: 'panoramas', id: 'light' },
    ]);
    assert.deepEqual(removed, emptyProject());
});
test('sky and camera contracts reject invalid sizes, extra privileges and conflicting controls', () => {
    const input = sky();
    const image = encodePanorama(input);
    assert.throws(() => encodePanorama({ ...input, height: 128 }), /shape/);
    assert.throws(() => encodePanorama({ ...input, credit: 'http://example.test/sky' }), /credit/);
    assert.throws(() => link({ ...image, data: image.data.slice(1) }), /chunk/);
    assert.throws(() => link({ ...image, width: 300 }), /width/);
    assert.throws(() => link({ ...image, src: 'https://example.test' }));
    for (const [k, v] of [
        ['skyEnergy', 3],
        ['skyRotation', 0.5],
        ['panorama', 'none'],
    ])
        assert.throws(
            () =>
                editProject(emptyProject(), [
                    { op: 'scene', id: 'main', value: { environment: { [k]: v } } },
                ]),
            /panorama/
        );
    for (const bad of [
        { control: 'track' },
        { control: 'look', chase: true },
        { near: 0 },
        { obstacleRadius: 0.1 },
        { control: 'look', orthographic: 3 },
    ])
        assert.throws(() =>
            editProject(emptyProject(), [
                {
                    op: 'scene',
                    id: 'main',
                    value: { camera: { position: [0, 1, 1], target: [0, 1, 0], ...bad } },
                },
            ])
        );
    assert.throws(() => sequenceSteps([{ steps: 2, lookY: 2 }]), /lookY/);
});
