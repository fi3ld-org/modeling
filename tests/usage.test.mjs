import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectUsage, validateUsageQuery } from '../src/usage.ts';
import { editProject, emptyProject } from '../src/project.ts';
import { validateProject } from '../src/validate.ts';
import { compileProject } from '../src/compile.ts';

test('a menu can draw a project texture and keep an accessible title', async () => {
    const p = emptyProject();
    p.textures.poster = { kind: 'grain', colors: ['#ffffff', '#000000'] };
    const title = { layout: 'title', title: 'The Lab', titleArt: 'poster' };
    p.scenes.main.story = { start: 'intro', pages: { intro: title } };
    validateProject(p);
    const usage = inspectUsage(p, { collection: 'textures', id: 'poster' });
    assert.deepEqual(usage.authored.items, [
        { collection: 'scenes', id: 'main', field: 'story.titleArt', page: 'intro' },
    ]);
    const result = await compileProject(p);
    assert.equal(result.scenes.main.story.pages.intro.titleArt, 'poster');
    for (const change of [{ layout: 'play' }, { title: undefined }, { titleArt: 'missing' }]) {
        p.scenes.main.story.pages.intro = JSON.parse(JSON.stringify({ ...title, ...change }));
        assert.throws(() => validateProject(p), /title art/);
    }
});

const box = { kind: 'box', size: [1, 1, 1] };
const camera = { position: [0, 1, 2], target: [0, 0, 0] };
const line = (count) => ({ kind: 'line', count, step: [1, 0, 0] });
const query = { collection: 'meshes', id: 'tile' };

function walk(p, q, limit = 12) {
    const authored = [],
        items = [],
        pages = [];
    let offset = 0;
    do {
        const page = inspectUsage(p, { ...q, offset, limit });
        pages.push(page);
        assert.equal(page.offset, offset);
        assert.ok(page.items.length <= limit && page.authored.items.length <= limit);
        assert.ok(JSON.stringify(page).length < 20_000);
        if (page.nextOffset !== undefined) {
            assert.equal(
                page.nextOffset,
                offset + Math.max(page.items.length, page.authored.items.length)
            );
        }
        offset = page.nextOffset;
        items.push(...page.items);
        authored.push(...page.authored.items);
    } while (offset !== undefined);
    assert.equal(items.length, pages[0].total);
    assert.equal(authored.length, pages[0].authored.total);
    assert.equal(new Set(items.map((item) => item.scene + ':' + item.path)).size, items.length);
    return { authored, items, pages };
}

test('mesh usage follows solid operands and mix targets without multiplying the same scene path', () => {
    const p = emptyProject();
    p.meshes.tile = box;
    p.meshes.other = { ...box, size: [1, 2, 1] };
    for (const id of ['A', 'B', 'C'])
        p.meshes[id] = {
            kind: 'solid',
            operation: 'hull',
            pieces: [{ mesh: 'tile' }, { mesh: 'tile', position: [1, 0, 0] }],
        };
    p.models.cover = {
        nodes: {
            outer: { mesh: 'A', morph: { targets: ['B', 'C'] } },
            inner: { mesh: 'other', morph: { targets: ['tile'] } },
            hidden: { mesh: 'tile', hidden: true },
        },
    };
    p.models.unused = { nodes: { seam: { mesh: 'tile' } } };
    p.scenes.main.nodes = { sheet: { model: 'cover', repeat: line(2) } };
    p.scenes.empty = { nodes: {}, camera };
    validateProject(p);
    const original = structuredClone(p);
    const { authored, items, pages } = walk(p, query, 3);
    assert.equal(authored.length, 9);
    assert.deepEqual(authored.slice(0, 2), [
        { collection: 'meshes', id: 'A', field: 'pieces', index: 0 },
        { collection: 'meshes', id: 'A', field: 'pieces', index: 1 },
    ]);
    assert.deepEqual(authored.slice(6), [
        { collection: 'models', id: 'cover', node: 'hidden', field: 'mesh' },
        { collection: 'models', id: 'cover', node: 'inner', field: 'targets', index: 0 },
        { collection: 'models', id: 'unused', node: 'seam', field: 'mesh' },
    ]);
    assert.deepEqual(pages[0].scenes, { empty: 0, main: 6 });
    assert.equal(pages[2].items.length, 0);
    assert.deepEqual(
        items.map((item) => [item.path, item.via]),
        [0, 1].flatMap((i) => [
            ['sheet@' + i + '/hidden', ['mesh']],
            ['sheet@' + i + '/inner', ['morph']],
            ['sheet@' + i + '/outer', ['solid', 'morphSolid']],
        ])
    );
    assert.deepEqual(items[2].targets, ['B', 'C']);
    assert.equal(items[2].mesh, 'A');
    assert.equal(items[0].hidden, true);
    items[2].targets.pop();
    items[2].models.push('x');
    assert.deepEqual(items[5].targets, ['B', 'C']);
    assert.deepEqual(items[5].models, ['cover']);
    assert.deepEqual(p, original);
});

