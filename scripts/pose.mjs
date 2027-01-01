import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { endianness, tmpdir } from 'node:os';
import { join } from 'node:path';
import { packProject, validateTakes } from '../src/index.ts';
import { without } from '../src/checks.ts';
import { stagePlayer } from './player.mjs';
import { staticPose } from './staticPose.mjs';

function request(project, options) {
    if (
        !options ||
        typeof options !== 'object' ||
        Object.getPrototypeOf(options) !== Object.prototype ||
        Object.keys(options).some(
            (k) => !['scene', 'time', 'take', 'tick', 'width', 'height'].includes(k)
        )
    )
        throw new Error('Invalid pose options');
    const { width = 1280, height = 720, take } = options;
    for (const n of [width, height])
        if (!Number.isInteger(n) || n < 1 || n > 16384)
            throw new Error('Pose width and height expect whole pixels from 1 to 16384');
    // Validate the full library before sending just the requested take.
    const takes = project.takes ?? {};
    validateTakes(takes, project.scenes);
    if (take !== undefined) {
        if (options.scene !== undefined || options.time !== undefined)
            throw new Error('A saved take sets the scene and time');
        if (typeof take !== 'string' || !Object.hasOwn(takes, take))
            throw new Error('Choose a saved take');
        const total = takes[take].sequence.reduce((sum, input) => sum + input.steps, 0);
        const tick = options.tick === undefined ? total : options.tick;
        if (!Number.isInteger(tick) || tick < 0 || tick > total)
            throw new Error('Pose tick must be an integer within the saved take');
        return { width, height, take, tick };
    }
    if (options.tick !== undefined) throw new Error('A pose tick requires a saved take');
    const { scene = project.entry, time = 0 } = options;
    if (typeof scene !== 'string' || !Object.hasOwn(project.scenes, scene))
        throw new Error('Unknown pose scene');
    if (!Number.isFinite(time) || time < 0 || time > 86400)
        throw new Error('Pose time must be between 0 and 86400 seconds');
    return { width, height, scene, time };
}

// The renderer reads the full meshes and maps directly from the compiled
// project. The headless player needs every transform, but geometry only for
// collisions and deformations. Water parameters also drive the sail controller.
export function poseProject(project, config) {
    const take = config.take === undefined ? undefined : project.takes[config.take];
    const entry = take?.scene ?? config.scene;
    const pending = new Set([entry]);
    const scenes = Object.create(null);
    const materials = Object.create(null);
    const meshes = Object.create(null);
    for (const id of pending) {
        const scene = project.scenes[id];
        // Scrubbing never fires a cue. Replays can follow chains and cycles.
        if (take) {
            for (const cue of Object.values(scene.cues ?? {})) if (cue.next) pending.add(cue.next);
        }
        const nodes = scene.nodes.map((node) => {
            const n = { ...node };
            if (!(n.body || n.joints || n.fabric || n.morph)) delete n.mesh;
            if (n.mesh) meshes[n.mesh] = project.meshes[n.mesh];
            if (n.morph) for (const key of n.morph.targets) meshes[key] = project.meshes[key];
            if (n.material && project.materials[n.material].water)
                materials[n.material] = project.materials[n.material];
            else delete n.material;
            return n;
        });
        scenes[id] = { ...scene, nodes };
        // A pose needs gravity, never the light probe. Remove only its
        // references on a private copy, including scenes reached by cues.
        if (scene.environment?.panorama !== undefined)
            scenes[id].environment = without(
                scene.environment,
                'panorama',
                'skyEnergy',
                'skyRotation'
            );
    }
    return packProject({
        entry,
        scenes,
        materials,
        meshes,
        textures: {},
        ...(take && { takes: { [config.take]: take } }),
    });
}

function matrix(m) {
    return (
        Array.isArray(m) &&
        m.length === 16 &&
        m.every(Number.isFinite) &&
        m[3] === 0 &&
        m[7] === 0 &&
        m[11] === 0 &&
        m[15] === 1
    );
}

