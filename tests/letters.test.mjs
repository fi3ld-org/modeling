import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMesh, estimateMesh, inspectMesh } from '../src/geometry/index.ts';
import { letterOutlines } from '../src/geometry/letters/index.ts';

const capitals = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const figures = '0123456789';
const accents = 'ÁÉÍÓÚÝÀÈÌÒÙÂÊÎÔÛÄËÏÖÜŸÃÑÕÅÇ';
const signs =
    '. , : ; · • … ° ? ¿ ! ¡ - – — − _ / \\ | \' ’ ‘ " “ ” ( ) [ ] « » < > + = × * # % &'.replaceAll(
        ' ',
        ''
    );
const alphabet = capitals + figures + accents + signs;
const lettering = (text, changes) => ({
    kind: 'lettering',
    text,
    height: 1,
    depth: 0.1,
    ...changes,
});
const outlines = (text, changes) => letterOutlines(lettering(text, changes));

function xs(islands) {
    return islands.flatMap((island) =>
        island.outer.flatMap((point) => point.filter((_, i) => !(i % 2)))
    );
}
function extents(islands) {
    const x = xs(islands);
    return [Math.min(...x), Math.max(...x)];
}
function close(a, b) {
    assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
}

test('every mark extrudes at coarse, default and fine resolution, including its counters', () => {
    assert.equal(new Set(alphabet).size, 104);
    for (const text of alphabet) {
        const islands = outlines(text);
        const counters = islands.reduce((n, island) => n + (island.holes?.length ?? 0), 0);
        const plain = text.normalize('NFD')[0];
        const expected = 'B8%&'.includes(plain) ? 2 : 'ADOPQR0469°#'.includes(plain) ? 1 : 0;
        assert.equal(counters, expected + Number(text === 'Å'), text);
        for (const steps of [1, 6, 32]) {
            const recipe = lettering(text, { steps });
            const mesh = buildMesh(recipe);
            const report = inspectMesh(mesh);
            assert.ok(
                report.closed && report.signedVolume > 0 && !report.degenerateTriangles,
                text
            );
            assert.equal(report.components, islands.length, text);
            assert.equal(report.eulerCharacteristic, 2 * (islands.length - counters), text);
        }
    }
});

test('theater and calendar signs fit the predicted budget, independent of serialization', (t) => {
    const rows = [];
    for (const text of [
        'CINE',
        'MIRAMAR',
        'NIMBO',
        'ÍCARO 35',
        'CAFÉ',
        'ESTACIÓN',
        '31 DIC 2026',
    ]) {
        const recipe = lettering(text);
        const estimate = estimateMesh(recipe);
        const start = performance.now();
        const mesh = buildMesh(recipe);
        const elapsed = performance.now() - start;
        const report = inspectMesh(mesh);
        assert.equal(report.vertices, estimate.vertices);
        assert.equal(report.triangles, estimate.triangles);
        assert.ok(report.closed && report.signedVolume > 0 && report.triangles < 2000, text);
        assert.equal(report.components, outlines(text).length, text);
        assert.deepEqual(buildMesh(JSON.parse(JSON.stringify(recipe))), mesh);
        rows.push([text, report.vertices, report.triangles, +elapsed.toFixed(2)]);
    }
    t.diagnostic('Sign, vertices, triangles, build milliseconds ' + JSON.stringify(rows));
});

test('slanted stems and crossing bars retain positive cap UVs at render precision', () => {
    for (const [text, width, slant] of [
        ['H', 0.25, -1],
        ['#', 4, 1],
        ['BEHPR×#ÉÈÊË', 1, 0.22],
    ]) {
        const mesh = buildMesh(lettering(text, { width, slant }));
        const { indices, uvs } = mesh;
        const uv = new Float32Array(uvs);
        for (let i = 0; i < indices.length; i += 3) {
            const a = 2 * indices[i],
                b = 2 * indices[i + 1],
                c = 2 * indices[i + 2];
            const area =
                (uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) -
                (uv[c] - uv[a]) * (uv[b + 1] - uv[a + 1]);
            assert.ok(area > 0, text);
        }
    }
});

