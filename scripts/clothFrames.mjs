import childProcess from 'node:child_process';
import { copyFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { endianness, tmpdir } from 'node:os';
import { join } from 'node:path';
import { check, only, reference } from '../src/checks.ts';
import { MAX_FABRIC_VERTICES } from '../src/fabric.ts';
import { MAX_CLOTH_FRAMES, MAX_CLOTH_SAMPLES, MAX_CLOTH_TRACKS } from '../src/gltf/clothLimits.ts';
import { packProject } from '../src/pack.ts';
import { stagePlayer } from './player.mjs';

function grid(mesh) {
    const m = mesh.draw ?? mesh;
    const count = m.positions?.length / 3;
    check(
        Number.isInteger(count) &&
            count >= 4 &&
            count <= 1024 &&
            mesh.positions?.length === 3 * count,
        'cloth mesh vertex count'
    );
    function channel(values, size) {
        check(values?.length === size, 'cloth mesh channel length');
        for (let i = 0; i < size; i++)
            check(
                Number.isFinite(values[i]) && Number.isFinite(Math.fround(values[i])),
                'non-finite cloth mesh'
            );
    }
    channel(m.positions, count * 3);
    channel(m.normals, count * 3);
    channel(m.uvs, count * 2);
    if (m.tangents) channel(m.tangents, count * 4);
    // The solver and the exported frame must refer to the same grid, even
    // when the renderer has prepared a separate mesh for tangent seams.
    const columns = m.indices?.[5];
    check(
        Number.isInteger(columns) &&
            columns >= 2 &&
            columns < count &&
            count % columns === 0 &&
            m.indices.length === 6 * (columns - 1) * (count / columns - 1),
        'cloth mesh grid'
    );
    let k = 0;
    for (let a = 0; a < count - columns; a++) {
        if ((a + 1) % columns === 0) continue;
        const c = a + columns + 1;
        for (const i of [a, a + 1, c, a, c, c - 1])
            check(m.indices[k++] === i, 'cloth mesh grid order');
    }
    return count;
}

function plan(project, options) {
    only(options, 'scene ticks', 'cloth capture');
    const { scene, ticks } = options;
    check(
        Array.isArray(ticks) &&
            ticks.length > 0 &&
            ticks.length <= MAX_CLOTH_FRAMES &&
            ticks[0] === 0,
        'cloth ticks must start at zero and include at most ' + MAX_CLOTH_FRAMES + ' samples'
    );
    for (let i = 0; i < ticks.length; i++)
        check(
            Number.isInteger(ticks[i]) && ticks[i] <= 14400 && (!i || ticks[i] > ticks[i - 1]),
            'cloth ticks must increase in whole steps through 14400'
        );
    const stage = reference(scene, project.scenes, 'cloth scene');
    check(
        !stage.game && !Object.keys(stage.cues ?? {}).length,
        'cloth capture cannot include games or cues'
    );
    const tracks = [];
    const ids = new Set();
    let vertices = 0;
    let bytes = 0;
    for (const node of stage.nodes) {
        check(
            typeof node.id === 'string' && node.id.length > 0 && !ids.has(node.id),
            'cloth scene node ID'
        );
        ids.add(node.id);
        if (!node.fabric) continue;
        check(
            tracks.length < MAX_CLOTH_TRACKS,
            'cloth capture allows at most ' + MAX_CLOTH_TRACKS + ' tracks'
        );
        const mesh = reference(node.mesh, project.meshes, 'cloth mesh');
        const count = grid(mesh);
        const material =
            node.material && reference(node.material, project.materials, 'cloth material');
        const map =
            material?.texture && reference(material.texture, project.textures, 'cloth texture');
        const base = map?.normal ? (mesh.draw ?? mesh).tangents : undefined;
        if (map?.normal) {
            check(base, 'missing cloth tangents');
            for (let i = 3; i < base.length; i += 4)
                check(Math.abs(base[i]) === 1, 'invalid cloth tangent sign');
        }
        vertices += count;
        bytes += count * (base ? 10 : 6) * 4;
        tracks.push({ id: node.id, vertices: count, base });
    }
    check(tracks.length, 'cloth capture needs fabric');
    check(
        vertices <= MAX_FABRIC_VERTICES && vertices * ticks.length <= MAX_CLOTH_SAMPLES,
        'cloth sample budget'
    );
    return { scene, ticks: [...ticks], tracks, bytes: bytes * ticks.length };
}

function readCloth(dir, { scene, ticks, tracks, bytes }) {
    const manifest = join(dir, 'cloth-result.json');
    const bin = join(dir, 'cloth-samples.bin');
    const header = lstatSync(manifest),
        body = lstatSync(bin);
    check(
        header.isFile() && header.size <= 65536 && body.isFile() && body.size === bytes,
        'unexpected cloth output size'
    );
    const result = JSON.parse(readFileSync(manifest, 'utf8'));
    check(
        result?.scene === scene &&
            Array.isArray(result.ticks) &&
            result.ticks.length === ticks.length &&
            ticks.every((v, i) => result.ticks[i] === v),
        'cloth tick order'
    );
    check(
        Array.isArray(result.tracks) &&
            result.tracks.length === tracks.length &&
            tracks.every(
                ({ id, vertices, base }, i) =>
                    result.tracks[i]?.id === id &&
                    result.tracks[i].vertices === vertices &&
                    result.tracks[i].mapped === !!base
            ),
        'cloth track order or vertex count'
    );
    const data = readFileSync(bin);
    check(data.length === bytes, 'incorrect cloth byte count');
    if (endianness() !== 'LE') data.swap32();
    const samples = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
    for (let i = 0; i < samples.length; i++)
        check(Number.isFinite(samples[i]), 'non-finite cloth sample');

    // The player streams one tick at a time. Return contiguous channels per
    // instance so each track can be compressed independently.
    const output = tracks.map(({ id, vertices, base }) => ({
        id,
        positions: new Float32Array(3 * vertices * ticks.length),
        normals: new Float32Array(3 * vertices * ticks.length),
        ...(base && { tangents: new Float32Array(3 * vertices * ticks.length), signChanges: 0 }),
    }));
    let start = 0;
    for (let i = 0; i < ticks.length; i++) {
        for (let j = 0; j < tracks.length; j++) {
            const size = tracks[j].vertices * 3;
            const { positions, normals } = output[j];
            positions.set(samples.subarray(start, start + size), i * size);
            normals.set(samples.subarray(start + size, start + 2 * size), i * size);
            start += 2 * size;
            // glTF morph targets carry tangent XYZ. Handedness is fixed
            // per vertex, so report samples whose sign cannot round-trip.
            if (tracks[j].base) {
                const out = output[j];
                let at = i * size;
                for (let k = 3; k < tracks[j].base.length; k += 4) {
                    out.tangents[at++] = samples[start++];
                    out.tangents[at++] = samples[start++];
                    out.tangents[at++] = samples[start++];
                    const sign = samples[start++];
                    check(Math.abs(sign) === 1, 'invalid cloth sample tangent sign');
                    if (sign !== tracks[j].base[k]) out.signChanges++;
                }
            }
        }
    }
    return { ticks, tracks: output };
}

/** Absolute local XYZ positions and normals in draw-vertex order at the
 * requested 60 Hz physics ticks. Includes hidden cloth and repeated models.
 * Normal-mapped tracks include tangent XYZ and a count of vertex samples
 * that differ from the authored tangent sign. */
export function captureCloth(project, options) {
    const request = plan(project, options);
    const { scene, ticks } = request;
    const dir = mkdtempSync(join(tmpdir(), 'modeling-cloth-'));
    try {
        const data = packProject({
            ...project,
            entry: scene,
            scenes: { [scene]: project.scenes[scene] },
            takes: undefined,
        });
        stagePlayer(dir, data);
        copyFileSync(new URL('./clothFrames.gd', import.meta.url), join(dir, 'clothFrames.gd'));
        writeFileSync(join(dir, 'cloth-options.json'), JSON.stringify({ scene, ticks }), {
            flag: 'wx',
        });
        const run = childProcess.spawnSync(
            process.env.GODOT || 'godot',
            [
                '--headless',
                '--path',
                dir,
                '--fixed-fps',
                '60',
                '--quit-after',
                String(ticks.at(-1) + 120),
                '--log-file',
                join(dir, 'cloth.log'),
                '--script',
                'res://clothFrames.gd',
            ],
            // Sparse schedules still integrate all intervening physics ticks.
            { encoding: 'utf8', timeout: 360_000 }
        );
        if (run.error) throw run.error;
        const logs = run.stdout + '\n' + run.stderr;
        if (run.status !== 0 || /SCRIPT ERROR|ERROR:|failed to load/i.test(logs))
            throw new Error('Godot cloth capture failed. ' + logs.slice(-1400));
        return readCloth(dir, request);
    } finally {
        rmSync(dir, { recursive: true });
    }
}
