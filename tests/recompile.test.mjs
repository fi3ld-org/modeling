import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectCompiler, compileProject } from '../src/compile.ts';
import { GeneratorCache } from '../src/generators.ts';
import { emptyProject, readExpandedProject } from '../src/project.ts';
import { checkedCompilation, checkedProject } from '../src/validate.ts';

function fixture() {
    const p = emptyProject();
    p.materials.foam = { color: '#cfebff' };
    p.meshes.coral = { kind: 'box', size: [1, 1, 1] };
    p.models.sea = {
        nodes: {},
        generator: {
            kind: 'surf',
            size: [4, 4],
            cells: [12, 12],
            depth: 0.8,
            duration: 0.5,
            frames: 4,
            impulses: [{ center: [0, 0], height: 0.18, radius: 1 }],
            foam: 3,
            foamMaterial: 'foam',
        },
    };
    p.models.drops = {
        nodes: {},
        generator: { kind: 'particles', preset: 'spray', count: 3, material: 'foam' },
    };
    p.models.spare = { nodes: {} };
    p.models.corals = {
        nodes: {},
        generator: {
            kind: 'field',
            source: {
                kind: 'points',
                points: [
                    [0, 0, 0],
                    [1, 1, 1],
                ],
            },
            prototypes: [
                { mesh: 'coral', material: 'foam' },
                { model: 'spare', weight: 0 },
            ],
        },
    };
    p.scenes.main.nodes = {
        shore: { model: 'sea' },
        mist: { model: 'drops' },
        reef: { model: 'corals' },
    };
    return p;
}

function stage(input, previous = new GeneratorCache()) {
    const next = new GeneratorCache();
    checkedCompilation(input, { previous, next });
    return next;
}

test('one generation of private products and mesh estimates, individually replaced by recipe', () => {
    const p = fixture();
    const a = stage(p);
    const original = a.models.get('sea').product.meshes.sea;
    assert.ok(a.meshes.get(original).cost.triangles > 0);
    assert.equal(a.meshes.has(p.meshes.coral), false);
    p.scenes.main.camera.position[1] = 7;
    p.models.corals.nodes.p0 = {};
    const b = stage(structuredClone(p), a);
    for (const [name, entry] of a.models) assert.equal(b.models.get(name), entry);
    assert.equal(b.meshes.get(original), a.meshes.get(original));
    p.models.sea.generator.impulses[0].height = 0.36;
    const c = stage(p, b);
    assert.notEqual(c.models.get('sea'), a.models.get('sea'));
    assert.equal(c.meshes.has(original), false);
    assert.equal(c.models.get('drops'), a.models.get('drops'));
    delete p.models.drops;
    delete p.scenes.main.nodes.mist;
    const d = stage(p, c);
    assert.equal(d.models.has('drops'), false);
    assert.equal(d.models.size, 2);
    const fresh = stage(p);
    assert.notEqual(fresh.models.get('sea').product, c.models.get('sea').product);
});

test('live input is captured before awaiting and in-place changes invalidate only their dependencies', async () => {
    const compiler = new ProjectCompiler(),
        p = fixture(),
        before = structuredClone(p);
    const pending = compiler.compile(p);
    p.models.sea.generator.impulses[0].center[1] = 0.5;
    p.models.corals.generator.source.points[0][0] = 42;
    p.models.drops.generator.count = 4;
    p.scenes.main.camera.position[0] = 13;
    const first = await pending;
    assert.deepEqual(first, await compileProject(before));
    const next = await compiler.compile(p);
    assert.deepEqual(next, await compileProject(p));
    assert.notEqual(first.meshes.sea, next.meshes.sea);
    assert.equal(first.meshes.coral, next.meshes.coral);
    assert.equal(first.meshes.drops_drop, next.meshes.drops_drop);
    assert.equal(next.scenes.main.nodes.find((n) => n.id === 'reef/p0').position[0], 42);
    assert.ok(next.scenes.main.nodes.some((n) => n.id === 'mist/drops_p3'));
    const again = await compiler.compile(JSON.stringify(p));
    assert.deepEqual(again, next);
    assert.equal(again.meshes.sea, next.meshes.sea);
    assert.equal(again.scenes.main.nodes, next.scenes.main.nodes);
});

test('a live client serializer cannot hide a valid solver edit from the compiler', async () => {
    const compiler = new ProjectCompiler(),
        p = fixture();
    const first = await compiler.compile(p);
    const pulses = p.models.sea.generator.impulses;
    const original = structuredClone(pulses);
    Object.defineProperty(pulses, 'toJSON', { value: () => original });
    pulses[0].height = 0.36;
    const updated = await compiler.compile(p);
    assert.notEqual(updated.meshes.sea, first.meshes.sea);
    assert.deepEqual(updated, await compileProject(p));
});

