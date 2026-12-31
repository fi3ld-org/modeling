import assert from 'node:assert/strict';
import test from 'node:test';
import { displayPixel } from '../scripts/cycles/display.mjs';
import { triangles } from '../scripts/cycles/geometry.mjs';

test('sRGB codes match direct evaluation on both sides of every rounding boundary', () => {
    const rgb = new Uint8Array(3);
    function check(v) {
        displayPixel(rgb, 0, 'linear', v, v, v);
        const encoded = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
        const code = Math.round(255 * encoded);
        assert.equal(rgb[0], code);
        assert.equal(rgb[1], code);
        assert.equal(rgb[2], code);
    }
    for (let i = 0; i <= 65535; i++) check(i / 65535);
    for (let i = 0; i < 255; i++) {
        const edge = (i + 0.5) / 255;
        const v = edge <= 0.04045 ? edge / 12.92 : ((edge + 0.055) / 1.055) ** 2.4;
        for (const shift of [-1e-8, -Number.EPSILON, 0, Number.EPSILON, 1e-8]) check(v + shift);
    }
});

// Two triangles share positions 0 and 2. The second triangle has mirrored UVs.
const mesh = {
    positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    uvs: [0, 0, 1, 0, 1, 1, 1, 0],
    tangents: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, -1],
};
const normalMap = { normal: true };

test('shared vertices keep exact UV order and posed frames remain per corner at seams', () => {
    const rest = triangles(mesh, {}, normalMap, 2);
    const pose = { positions: [0, 0, 0, 0, 1, 0, -1, 1, 0, -1, 0, 0] };
    const turned = triangles(mesh, pose, normalMap, 2);
    for (const xml of [rest, turned]) {
        assert.match(xml, /verts="0 1 2 0 2 3" nverts="3 3"/);
        assert.match(xml, /UV="0 1 2 1 2 -1 0 1 2 -1 2 1"/);
    }
    assert.match(rest, /tangent_sign="-1 -1 -1 -1 -1 1"/);
    assert.match(turned, /tangent="0 1 0 0 1 0 0 1 0 -1 0 0 -1 0 0 -1 0 0"/);
    assert.match(turned, /tangent_sign="-1 -1 -1 1 1 1"/);
    assert.equal(triangles(mesh, {}, normalMap, 2), rest);
});

test('geometry output rejects invalid scalars even when the vertex is shared', () => {
    for (const field of ['positions', 'normals', 'uvs', 'tangents']) {
        const broken = structuredClone(mesh);
        broken[field][0] = NaN;
        assert.throws(() => triangles(broken, {}, normalMap, 1), /finite/);
    }
    assert.throws(() => triangles(mesh, {}, normalMap, Infinity), /finite/);
});
