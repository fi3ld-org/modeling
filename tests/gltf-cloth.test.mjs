import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProject, emptyProject, exportGlb } from '../src/index.ts';
import { captureCloth } from '../scripts/clothFrames.mjs';

function flags(normal = false) {
    const p = emptyProject();
    p.meshes.flag = { kind: 'plane', size: [1, 1], segments: 2, rings: 2 };
    p.meshes.base = { kind: 'box', size: [1, 1, 1] };
    if (normal) {
        p.textures.yarn = {
            kind: 'finish',
            size: 32,
            colors: ['#B13C40', '#613133'],
            finish: { kind: 'brushed' },
        };
        p.materials.silk = { color: '#ffffff', texture: 'yarn' };
    }
    const flag = {
        mesh: 'flag',
        fabric: { pins: [0, 1, 2], wind: [0, 1, 2], gust: 0.5 },
        ...(normal && { material: 'silk' }),
    };
    p.scenes.main.nodes = {
        mast: {
            mesh: 'base',
            motion: [{ property: 'rotation', wave: 'spin', period: 3, amount: [0, 1, 0] }],
        },
        banner: { ...flag, parent: 'mast' },
        other: { ...flag, position: [1, 0, 1] },
        rigid: { mesh: 'flag' },
    };
    return p;
}

const ticks = [0, 1, 4, 8];
const options = { motionDuration: 8 / 60 };
function recorded(compiled) {
    const base = compiled.meshes.flag.draw ?? compiled.meshes.flag;
    const frames = (array, delta) =>
        Float32Array.from(ticks.flatMap((t) => array.map((x, i) => x + delta(t, i))));
    const tracks = ['banner', 'other'].map((id, j) => ({
        id,
        positions: frames(base.positions, (t, i) => (i === 17 ? t * (j ? 0.03 : -0.02) : 0)),
        normals: frames(base.normals, () => 0),
        ...(base.tangents && {
            tangents: frames(
                Array.from(base.tangents).filter((_, i) => i % 4 !== 3),
                () => 0
            ),
            signChanges: 0,
        }),
    }));
    return { ticks, tracks };
}

// Read actual binary accessors independently, including a sparse sampler
// with no base buffer. Only decode the small fixture arrays used here.
function decode(bytes) {
    const data = Buffer.from(bytes);
    const end = 20 + data.readUInt32LE(12);
    const json = JSON.parse(data.subarray(20, end).toString());
    const offset = (id) => end + 8 + json.bufferViews[id].byteOffset;
    function values(index) {
        const a = json.accessors[index];
        assert.equal(a.componentType, 5126);
        const length = a.count * { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type];
        assert.ok(length > 0 && length < 100000);
        if (!a.sparse)
            return Array.from({ length }, (_, i) => data.readFloatLE(offset(a.bufferView) + 4 * i));
        assert.equal(a.bufferView, undefined);
        assert.equal(a.sparse.indices.componentType, 5125);
        const out = Array(length).fill(0);
        let prev = -1;
        for (let i = 0; i < a.sparse.count; i++) {
            const j = data.readUInt32LE(offset(a.sparse.indices.bufferView) + 4 * i);
            assert.ok(j > prev && j < out.length);
            prev = j;
            out[j] = data.readFloatLE(offset(a.sparse.values.bufferView) + 4 * i);
        }
        return out;
    }
    return { json, values };
}

function verify(bytes, cloth) {
    const { json, values } = decode(bytes);
    const animation = json.animations[0];
    const parts = animation.channels.filter((c) => c.target.path === 'weights');
    assert.equal(parts.length, cloth.tracks.length);
    assert.ok(animation.channels.some((c) => c.target.path === 'rotation'));
    assert.equal(
        new Set(
            ['banner', 'other', 'rigid'].map((id) => json.nodes.find((n) => n.name === id).mesh)
        ).size,
        3
    );
    const samplers = [];
    for (const track of cloth.tracks) {
        const part = parts.find((c) => json.nodes[c.target.node].name === track.id);
        const node = json.nodes[part.target.node];
        const primitive = json.meshes[node.mesh].primitives[0];
        const sampler = animation.samplers[part.sampler];
        assert.equal(sampler.interpolation, 'LINEAR');
        samplers.push(part.sampler);
        const times = values(sampler.input);
        assert.deepEqual(
            times,
            cloth.ticks.map((t) => Math.fround(t / 60))
        );
        const weights = values(sampler.output);
        const n = primitive.targets.length;
        assert.deepEqual(node.weights, weights.slice(0, n));
        assert.equal(weights.length, n * times.length);
        if (track.tangents) {
            assert.equal(n, times.length);
            assert.equal(json.accessors[sampler.output].sparse.count, n);
        }
        for (const [name, signal] of [
            ['POSITION', track.positions],
            ['NORMAL', track.normals],
            ['TANGENT', track.tangents],
        ]) {
            if (!signal) continue;
            const source = values(primitive.attributes[name]);
            const base = name === 'TANGENT' ? source.filter((_, i) => i % 4 !== 3) : source;
            const targets = primitive.targets.map((t) => values(t[name]));
            for (let i = 0; i < times.length; i++)
                for (let v = 0; v < base.length; v++) {
                    let value = base[v];
                    for (let j = 0; j < n; j++) value += weights[i * n + j] * targets[j][v];
                    assert.ok(
                        Math.abs(value - signal[i * base.length + v]) < 2e-6,
                        `${track.id} ${name} tick ${cloth.ticks[i]} coordinate ${v}`
                    );
                }
        }
    }
    if (cloth.tracks.every((t) => t.tangents)) assert.equal(new Set(samplers).size, 1);
}