test('every pair has clearance at minimum tracking, including accent and overhang pairs', () => {
    // When the convex hulls separate on X, the outlines are also separated
    // under the shared invertible shear and scale. Exercise the full contact
    // validator for all remaining pairs, including the coarsest tessellation.
    const counts = new Map([...alphabet].map((c) => [c, outlines(c).length]));
    let overlapping = 0;
    for (const a of alphabet)
        for (const b of alphabet) {
            const text = a + b,
                tracking = -0.05;
            const islands = outlines(text, { tracking }),
                split = counts.get(a);
            if (extents(islands.slice(0, split))[1] < extents(islands.slice(split))[0]) continue;
            overlapping++;
            for (const steps of [1, 6])
                assert.doesNotThrow(() => estimateMesh(lettering(text, { steps, tracking })), text);
        }
    assert.ok(overlapping > 10);
});

test('cap height, side bearings, optical pairs, fixed figures and em spacing', () => {
    const options = { height: 100, align: 'left' };
    const span = (text, changes) => extents(outlines(text, { ...options, ...changes }));
    assert.deepEqual(span('H'), [0, 67]);
    assert.deepEqual(span('H', { align: 'right' }), [-67, 0]);
    assert.deepEqual(span('H', { align: 'center' }), [-33.5, 33.5]);
    assert.deepEqual(span('H', { width: 0.5 }), [0, 33.5]);
    assert.deepEqual(span('H', { slant: 0.2 }), [0, 87]);
    assert.deepEqual(span('H', { slant: -0.2 }), [-20, 67]);
    const baseline = span('HH')[1];
    close(span('HH', { tracking: 0.1 })[1], baseline + 10);
    close(span('HH', { tracking: 0.1, width: 2 })[1], (baseline + 10) * 2);
    assert.ok(span('H H')[1] > baseline);
    assert.ok(span('AV')[1] < span('A')[1] + span('V')[1]);
    for (const c of figures) assert.deepEqual(span('0' + c + '0'), [0, 204]);
    const { min, max } = inspectMesh(buildMesh(lettering('AÍO', { height: 2, depth: 0.5 })));
    close(min[1], 0);
    close(max[1], 2.5);
    close(min[2], -0.25);
    close(max[2], 0.25);
});

test('combining accents and lowercase normalize without changing the saved line or master glyphs', () => {
    const text = '¡Ícaro! ¿Año? Café ÅÇÜ';
    const explicit = outlines(text.toUpperCase());
    const recipe = lettering(text.normalize('NFD'));
    const snapshot = structuredClone(recipe);
    const first = letterOutlines(recipe);
    assert.deepEqual(first, explicit);
    first[0].outer[0][0] = 42;
    first.find((g) => g.holes).holes[0].splice(0);
    assert.deepEqual(letterOutlines(recipe), explicit);
    assert.deepEqual(recipe, snapshot);
});

test('restricted alphabet, finite transform and bounded contours before mesh allocation', () => {
    assert.doesNotThrow(() => estimateMesh(lettering('a\u0301'.repeat(64))));
    for (const text of [
        '',
        ' ',
        '\t',
        '\n',
        'M\nA',
        'ab🙂',
        'ß',
        '\u0301',
        'A'.repeat(65),
        2,
        ['a'],
    ])
        assert.throws(() => outlines(text), RangeError);
    for (const bad of [
        { height: 0 },
        { height: Infinity },
        { depth: -1 },
        { depth: null },
        { steps: 0 },
        { steps: 1.2 },
        { steps: 33 },
        { width: 0.249 },
        { width: 4.001 },
        { width: '1' },
        { slant: -1.1 },
        { slant: 1.01 },
        { slant: NaN },
        { tracking: -0.051 },
        { tracking: 2.1 },
        { align: 'justify' },
        { kind: 'outline' },
        { font: 'Arial' },
    ])
        assert.throws(() => outlines('A', bad), RangeError);
    assert.throws(() => estimateMesh(lettering('O'.repeat(64), { steps: 32 })), /4096/);
    assert.throws(() => estimateMesh(lettering('…'.repeat(64))), RangeError);
    assert.throws(() => estimateMesh(lettering('OOO', { height: 10000, width: 4 })), RangeError);
});
