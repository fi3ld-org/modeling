import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectCompiler } from '../src/compile.ts';
import { packProject } from '../src/pack.ts';
import { bakeParticles, validateParticles } from '../src/particles/index.ts';
import { emptyProject, readProject } from '../src/project.ts';
import { validateProject } from '../src/validate.ts';

const presets = ['spray', 'rain', 'sparks', 'pollen', 'fireflies'];
function near(a, b, tolerance = 1e-5) {
    assert.ok(Math.abs(a - b) < tolerance, String(a) + ' vs ' + b);
}
function sample(track, t) {
    const k = track.keys;
    const j = k.findIndex((p) => p[0] >= t);
    if (j === 0 || k[j][0] === t) return k[j].slice(1);
    const a = k[j - 1],
        b = k[j],
        f = (t - a[0]) / (b[0] - a[0]);
    return a.slice(1).map((x, i) => x + (b[i + 1] - x) * f);
}
function add(project, recipe) {
    const result = bakeParticles(recipe);
    const scene = project.scenes.main;
    Object.assign(project.meshes, result.meshes);
    Object.assign(scene.nodes, result.nodes);
    project.clips[recipe.id] = result.clip;
    (scene.clips ??= []).push(recipe.id);
    return result;
}

test('all emitters survive a project round trip as ordinary tracks, shared geometry and model references', async () => {
    const p = emptyProject();
    p.meshes.bead = { kind: 'box', size: [1, 1, 1] };
    p.materials.foam = { color: '#c6ecff' };
    p.models.glow = { nodes: { center: { mesh: 'bead', material: 'foam' } } };
    for (const preset of presets) {
        const recipe = {
            id: preset,
            preset,
            count: 12,
            seed: 1234,
            ...(preset === 'fireflies' ? { model: 'glow' } : { material: 'foam' }),
            ...(preset === 'pollen' && { mesh: 'bead' }),
        };
        const original = structuredClone(recipe);
        const result = add(p, recipe);
        assert.deepEqual(recipe, original);
        assert.deepEqual(bakeParticles(recipe), result);
        const { diagnostics: d, meshes, nodes, clip } = result;
        assert.equal(d.particles, 12);
        assert.equal(d.tracks, 24);
        assert.equal(
            d.keys,
            clip.tracks.reduce((n, t) => n + t.keys.length, 0)
        );
        assert.equal(d.bytes, JSON.stringify({ meshes, nodes, clip }).length);
        assert.equal(Object.keys(nodes).length, 13);
        assert.equal(Object.keys(meshes).length, recipe.mesh || recipe.model ? 0 : 1);
        for (const t of clip.tracks) {
            const node = nodes[t.node];
            assert.equal(node.parent, preset);
            assert.equal(node.material, recipe.material);
            assert.equal(node.model, recipe.model);
            assert.equal(node.mesh, recipe.model ? undefined : (recipe.mesh ?? preset + '_drop'));
            assert.deepEqual(node[t.property], t.keys[0].slice(1));
        }
    }
    const compiled = await new ProjectCompiler().compile(readProject(JSON.stringify(p)));
    const wire = packProject(compiled);
    assert.equal(wire.scenes.main.channels.length, 120);
    assert.equal(wire.scenes.main.nodes.length, 77);
    assert.equal(
        wire.scenes.main.nodes.find((n) => n.id === 'fireflies_p0/center').parent,
        'fireflies_p0'
    );
    assert.equal(Object.keys(wire.meshes).length, 4);
});

