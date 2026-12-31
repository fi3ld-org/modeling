import type { Point2 } from './types.ts';
import { finite, flag, list, requireValue } from './validation.ts';

type Chart = { min: Point2; max: Point2 };
type Island = { index: number; width: number; height: number };
type Placement = { origin: Point2; rotated: boolean };

// All multiples of this grid in [0,1] are representable in float32. Round
// extents and gutters outwards so storing UVs cannot shrink the clearances.
const SIDE = 2 ** 24;

function placement(x: number, y: number, rotated = false): Placement {
    return { origin: [x / SIDE, y / SIDE], rotated };
}

/** Each placement replaces a free rectangle by at most two disjoint pieces.
 * Prefer a snug fit along one edge, leaving the wider strip uninterrupted.
 * At n islands, at most n(n+1)/2 free rectangles are inspected per trial. */
function pack(islands: Island[], scale: number, pad: number, rotate: boolean, smallest: number) {
    const free = [{ x: 0, y: 0, w: SIDE, h: SIDE }];
    const minSide = Math.ceil(smallest * scale * SIDE) + 2 * pad;
    const out = new Array<Placement>(islands.length);
    for (const island of islands) {
        const w = Math.ceil(island.width * scale * SIDE) + 2 * pad;
        const h = Math.ceil(island.height * scale * SIDE) + 2 * pad;
        let best = -1,
            short = Infinity,
            long = Infinity,
            turned = false;
        const turns = rotate && w !== h ? 2 : 1;
        for (let i = 0; i < free.length; i++) {
            const slot = free[i];
            for (let turn = 0; turn < turns; turn++) {
                const dx = slot.w - (turn ? h : w),
                    dy = slot.h - (turn ? w : h);
                if (dx < 0 || dy < 0) continue;
                const a = Math.min(dx, dy),
                    b = Math.max(dx, dy);
                if (a < short || (a === short && b < long)) {
                    best = i;
                    short = a;
                    long = b;
                    turned = turn === 1;
                }
            }
        }
        if (best < 0) return null;
        const slot = free[best];
        free[best] = free[free.length - 1];
        free.pop();
        const width = turned ? h : w,
            height = turned ? w : h;
        const dx = slot.w - width,
            dy = slot.h - height;
        if (dx >= minSide)
            free.push({ x: slot.x + width, y: slot.y, w: dx, h: dx <= dy ? height : slot.h });
        if (dy >= minSide)
            free.push({ x: slot.x, y: slot.y + height, w: dx <= dy ? slot.w : width, h: dy });
        out[island.index] = placement(slot.x + pad, slot.y + pad, turned);
    }
    return out;
}

/** Find one shared scale without changing the order or the shape of the input.
 * A square grid gives a guaranteed fallback. The area of padded rectangles
 * bounds the scale search, which refines the longest side in integer units. */
export function atlasLayout(
    charts: readonly Chart[],
    padding: number,
    rotate: boolean
): { scale: number; placements: Placement[] } {
    requireValue(
        Array.isArray(charts) && charts.length >= 1 && charts.length <= 512,
        'UV atlas needs 1 to 512 islands'
    );
    flag(rotate);
    const pad = Math.ceil(finite(padding, 1 / 16384, 0.125) * SIDE);
    const cells = Math.ceil(Math.sqrt(charts.length));
    const cell = Math.floor(SIDE / cells);
    let low = cell - 2 * pad;
    requireValue(low > 0, 'UV atlas padding leaves no room at float32 precision');
    let longest = 0,
        smallest = Infinity;
    const islands: Island[] = [];
    for (const [index, chart] of charts.entries()) {
        requireValue(chart, 'Expected UV chart bounds');
        list(chart.min, 2, 2);
        list(chart.max, 2, 2);
        requireValue(
            chart.min.every(Number.isFinite) && chart.max.every(Number.isFinite),
            'Expected finite UV chart coordinates'
        );
        const width = chart.max[0] - chart.min[0],
            height = chart.max[1] - chart.min[1];
        requireValue(
            width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height),
            'Invalid UV chart bounds'
        );
        longest = Math.max(longest, width, height);
        smallest = Math.min(smallest, width, height);
        islands.push({ index, width, height });
    }
    function scaleFor(size: number) {
        const s = size / SIDE / longest;
        requireValue(Number.isFinite(s) && s > 0, 'UV atlas scale is out of range');
        // Division can round up, making the largest side cost an extra unit.
        return s * longest * SIDE > size ? s * (1 - Number.EPSILON) : s;
    }
    let placements = islands.map(({ index }) =>
        placement((index % cells) * cell + pad, Math.floor(index / cells) * cell + pad)
    );
    let area = 0,
        edges = 0;
    for (const { width, height } of islands) {
        const w = width / longest,
            h = height / longest;
        area += w * h;
        edges += w + h;
    }
    // At longest-side length L the padded area must fit:
    // area * L² + 2 * pad * edges * L <= available. The shortest side
    // must also fit in a grid cell or even equal smallest squares won't fit.
    const available = SIDE * SIDE - 4 * pad * pad * charts.length;
    const b = 2 * pad * edges;
    const limit = Math.floor(
        Math.min(
            SIDE - 2 * pad,
            low * (longest / smallest),
            (2 * available) / (b + Math.sqrt(b * b + 4 * area * available))
        )
    );
    islands.sort(
        (a, b) =>
            Math.max(b.width, b.height) - Math.max(a.width, a.height) ||
            Math.min(b.width, b.height) - Math.min(a.width, a.height) ||
            a.index - b.index
    );
    // Keep an unturned layout if a greedy rotation would lose resolution.
    for (const allowTurn of rotate ? [false, true] : [false]) {
        let high = limit,
            trial = high;
        while (low < high) {
            const result = pack(islands, scaleFor(trial), pad, allowTurn, smallest);
            if (result) {
                placements = result;
                low = trial;
            } else high = trial - 1;
            trial = Math.ceil((low + high) / 2);
        }
    }
    const scale = scaleFor(low);
    for (const { index, width, height } of islands) {
        const {
            origin: [x, y],
            rotated,
        } = placements[index];
        requireValue(
            Math.fround(x + (rotated ? height : width) * scale) > x &&
                Math.fround(y + (rotated ? width : height) * scale) > y,
            'UV atlas island is too thin for float32 precision'
        );
    }
    return { scale, placements };
}
