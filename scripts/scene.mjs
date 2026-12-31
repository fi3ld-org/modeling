import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { example, labs } from '../examples/index.ts';
import { stagePlayer } from './player.mjs';
import { compileProject, exportGlb, inspectMesh, packProject, readProject } from '../src/index.ts';

const { values, positionals } = parseArgs({
    options: {
        play: { type: 'boolean' },
        file: { type: 'string' },
        glb: { type: 'string' },
        scene: { type: 'string' },
        take: { type: 'string' },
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
    process.exit(values.help ? 0 : 1);
}
const input = positionals[0];
const source = labs.includes(input) ? example(input) : readProject(readFileSync(input, 'utf8'));
const project = await compileProject(source);
if (values.take !== undefined) {
    if (!values.play || values.scene !== undefined || values.glb !== undefined)
        throw new Error('Use --take with --play alone.');
    if (!Object.hasOwn(project.takes ?? {}, values.take))
        throw new Error('Unknown take ' + values.take);
}
const scene =
    values.take !== undefined ? project.takes[values.take].scene : (values.scene ?? project.entry);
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
    if (!Object.hasOwn(project.meshes, values.mesh)) throw new Error('Unknown mesh ' + values.mesh);
    console.log(JSON.stringify(inspectMesh(project.meshes[values.mesh])));
}
if (values.file) writeFileSync(values.file, JSON.stringify(source), { flag: 'wx' });
if (values.glb) writeFileSync(values.glb, exportGlb(project, scene), { flag: 'wx' });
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
