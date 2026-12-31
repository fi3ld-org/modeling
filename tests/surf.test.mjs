import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject } from '../src/compile.ts';
import { buildMesh, pickMesh } from '../src/geometry/index.ts';
import { emptyProject, readProject } from '../src/project.ts';
import { bakeSurf, validateSurf } from '../src/surf/index.ts';

const island = {
    id: 'tide',
    size: [12, 8],
    cells: [48, 32],
    depth: 0.8,
    duration: 1.75,
    impulses: [
        { center: [-2.6, 0.6], radius: 1.8, height: 0.52 },
        { center: [3, -1], radius: 1.4, height: 0.3, time: 0.66 },
    ],
    obstacles: [{ center: [0, 0], radius: 1.05 }],
    foam: 38,
    material: 'sea',
    foamMaterial: 'salt',
};

function document(baked) {
    const project = emptyProject();
    project.meshes = baked.meshes;
    project.materials = {
        sea: { color: '#17757d', roughness: 0.22, doubleSided: true },
        salt: { color: '#ebffff', roughness: 0.7 },
    };
    project.scenes.main.nodes = baked.nodes;
    project.clips.tide = baked.clip;
    project.scenes.main.clips = ['tide'];
    return JSON.stringify(project);
}

function volume({ positions: p, indices: t }) {
    let area = 0,
        displacement = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = t[i] * 3,
            b = t[i + 1] * 3,
            c = t[i + 2] * 3;
        const projected =
            ((p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2])) / 2;
        assert.ok(projected > 0, 'every triangle faces upward');
        area += projected;
        displacement += (projected * (p[a + 1] + p[b + 1] + p[c + 1])) / 3;
    }
    return { area, displacement };
}

test('a still basin stays flat, including reflected boundaries, without phantom spray', () => {
    const calm = bakeSurf({
        id: 'lake',
        size: [6, 5],
        cells: [12, 10],
        duration: 1,
        depth: 2,
        frames: 2,
        impulses: [],
        foam: 18,
    });
    assert.equal(calm.diagnostics.volumeStart, 60);
    assert.equal(calm.diagnostics.maxVolumeError, 0);
    assert.equal(calm.diagnostics.particles, 0);
    assert.equal(calm.diagnostics.minDepth, 2);
    assert.deepEqual(calm.meshes.lake_wave1, calm.meshes.lake);
    const grid = buildMesh(calm.meshes.lake);
    assert.ok(grid.positions.every((x, i) => i % 3 !== 1 || x === 0));
    assert.ok(grid.normals.every((x, i) => x === Number(i % 3 === 1)));
});

test('a compact island bake conserves water and reopens as ordinary smooth morph targets', async () => {
    const original = structuredClone(island);
    const result = bakeSurf(island);
    const { meshes, nodes, clip, diagnostics: d } = result;
    assert.deepEqual(island, original);
    assert.deepEqual(d.cells, island.cells);
    assert.equal(d.frames, 9);
    assert.equal(d.particles, 38);
    assert.ok(d.wetCells < 48 * 32 && d.wetCells > 1400);
    assert.ok(d.maxCfl > 0 && d.maxCfl <= 0.45);
    assert.ok(d.steps > 8 && d.steps * 48 * 32 <= 1_000_000);
    assert.ok(d.minDepth > 0 && d.maxHeight >= 0.5 && d.minHeight < 0);
    assert.ok(d.maxVolumeError < 1e-10);
    assert.equal(d.volumeStart, d.wetCells * 0.25 * 0.25 * 0.8);
    assert.ok(Math.abs(d.volumeEnd - d.volumeStart) < 1e-10);
    const shapes = ['tide', ...nodes.tide.morph.targets];
    assert.equal(shapes.length, d.frames);
    assert.equal(nodes.tide.material, 'sea');
    assert.equal(clip.loop, false);
    const track = clip.tracks[0];
    assert.equal(track.property, 'weights');
    assert.equal(track.keys[0][0], 0);
    assert.equal(track.keys.at(-1)[0], island.duration);
    assert.ok(
        track.keys.some((k) => k[0] === 0.66),
        'record the second impulse at its peak'
    );
    for (const [frame, name] of shapes.entries()) {
        const m = meshes[name];
        assert.deepEqual(m.indices, meshes.tide.indices);
        assert.deepEqual(m.uvs, meshes.tide.uvs);
        assert.deepEqual(
            track.keys[frame].slice(1),
            shapes.slice(1).map((s) => Number(s === name))
        );
        const { area, displacement } = volume(m);
        assert.equal(area, d.wetCells * 0.25 * 0.25);
        assert.ok(Math.abs(displacement) < 1e-5, 'rounded mesh preserves signed volume');
    }
    const json = document(result);
    assert.ok(json.length < 1_000_000);
    assert.equal(d.bytes, JSON.stringify({ meshes, nodes, clip }).length);
    const project = await compileProject(readProject(json));
    const base = project.meshes.tide;
    assert.ok(base.normals.every((v, i) => Number.isFinite(v) && (i % 3 !== 1 || v > 0)));
    assert.ok(base.normals.some((v, i) => i % 3 === 1 && v < 0.92));
    assert.equal(pickMesh(base, [0, 3, 0], [0, -1, 0]), null, 'no water below the island');
    assert.ok(pickMesh(base, [-2.65, 3, 0.65], [0, -1, 0]));
});