test('each path agrees with compiled nested model IDs, including parent transforms and repeated wrappers with their own meshes', async () => {
    const p = emptyProject();
    p.meshes.tile = box;
    p.models.leaf = {
        nodes: { detail: { mesh: 'tile', parent: 'pivot', repeat: line(3) }, pivot: {} },
    };
    p.models.tree = { nodes: { branch: { mesh: 'tile', model: 'leaf', repeat: line(2) } } };
    p.scenes.main.nodes = {
        z: { parent: 'root', model: 'tree' },
        a: { mesh: 'tile' },
        root: { hidden: true },
    };
    p.scenes.side = { nodes: { b: { model: 'tree', repeat: line(2) } }, camera };
    const built = await compileProject(p);
    const result = walk(p, query, 1);
    const { items } = result;
    assert.deepEqual(result.pages[0].scenes, { main: 9, side: 16 });
    assert.deepEqual(items[0], {
        scene: 'main',
        node: 'a',
        path: 'a',
        models: [],
        via: ['mesh'],
        mesh: 'tile',
    });
    assert.deepEqual(items[2], {
        scene: 'main',
        node: 'detail',
        path: 'z/branch@0/detail@0',
        models: ['tree', 'leaf'],
        via: ['mesh'],
        mesh: 'tile',
        hidden: true,
    });
    assert.equal(items[5].path, 'z/branch@1');
    assert.equal(items[9].hidden, undefined);
    for (const name of ['main', 'side']) {
        const paths = built.scenes[name].nodes
            .filter((n) => n.mesh === 'tile')
            .map((n) => n.id)
            .sort();
        assert.deepEqual(
            items
                .filter((n) => n.scene === name)
                .map((n) => n.path)
                .sort(),
            paths
        );
    }
    const models = inspectUsage(p, { collection: 'models', id: 'leaf' });
    assert.equal(models.total, 6);
    assert.equal(models.authored.total, 1);
    assert.equal(models.items[0].path, 'z/branch@0');
    assert.deepEqual(models.items[0].models, ['tree']);
    assert.deepEqual(models.items[0].via, ['model']);
    assert.deepEqual(walk(p, query, 7).items, items);
});

test('a material, texture and mesh with the same ID resolve independently, including maps with no users', () => {
    const p = emptyProject();
    p.meshes.tile = box;
    p.textures.tile = { kind: 'grain', colors: ['#ffffff', '#000000'] };
    p.materials = {
        tile: { color: '#cccccc', texture: 'tile' },
        trim: { color: '#000000', texture: 'tile' },
        spare: { color: '#ffffff', texture: 'tile' },
    };
    p.models.spare = { nodes: { dormant: { mesh: 'tile', material: 'spare' } } };
    p.scenes.main.nodes = {
        trim: { mesh: 'tile', material: 'trim', repeat: line(2) },
        panel: { mesh: 'tile', material: 'tile' },
        blank: { mesh: 'tile' },
    };
    validateProject(p);
    const texture = inspectUsage(p, { collection: 'textures', id: 'tile' });
    assert.deepEqual(
        texture.authored.items.map((n) => [n.collection, n.id, n.field]),
        [
            ['materials', 'spare', 'texture'],
            ['materials', 'tile', 'texture'],
            ['materials', 'trim', 'texture'],
        ]
    );
    assert.deepEqual(
        texture.items.map((n) => [n.path, n.material]),
        [
            ['panel', 'tile'],
            ['trim@0', 'trim'],
            ['trim@1', 'trim'],
        ]
    );
    assert.equal(inspectUsage(p, query).total, 4);
    assert.equal(inspectUsage(p, { collection: 'materials', id: 'tile' }).total, 1);
    const spare = inspectUsage(p, { collection: 'materials', id: 'spare' });
    assert.equal(spare.total, 0);
    assert.equal(spare.authored.total, 1);
    assert.equal(spare.authored.items[0].node, 'dormant');
    const unused = inspectUsage(p, { collection: 'models', id: 'spare' });
    assert.deepEqual(unused.items, []);
    assert.equal(unused.authored.total, 0);
    assert.equal(unused.nextOffset, undefined);
});

