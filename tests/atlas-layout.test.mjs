import assert from 'node:assert/strict';
import test from 'node:test';
import { atlasLayout } from '../src/geometry/atlasLayout.ts';

function rectangle(w, h, x = 0, y = 0) {
    return { min: [x, y], max: [x + w, y + h] };
}
function seeded(n, nearSquare = false) {
    let seed = 12435;
    const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    return Array.from({ length: n }, (_, i) => {
        const side = () => (nearSquare ? 2 + random() : 1 + 12 * random());
        return rectangle(side(), side(), -i * 2, i);
    });
}

// Reconstruct the consumer's transform and check exact clearances after GPU conversion.
function verify(charts, pad, rotate) {
    const result = atlasLayout(charts, pad, rotate);
    const { scale, placements } = result;
    assert.ok(scale > 0 && Number.isFinite(scale));
    assert.equal(placements.length, charts.length);
    let area = 0;
    const boxes = [];
    for (const [index, { min, max }] of charts.entries()) {
        const {
            origin: [x, y],
            rotated,
        } = placements[index];
        assert.equal(typeof rotated, 'boolean');
        if (!rotate) assert.equal(rotated, false);
        const w = max[0] - min[0],
            h = max[1] - min[1];
        area += scale * scale * w * h;
        assert.equal(Math.fround(x), x);
        assert.equal(Math.fround(y), y);
        const endX = Math.fround(x + scale * (rotated ? h : w)),
            endY = Math.fround(y + scale * (rotated ? w : h));
        assert.ok(x >= pad && y >= pad && endX <= 1 - pad && endY <= 1 - pad);
        assert.ok(endX > x && endY > y);
        for (const other of boxes) {
            const dx = Math.max(x - other.endX, other.x - endX);
            const dy = Math.max(y - other.endY, other.y - endY);
            assert.ok(dx >= 2 * pad || dy >= 2 * pad);
        }
        boxes.push({ x, y, endX, endY });
    }
    return { ...result, area };
}

test('six equal box sides retain ideal three-by-two coverage and stable input order', () => {
    const face = Object.freeze({ min: Object.freeze([-3, 1]), max: Object.freeze([-1, 3]) });
    const charts = Object.freeze(Array(6).fill(face));
    for (const p of [1 / 16384, 0.0031, 0.125]) {
        const { scale, placements } = verify(charts, p, true);
        assert.ok(Math.abs(2 * scale - (1 / 3 - 2 * p)) < 2e-7);
        assert.equal(new Set(placements.map((t) => t.origin[0])).size, 3);
        assert.equal(new Set(placements.map((t) => t.origin[1])).size, 2);
        assert.deepEqual(atlasLayout(charts, p, true), { scale, placements });
    }
});

test('optional rotation aligns alternating long strips and never loses a better unturned fit', () => {
    const strips = Array.from({ length: 18 }, (_, i) =>
        i % 2 ? rectangle(1, 19) : rectangle(19, 1)
    );
    const fixed = verify(strips, 0.001, false);
    const rotated = verify(strips, 0.001, true);
    assert.ok(rotated.placements.some((p) => p.rotated));
    assert.ok(rotated.scale > 1.45 * fixed.scale && rotated.area > 0.94);
    const tricky = [
        [1, 6],
        [3, 3],
        [4, 5],
        [5, 3],
    ].map(([w, h]) => rectangle(w, h));
    assert.ok(verify(tricky, 0.002, true).scale >= verify(tricky, 0.002, false).scale);
});

test('mixed extents share one physical scale independent of chart translations and input units', () => {
    const layout = seeded(36, true);
    const { scale, placements, area } = verify(layout, 0.001, true);
    assert.ok(area > 0.8);
    const resized = layout.map(({ min, max }) =>
        rectangle(8 * (max[0] - min[0]), 8 * (max[1] - min[1]))
    );
    assert.deepEqual(atlasLayout(resized, 0.001, true), { scale: scale / 8, placements });
    const single = verify([rectangle(2e5, 1.3e5, -1e5, -1e5)], 1 / 16384, false);
    assert.ok(Math.abs(2e5 * single.scale - (1 - 2 / 16384)) < 1e-7);
});

test('full chart budget preserves every float32 gutter, with repeatable dense placement', () => {
    for (const charts of [seeded(512), seeded(512, true)]) {
        const { area, scale, placements } = verify(charts, 0.001, true);
        assert.ok(area > 0.8);
        assert.deepEqual(atlasLayout(charts, 0.001, true), { scale, placements });
    }
    verify(seeded(512), 0.0215, true);
});

test('reject excessive padding, malformed extents and float32 collapse without returning a partial atlas', () => {
    const square = rectangle(1, 1);
    verify(Array(9).fill(square), 0.125, false);
    assert.throws(() => atlasLayout(Array(10).fill(square), 0.125, true), /padding/);
    assert.throws(() => atlasLayout([rectangle(1, 1e-15)], 0.01, true), /float32/);
    for (const charts of [
        [],
        Array(513).fill(square),
        null,
        [null],
        [{}],
        [{ min: [0], max: [1, 1] }],
        [rectangle(0, 1)],
        [rectangle(-1, 1)],
        [rectangle(1, NaN)],
        [rectangle(Infinity, 1)],
        [{ min: [-Number.MAX_VALUE, 0], max: [Number.MAX_VALUE, 1] }],
    ])
        assert.throws(() => atlasLayout(charts, 0.01, true), RangeError);
    for (const p of [0, -1, 1 / 16385, 0.12501, NaN, Infinity, '0.01']) {
        assert.throws(() => atlasLayout([square], p, false), RangeError);
    }
    assert.throws(() => atlasLayout([square], 0.01, 1), RangeError);
});
