import { spawnSync } from 'node:child_process';
import {
    copyFileSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmdirSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { packProject } from '../src/pack.ts';
import { MAX_PROJECT_BYTES } from '../src/checks.ts';
import { stagePlayer } from './player.mjs';
import { moviePlan } from './moviePlan.mjs';

const help = `node scripts/movie.mjs <example | input.simulation> --out <new-directory>
  [--scene ID | --take ID] [--fps 24] [--start 0] [--length SECONDS]
  [--width 1280 --height 720] [--camera keys.json]

Writes frame-000000.png onward and manifest.json. Needs graphical Godot 4
($GODOT or godot), even though the film uses a separate offscreen viewport.
Headless Godot has no pixels. On some hosts a small window may still appear.
All physics runs at 60 Hz from tick 0. Output instants start at --start seconds
and stop before start + length. Each captures the closest tick (ties round up).
A take defaults to the remaining recording, a scene to 3 s of neutral input.
Use 1..60 integer fps, up to 240 s, 16..4096 px per side, 4096 × 2160 total
pixels per frame and 1.2 billion pixels for the whole sequence.

The original camera keeps its vertical field of view or orthographic height.
Changing aspect changes horizontal coverage. Optional JSON film camera:
[{"time":0,"position":[5,2,6],"target":[0,1,0],"fov":55}]
Use 1..128 keys at increasing absolute times in seconds. Position and target
are world coordinates within ±10000. Values interpolate linearly, holding the
ends. Keep the eye away from the target. Include vertical fov (5..145 degrees)
on every key to force perspective, or omit it throughout to retain the scene
lens. This camera never steers the player. No audio or video encoder required.

Optional MP4 conversion for --out frames --fps 24 (match your chosen fps):
ffmpeg -n -framerate 24 -start_number 0 -i frames/frame-%06d.png -vf "pad=ceil(iw/2)*2:ceil(ih/2)*2" -c:v libx264 -crf 18 -pix_fmt yuv420p -movflags +faststart film.mp4`;

function frameName(index) {
    return 'frame-' + String(index).padStart(6, '0') + '.png';
}

function point(v) {
    return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
}

function readFrames(dir, project, plan) {
    const frames = JSON.parse(readFileSync(join(dir, 'movie-result.json'), 'utf8'));
    if (!Array.isArray(frames) || frames.length !== plan.ticks.length)
        throw new Error('Incomplete movie recording');
    for (const [i, frame] of frames.entries()) {
        const { at, tick, scene, time, camera, player } = frame;
        if (
            !Number.isFinite(at) ||
            Math.abs(at - (plan.start + i / plan.fps)) > 1e-8 ||
            tick !== plan.ticks[i] ||
            typeof scene !== 'string' ||
            !Object.hasOwn(project.scenes, scene) ||
            !Number.isFinite(time) ||
            time < 0 ||
            time > tick / plan.hz + 1e-6 ||
            !point(camera?.position) ||
            !point(camera.target) ||
            !(
                (Number.isFinite(camera.size) && camera.size > 0) ||
                (Number.isFinite(camera.fov) && camera.fov > 0 && camera.fov < 180)
            ) ||
            (player !== undefined && !point(player))
        )
            throw new Error('Invalid movie pose at sample ' + i);
    }
    return frames;
}

function copyFrame(dir, out, name, { width, height }) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size < 57 || stat.size > width * height * 5 + 65536)
        throw new Error('Unexpected image for ' + name);
    const png = readFileSync(path);
    if (
        png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
        png.toString('ascii', 12, 16) !== 'IHDR' ||
        png.readUInt32BE(16) !== width ||
        png.readUInt32BE(20) !== height ||
        png.toString('hex', png.length - 8) !== '49454e44ae426082'
    )
        throw new Error('Inconsistent PNG frame ' + name);
    writeFileSync(join(out, name), png, { flag: 'wx' });
    unlinkSync(path);
}