test('clip usage counts distinct animated nodes per instance, including hidden targets, empty clip bindings and camera', () => {
    const p = emptyProject();
    function track(node, property) {
        return { node, property, keys: [[0, 1, 0, 0]] };
    }
    p.clips.pan = {
        duration: 1,
        tracks: [
            track('camera', 'target'),
            track('camera', 'position'),
            track('subject', 'rotation'),
        ],
    };
    p.clips.spin = {
        duration: 1,
        tracks: [track('subject', 'rotation'), track('subject', 'position')],
    };
    p.clips.empty = { duration: 1, tracks: [] };
    p.models.wheel = {
        nodes: { subject: { parent: 'axle' }, axle: { hidden: true } },
        clips: ['spin', 'empty', 'empty'],
    };
    p.models.unused = { nodes: { subject: {} }, clips: ['spin'] };
    p.scenes.main.nodes = { subject: {}, wheel: { model: 'wheel', repeat: line(4) } };
    p.scenes.main.clips = ['pan'];
    validateProject(p);
    const pan = inspectUsage(p, { collection: 'clips', id: 'pan' });
    assert.equal(pan.authored.total, 1);
    assert.deepEqual(
        pan.items.map((x) => x.path),
        ['camera', 'subject']
    );
    assert.deepEqual(pan.items[0].models, []);
    const spin = inspectUsage(p, { collection: 'clips', id: 'spin' });
    assert.equal(spin.authored.total, 2);
    assert.equal(spin.total, 4);
    assert.ok(spin.items.every((n) => n.hidden && n.node === 'subject'));
    assert.equal(spin.items[1].path, 'wheel@1/subject');
    const empty = walk(p, { collection: 'clips', id: 'empty' }, 1);
    assert.equal(empty.items.length, 0);
    assert.deepEqual(
        empty.authored.map((n) => n.index),
        [1, 2]
    );
});

test('a late page skips whole repeated subtrees and never reads vertex buffers', () => {
    const p = emptyProject();
    p.meshes.tile = box;
    p.models.line = { nodes: { part: { mesh: 'tile', repeat: line(31) } } };
    p.scenes.main.nodes = { row: { model: 'line', repeat: line(256) } };
    for (const name of ['left', 'right', 'below']) p.scenes[name] = structuredClone(p.scenes.main);
    validateProject(p);
    p.meshes.tile = {
        kind: 'mesh',
        get positions() {
            throw Error('geometry touched');
        },
    };
    // An ordinary page near the end of 4 * 8,192 expanded nodes should visit a
    // handful of repeated definitions, regardless of how many paths it skips.
    let reads = 0;
    const many = {
        get count() {
            reads++;
            return 31;
        },
        kind: 'line',
        step: [1, 0, 0],
    };
    p.models.line.nodes.part.repeat = many;
    const total = 31 * 256 * 4;
    const tail = inspectUsage(p, { ...query, offset: total - 3 });
    assert.ok(reads < 20);
    assert.equal(tail.total, total);
    assert.equal(tail.authored.total, 1);
    assert.deepEqual(tail.authored.items, []);
    assert.equal(tail.nextOffset, undefined);
    assert.deepEqual(
        tail.items.map((n) => [n.scene, n.path]),
        [28, 29, 30].map((i) => ['right', 'row@255/part@' + i])
    );
    const more = inspectUsage(p, { ...query, offset: 31 * 10 - 2 });
    assert.deepEqual(
        more.items.map((n) => n.path),
        [
            'row@9/part@29',
            'row@9/part@30',
            'row@10/part@0',
            'row@10/part@1',
            'row@10/part@2',
            'row@10/part@3',
        ]
    );
    assert.equal(more.nextOffset, 31 * 10 + 4);
    assert.deepEqual(inspectUsage(p, { ...query, offset: total }).items, []);
});

test('one shared cursor never skips authored rows or instances across the 20k budget, even with 63-character IDs', () => {
    const long = (key, i) => key + String(i).padStart(63 - key.length, '0');
    const p = emptyProject();
    const id = long('mesh', 0),
        material = long('material', 0);
    p.meshes[id] = box;
    p.materials[material] = { color: '#eeeeee' };
    delete p.scenes.main;
    for (let i = 0; i < 32; i++) p.scenes[long('scene', i)] = { camera, nodes: {} };
    p.entry = long('scene', 0);
    let owner = p.scenes[p.entry];
    for (let i = 0; i < 12; i++) {
        const name = long('model', i);
        owner.nodes[long('nested', i)] = { model: name };
        owner = p.models[name] = { nodes: {} };
    }
    const names = Array.from({ length: 35 }, (_, i) => long('leaf', i));
    for (const name of names.toReversed()) owner.nodes[name] = { mesh: id, material };
    const spare = (p.models.unused = { nodes: {} });
    for (let i = 0; i < 14; i++) spare.nodes[long('spare', i)] = { mesh: id };
    validateProject(p);
    const q = { collection: 'meshes', id };
    const { authored, items, pages } = walk(p, q);
    assert.equal(authored.length, 49);
    assert.equal(items.length, 35);
    assert.equal(items[0].models.length, 12);
    assert.equal(items[0].path.length, 13 * 64 - 1);
    assert.ok(pages[0].nextOffset < 12);
    assert.deepEqual(
        authored.slice(0, 35).map((x) => x.node),
        names
    );
    assert.deepEqual(
        items.map((x) => x.node),
        names
    );
    assert.deepEqual(walk(p, q, 4).authored, authored);
    assert.deepEqual(walk(p, q, 4).items, items);
});

