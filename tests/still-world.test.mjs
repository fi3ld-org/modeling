import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readFrame } from '../scripts/cycles/exr.mjs';
import { camera, lights } from '../scripts/cycles/lighting.mjs';
import { lightColor } from '../scripts/cycles/materials.mjs';

const colors = {
    energy: 0,
    sky: '#ff0000',
    horizon: '#00ff00',
    ground: '#0000ff',
    ambient: '#0000ff',
    fill: 1,
};
const studio = [{ color: '#ffffff', energy: 0, size: [10, 20], direction: [0, 0, 1] }];

test('ordinary scenes keep the exact constant Cycles world, including explicit zero sky fill', () => {
    for (const [env, rgb, strength] of [
        [{}, '#a7c7df', 0.8 * 0.62],
        [{ sky: '#fea721', skyFill: 0 }, '#fea721', 0.8 * 0.62],
        [colors, '#00ff00', 0.62],
    ]) {
        const xml = lights(env, [0, 0, 0], 1);
        assert.equal(
            xml.slice(0, xml.indexOf('<shader')),
            `<background><background name="dome" color="${lightColor(rgb)}" strength="${strength}"/>` +
                '<connect from="dome background" to="output surface"/></background>'
        );
    }
});

test('studio and sky fill use linear player defaults without embedding authored text or assets', () => {
    for (const env of [{ skyFill: 0.5 }, { softboxes: studio }]) {
        const xml = lights(env, [0, 0, 0], 1);
        for (const color of ['#4283b4', '#c8dde0', '#43657b', '#dbeafe'])
            assert.ok(xml.includes(lightColor(color)));
        assert.equal(xml.match(/light_type="area"/g)?.length ?? 0, env.softboxes ? 1 : 0);
        assert.doesNotMatch(xml, /filename|texture|include|osl_shader/);
    }
    const text = '"><include src="external.xml"/>';
    for (const skyFill of [-0.5, 1.1, NaN, text])
        assert.throws(() => lights({ skyFill }, [], 1), /skyFill/);
    for (const key of ['sky', 'horizon', 'ambient', 'ground']) {
        const xml = lights({ skyFill: 0.5, [key]: '#673311' + text }, [0, 0, 0], 1);
        assert.doesNotMatch(xml, /external|include/);
    }
});

const front = { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fov: 120 };
const down = { matrix: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 2, 0, 1], fov: 90, size: 1 };
const paper = `<shader name="paper"><diffuse_bsdf name="p" color="1 1 1" roughness="0"/>
<connect from="p bsdf" to="output surface"/></shader>
<state shader="paper"><mesh P="-8 0 -8 -8 0 8 8 0 8 8 0 -8" verts="0 1 2 0 2 3" nverts="3 3"/></state>`;

// Average each row of a tiny linear image without an application, a display
// transform or an external texture. A single thread is enough for the swatches.
function swatch(env, pose, shape = '') {
    const n = 32;
    const dir = mkdtempSync(join(tmpdir(), 'modeling-world-'));
    try {
        const xml =
            '<cycles><film exposure="1"/><integrator max_bounce="3" use_denoise="false"/>' +
            camera(pose, n, n) +
            lights(env, [0, 0, 0], 1) +
            shape +
            '</cycles>';
        writeFileSync(join(dir, 'scene.xml'), xml, { flag: 'wx' });
        const result = spawnSync(
            process.env.CYCLES,
            [
                '--background',
                '--quiet',
                '--device',
                'CPU',
                '--threads',
                '1',
                '--width',
                String(n),
                '--height',
                String(n),
                '--samples',
                '8',
                '--output',
                'frame.exr',
                'scene.xml',
            ],
            { cwd: dir, encoding: 'utf8', timeout: 30000 }
        );
        if (result.error) throw result.error;
        const log = result.stdout + result.stderr;
        assert.equal(result.status, 0, log);
        assert.doesNotMatch(log, /unknown|error|fatal/i);
        const rows = [];
        readFrame(readFileSync(join(dir, 'frame.exr')), n, n, (y, row) => {
            const rgb = [0, 0, 0];
            for (let c = 0; c < 3; c++)
                for (let x = 0; x < n; x++) rgb[c] += row.readFloatLE(4 * ((3 - c) * n + x)) / n;
            rows[y] = rgb;
        });
        return rows;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function near(rgb, reference, tolerance) {
    for (let c = 0; c < 3; c++)
        assert.ok(Math.abs(rgb[c] - reference[c]) < tolerance, rgb + ' vs ' + reference);
}

const cpu = { skip: !process.env.CYCLES };
test('CPU studio shows the full Y-up gradient even with no ambient energy', cpu, () => {
    const rows = swatch({ ...colors, fill: 0, softboxes: studio }, front);
    const n = rows.length;
    const ray = (i) => (1 - 2 * ((i + 0.5) / n)) * Math.tan((front.fov * Math.PI) / 360);
    for (const y of [0, 8, 13, 18, 23, 31]) {
        let weight = 0;
        for (let x = 0; x < n; x++)
            weight += (Math.abs(ray(y)) / Math.hypot(ray(x), ray(y), 1)) ** 0.52 / n;
        const pole = y < n / 2 ? [weight, 1 - weight, 0] : [0, 1 - weight, weight];
        near(rows[y], pole, 0.015);
    }
});

test(
    'CPU sky fill on a white diffuse plane matches cosine-weighted hemispherical light',
    cpu,
    () => {
        // At +Y the normalized Lambert integral for the red pole is
        // 2 * integral from 0 to 1 of y^(1+0.52). The remaining sky is green.
        const red = 2 / (2 + 0.52);
        for (const settings of [
            { skyFill: 1 },
            { skyFill: 0.25 },
            { softboxes: studio, fill: 0.5 },
        ]) {
            const env = { ...colors, ...settings };
            const skyFill = env.skyFill ?? 0;
            const rows = swatch(env, down, paper);
            const mean = [0, 1, 2].map((c) => rows.reduce((v, rgb) => v + rgb[c], 0) / rows.length);
            near(
                mean,
                [red * skyFill, (1 - red) * skyFill, 1 - skyFill].map((v) => v * env.fill * 0.57),
                0.01
            );
        }
    }
);
