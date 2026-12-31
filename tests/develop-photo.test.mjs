import test from 'node:test';
import assert from 'node:assert/strict';
import {
    emptyProject,
    editProject,
    readProject,
    compileProject,
    encodePhoto,
    developPhoto,
    validatePhoto,
    photoMaps,
    encodeRaster,
    exportGlb,
} from '../src/index.ts';
function input(size = 128) {
    const base = Uint8Array.from(
        { length: 3 * size * size },
        (_, i) => (i * 31 + ((i / (size * 3)) | 0) * 13) & 255
    );
    return { size, base, credit: 'Synthetic textile' };
}
function swatch() {
    const p = emptyProject();
    p.meshes.sheet = { kind: 'plane', size: [2, 2] };
    p.textures.dye = { kind: 'photo', ...encodePhoto(input(), { seam: 0 }) };
    p.materials.print = { color: '#ffffff', texture: 'dye', normalScale: 0.6, heightScale: 1 };
    p.scenes.main.nodes.panel = { mesh: 'sheet', material: 'print' };
    return p;
}
test('photo keeps exact RGB8 and re-evaluates the maps after serialization', () => {
    for (const size of [64, 128, 256, 512]) {
        const sample = input(size),
            source = encodePhoto(sample, { seam: 0, contrast: 0.6 });
        const round = JSON.parse(JSON.stringify(source));
        const developed = developPhoto(round);
        assert.deepEqual(developed, photoMaps(sample, { seam: 0, contrast: 0.6 }));
        assert.deepEqual(developed.base, sample.base);
        const old = developed.base[0];
        sample.base[0] ^= 255;
        assert.equal(developPhoto(source).base[0], old);
        if (size === 128) {
            const baked = encodeRaster(developed, { mode: 'auto', maxBytes: 118000 });
            assert.ok(JSON.stringify(source).length < 0.6 * JSON.stringify(baked).length);
        }
    }
});
test('retune without sending the sample back, keep paint, tangent space and printable GLB', async () => {
    const p = swatch();
    const old = JSON.stringify(p);
    const options = { delight: 0.65, contrast: 1.9, relief: 1.8, roughness: 0.2, metallic: 0.1 };
    const steps = [{ op: 'developPhoto', id: 'dye', options }];
    const changed = editProject(p, steps);
    assert.equal(JSON.stringify(p), old);
    options.contrast = 2.1;
    assert.equal(changed.textures.dye.options.contrast, 1.9);
    const painting = {
        op: 'stroke',
        id: 'dye',
        value: { color: '#ff4422', points: [[0.5, 0.5]], radius: 0.15 },
    };
    const next = editProject(changed, [painting]);
    const reopened = readProject(JSON.stringify(next));
    const c = await compileProject(reopened);
    assert.ok(c.meshes.sheet.draw?.tangents || c.meshes.sheet.tangents);
    assert.notDeepEqual(
        c.textures.dye.data,
        developPhoto(encodePhoto(input(), changed.textures.dye.options)).base
    );
    assert.equal(c.textures.dye.orm[1], 51);
    assert.equal(c.textures.dye.orm[2], 26);
    const tuned = editProject(reopened, [{ op: 'developPhoto', id: 'dye', options: { seam: 0 } }]);
    assert.deepEqual(tuned, editProject(p, [painting]));
    const glb = exportGlb(c, 'main');
    assert.ok(glb.byteLength > 8192);
});
test('photo prevents hidden sources, extra fields, forged maps and invalid retuning', () => {
    const p = swatch(),
        source = encodePhoto(input());
    for (const wrong of [
        { size: 65536 },
        { data: source.data.slice(0, -1) },
        { data: source.data.map((t) => t + '.') },
        { credit: 'C:/private' },
        { credit: 'https://example.test/tile' },
        { options: { delight: 1.00001 } },
        { options: null },
        { href: 'other.png' },
        { strokes: [] },
        { height: true },
    ]) {
        assert.throws(() => validatePhoto({ ...source, ...wrong }));
    }
    assert.throws(() => encodePhoto({ ...input(), base: new Uint8Array(8) }));
    assert.throws(
        () => editProject(p, [{ op: 'finish', id: 'dye', value: {} }]),
        /procedural palette/
    );
    assert.throws(() =>
        editProject(p, [{ op: 'developPhoto', id: 'dye', options: { seam: -0.01 } }])
    );
    assert.throws(() => editProject(p, [{ op: 'developPhoto', id: 'dye', options: {}, data: [] }]));
    p.textures.dye = { kind: 'tiles', colors: ['#abcdef', '#fab234'] };
    p.materials.print = { color: '#ffffff', texture: 'dye' };
    assert.throws(
        () => editProject(p, [{ op: 'developPhoto', id: 'dye', options: {} }]),
        /photo texture/
    );
});