// Godot sees only its private trusted project. No output paths, engine flags
// or executable content come from the Simulation or the film keys.
function run(project, plan, out) {
    const trace = out === undefined;
    const dir = mkdtempSync(join(tmpdir(), 'modeling-movie-'));
    try {
        stagePlayer(dir, packProject({ ...project, entry: plan.scene }), plan.take);
        copyFileSync(new URL('./movie.gd', import.meta.url), join(dir, 'movie.gd'));
        writeFileSync(join(dir, 'movie-options.json'), JSON.stringify({ ...plan, trace }), {
            flag: 'wx',
        });
        if (!trace)
            writeFileSync(
                join(dir, 'override.cfg'),
                `[display]
window/size/borderless=true
window/size/no_focus=true
window/size/transparent=true
window/per_pixel_transparency/allowed=true
`,
                { flag: 'wx' }
            );
        const result = spawnSync(
            process.env.GODOT || 'godot',
            [
                ...(trace
                    ? ['--headless']
                    : [
                          '--single-window',
                          '--resolution',
                          '16x16',
                          '--position',
                          '-32000,-32000',
                          '--audio-driver',
                          'Dummy',
                          '--disable-vsync',
                      ]),
                '--path',
                dir,
                '--fixed-fps',
                '60',
                '--quit-after',
                String(plan.ticks.at(-1) + 120),
                '--log-file',
                join(dir, 'movie.log'),
                '--script',
                'res://movie.gd',
            ],
            { encoding: 'utf8', timeout: trace ? 180_000 : 900_000 }
        );
        if (result.error) throw result.error;
        const log = result.stdout + '\n' + result.stderr;
        if (result.status !== 0 || /SCRIPT ERROR|ERROR:|failed to load/i.test(log))
            throw new Error('Godot movie failed. ' + log.slice(-1400));
        const frames = readFrames(dir, project, plan);
        const { scene, take, width, height, hz, fps, start, length } = plan;
        const manifest = {
            scene,
            ...(take && { take }),
            width,
            height,
            hz,
            fps,
            start,
            length,
            frames,
        };
        if (!trace) {
            for (const [i, frame] of frames.entries()) {
                frame.file = frameName(i);
                copyFrame(dir, out, frame.file, plan);
            }
            writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest) + '\n', {
                flag: 'wx',
            });
        }
        return manifest;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** Rehearse exactly the same poses without a display or any PNG output. */
export function traceMovie(project, options = {}) {
    return run(project, moviePlan(project, options));
}

/** Reserve the destination before starting Godot. A manifest is written last,
 * so a partial copy after a disk error is never presented as a complete film. */
export function renderMovie(project, out, options = {}) {
    const plan = moviePlan(project, options);
    if (typeof out !== 'string' || !out.trim()) throw new Error('Choose a new movie directory');
    out = resolve(out);
    mkdirSync(out, { mode: 0o700 });
    try {
        return run(project, plan, out);
    } catch (error) {
        // Never recursively delete a user-selected path or any concurrent files.
        try {
            rmdirSync(out);
        } catch {
            /* Leave non-empty directories intact. */
        }
        throw error;
    }
}

function text(path, limit) {
    const info = statSync(path);
    if (!info.isFile() || info.size > limit) throw new Error('Expected a bounded movie input file');
    return readFileSync(path, 'utf8');
}

async function main() {
    const flags = ['out', 'scene', 'take', 'start', 'length', 'fps', 'width', 'height', 'camera'];
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            ...Object.fromEntries(flags.map((k) => [k, { type: 'string' }])),
            help: { type: 'boolean' },
        },
    });
    if (values.help) return console.log(help);
    if (positionals.length !== 1 || !values.out) throw new Error(help);
    const { out, ...options } = values;
    for (const k of ['start', 'length', 'fps', 'width', 'height']) {
        if (options[k] === undefined) continue;
        if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(options[k]))
            throw new Error('Expected a number for --' + k);
        options[k] = Number(options[k]);
    }
    if (options.camera !== undefined) options.camera = JSON.parse(text(options.camera, 65536));
    const input = positionals[0];
    const { example, labs } = await import('../examples/index.ts');
    const { ProjectCompiler } = await import('../src/compile.ts');
    const project = await new ProjectCompiler().compile(
        labs.includes(input) ? example(input) : text(input, MAX_PROJECT_BYTES)
    );
    const { frames, ...report } = renderMovie(project, out, options);
    console.log(JSON.stringify({ ...report, frames: frames.length }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
