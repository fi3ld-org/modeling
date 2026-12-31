import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileProject, emptyProject } from '../src/index.ts';
import { moviePlan } from '../scripts/moviePlan.mjs';
import { renderMovie, traceMovie } from '../scripts/movie.mjs';
import { traceTake } from '../scripts/trace.mjs';

function fixture() {
    const p = emptyProject();
    p.meshes.unit = { kind: 'box', size: [1, 1, 1] };
    p.scenes.main.cues = { begin: { at: 0.1, next: 'track' } };
    p.scenes.track = {
        camera: { position: [1, 2, 6], target: [0, 1, 0], follow: 'hero', smoothing: 8, fov: 51 },
        game: { player: 'hero', mode: 'walk', speed: 3, cameraRelative: true, floor: 0 },
        nodes: { hero: { mesh: 'unit' } },
    };
    p.takes = {
        run: {
            scene: 'main',
            sequence: [
                { steps: 20, forward: 1 },
                { steps: 19, right: 1, jump: true },
                { steps: 21, forward: -1 },
            ],
        },
    };
    return p;
}

const camera = [
    { time: 0.25, position: [5, 2, 0], target: [0, 1, 0], fov: 30 },
    { time: 0.75, position: [5, 2, 4], target: [0, 1, 2], fov: 60 },
];

test('movie schedule uses absolute 60 Hz ticks, no accumulated drift or duplicate end frame', () => {
    const p = fixture();
    const plan = moviePlan(p, { take: 'run' });
    assert.equal(plan.fps, 24);
    assert.equal(plan.width, 1280);
    assert.equal(plan.height, 720);
    assert.equal(plan.length, 1);
    assert.deepEqual(
        plan.ticks,
        [0, 3, 5, 8, 10, 13, 15, 18, 20, 23, 25, 28, 30, 33, 35, 38, 40, 43, 45, 48, 50, 53, 55, 58]
    );
    assert.deepEqual(
        moviePlan(p, { scene: 'track', start: 0.25, length: 0.1, fps: 30 }).ticks,
        [15, 17, 19]
    );
    assert.deepEqual(moviePlan(p, { take: 'run', start: 0.95, fps: 60 }).ticks, [57, 58, 59]);
    assert.equal(moviePlan(p, { scene: 'track' }).ticks.length, 72);
    for (const fps of [1, 23, 29, 30, 59, 60]) {
        const { ticks } = moviePlan(p, { width: 64, height: 64, length: 240, fps });
        assert.equal(ticks.length, 240 * fps);
        for (const [i, tick] of ticks.entries()) {
            assert.ok(i === 0 || tick > ticks[i - 1]);
            assert.ok(Math.abs(tick * fps - i * 60) * 2 <= fps);
        }
    }
});

test('reject invalid budgets, scopes and interpolated camera singularities before launching Godot', () => {
    const p = fixture();
    for (const bad of [
        null,
        [],
        { script: 'file.gd' },
        { width: NaN },
        { height: 4097 },
        { width: 4096, height: 4096 },
        { length: 240, fps: 60 },
        { width: 15 },
        { height: 0 },
        { width: 16.5 },
        { fps: 0 },
        { fps: 23.976 },
        { fps: 61 },
        { fps: '30' },
        { start: -1 },
        { start: Infinity },
        { start: 240 },
        { length: -1 },
        { length: 0 },
        { length: NaN },
        { length: Infinity },
        { take: 'run', start: 1 },
        { take: 'run', start: 0.51, length: 0.5 },
        { scene: 'track', take: 'run' },
        { scene: 'constructor' },
        { scene: null },
        { take: null },
        { take: 'missing' },
        ...[
            [],
            null,
            {},
            [null],
            new Array(129).fill(camera[0]),
            [...camera].reverse(),
            [camera[0], camera[0]],
            [camera[0], { ...camera[1], fov: undefined }],
            ...[
                { time: -1 },
                { time: 241 },
                { time: NaN },
                { target: [1, 0, Infinity] },
                { position: [1, 2] },
                { position: [-10001, 0, 0] },
                { target: [5, 2, 0] },
                { fov: 146 },
                { fov: 0 },
                { script: 'abc' },
            ].map((bad) => [{ ...camera[0], ...bad }]),
            [
                { time: 0, position: [1, 0, 0], target: [0, 0, 0] },
                { time: 1, position: [-1, 0, 0], target: [0, 0, 0] },
            ],
        ].map((camera) => ({ camera })),
    ])
        assert.throws(() => moviePlan(p, bad));
});

