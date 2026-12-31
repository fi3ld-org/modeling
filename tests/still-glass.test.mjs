import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject, emptyProject } from '../src/index.ts';
import { readFrame } from '../scripts/cycles/exr.mjs';
import { surface } from '../scripts/cycles/materials.mjs';
import { renderStill } from '../scripts/still.mjs';

const white = { color: '#ffffff' };

test('Cycles keeps ordinary PBR shaders unchanged and transmission independent of coverage', () => {
    assert.equal(
        surface(0, white),
        '<shader name="m0"><principled_bsdf name="s" base_color="1 1 1" roughness="0.7" metallic="0" ' +
            'coat_weight="0" coat_roughness="0.16" alpha="1" emission_color="0 0 0" emission_strength="0"/>' +
            '<connect from="s BSDF" to="output surface"/></shader>'
    );
    const glass = { ...white, opacity: 0.8, transmission: 0.6, coat: 0.25 };
    const xml = surface(1, glass);
    assert.match(xml, /coat_weight="0.25"/);
    assert.match(xml, /transmission_weight="0.6" ior="1.5" alpha="0.8"/);
    assert.match(surface(1, { ...glass, ior: 1.33 }), /ior="1.33"/);
    for (const key of ['transmission', 'ior'])
        for (const value of [NaN, Infinity, '"><include'])
            assert.throws(() => surface(1, { ...glass, [key]: value }), /finite/);
});

test('transmission retains the ORM multiplier and texture connections', () => {
    const data = new Uint8Array([255, 255, 255]);
    const map = { size: 1, data, orm: data };
    for (const metallic of [undefined, 0]) {
        const material = { ...white, transmission: 1, metallic };
        const xml = surface(0, material, map, () => {});
        assert.ok(xml.includes(`roughness="1" metallic="${metallic ?? 1}"`));
        assert.match(xml, /transmission_weight="1" ior="1.5" alpha="1"/);
        assert.match(xml, /from="channels b" to="s metallic"/);
        assert.match(xml, /from="channels g" to="s roughness"/);
    }
});

// A narrow white strip behind a unit ball extends past both poles. The rows
// outside the glass provide a control for the camera, exposure and strip width.
async function stripe(transmission, ior) {
    const p = emptyProject();
    p.meshes.ball = { kind: 'sphere', radius: 1, segments: 64, rings: 32 };
    p.meshes.bar = { kind: 'box', size: [0.18, 4, 0.02] };
    p.materials.glass = { ...white, transmission, ior, roughness: 0 };
    p.materials.mark = { ...white, unlit: true };
    p.scenes.main = {
        camera: { position: [0, 0, 5], target: [0, 0, 0], orthographic: 2.5 },
        environment: { sky: '#000000', fill: 0, energy: 0, exposure: 1 },
        nodes: {
            glass: { mesh: 'ball', material: 'glass' },
            mark: { mesh: 'bar', material: 'mark', position: [0, 0, -1.05] },
        },
    };
    const n = 64;
    const { exr } = renderStill(await compileProject(p), {
        width: n,
        height: n,
        samples: 12,
        threads: 1,
    });
    // Integrate the linear red channel over the central 24 columns only.
    // The rim can form secondary images of the mark at oblique angles.
    const rows = new Float64Array(n);
    let sides = 0;
    readFrame(exr, n, n, (y, row) => {
        for (let x = 20; x < 44; x++) {
            const red = row.readFloatLE(4 * (3 * n + x));
            rows[y] += red;
            // Both sides must light up beyond the original stripe. This rules
            // out a brightness change masquerading as magnification.
            if (y >= 28 && y < 36 && (x === 27 || x === 36)) sides += red / 16;
        }
    });
    const mean = (a, b) => rows.subarray(a, b).reduce((s, v) => s + v, 0) / (b - a);
    for (const control of [mean(0, 4), mean(60, 64)])
        assert.ok(Math.abs(control - (0.18 * n) / 2.5) < 0.4, 'outside the ball: ' + control);
    return { center: mean(28, 36), sides };
}

test(
    'CPU glass blocks, passes or magnifies the strip with alpha fixed at one',
    { skip: !process.env.CYCLES || !process.env.GODOT },
    async () => {
        const opaque = await stripe(0, 1.5);
        const air = await stripe(1, 1);
        const glass = await stripe(1, 1.5);
        assert.ok(opaque.center < 0.1, 'opaque: ' + opaque.center);
        assert.ok(air.center > 4 && air.center < 5.2, 'index matched: ' + air.center);
        assert.ok(glass.center > 13 && glass.center < 18, 'glass: ' + glass.center);
        assert.ok(air.sides < 0.05 && glass.sides > 0.7);
    }
);