test('unchanged generators still resolve authored node, clip, mesh and material edits', async () => {
    const compiler = new ProjectCompiler(),
        p = fixture();
    const first = await compiler.compile(JSON.stringify(p));
    p.models.corals.nodes.p0 = { mesh: 'coral', material: 'foam', position: [3, 2, 1] };
    p.models.corals.clips = ['sway'];
    p.clips.sway = {
        duration: 1,
        tracks: [
            {
                node: 'p1',
                property: 'rotation',
                keys: [
                    [0, 0, 0, 0],
                    [1, 1, 2, 3],
                ],
            },
        ],
    };
    p.meshes.coral.size[1] = 4;
    p.materials.foam.color = '#ff8822';
    const b = await compiler.compile(p);
    assert.deepEqual(b, await compileProject(p));
    assert.equal(b.meshes.sea, first.meshes.sea);
    assert.notEqual(b.meshes.coral, first.meshes.coral);
    assert.deepEqual(b.scenes.main.nodes.find((n) => n.id === 'reef/p0').position, [3, 2, 1]);
    delete p.models.corals.nodes.p0;
    p.clips.sway.tracks[0].keys[1][1] = 5;
    const c = await compiler.compile(JSON.stringify(p));
    assert.deepEqual(c, await compileProject(p));
    assert.deepEqual(c.scenes.main.nodes.find((n) => n.id === 'reef/p0').position, [0, 0, 0]);
    assert.equal(c.scenes.main.channels.find((n) => n.node === 'reef/p1').keys[1][1], 5);
});

test('invalid overrides, collisions, inactive prototype references and rejected generations leave the baseline intact', async () => {
    const compiler = new ProjectCompiler(),
        p = fixture();
    const first = await compiler.compile(p);
    for (const mutate of [
        (q) => delete q.models.spare,
        (q) => delete q.meshes.coral,
        (q) => delete q.materials.foam,
        (q) => (q.models.corals.generator.extra = true),
        (q) => (q.models.drops.generator.count = 0),
        (q) => (q.models.sea.generator.impulses[0].radius = NaN),
        (q) => (q.models.sea.generator.id = 'fake'),
        (q) => (q.models.sea.nodes.sea = {}),
        (q) => (q.models.sea.clips = ['sea']),
        (q) => (q.clips.sea = { duration: 1, tracks: [] }),
        (q) => (q.meshes.sea_wave1 = { kind: 'sphere', radius: 1 }),
        (q) => {
            q.models.sea.generator.depth = 1.5;
            q.scenes.main.camera.position = [0, 0, 0];
        },
    ]) {
        const q = structuredClone(p);
        mutate(q);
        let expected;
        assert.throws(
            () => checkedProject(q),
            (error) => {
                expected = error.message;
                return true;
            }
        );
        await assert.rejects(compiler.compile(q), { message: expected });
    }
    const again = await compiler.compile(p);
    assert.equal(again.meshes.sea, first.meshes.sea);
    assert.equal(again.scenes.main.nodes, first.scenes.main.nodes);
});

test('mutating exposed clip and transform data cannot alter private generated definitions or their validation', async () => {
    for (const text of [false, true]) {
        const compiler = new ProjectCompiler(),
            p = fixture();
        const compile = () => compiler.compile(text ? JSON.stringify(p) : p);
        const result = await compile();
        result.scenes.main.nodes.find((n) => n.id === 'reef/p1').position[1] = NaN;
        result.scenes.main.channels[0].keys[0][0] = NaN;
        const other = readExpandedProject(JSON.stringify(p));
        other.meshes.sea.positions[0] = 100001;
        other.models.corals.nodes.p0.position[0] = NaN;
        // Force a new layout from the same cached products.
        p.scenes.main.nodes.reef.position = [1, 0, 0];
        assert.deepEqual(await compile(), await compileProject(p));
        // A newly authored definition on a previously generated ID is
        // always validated, even when taken from a public expansion.
        delete p.models.sea;
        delete p.scenes.main.nodes.shore;
        p.meshes.sea = other.meshes.sea;
        await assert.rejects(compile(), /range/);
    }
});

test('preflight and late cancellation never publish a staged generation', async () => {
    const compiler = new ProjectCompiler(),
        p = fixture();
    const original = await compiler.compile(p);
    const edit = structuredClone(p);
    edit.models.sea.generator.depth = 1;
    await assert.rejects(compiler.compile(edit, { signal: AbortSignal.abort() }), {
        name: 'AbortError',
    });
    const controller = new AbortController();
    const pending = compiler.compile(JSON.stringify(edit), { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    const again = await compiler.compile(p);
    assert.equal(original.meshes.sea, again.meshes.sea);
    assert.equal(original.scenes.main.nodes, again.scenes.main.nodes);
    assert.deepEqual(await compiler.compile(edit), await compileProject(edit));
});

test('cached products consume the same aggregate generation budget as new ones', () => {
    const p = emptyProject();
    p.meshes.box = { kind: 'box', size: [1, 1, 1] };
    p.materials.paint = { color: '#a3cf9b' };
    const field = {
        nodes: {},
        generator: {
            kind: 'field',
            source: { kind: 'grid', count: [64, 32], spacing: [1, 1] },
            prototypes: [{ mesh: 'box', material: 'paint' }],
            variation: { scale: [0.85, 1.3], jitter: [0.1, 0, 0.1], yaw: 1 },
        },
    };
    for (let i = 0; i < 2; i++) p.models['m' + i] = field;
    const previous = stage(p);
    for (let i = 2; i < 5; i++) p.models['m' + i] = field;
    assert.throws(() => stage(p, previous), /generated geometry budget/);
    assert.throws(() => checkedProject(p), /generated geometry budget/);
});