test('movie never overwrites an existing destination and abandons an empty failed reservation', async (t) => {
    const p = await compileProject(fixture());
    const dir = mkdtempSync(join(tmpdir(), 'movie-safety-'));
    const original = process.env.GODOT;
    process.env.GODOT = join(dir, 'no-such-godot');
    t.after(() => {
        if (original === undefined) delete process.env.GODOT;
        else process.env.GODOT = original;
        rmSync(dir, { recursive: true });
    });
    const marker = join(dir, 'frame-000000.png');
    writeFileSync(marker, 'existing', { flag: 'wx' });
    assert.throws(() => renderMovie(p, dir), { code: 'EEXIST' });
    assert.throws(() => renderMovie(p, marker), { code: 'EEXIST' });
    assert.equal(readFileSync(marker, 'utf8'), 'existing');
    assert.throws(() => renderMovie(p, join(dir, 'bad'), { length: 0 }), /length/);
    assert.throws(() => renderMovie(p, join(dir, 'empty')), { code: 'ENOENT' });
    assert.deepEqual(readdirSync(dir), ['frame-000000.png']);
});

test(
    'a graphical recording keeps every pose, including when started between frames',
    { skip: !process.env.GODOT || process.env.GODOT_MOVIE !== '1' },
    async (t) => {
        const root = mkdtempSync(join(tmpdir(), 'fi3ld-film-'));
        t.after(() => rmSync(root, { recursive: true, force: true }));
        const p = emptyProject();
        p.meshes.marker = { kind: 'box', size: [0.34, 0.4, 0.32] };
        p.materials.mark = { color: '#fcca32', unlit: true };
        p.scenes.main = {
            camera: { position: [0, 0, 5], target: [0, 0, 0], orthographic: 3 },
            nodes: { bob: { mesh: 'marker', material: 'mark' } },
            clips: ['move'],
        };
        p.clips.move = {
            duration: 0.5,
            tracks: [
                {
                    node: 'bob',
                    property: 'position',
                    keys: [
                        [0, -1.5, 0, 0],
                        [0.5, 1.5, 0, 0],
                    ],
                },
            ],
        };
        const project = await compileProject(p);
        const options = { width: 96, height: 72, fps: 24, length: 0.5 };
        function shoot(name, settings) {
            const out = join(root, name);
            const report = renderMovie(project, out, settings);
            const traced = traceMovie(project, settings);
            const frames = report.frames.map((frame) => {
                const copy = { ...frame };
                delete copy.file;
                return copy;
            });
            assert.deepEqual(frames, traced.frames);
            return report.frames.map((frame) => readFileSync(join(out, frame.file), 'base64'));
        }
        const full = shoot('all', options);
        assert.equal(full.length, 12);
        assert.equal(new Set(full).size, 12);
        const cut = shoot('cut', { ...options, start: 0.25, length: 0.25 });
        assert.deepEqual(cut, full.slice(6));
    }
);

