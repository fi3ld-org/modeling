import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { example, labs } from '../examples/index.ts';
import { stagePlayer } from './player.mjs';
import { traceTake } from './trace.mjs';
import { compileProject, exportGlb, inspectMesh, packProject, readProject } from '../src/index.ts';

const { values, positionals } = parseArgs({
    options: {
        play: { type: 'boolean' },
        file: { type: 'string' },
        glb: { type: 'string' },
        'sample-rate': { type: 'string' },
        'motion-duration': { type: 'string' },
        scene: { type: 'string' },
        take: { type: 'string' },
        trace: { type: 'boolean' },
        every: { type: 'string' },
        track: { type: 'string', multiple: true },
        mesh: { type: 'string' },
        help: { type: 'boolean' },
    },
    allowPositionals: true,
});
if (values.help || positionals.length !== 1) {
    console.log(
        'node scripts/scene.mjs <example | input.simulation> [--play] [--scene id | --take id] [--mesh id] [--file new.simulation] [--glb new.glb]'
    );
    console.log('Examples', labs.join(', '));
    console.log(
        'GLB only: [--sample-rate 1..240] [--motion-duration 0.001..240] Bake timed motion and looping clips from zero for this many seconds (default 120 Hz).'
    );
    console.log(
        'node scripts/scene.mjs <input.simulation> --trace --take id [--every ticks] [--track part/path]'
    );
    process.exit(values.help ? 0 : 1);
}
const input = positionals[0];
const rate = values['sample-rate'],
    duration = values['motion-duration'];
if ((rate !== undefined || duration !== undefined) && !values.glb)
    throw new Error('--sample-rate and --motion-duration require --glb');
if (!values.trace && (values.every !== undefined || values.track !== undefined))
    throw new Error('--every and --track require --trace');
if (
    values.trace &&
    (values.play ||
        values.scene !== undefined ||
        values.mesh !== undefined ||
        values.file !== undefined ||
        values.glb !== undefined)
)
    throw new Error('Use --trace with one saved take and no other output options');
if (values.every !== undefined && !/^[1-9][0-9]{0,3}$/.test(values.every))
    throw new Error('Invalid --every');
const source = labs.includes(input) ? example(input) : readProject(readFileSync(input, 'utf8'));
const project = await compileProject(source);
if (values.trace) {
    const result = traceTake(project, values.take, Number(values.every ?? 1), values.track);
    console.log(JSON.stringify(result));
} else run();

function run() {
    if (values.take !== undefined) {
        if (!values.play || values.scene !== undefined || values.glb !== undefined)
            throw new Error('Use --take with --play alone.');
        if (!Object.hasOwn(project.takes ?? {}, values.take))
            throw new Error('Unknown take ' + values.take);
    }
    const scene =
        values.take !== undefined
            ? project.takes[values.take].scene
            : (values.scene ?? project.entry);
    if (!Object.hasOwn(project.scenes, scene)) throw new Error('Unknown scene ' + scene);
    console.log(
        JSON.stringify({
            entry: project.entry,
            scenes: Object.keys(project.scenes),
            ...(project.takes && { takes: Object.keys(project.takes) }),
            selected: scene,
            nodes: project.scenes[scene].nodes.length,
            meshes: Object.keys(project.meshes).length,
            triangles: Object.values(project.meshes).reduce(
                (count, mesh) => count + mesh.indices.length / 3,
                0
            ),
        })
    );
    if (values.mesh) {
        if (!Object.hasOwn(project.meshes, values.mesh))
            throw new Error('Unknown mesh ' + values.mesh);
        console.log(JSON.stringify(inspectMesh(project.meshes[values.mesh])));
    }
    if (values.file) writeFileSync(values.file, JSON.stringify(source), { flag: 'wx' });
    if (values.glb) {
        const bytes = exportGlb(project, scene, {
            sampleRate: rate === undefined ? undefined : Number(rate),
            motionDuration: duration === undefined ? undefined : Number(duration),
        });
        writeFileSync(values.glb, bytes, { flag: 'wx' });
    }
    if (values.play) {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-player-'));
        try {
            stagePlayer(
                dir,
                packProject({ ...project, entry: values.scene ?? project.entry }),
                values.take
            );
            const player = spawnSync(process.env.GODOT || 'godot', ['--path', dir], {
                stdio: 'inherit',
            });
            if (player.error) throw player.error;
            process.exitCode = player.status ?? 1;
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }
}
