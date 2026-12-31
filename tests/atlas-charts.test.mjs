import assert from 'node:assert/strict';
import test from 'node:test';
import { atlasCharts, verifyAtlasCharts } from '../src/geometry/atlasCharts.ts';
import { box, plane, sphere, torus } from '../src/geometry/primitives.ts';
import { surface, grid, vertex } from '../src/geometry/surface.ts';
import { topology } from '../src/geometry/topology.ts';

function triangle(uv, id) {
    return [0, 1, 2].map((k) => uv.slice(6 * id + 2 * k, 6 * id + 2 * k + 2));
}
function turn(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
}

// Independent polygon clipping oracle, used on the well-scaled fixtures below.
function commonArea(poly, clip) {
    const sign = Math.sign(turn(...clip));
    for (let i = 0; i < 3; i++) {
        const a = clip[i],
            b = clip[(i + 1) % 3];
        const out = [];
        for (let j = 0; j < poly.length; j++) {
            const start = poly[j],
                end = poly[(j + 1) % poly.length];
            const x = sign * turn(a, b, start),
                y = sign * turn(a, b, end);
            if (x >= 0) out.push(start);
            if (x * y < 0) out.push(start.map((v, k) => v + ((end[k] - v) * x) / (x - y)));
        }
        poly = out;
    }
    let area = 0;
    for (let i = 1; i < poly.length - 1; i++) area += turn(poly[0], poly[i], poly[i + 1]);
    return Math.abs(area) / 2;
}

function check(mesh, source) {
    const t = topology(mesh);
    const { charts, uv } = atlasCharts(mesh, t, source);
    assert.equal(uv.length, 2 * mesh.indices.length);
    assert.deepEqual(
        charts.flatMap((c) => c.faces).sort((a, b) => a - b),
        Array.from({ length: mesh.indices.length / 3 }, (_, i) => i)
    );
    for (const { faces, min, max } of charts) {
        const loops = faces.map((f) => triangle(uv, f));
        const active = new Set(faces),
            connected = new Set([faces[0]]);
        for (const f of connected)
            for (let j = 3 * f; j < 3 * f + 3; j++) {
                const neighbor = Math.floor(t.twin[j] / 3);
                if (active.has(neighbor)) connected.add(neighbor);
            }
        assert.equal(connected.size, faces.length);
        const sign = Math.sign(turn(...loops[0]));
        if (source === 'box') assert.equal(sign, 1);
        for (let i = 0; i < loops.length; i++) {
            assert.equal(Math.sign(turn(...loops[i])), sign);
            for (let j = 0; j < i; j++)
                assert.ok(
                    commonArea(loops[i], loops[j]) < 1e-12,
                    'overlap on faces ' + faces[i] + ' and ' + faces[j]
                );
        }
        for (const k of [0, 1]) {
            const values = loops.flat().map((point) => point[k]);
            assert.equal(min[k], Math.min(...values));
            assert.equal(max[k], Math.max(...values));
        }
    }
    verifyAtlasCharts(uv, charts);
    return { charts, uv };
}

test('six signed box sides project into positive local-length charts with accurate extents', () => {
    const source = box([2, 4, 8], 0, 3);
    const t = topology(source);
    const before = structuredClone({ source, t });
    const result = check(source, 'box');
    assert.equal(result.charts.length, 6);
    const areas = result.charts.map(({ faces, min, max }) => {
        assert.equal(faces.length, 18);
        return (max[0] - min[0]) * (max[1] - min[1]);
    });
    assert.deepEqual(areas, [32, 32, 16, 16, 8, 8]);
    assert.deepEqual(atlasCharts(source, t, 'box'), result);
    assert.deepEqual({ source, t }, before);
    for (const source of ['uv', 'box']) {
        const rounded = box([2, 4, 8], 0.12, 2);
        assert.equal(check(rounded, source).charts.length, 6);
    }
});

function splitSheet() {
    return {
        ...surface(),
        positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0],
        indices: [0, 1, 2, 3, 4, 5],
        uvs: [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1],
    };
}