function readPose(dir, project, options) {
    const { scene, time, camera, nodes, tick } = JSON.parse(
        readFileSync(join(dir, 'pose-result.json'), 'utf8')
    );
    if (
        typeof scene !== 'string' ||
        !Object.hasOwn(project.scenes, scene) ||
        tick !== options.tick ||
        !Number.isFinite(time) ||
        time < 0 ||
        (!options.take && (scene !== options.scene || Math.abs(time - options.time) > 1e-8)) ||
        !matrix(camera?.matrix) ||
        !Number.isFinite(camera.fov) ||
        camera.fov <= 0 ||
        camera.fov >= 180 ||
        (camera.size !== undefined && (!Number.isFinite(camera.size) || camera.size <= 0)) ||
        !Array.isArray(nodes)
    )
        throw new Error('Incomplete camera or scene pose');
    const data = readFileSync(join(dir, 'pose-data.bin'));
    if (endianness() !== 'LE') data.swap32();
    let cursor = 0;
    function channel(count) {
        const begin = data.byteOffset + cursor;
        cursor += count * 4;
        if (cursor > data.length) throw new Error('Truncated pose channel');
        const values = new Float32Array(data.buffer.slice(begin, data.byteOffset + cursor));
        if (!values.every(Number.isFinite)) throw new Error('Non-finite pose channel');
        return values;
    }
    // Visible nodes form a subsequence of the original compiled stage. Draw meshes
    // may carry additional vertices where tangent space splits at a mirrored seam.
    const parts = project.scenes[scene].nodes;
    let index = 0;
    for (const node of nodes) {
        while (index < parts.length && parts[index].id !== node.id) index++;
        const part = parts[index++];
        if (!part || !matrix(node.matrix)) throw new Error('Invalid pose node');
        if (part.joints || part.morph || part.fabric) {
            const mesh = project.meshes[part.mesh];
            const count = (mesh.draw ?? mesh).positions.length;
            if (node.vertices !== count / 3)
                throw new Error('Missing or inconsistent posed vertices');
            node.positions = channel(count);
            node.normals = channel(count);
            delete node.vertices;
        } else if (node.vertices !== undefined) throw new Error('Unexpected posed vertices');
    }
    if (cursor !== data.length) throw new Error('Unexpected pose data');
    return { scene, time, camera, nodes };
}

/** Snapshot an authored frame or a saved replay tick. Matrices are column-major,
 * in Godot coordinates. Local deformation channels use the compiled draw ordering. */
export function capturePose(project, options = {}) {
    return playerPose(project, request(project, options));
}

/** Optimize only offline stills. Reference captures always use the player. */
export function stillPose(project, options = {}) {
    const config = request(project, options);
    const pose = staticPose(project, config);
    return pose
        ? { pose, source: 'static' }
        : { pose: playerPose(project, config), source: 'godot' };
}

function playerPose(project, config) {
    const dir = mkdtempSync(join(tmpdir(), 'modeling-pose-'));
    try {
        stagePlayer(dir, poseProject(project, config), config.take);
        copyFileSync(new URL('./pose.gd', import.meta.url), join(dir, 'pose.gd'));
        writeFileSync(join(dir, 'pose-options.json'), JSON.stringify(config), { flag: 'wx' });
        const run = spawnSync(
            process.env.GODOT || 'godot',
            [
                '--headless',
                '--path',
                dir,
                '--fixed-fps',
                '60',
                '--quit-after',
                String((config.tick ?? 0) + 120),
                '--log-file',
                join(dir, 'pose.log'),
                '--script',
                'res://pose.gd',
            ],
            { encoding: 'utf8', timeout: 180000 }
        );
        if (run.error) throw run.error;
        const logs = run.stdout + '\n' + run.stderr;
        if (run.status !== 0 || /SCRIPT ERROR|ERROR:|failed to load/i.test(logs))
            throw new Error('Godot pose failed. ' + logs.slice(-1400));
        return readPose(dir, project, config);
    } finally {
        rmSync(dir, { recursive: true });
    }
}