test('periodic seams split a continuous chord and recycle only while faded out', () => {
    for (const preset of presets) {
        const duration = 1.7;
        const { clip } = bakeParticles({
            id: 'dust',
            preset,
            duration,
            life: [duration, duration],
            count: 7,
        });
        assert.equal(clip.loop, true);
        for (const t of clip.tracks) {
            const first = t.keys[0],
                last = t.keys.at(-1);
            assert.equal(first[0], 0);
            assert.equal(last[0], duration);
            assert.deepEqual(first.slice(1), last.slice(1));
            for (let i = 1; i < t.keys.length; i++) {
                assert.ok(Math.fround(t.keys[i][0]) > Math.fround(t.keys[i - 1][0]));
                assert.ok(t.keys[i].every(Number.isFinite));
            }
            const before = sample(t, duration - 1e-6);
            const after = sample(t, 1e-6);
            for (let i = 0; i < 3; i++) near((before[i] + after[i]) / 2, first[i + 1], 2e-6);
        }
        for (let i = 0; i < clip.tracks.length; i += 2) {
            const position = clip.tracks[i],
                scale = clip.tracks[i + 1];
            const jump = position.keys.findIndex(
                (k, j) => j > 0 && k[0] - position.keys[j - 1][0] < duration * 1.1e-5
            );
            assert.ok(jump > 0);
            for (const k of position.keys.slice(jump - 1, jump + 1)) {
                assert.deepEqual(sample(scale, k[0]), [0.0001, 0.0001, 0.0001]);
            }
        }
    }
});

const projectile = {
    id: 'ball',
    count: 1,
    duration: 1,
    loop: false,
    life: [1, 1],
    origin: [1, 2, -1],
    extent: [0, 0, 0],
    speed: [5, 5],
    direction: [3, 4, 0],
    cone: 0,
    gravity: [0, -10, 0],
    drag: 0,
};
test('ballistic samples, terminal velocity under wind and the small drag limit match closed form', () => {
    for (const drag of [0, Number.MIN_VALUE, 1e-12, 0.6, 15]) {
        const { clip } = bakeParticles({ ...projectile, drag, wind: [-1, 0, 2] });
        assert.equal(clip.loop, false);
        const position = clip.tracks[0],
            scale = clip.tracks[1];
        for (const [t, x, y, z] of position.keys) {
            const phi = drag < 1e-10 ? t : -Math.expm1(-drag * t) / drag;
            const psi = drag < 1e-10 ? (t * t) / 2 : (t - phi) / drag;
            near(x, 1 + 3 * t - drag * 4 * psi);
            near(y, 2 + 4 * t - (10 + 4 * drag) * psi);
            near(z, -1 + drag * 2 * psi);
        }
        assert.deepEqual(scale.keys[0], [0, 0.0001, 0.0001, 0.0001]);
        assert.deepEqual(scale.keys.at(-1), [1, 0.0001, 0.0001, 0.0001]);
    }
});

test('impact keys split the flight at contact, restitution and tangential friction affect different axes', () => {
    const recipe = {
        ...projectile,
        origin: [0, 1, 0],
        direction: [3, -4, 0],
        gravity: [0, 0, 0],
        floor: { height: 0, bounce: 0.5, friction: 0.5 },
    };
    const result = bakeParticles(recipe);
    assert.equal(result.diagnostics.impacts, 1);
    assert.deepEqual(result.clip.tracks[0].keys, [
        [0, 0, 1, 0],
        [0.25, 0.75, 0, 0],
        [1, 1.875, 1.5, 0],
    ]);
    const fast = bakeParticles({
        ...recipe,
        direction: [0, -1, 0],
        speed: [150, 150],
        gravity: [0, -9.81, 0],
        floor: { height: 0, bounce: 0 },
    });
    const keys = fast.clip.tracks[0].keys;
    assert.equal(fast.diagnostics.settled, 1);
    assert.equal(keys.length, 3);
    assert.ok(keys.every((k) => k[2] >= 0));
    near(keys.find((k) => k[2] === 0)[0], 2 / (Math.sqrt(150 ** 2 + 19.62) + 150), 1e-7);
    assert.equal(keys.at(-1)[2], 0);
});

test('a contact under wind and drag occurs at the analytic height crossing between keys', () => {
    const time = 0.32,
        height = 0.1,
        drag = 0.7;
    const phi = (1 - Math.exp(-drag * time)) / drag;
    const psi = (time - phi) / drag;
    const initialHeight = height + 4 * time - (-9.81 + drag * 3.8) * psi;
    const { clip, diagnostics } = bakeParticles({
        ...projectile,
        origin: [0, initialHeight, 0],
        direction: [0, -1, 0],
        speed: [4, 4],
        gravity: [0, -9.81, 0],
        wind: [1, -0.2, 0],
        drag,
        floor: { height, bounce: 0.25, friction: 1 },
    });
    const keys = clip.tracks[0].keys;
    const hit = keys.findIndex((k) => k[2] === height);
    assert.ok(hit > 0 && keys[hit + 1][2] > height);
    near(keys[hit][0], time, 1e-7);
    near(keys[hit][1], drag * psi, 1e-6);
    assert.ok(keys.every((k) => k[2] >= height));
    assert.equal(diagnostics.settled, 1);
});

