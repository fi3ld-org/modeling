import { mkdtempSync, writeFileSync, rmSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ProjectCompiler } from '../src/compile.ts';
import { MAX_PROJECT_BYTES } from '../src/checks.ts';
import { stillPose } from './pose.mjs';
import { scalar, surface } from './cycles/materials.mjs';
import { instanceWriter } from './cycles/geometry.mjs';
import { camera, pointLamp, lights } from './cycles/lighting.mjs';
import { displayPng } from './cycles/display.mjs';
import { validateFrame } from './cycles/exr.mjs';

function integer(value, max, name) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max)
        throw new Error('Choose ' + name + ' from 1 to ' + max);
    return value;
}

function frameSize(width, height) {
    integer(width, 8192, 'width');
    integer(height, 8192, 'height');
    if (width * height > 16_777_216) throw new Error('Use up to 16 megapixels');
}

function filter(denoise, prefilter) {
    if (
        typeof denoise !== 'boolean' ||
        (prefilter !== undefined && (!denoise || !['accurate', 'fast'].includes(prefilter)))
    )
        throw new Error('Use an accurate or fast prefilter with denoising.');
    return prefilter === 'fast' ? ' denoiser_prefilter="fast"' : '';
}

// The bridge takes compiled data and an observed pose. Projects cannot provide
// XML, node programs, filenames, command arguments, or paths to the renderer.
export function describePose(
    project,
    pose,
    { width, height, denoise = false, prefilter, aperture, focus },
    asset
) {
    frameSize(width, height);
    const stage = project.scenes[pose.scene];
    const env = stage.environment ?? {};
    const parts = new Map(stage.nodes.map((part) => [part.id, part]));
    const targets = new Map();
    const instance = instanceWriter(asset);
    const emit = [];
    let triangles = 0,
        sets = 0;
    const c = pose.camera.matrix.slice(12, 15);
    const f = pose.camera.matrix.slice(8, 11);
    const distances = pose.nodes
        .flatMap((node) => {
            if (!parts.get(node.id).mesh) return [];
            const d = c.reduce((a, x, i) => a + (x - node.matrix[12 + i]) * f[i], 0);
            return d > 0 ? [d] : [];
        })
        .sort((a, b) => a - b);
    const d = distances[Math.floor(distances.length * 0.5)] ?? 1;
    const center = c.map((x, i) => x - f[i] * d);
    const span = Math.max(
        0.01,
        pose.camera.size ?? 2 * d * Math.tan((pose.camera.fov * Math.PI) / 360)
    );
    emit.push(
        '<cycles>',
        '<film exposure="' + scalar(env.exposure ?? 0.9) + '"/>',
        '<integrator max_bounce="7" use_denoise="' +
            denoise +
            '" denoise_use_gpu="false"' +
            filter(denoise, prefilter) +
            '/>',
        camera(pose.camera, width, height, aperture, focus),
        lights(env, center, span, project.panoramas, asset)
    );
    for (const node of pose.nodes) {
        const part = parts.get(node.id);
        if (part.light) emit.push(pointLamp(node, part.light));
        if (!part.mesh) continue;
        const mesh = project.meshes[part.mesh];
        const material = part.material ? project.materials[part.material] : { color: '#ffffff' };
        const map = material.texture ? project.textures[material.texture] : undefined;
        let id = targets.get(part.material);
        if (id === undefined) {
            id = targets.size;
            targets.set(part.material, id);
            emit.push(surface(id, material, map, asset));
        }
        triangles += mesh.indices.length / 3;
        ++sets;
        emit.push(instance(part.mesh, mesh.draw ?? mesh, node, material, map, id));
    }
    emit.push('</cycles>');
    return {
        scene: pose.scene,
        time: pose.time,
        triangles,
        instances: sets,
        materials: targets.size,
        xml: emit.join('\n'),
    };
}