test('two instances keep independent morphs and the shared rest grid stays intact', async () => {
    for (const normal of [false, true]) {
        const project = await compileProject(flags(normal));
        const original = exportGlb(project);
        assert.throws(() => exportGlb(project, 'main', options), /fabric/);
        const cloth = recorded(project);
        verify(exportGlb(project, 'main', { ...options, cloth }), cloth);
        assert.deepEqual(exportGlb(project), original);
        assert.throws(() => exportGlb(project, 'main', options), /fabric/);
    }
});

test('reject invalid or incomplete cloth data without bypassing other real-time constraints', async () => {
    const project = await compileProject(flags(true));
    const cloth = recorded(project);
    const reject = (change, reason) => {
        const request = structuredClone({ ...options, cloth });
        change(request, request.cloth.tracks[0]);
        assert.throws(() => exportGlb(project, 'main', request), reason);
    };
    reject((r) => delete r.motionDuration, /motionDuration/);
    reject((r) => (r.motionDuration = 0.1), /motionDuration/);
    reject((r) => (r.cloth.ticks[1] = 0), /tick order/);
    reject((r) => (r.cloth.ticks = Array.from({ length: 1442 }, (_, i) => i)), /cloth ticks/);
    reject((r) => r.cloth.tracks.pop(), /cloth track count/);
    reject((r) => r.cloth.tracks.reverse(), /cloth instance order/);
    reject((_, t) => (t.normals = t.normals.subarray(1)), /channel size/);
    reject((_, t) => (t.positions[0] = NaN), /cloth/i);
    reject((_, t) => delete t.tangents, /tangent XYZ/);
    reject((_, t) => t.tangents.fill(0), /tangent frame/);
    reject((_, t) => (t.signChanges = -1), /sign count/);
    const original = flags(true);
    original.scenes.main.cues = { stop: { at: 0.1, finish: true } };
    const withCues = await compileProject(original);
    assert.throws(() => exportGlb(withCues, 'main', { ...options, cloth }), /cues/);
});

test('hidden cloth is still validated and a long capture bounds expanded weights', async () => {
    const source = flags(true);
    source.scenes.main.nodes.mast.hidden = true;
    const project = await compileProject(source);
    const cloth = recorded(project);
    assert.ok(exportGlb(project, 'main', { ...options, cloth }).length > 0);
    cloth.tracks[0].positions[1] = NaN;
    assert.throws(() => exportGlb(project, 'main', { ...options, cloth }), /cloth position/);

    const many = flags(true);
    many.scenes.main.nodes.third = { ...many.scenes.main.nodes.other };
    const compiled = await compileProject(many);
    const last = 1440;
    const schedule = Array.from({ length: last + 1 }, (_, i) => i);
    const first = recorded(compiled).tracks[0];
    const repeat = (a) =>
        Float32Array.from(
            schedule.flatMap(() => Array.from(a.subarray(0, a.length / ticks.length)))
        );
    const channels = {
        positions: repeat(first.positions),
        normals: repeat(first.normals),
        tangents: repeat(first.tangents),
    };
    const tracks = compiled.scenes.main.nodes
        .filter((n) => n.fabric)
        .map(({ id }) => ({ ...channels, id }));
    assert.throws(
        () =>
            exportGlb(compiled, 'main', {
                motionDuration: last / 60,
                cloth: { ticks: schedule, tracks },
            }),
        /weight budget/
    );
});

test(
    'native recording becomes timed glTF with all vertex attributes through the CLI',
    { skip: !process.env.GODOT },
    async (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'glb-cloth-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        const input = flags(true);
        const file = join(dir, 'flags.simulation'),
            out = join(dir, 'flags.glb');
        const cli = fileURLToPath(new URL('../scripts/scene.mjs', import.meta.url));
        writeFileSync(file, JSON.stringify(input), { flag: 'wx' });
        const run = (...args) =>
            spawnSync(process.execPath, [cli, file, '--glb', out, '--bake-cloth', ...args], {
                encoding: 'utf8',
                timeout: 30000,
            });
        for (const args of [[], ['--motion-duration', '0.001'], ['--motion-duration', '25']]) {
            const result = run(...args);
            assert.notEqual(result.status, 0);
            assert.match(result.stderr, /--bake-cloth/);
            assert.equal(existsSync(out), false);
        }
        const invalidRate = run('--motion-duration', '0.2', '--sample-rate', '0.1');
        assert.notEqual(invalidRate.status, 0);
        assert.match(invalidRate.stderr, /--sample-rate/);
        assert.equal(existsSync(out), false);
        const result = run('--motion-duration', '0.2');
        assert.equal(result.status, 0, result.stderr);
        const compiled = await compileProject(input);
        const cloth = captureCloth(compiled, {
            scene: 'main',
            ticks: Array.from({ length: 13 }, (_, i) => i),
        });
        verify(readFileSync(out), cloth);
    }
);