test('launch directions cover a solid cone, respect box bounds and retain earlier paths when density increases', () => {
    const base = {
        ...projectile,
        count: 42,
        extent: [2, 0.7, 1],
        gravity: [0, 0, 0],
        direction: [0, 0, -1],
        cone: Math.PI / 3,
        seed: 598,
    };
    const a = bakeParticles(base),
        b = bakeParticles({ ...base, count: 90 });
    assert.deepEqual(b.clip.tracks.slice(0, 84), a.clip.tracks);
    assert.notDeepEqual(bakeParticles({ ...base, seed: 599 }).nodes, a.nodes);
    const spread = [];
    for (const t of a.clip.tracks.filter((t) => t.property === 'position')) {
        const p = t.keys[0].slice(1);
        for (let i = 0; i < 3; i++) assert.ok(Math.abs(p[i] - base.origin[i]) <= base.extent[i]);
        const v = t.keys
            .at(-1)
            .slice(1)
            .map((x, i) => x - p[i]);
        near(Math.hypot(...v), 5);
        assert.ok(-v[2] / 5 >= 0.5 - 1e-6);
        spread.push(-v[2] / 5);
    }
    assert.ok(Math.min(...spread) < 0.6 && Math.max(...spread) > 0.9);
    assert.ok(
        a.clip.tracks.filter((t) => t.property === 'position').every((t) => t.keys.length === 2)
    );
});

test('the largest preset fits ordinary file and clip limits; nested assets keep scene expansion checks', () => {
    const p = emptyProject();
    const { diagnostics: d } = add(p, {
        id: 'swarm',
        preset: 'fireflies',
        count: 128,
        duration: 12,
        seed: 0xffffffff,
    });
    assert.equal(d.tracks, 256);
    assert.ok(d.keys <= 20000 && d.bytes < 1750000);
    validateProject(p);
    const q = emptyProject();
    q.models.heavy = {
        nodes: Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['part' + i, {}])),
    };
    add(q, { id: 'nest', model: 'heavy', count: 128 });
    assert.throws(() => validateProject(q), /scene budget/);
});

test('strict recipes fail early on incompatible ranges, references, impossible floors and runaway impacts', () => {
    for (const change of [
        { id: 'camera' },
        { id: 'a'.repeat(49) },
        { preset: 'constructor' },
        { unknown: 1 },
        { count: 0 },
        { count: 129 },
        { count: 1.5 },
        { loop: 0 },
        { seed: -1 },
        { seed: 2 ** 32 },
        { duration: 0.01 },
        { duration: 13 },
        { life: [0.01, 0.5] },
        { life: [1, 2], duration: 1 },
        { size: [0.1, 0] },
        { speed: [2, 1] },
        { speed: [0, 151] },
        { extent: [-1, 0, 1] },
        { direction: [0, 0, 0] },
        { origin: [0, Infinity, 1] },
        { cone: Math.PI + 0.01 },
        { wind: [1, 2] },
        { gravity: [0, NaN, 0] },
        { drag: -1 },
        { stretch: [1, 0, 1] },
        { flutter: -1 },
        { floor: {} },
        { floor: { height: 1 } },
        { floor: { height: 0, bounce: 1.1 } },
        { floor: { height: 0, friction: -1 } },
        { floor: { height: 0, bad: 0 } },
        { mesh: 'a', model: 'b' },
        { model: 'b', material: 'b' },
        { mesh: 'bad id' },
    ])
        assert.throws(() => validateParticles({ id: 'x', ...change }));
    assert.throws(
        () =>
            bakeParticles({
                ...projectile,
                origin: [0, 0, 0],
                direction: [0, 1, 0],
                speed: [0.5, 0.5],
                gravity: [0, -50, 0],
                floor: { height: 0, bounce: 1 },
            }),
        /impact budget/
    );
});