test('a breakwater isolates both the original impulse and its travelling wave, drag dissipates motion', () => {
    const pool = {
        id: 'pool',
        size: [8, 6],
        cells: [32, 24],
        depth: 1,
        duration: 1.5,
        impulses: [{ center: [-0.625, 0], radius: 1.75, height: 0.5 }],
    };
    const split = bakeSurf({ ...pool, obstacles: [{ center: [0, 0], size: [0.5, 6] }] });
    const free = bakeSurf(pool);
    const damped = bakeSurf({ ...pool, damping: 5 });
    function height(mesh, right) {
        let peak = 0;
        for (let i = 0; i < mesh.positions.length; i += 3) {
            if (mesh.positions[i] > 0 === right)
                peak = Math.max(peak, Math.abs(mesh.positions[i + 1]));
        }
        return peak;
    }
    assert.equal(split.diagnostics.wetCells, 30 * 24);
    for (const mesh of Object.values(split.meshes)) {
        assert.equal(height(mesh, true), 0);
        assert.ok(height(mesh, false) > 0);
    }
    const open = height(free.meshes.pool_wave8, true);
    assert.ok(open > 0.02);
    assert.ok(height(damped.meshes.pool_wave8, true) < open * 0.2);
});

test('seeded spray leaves and returns to the moving surface without changing the flow', () => {
    const r = { ...island, cells: [28, 18], foam: 12 };
    const bake = bakeSurf(r);
    const changed = bakeSurf({ ...r, seed: 123 });
    const none = bakeSurf({ ...r, foam: 0 });
    assert.deepEqual(bake, bakeSurf(r));
    assert.notDeepEqual(bake.clip, changed.clip);
    for (const [name, mesh] of Object.entries(none.meshes)) {
        assert.deepEqual(bake.meshes[name], mesh);
        assert.deepEqual(changed.meshes[name], mesh);
    }
    const waves = ['tide', ...bake.nodes.tide.morph.targets].map((name) =>
        buildMesh(bake.meshes[name])
    );
    const times = bake.clip.tracks[0].keys.map((k) => k[0]);
    let airborne = 0,
        landed = 0,
        drifted = 0;
    const paths = bake.clip.tracks.filter((t) => t.property === 'position');
    assert.equal(paths.length, r.foam);
    for (const path of paths) {
        const n = bake.nodes[path.node];
        assert.equal(n.parent, 'tide');
        assert.equal(n.material, 'salt');
        const [, x0, , z0] = path.keys[0];
        let spray = false;
        if (path.keys.some(([, x, , z]) => Math.hypot(x - x0, z - z0) > 0.01)) drifted++;
        for (const [t, x, y, z] of path.keys) {
            const j = times.findIndex((end) => end >= t);
            const i = Math.max(0, j - 1);
            const phase = j === i ? 0 : (t - times[i]) / (times[j] - times[i]);
            const level = (frame) => pickMesh(waves[frame], [x, 4, z], [0, -1, 0]).point[1];
            const gap = y - ((1 - phase) * level(i) + phase * level(j));
            assert.ok(gap >= -0.00001, 'marker stays above the rendered triangles');
            if (gap > 0.02) spray = true;
            if (spray && gap < 0.01) landed++;
        }
        if (spray) airborne++;
    }
    assert.ok(airborne > 0 && landed > 0 && drifted > 0);
});

test('reject invalid domains, budgets, footprints and impulses that would empty a cell', () => {
    const r = { id: 'water', size: [8, 8], cells: [16, 16], depth: 1, impulses: [] };
    const pulse = { center: [0.25, 0.25], radius: 1.75, height: -0.6 };
    for (const bad of [
        { id: 'camera' },
        { id: 'invalid.id' },
        { extra: true },
        { material: 5 },
        { foamMaterial: 'constructor' },
        { size: [0, 1] },
        { cells: [6, 6] },
        { cells: [11.2, 12] },
        { cells: [64, 64], frames: 9 },
        { duration: NaN },
        { depth: Infinity },
        { frames: 1 },
        { frames: 10 },
        { damping: -1 },
        { foam: 49 },
        { foam: 0.1 },
        { seed: -1 },
        { seed: 2 ** 32 },
        { depth: 20, duration: 12, size: [0.2, 0.2] },
        { impulses: Array(17).fill(pulse) },
        { impulses: [{ ...pulse, time: 3 }] },
        { impulses: [{ ...pulse, radius: 0.1 }] },
        { impulses: [{ ...pulse, height: 2 }] },
        { impulses: [{ ...pulse, center: [5, 0] }] },
        { impulses: [{ ...pulse, wrong: true }] },
        { obstacles: [{ center: [0, 0], radius: 1, size: [1, 1] }] },
        { obstacles: [{ center: [0, 0], radius: -1 }] },
        { obstacles: [{ center: [0, 0], radius: 1 }], impulses: [pulse] },
    ])
        assert.throws(() => validateSurf({ ...r, ...bad }));
    assert.throws(
        () => bakeSurf({ ...r, obstacles: [{ center: [0, 0], radius: 0.01 }] }),
        /resolution/
    );
    assert.throws(
        () => bakeSurf({ ...r, obstacles: [{ center: [0, 0], size: [8, 8] }] }),
        /blocked/
    );
    assert.throws(() => bakeSurf({ ...r, impulses: [pulse, pulse] }), /dry/);
});
