import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileProject, emptyProject, packProject } from '../src/index.ts';
import { validateFilm } from '../src/film.ts';
import { stagePlayer } from '../scripts/player.mjs';

const film = Object.freeze({
    ao: 0.8,
    radius: 0.6,
    bloom: 0.5,
    vignette: 0.35,
    contrast: 1.1,
    saturation: 0.9,
    blur: 0.4,
    focus: 3.2,
    splitTone: 0.3,
});

function fixture() {
    const p = emptyProject();
    p.meshes.unit = { kind: 'box', size: [1, 1, 1] };
    p.materials.slate = { color: '#66778a', unlit: true };
    p.materials.copper = { color: '#a15a4a', unlit: true };
    p.materials.white = { color: '#ffffff', unlit: true };
    p.scenes.main = {
        camera: { position: [0, 0, 6], target: [0, 0, 0], fov: 40 },
        environment: { shadows: false, tone: 'linear', exposure: 1 },
        nodes: {
            wall: { mesh: 'unit', material: 'slate', scale: [16, 16, 0.2], position: [0, 0, -0.1] },
            block: {
                mesh: 'unit',
                material: 'copper',
                scale: [1.2, 1.2, 0.2],
                position: [0, 0, 0.1],
            },
            strip: {
                mesh: 'unit',
                material: 'white',
                scale: [1.4, 0.24, 0.2],
                position: [0, 1.2, 0.1],
            },
        },
    };
    p.scenes.graded = structuredClone(p.scenes.main);
    p.scenes.graded.environment.film = film;
    return p;
}

test('packed scenes preserve only the authored, finite film controls', async () => {
    for (const settings of [
        {},
        { ao: 0, radius: 0.01, bloom: 0, vignette: 0, saturation: 0, contrast: 0 },
        { ao: 1, radius: 20, bloom: 1, vignette: 1, saturation: 2, contrast: 2 },
        { focus: 0.01, blur: 0, splitTone: 0 },
        { focus: 10000, blur: 1, splitTone: 1 },
        { blur: 0.4 },
    ])
        validateFilm(Object.freeze(settings));
    const p = fixture();
    const { scenes } = packProject(await compileProject(p));
    assert.equal(scenes.main.environment.film, undefined);
    assert.deepEqual(scenes.graded.environment.film, film);
    for (const invalid of [
        null,
        false,
        1,
        'film',
        [],
        { shader: 'x' },
        { ao: true },
        { radius: 0.0099 },
        { radius: 20.01 },
        { bloom: -0.01 },
        { vignette: 1.01 },
        { contrast: 2.01 },
        { saturation: -1 },
        { focus: 0.0099 },
        { focus: 10000.1 },
        { blur: -0.01 },
        { blur: 1.01 },
        { splitTone: -0.01 },
        { splitTone: 1.01 },
    ]) {
        p.scenes.main.environment.film = invalid;
        assert.throws(() => validateFilm(invalid), /film/);
        await assert.rejects(compileProject(p), /Invalid simulation/);
    }
    for (const key of Object.keys(film)) {
        for (const bad of [NaN, Infinity, -Infinity, '0', null]) {
            assert.throws(() => validateFilm({ [key]: bad }), /film/);
        }
    }
});

async function run(t, graphical) {
    const dir = mkdtempSync(join(tmpdir(), 'modeling-film-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    stagePlayer(dir, packProject(await compileProject(fixture())));
    copyFileSync(new URL('./film-player.gd', import.meta.url), join(dir, 'check.gd'));
    const mode = graphical
        ? [
              '--single-window',
              '--resolution',
              '16x16',
              '--position',
              '-32000,-32000',
              '--disable-vsync',
          ]
        : ['--headless'];
    const result = spawnSync(
        process.env.GODOT,
        [
            ...mode,
            '--audio-driver',
            'Dummy',
            '--path',
            dir,
            '--script',
            'res://check.gd',
            '--log-file',
            join(dir, 'test.log'),
            '--quit-after',
            '10',
        ],
        { encoding: 'utf8', timeout: 30000 }
    );
    if (result.error) throw result.error;
    const out = result.stdout + '\n' + result.stderr;
    assert.equal(result.status, 0, out);
    assert.doesNotMatch(out, /SCRIPT ERROR|SHADER ERROR|ERROR:|failed to load/i);
    assert.ok(out.includes(graphical ? 'FILM PIXELS VERIFIED' : 'FILM HEADLESS VERIFIED'), out);
}

test('headless poses and picks do not construct film effects', { skip: !process.env.GODOT }, (t) =>
    run(t, false)
);
test(
    'compatibility film respects both projections, UI, picks and inspection passes',
    {
        skip: !process.env.GODOT || process.env.GODOT_MOVIE !== '1',
    },
    (t) => run(t, true)
);