test('queries reject unsafe IDs, extra fields, unknown assets and invalid offsets before returning data', () => {
    const p = emptyProject();
    p.meshes.tile = box;
    validateUsageQuery(query);
    validateUsageQuery({ ...query, offset: 350000, limit: 12 });
    for (const bad of [
        null,
        [],
        {},
        Object.create(query),
        { ...query, scope: 'all' },
        ...['__proto__', 'constructor', 'missing/part', '1id', 'path@2', 'a'.repeat(64), 1].map(
            (id) => ({ ...query, id })
        ),
        ...['scenes', 'skins', 'materials.name', 'constructor', 'anything', null].map(
            (collection) => ({ ...query, collection })
        ),
        ...[NaN, Infinity, -1, 1.5, 350001, '0', null].map((offset) => ({ ...query, offset })),
        ...[-1, 0, 13, 0.25, '1', NaN, null].map((limit) => ({ ...query, limit })),
    ]) {
        assert.throws(() => validateUsageQuery(bad));
        assert.throws(() => inspectUsage(p, bad));
    }
    assert.throws(() => inspectUsage(p, { ...query, id: 'missing' }), /missing/);
    assert.throws(() => inspectUsage(p, { ...query, offset: 1 }), /offset/);
});

test('guard against unattached cycles and excess fanout or depth without expanding the malformed graph', () => {
    const p = emptyProject();
    p.meshes.tile = box;
    p.meshes.recursive = {
        kind: 'solid',
        operation: 'union',
        pieces: [{ mesh: 'recursive' }, { mesh: 'tile' }],
    };
    assert.throws(() => inspectUsage(p, query), /nested solid/);
    delete p.meshes.recursive;
    p.models.a = { nodes: { b: { model: 'b' } } };
    p.models.b = { nodes: { a: { model: 'a' } } };
    assert.throws(() => inspectUsage(p, query), /cycle/);
    p.models.b.nodes.a = { parent: 'a', mesh: 'tile' };
    assert.throws(() => inspectUsage(p, query), /cycle/);
    p.models.a.nodes.b.repeat = line(512);
    p.models.b.nodes.a = { mesh: 'tile', repeat: line(512) };
    assert.throws(() => inspectUsage(p, query), /budget/);
    // Cache the short chains first, then reach them through one instance too many.
    p.models = {};
    for (let i = 0; i < 13; i++)
        p.models['model' + String(i).padStart(2, '0')] = {
            nodes: {
                part:
                    i === 0
                        ? { mesh: 'tile' }
                        : { model: 'model' + String(i - 1).padStart(2, '0') },
            },
        };
    p.scenes.main.nodes.root = { model: 'model12' };
    assert.throws(() => inspectUsage(p, query), /depth/);
});

test('instance paths and their ordered model guards feed a local edit without touching siblings', () => {
    const p = emptyProject();
    p.meshes.tile = box;
    p.models.leaf = { nodes: { patch: { mesh: 'tile' } } };
    p.models.outer = { nodes: { inset: { model: 'leaf', parent: 'holder' }, holder: {} } };
    p.scenes.main.nodes = { left: { model: 'outer' }, right: { model: 'outer' } };
    const selected = inspectUsage(p, query).items[0];
    const parts = selected.path.split('/');
    assert.equal(parts.pop(), selected.node);
    const copies = selected.models.map((id, i) => [id, 'copy' + i]);
    const q = editProject(p, [
        { op: 'localModel', id: selected.scene, path: parts.join('/'), copies },
        { op: 'copyMesh', id: 'localTile', from: 'tile' },
        { op: 'node', id: selected.node, model: copies.at(-1)[1], value: { mesh: 'localTile' } },
    ]);
    const result = inspectUsage(q, { ...query, id: 'localTile' });
    assert.deepEqual(
        result.items.map((x) => [x.path, x.models]),
        [['left/inset/patch', ['copy0', 'copy1']]]
    );
    assert.deepEqual(
        inspectUsage(q, query).items.map((x) => x.path),
        ['right/inset/patch']
    );
    assert.equal(inspectUsage(p, query).total, 2);
});