const native = { skip: !process.env.GODOT };
test(
    'recorded and neutral scenes follow the same live rigid body as an uninterrupted trace',
    native,
    async () => {
        const p = emptyProject();
        p.meshes.unit = { kind: 'box', size: [1, 1, 1] };
        p.scenes.main.nodes.crate = {
            mesh: 'unit',
            position: [0, 8, 2],
            body: { kind: 'rigid', shape: 'box', velocity: [1, 0, 0] },
        };
        p.scenes.main.camera = { position: [1, 1, 6], target: [0, 0, 0], follow: 'crate' };
        p.takes = { drop: { scene: 'main', sequence: [{ steps: 20 }] } };
        const compiled = await compileProject(p);
        const reference = traceTake(compiled, 'drop', 1, ['crate']);
        const take = traceMovie(compiled, { take: 'drop', fps: 24 });
        const scene = traceMovie(compiled, { scene: 'main', fps: 24, length: 20 / 60 });
        assert.deepEqual(take.frames, scene.frames);
        assert.deepEqual(take.frames[0].camera.target, [0, 8, 2]);
        for (const frame of take.frames.slice(1)) {
            const xyz = reference.samples[frame.tick - 1].positions.crate;
            assert.deepEqual(frame.camera.target, xyz.map(Math.fround));
        }
        assert.ok(take.frames.at(-1).camera.target[1] < 7.8);
    }
);

test(
    'film camera cannot steer a camera-relative game or skip scene changes across a trimmed take',
    native,
    async () => {
        const p = await compileProject(fixture());
        const truth = traceTake(p, 'run', 1);
        const film = traceMovie(p, { take: 'run', fps: 24, width: 960, height: 756, camera });
        assert.equal(film.frames.length, 24);
        assert.equal(film.frames[0].scene, 'main');
        assert.equal(film.frames[3].scene, 'track');
        for (const frame of film.frames.slice(1)) {
            const expected = truth.samples[frame.tick - 1];
            assert.equal(frame.scene, expected.scene);
            // The trace reporter rounds JSON decimals. Compare the native Vector3.
            assert.ok(Math.abs(frame.time - expected.time) < 1e-10);
            assert.deepEqual(frame.player?.map(Math.fround), expected.player?.map(Math.fround));
        }
        assert.deepEqual(film.frames[0].camera.position, camera[0].position);
        assert.deepEqual(film.frames[12].camera, {
            position: [5, 2, 2],
            target: [0, 1, 1],
            fov: 45,
        });
        assert.deepEqual(film.frames.at(-1).camera.target, camera[1].target);
        const trimmed = traceMovie(p, { take: 'run', start: 0.25, length: 0.5, fps: 24, camera });
        assert.deepEqual(trimmed.frames, film.frames.slice(6, 18));
        const authored = traceMovie(p, { take: 'run', fps: 30 });
        assert.equal(authored.frames[3].scene, 'track');
        assert.equal(authored.frames[3].time, 0);
        assert.equal(authored.frames[3].camera.fov, 51);
        assert.notDeepEqual(authored.frames[3].camera, authored.frames.at(-1).camera);
        assert.deepEqual(authored.frames.at(-1).player, film.frames.at(-1).player);
    }
);

test(
    'a selected scene plays keyed cameras with neutral input, preserving the original orthographic lens',
    native,
    async () => {
        const p = fixture();
        p.scenes.gallery = {
            camera: { position: [0, 0, 8], target: [0, 0, 0], orthographic: 3 },
            nodes: {},
            clips: ['move'],
        };
        p.clips.move = {
            duration: 1,
            tracks: [
                {
                    node: 'camera',
                    property: 'position',
                    keys: [
                        [0, 0, 0, 8],
                        [1, 4, 0, 8],
                    ],
                },
            ],
        };
        const compiled = await compileProject(p);
        const settings = {
            scene: 'gallery',
            start: 0.5,
            length: 0.1,
            fps: 30,
            width: 756,
            height: 960,
        };
        const result = traceMovie(compiled, settings);
        assert.equal(compiled.entry, 'main');
        assert.equal(result.frames.length, 3);
        assert.equal(result.frames[0].scene, 'gallery');
        assert.equal(result.frames[0].tick, 30);
        assert.deepEqual(result.frames[0].camera, {
            position: [2, 0, 8],
            target: [0, 0, 0],
            size: 3,
        });
        assert.ok(result.frames[2].camera.position[0] > 2);
        const custom = traceMovie(compiled, {
            ...settings,
            camera: [{ time: 0, position: [0, 8, 0], target: [0, 0, 0] }],
        });
        assert.deepEqual(custom.frames[0].camera, {
            position: [0, 8, 0],
            target: [0, 0, 0],
            size: 3,
        });
    }
);