export function renderStill(project, options = {}) {
    const {
        samples = 16,
        width = 1280,
        height = 720,
        denoise = false,
        prefilter,
        device = 'CPU',
        exrOnly = false,
        threads = 4,
        aperture,
        focus,
        ...poseOptions
    } = options;
    frameSize(width, height);
    integer(samples, 4096, 'samples');
    if (typeof exrOnly !== 'boolean') throw new Error('Expected a boolean for exrOnly.');
    integer(threads, 256, 'threads');
    filter(denoise, prefilter);
    if (!['CPU', 'METAL'].includes(device)) throw new Error('Use device CPU or METAL.');
    const start = performance.now();
    const { pose, source: poseSource } = stillPose(project, { ...poseOptions, width, height });
    const posed = performance.now();
    const dir = mkdtempSync(join(tmpdir(), 'modeling-still-'));
    try {
        let bytes = 0;
        const asset = (name, payload) => {
            if (!/^(?:g\d+\.xml|t\d+(?:base|norm|orm)\.png|sky\.hdr|scene\.xml)$/.test(name))
                throw new Error('Invalid local asset');
            bytes += payload.length;
            if (bytes > 384 * 1024 * 1024)
                throw new Error('Reduce geometry or texture levels for this frame');
            writeFileSync(join(dir, name), payload, { flag: 'wx' });
        };
        const { xml, ...stats } = describePose(
            project,
            pose,
            { width, height, denoise, prefilter, aperture, focus },
            asset
        );
        asset('scene.xml', xml);
        const prepared = performance.now();
        const result = spawnSync(
            process.env.CYCLES || 'cycles',
            [
                '--device',
                device,
                '--background',
                '--quiet',
                '--width',
                String(width),
                '--height',
                String(height),
                '--threads',
                String(threads),
                '--samples',
                String(samples),
                '--output',
                'frame.exr',
                'scene.xml',
            ],
            { cwd: dir, encoding: 'utf8', timeout: 900_000 }
        );
        if (result.error) throw result.error;
        const log = result.stdout + '\n' + result.stderr;
        if (
            result.status !== 0 ||
            /\b(error|fatal)\b|unknown (?:shader|input socket|output socket)/i.test(log)
        )
            throw new Error('Cycles failed. ' + log.slice(-1500));
        const finished = performance.now();
        const file = join(dir, 'frame.exr');
        if (statSync(file).size > 65536 + 16 * height * (width + 1))
            throw new Error('Unexpected EXR size');
        const exr = readFileSync(file);
        const tone = project.scenes[pose.scene].environment?.tone ?? 'filmic';
        if (exrOnly) validateFrame(exr, width, height);
        const png = exrOnly ? null : displayPng(exr, width, height, tone);
        const end = performance.now();
        return {
            png,
            exr,
            report: {
                ...stats,
                width,
                height,
                samples,
                denoise,
                device,
                ...(denoise && { prefilter: prefilter ?? 'accurate' }),
                threads,
                poseSource,
                poseMs: posed - start,
                prepareMs: prepared - posed,
                renderMs: finished - prepared,
                displayMs: end - finished,
                tone,
                aperture,
                focus,
                exrBytes: exr.length,
                bytes,
                outputBytes: (png ?? exr).length,
            },
        };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

async function main() {
    const flags = [
        'scene',
        'time',
        'take',
        'tick',
        'width',
        'height',
        'samples',
        'threads',
        'device',
        'prefilter',
        'aperture',
        'focus',
    ];
    const {
        values,
        positionals: [input, output, ...rest],
    } = parseArgs({
        allowPositionals: true,
        options: {
            ...Object.fromEntries(flags.map((f) => [f, { type: 'string' }])),
            denoise: { type: 'boolean' },
        },
    });
    if (
        !input ||
        !output ||
        !/\.(?:png|exr)$/.test(output) ||
        rest.length ||
        statSync(input).size > MAX_PROJECT_BYTES
    )
        throw new Error(
            'Usage: node scripts/still.mjs FILE.simulation OUTPUT.png|OUTPUT.exr [--scene ID --time SECONDS | --take ID --tick N] [--width N --height N --samples N --threads N --device CPU|METAL --denoise --prefilter accurate|fast --aperture RADIUS --focus DISTANCE]'
        );
    const settings = Object.fromEntries(
        Object.entries(values).map(([k, v]) => [
            k,
            ['scene', 'take', 'denoise', 'device', 'prefilter'].includes(k) ? v : Number(v),
        ])
    );
    const start = performance.now();
    const project = await new ProjectCompiler().compile(readFileSync(input, 'utf8'));
    const compileMs = performance.now() - start;
    const { png, exr, report } = renderStill(project, {
        ...settings,
        exrOnly: output.endsWith('.exr'),
    });
    writeFileSync(output, png ?? exr, { flag: 'wx' });
    process.stdout.write(JSON.stringify({ compileMs, ...report }) + '\n');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
