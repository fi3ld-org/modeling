import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject, emptyProject, packProject, readProject } from '../src/index.ts';

function fixture() {
    const p = emptyProject();
    p.meshes.unit = { kind: 'box', size: [1, 1, 1] };
    p.models.parcel = { nodes: { box: { mesh: 'unit' } } };
    p.models.house = { nodes: { window: { position: [1, 1, 0] } } };
    const s = p.scenes.main;
    s.nodes = {
        bike: { mesh: 'unit' },
        rack: { parent: 'bike', position: [0, 1, 1] },
        depot: { position: [6, 0, -1], rotation: [0, 1, 0] },
        item: { model: 'parcel', hidden: true },
        ribbon: { parent: 'item', mesh: 'unit' },
        door: { model: 'house', position: [0, 0, -8] },
        guest: { mesh: 'unit', hidden: true },
        star: { mesh: 'unit', position: [0, 0, -4] },
    };
    s.game = { mode: 'drive', player: 'bike', speed: 9, floor: 0 };
    s.sounds = { bell: { preset: 'bell' } };
    const route = {
        startAt: 'depot',
        seconds: 10,
        timeout: 'late',
        finish: 'done',
        completed: 'deliveries',
        express: { label: 'Throw', radius: 4, seconds: 2, result: 'bonus', sound: 'bell' },
        transfer: { node: 'item', from: 'rack', duration: 0.6, height: 1.4 },
        stops: [
            {
                node: 'door',
                label: 'Home',
                hold: 0.2,
                maxSpeed: 1.5,
                seconds: 1,
                recipient: 'door/window',
                set: { happy: 1 },
            },
        ],
        pickups: { nodes: ['star'] },
    };
    s.story = {
        start: 'run',
        variables: { happy: { max: 1 }, bonus: { max: 1 }, deliveries: { max: 1 } },
        bindings: [
            { node: 'guest', visible: { happy: 1 } },
            { node: 'star', visible: { happy: 1 } },
        ],
        pages: {
            run: { controller: true, route },
            late: { layout: 'end', text: 'Too late' },
            done: { layout: 'end', text: 'Delivered {deliveries}, express {bonus}' },
        },
    };
    return p;
}

test('delivery saves and compiles with model anchors, a reusable parcel, a live reaction and distinct results', async () => {
    const p = fixture();
    const stage = packProject(await compileProject(readProject(JSON.stringify(p)))).scenes.main;
    assert.deepEqual(stage.story, p.scenes.main.story);
    const nodes = new Map(stage.nodes.map((n) => [n.id, n]));
    assert.equal(nodes.get('item').hidden, true);
    assert.equal(nodes.get('item/box').parent, 'item');
    assert.equal(nodes.get('ribbon').parent, 'item');
    assert.equal(nodes.get('rack').parent, 'bike');
    assert.equal(nodes.get('door/window').parent, 'door');
});

test('delivery options are independent and an ordinary stop can share a route with a recipient', () => {
    const p = fixture();
    const r = p.scenes.main.story.pages.run.route;
    r.stops.unshift({ node: 'depot', label: 'Start' });
    delete r.express;
    delete r.startAt;
    readProject(JSON.stringify(p));
    delete r.transfer;
    delete r.stops[1].recipient;
    readProject(JSON.stringify(p));
});

const flutter = [{ wave: 'sin', property: 'rotation', period: 0.3, amount: [0, 0, 0.5] }];

test('a parcel can flutter locally and trigger a separate reaction when it lands', async () => {
    const p = fixture();
    const s = p.scenes.main;
    s.nodes.ribbon.motion = flutter;
    p.models.parcel.nodes.box.motion = flutter;
    s.story.pages.run.route.stops[0].setOnArrival = { happy: 0 };
    const scene = packProject(await compileProject(readProject(JSON.stringify(p)))).scenes.main;
    assert.deepEqual(scene.story.pages.run.route.stops[0].setOnArrival, { happy: 0 });
    for (const name of ['ribbon', 'item/box']) {
        assert.deepEqual(scene.nodes.find((node) => node.id === name).motion, flutter);
    }
});

function rejects(cases) {
    for (const mutate of cases) {
        const p = fixture();
        const s = p.scenes.main;
        mutate(s.story.pages.run.route, s, p);
        assert.throws(() => readProject(JSON.stringify(p)), /Invalid simulation/, String(mutate));
    }
}

test('delivery anchors and parcel have one unambiguous owner, including descendant meshes', () => {
    const body = { kind: 'static', shape: 'box', size: [1, 1, 1] };
    rejects([
        (r) => (r.startAt = 'bike'),
        (r) => (r.startAt = 'rack'),
        (r) => (r.startAt = 'missing'),
        (r) => (r.transfer.node = 'rack'),
        (r) => (r.transfer.node = 'star'),
        (r) => (r.transfer.from = 'item/box'),
        (r) => (r.transfer.from = 'missing'),
        (r) => (r.transfer.duration = 0),
        (r) => (r.transfer.height = -1),
        (r) => (r.stops[0].recipient = 'door/missing'),
        (r) => (r.stops[0].recipient = 'ribbon'),
        (r) => delete r.transfer,
        (r) => delete r.stops[0].recipient,
        (r, s) => s.story.bindings.push({ node: 'item/box', visible: { happy: 0 } }),
        (r, s) => (s.nodes.item.motion = flutter),
        (r, s) => (s.nodes.ribbon.body = body),
        (r, s, p) => (p.models.parcel.nodes.box.body = body),
    ]);
});

test('express bonuses use timed one-shot effects and stop facts cannot overwrite counters', () => {
    rejects([
        (r) => (r.express.label = 'Two\nlines'),
        (r) => delete r.express.radius,
        (r) => (r.express.radius = 0),
        (r) => (r.express.seconds = -1),
        (r) => (r.express.sound = 'missing'),
        (r, s) => (s.sounds.bell.autostart = true),
        (r) => {
            delete r.seconds;
            delete r.timeout;
            delete r.stops[0].seconds;
        },
        (r) => (r.express.result = 'deliveries'),
        (r) => (r.express.result = 'missing'),
        (r) => (r.stops[0].setOnArrival = { deliveries: 0 }),
        (r) => (r.stops[0].setOnArrival = { happy: 2 }),
        (r) => r.stops.push({ node: 'depot', label: 'No flight', setOnArrival: { happy: 1 } }),
        (r) => (r.stops[0].set = { unknown: 1 }),
        (r) => (r.stops[0].set = { happy: 0.5 }),
        (r) => (r.stops[0].set = { happy: 2 }),
        (r) => (r.stops[0].set = { bonus: 1 }),
        (r) => (r.stops[0].set = { deliveries: 1 }),
    ]);
});