test('existing UVs use welded adjacency, exact reversed endpoint pairs and matching orientation', () => {
    const m = splitSheet();
    const before = structuredClone(m);
    const one = check(m, 'uv');
    assert.equal(one.charts.length, 1);
    assert.deepEqual(one.uv, m.uvs);
    one.uv[0] = 555;
    assert.deepEqual(m, before);
    const mirror = { ...m, uvs: m.uvs.map((v, i) => (i % 2 === 0 ? -v : v)) };
    assert.equal(check(mirror, 'uv').charts.length, 1);
    for (const index of [6, 7, 8, 9]) {
        const cut = structuredClone(m);
        cut.uvs[index] += 1e-12;
        assert.equal(check(cut, 'uv').charts.length, 2);
        assert.equal(check(cut, 'box').charts.length, 1);
    }
    const folded = structuredClone(m);
    folded.uvs.splice(10, 2, 1, 0);
    assert.equal(check(folded, 'uv').charts.length, 2);
    const separate = structuredClone(m);
    for (let i = 11; i < 18; i += 3) separate.positions[i] = 0.1;
    assert.equal(check(separate, 'uv').charts.length, 2);
    assert.equal(check(separate, 'box').charts.length, 2);
});

function coil(segments, period, drift) {
    const shape = surface();
    function xy(i, j) {
        const angle = ((i % period) * 2 * Math.PI) / period;
        const radius = 2 - j + drift * i;
        return [radius * Math.cos(angle), radius * Math.sin(angle)];
    }
    grid(shape, segments, 1, (i, j) => [...xy(i, j), i * 0.01], xy);
    return shape;
}

test('continuous spiral projections split on partial and exact self-overlap in both sources', () => {
    for (const model of [coil(36, 16, 0), coil(34, 15.4, 0.015)]) {
        for (const source of ['box', 'uv']) {
            const { charts, uv } = check(model, source);
            assert.equal(charts.length, 3);
            const faces = Array.from({ length: model.indices.length / 3 }, (_, i) => i);
            assert.throws(() => verifyAtlasCharts(uv, [{ faces }]), /overlap/i);
        }
        const flipped = { ...model, uvs: model.uvs.map((x, i) => (i % 2 === 0 ? -x : x)) };
        assert.equal(check(flipped, 'uv').charts.length, 3);
    }
});

test('common curved shapes retain continuous islands and do not split along the tessellation', () => {
    for (const [mesh, boxCount] of [
        [sphere(1, 16, 8), 6],
        [torus(2, 0.5, 16, 8), 10],
        [plane([2, 3], 12, 7), 1],
    ]) {
        assert.equal(check(mesh, 'uv').charts.length, 1);
        assert.equal(check(mesh, 'box').charts.length, boxCount);
    }
});

test('packed coordinates allow boundary contact and reject crossing, slivers or containment', () => {
    const a = [0, 0, 1, 0, 0, 1];
    const verify = (b) => verifyAtlasCharts([...a, ...b], [{ faces: [0, 1] }]);
    for (const b of [
        [1, 0, 1, 1, 0, 1],
        [0, 1, 1, 1, 1, 0],
        [0.25, 0.75, 0.75, 0.25, 1, 1],
        [0.5, 0.5, 1.5, 0.5, 0.5, 1.5],
    ])
        assert.doesNotThrow(() => verify(b));
    for (const b of [
        a,
        [0, 0, 0, 1, 1, 0],
        [0.1, 0.1, 0.2, 0.1, 0.1, 0.2],
        [-2, -2, 4, -2, -2, 4],
        [-1, 0.2, 2, 0.2, 2, 0.3],
        [0.5, 0.5 - Number.EPSILON, 1.5, 0.5, 0.5, 1.5],
    ])
        assert.throws(() => verify(b), RangeError);
    const eps = Number.EPSILON;
    // The true determinant is eps squared, while direct double products cancel.
    const tiny = [0, 0, 1, 1 + eps, 1 - eps, 1];
    assert.equal(turn(...triangle(tiny, 0)), 0);
    assert.doesNotThrow(() => verifyAtlasCharts(tiny, [{ faces: [0] }]));
});

test('float32 verification detects overlap introduced by rounding even when both signs survive', () => {
    const uv = [0.3, 0.3, 0.7, 0.3, 0.3, 0.7, 0.304, 0.6960000001, 0.9, 0.65, 0.65, 0.9];
    const rounded = uv.map(Math.fround);
    for (const i of [0, 1]) assert.ok(turn(...triangle(rounded, i)) > 0);
    const chart = [{ faces: [0, 1] }];
    assert.doesNotThrow(() => verifyAtlasCharts(uv, chart));
    assert.throws(() => verifyAtlasCharts(rounded, chart), /overlap/i);
    assert.doesNotThrow(() => verifyAtlasCharts(rounded, [{ faces: [0] }, { faces: [1] }]));
});
test('welded geometry can give one render slot multiple box coordinates, and UV mode reads original indices', () => {
    const source = box([2, 4, 8], 0, 1);
    const t = topology(source);
    const welded = { ...surface(), positions: t.points.flat(), indices: [...t.corners] };
    const before = structuredClone(welded);
    const result = check(welded, 'box');
    assert.deepEqual(result, check(source, 'box'));
    assert.deepEqual(welded, before);
    const flat = plane([3, 5], 4, 2);
    const layout = check(flat, 'uv');
    assert.deepEqual(
        layout.uv,
        flat.indices.flatMap((i) => flat.uvs.slice(2 * i, 2 * i + 2))
    );
});

test('collapsed inputs identify their face, and verification checks exact chart membership', () => {
    const m = splitSheet();
    const t = topology(m);
    for (const uv of [
        [0, 0, 1, 1, 2, 2],
        [0, 0, 1, 0, 1, 0],
        [0, 0, 0, 0, 0, 0],
    ]) {
        const invalid = { ...m, uvs: [...m.uvs.slice(0, 6), ...uv] };
        assert.throws(() => atlasCharts(invalid, t, 'uv'), /Collapsed UV triangle 1/);
        assert.equal(atlasCharts(invalid, t, 'box').charts.length, 1);
    }
    const invalid = { ...m, uvs: [NaN, ...m.uvs.slice(1)] };
    assert.throws(() => atlasCharts(invalid, t, 'uv'), RangeError);
    assert.throws(() => atlasCharts(m, t, 'something'), RangeError);
    for (const faces of [[1], [], [0, 0], [1, 1], [0, 1.5], [1, 2], [-1, 0]]) {
        assert.throws(() => verifyAtlasCharts(m.uvs, [{ faces }]), RangeError);
    }
    assert.throws(() => verifyAtlasCharts(m.uvs, [{ faces: [0] }, { faces: [0, 1] }]), RangeError);
    assert.throws(() => atlasCharts({ ...m, indices: new Array(32769 * 3) }, t, 'box'), RangeError);
    assert.throws(() => verifyAtlasCharts(new Array(32769 * 6), [{ faces: [0] }]), RangeError);
});

test('512 disconnected islands fit exactly and the next island fails during growth', () => {
    const m = surface();
    function add(i) {
        const a = vertex(m, [i * 2, 0, 0], 0, 0);
        vertex(m, [i * 2 + 1, 0, 0], 1, 0);
        vertex(m, [i * 2, 1, 0], 0, 1);
        m.indices.push(a, a + 1, a + 2);
    }
    for (let i = 0; i < 512; i++) add(i);
    const { uv, charts } = atlasCharts(m, topology(m), 'uv');
    assert.equal(charts.length, 512);
    assert.doesNotThrow(() => verifyAtlasCharts(uv, charts));
    add(512);
    assert.throws(() => atlasCharts(m, topology(m), 'uv'), /chart budget/);
    assert.throws(() => verifyAtlasCharts(m.uvs, [...charts, { faces: [512] }]), RangeError);
});

test('an adversarial angular fan with quadratically many candidate pairs fails closed', () => {
    // Every box includes the origin, but the interiors of the triangles are disjoint.
    // A dense fan must not turn a bounded query into unlimited all-pairs work.
    const corners = [];
    for (let i = 0; i < 1600; i++) {
        const a = 0.1 + i * 0.0008,
            b = 0.1 + (i + 1) * 0.0008;
        corners.push(0, 0, Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b));
    }
    const faces = Array.from({ length: 1600 }, (_, i) => i);
    assert.throws(() => verifyAtlasCharts(corners, [{ faces }]), /budget/);
});
