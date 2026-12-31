import { triangleNormal } from './shell.ts';
import { next } from './topology.ts';
import { count, list, requireValue } from './validation.ts';
import type { Surface } from './surface.ts';
import type { Topology } from './topology.ts';
import type { Point2 } from './types.ts';

const MAX_FACES = 32_768;
const MAX_CHARTS = 512;

export type Chart = { faces: number[]; min: Point2; max: Point2; fallback?: 'box' };
export type Charts = { uv: number[]; charts: Chart[] };
type Bounds = {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    face: number;
    active: number;
    parent?: Bounds;
    left?: Bounds;
    right?: Bounds;
};

/** A median split fixes the maximum tree depth independently of input order. */
function tree(nodes: Bounds[]): Bounds {
    if (nodes.length === 1) return nodes[0];
    let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
    for (const node of nodes) {
        x0 = Math.min(x0, node.x0);
        y0 = Math.min(y0, node.y0);
        x1 = Math.max(x1, node.x1);
        y1 = Math.max(y1, node.y1);
    }
    nodes.sort(
        x1 - x0 >= y1 - y0
            ? (a, b) => a.x0 + a.x1 - (b.x0 + b.x1)
            : (a, b) => a.y0 + a.y1 - (b.y0 + b.y1)
    );
    const middle = nodes.length >> 1;
    const left = tree(nodes.slice(0, middle)),
        right = tree(nodes.slice(middle));
    const parent = { x0, y0, x1, y1, left, right, face: -1, active: 0 };
    left.parent = right.parent = parent;
    return parent;
}

/** All finite doubles are integer multiples of 2^-1074. Only use this exact
 * representation for determinants whose floating point sign is uncertain. */
function integer(value: number, bits: DataView) {
    bits.setFloat64(0, value);
    const word = bits.getBigUint64(0);
    const exp = (word >> BigInt(52)) & BigInt(2047);
    const hidden = BigInt(1) << BigInt(52);
    const fraction = word & (hidden - BigInt(1));
    const n = exp === BigInt(0) ? fraction : (hidden | fraction) << (exp - BigInt(1));
    return value < 0 ? -n : n;
}

function detector(uv: number[]) {
    list(uv, 6, 6 * MAX_FACES);
    const size = count(uv.length / 6, 1, MAX_FACES);
    const signs = new Int8Array(size);
    const bits = new DataView(new ArrayBuffer(8));
    // Independent budgets cap tree traversal, pair tests and exact predicates.
    let visits = 0,
        pairs = 0,
        exact = 0;

    // Twice the area, with the conservative error bound covering subtraction,
    // multiplication and cancellation. Handle axis-aligned and endpoint ties cheaply.
    function orientation(a: number, b: number, c: number) {
        const ax = uv[2 * a],
            ay = uv[2 * a + 1],
            bx = uv[2 * b],
            by = uv[2 * b + 1],
            cx = uv[2 * c],
            cy = uv[2 * c + 1];
        if (
            (ax === cx && ay === cy) ||
            (bx === cx && by === cy) ||
            (ax === bx && ax === cx) ||
            (ay === by && ay === cy)
        )
            return 0;
        const p = (bx - ax) * (cy - ay),
            q = (by - ay) * (cx - ax),
            d = p - q;
        if (Math.abs(d) > 8 * Number.EPSILON * (Math.abs(p) + Math.abs(q)) + Number.MIN_VALUE)
            return Math.sign(d);
        requireValue(++exact <= 65_536, 'UV atlas precision budget exceeded');
        const x = integer(ax, bits),
            y = integer(ay, bits);
        const area =
            (integer(bx, bits) - x) * (integer(cy, bits) - y) -
            (integer(by, bits) - y) * (integer(cx, bits) - x);
        return area > BigInt(0) ? 1 : area < BigInt(0) ? -1 : 0;
    }

    const leaves: Bounds[] = [];
    for (let face = 0; face < size; face++) {
        const i = 6 * face;
        for (let j = i; j < i + 6; j++)
            requireValue(Number.isFinite(uv[j]), 'Invalid UV coordinate on face ' + face);
        const k = 3 * face;
        signs[face] = orientation(k, k + 1, k + 2);
        requireValue(
            signs[face] !== 0,
            'Collapsed UV triangle ' + face + '. Use box projection or correct its UVs.'
        );
        leaves.push({
            x0: Math.min(uv[i], uv[i + 2], uv[i + 4]),
            y0: Math.min(uv[i + 1], uv[i + 3], uv[i + 5]),
            x1: Math.max(uv[i], uv[i + 2], uv[i + 4]),
            y1: Math.max(uv[i + 1], uv[i + 3], uv[i + 5]),
            face,
            active: 0,
        });
    }
    const root = tree(leaves.slice());

    // Convex separation: a supporting line of either triangle may put all
    // corners of the other outside or on the line. Boundary contact is allowed.
    function separates(a: number, b: number) {
        const s = signs[a],
            start = 3 * a,
            q = 3 * b;
        for (let i = start; i < start + 3; i++) {
            const j = next(i);
            if (
                orientation(i, j, q) * s <= 0 &&
                orientation(i, j, q + 1) * s <= 0 &&
                orientation(i, j, q + 2) * s <= 0
            )
                return true;
        }
        return false;
    }

    function conflict(node: Bounds, query: Bounds, chart: number): boolean {
        requireValue(++visits <= 8_388_608, 'UV atlas spatial search budget exceeded');
        if (
            node.active !== chart ||
            node.x0 >= query.x1 ||
            node.y0 >= query.y1 ||
            node.x1 <= query.x0 ||
            node.y1 <= query.y0
        )
            return false;
        if (node.left && node.right)
            return conflict(node.left, query, chart) || conflict(node.right, query, chart);
        requireValue(++pairs <= 1_048_576, 'UV atlas overlap budget exceeded');
        return !separates(node.face, query.face) && !separates(query.face, node.face);
    }

    // Only the current chart is active. Each accepted face marks its ancestors,
    // so a new island needs neither another index nor a full clear.
    function accept(face: number, chart: number) {
        const leaf = leaves[face];
        if (conflict(root, leaf, chart)) return false;
        for (let n: Bounds | undefined = leaf; n && n.active !== chart; n = n.parent)
            n.active = chart;
        return true;
    }
    return { accept, signs, leaves };
}

function project(mesh: Surface, t: Topology, source: 'uv' | 'box') {
    const { indices, uvs } = mesh;
    const size = count(indices.length / 3, 1, MAX_FACES);
    requireValue(
        t.corners.length === indices.length && t.twin.length === indices.length,
        'UV atlas corner count'
    );
    const uv = new Array<number>(indices.length * 2);
    const sides = new Int8Array(size);
    if (source === 'uv') {
        requireValue(
            Array.isArray(uvs) && uvs.length === 2 * t.ids.length,
            'UV atlas coordinate count'
        );
        for (let i = 0; i < indices.length; i++) {
            uv[2 * i] = uvs[2 * indices[i]];
            uv[2 * i + 1] = uvs[2 * indices[i] + 1];
        }
    } else {
        requireValue(source === 'box', 'Unknown UV atlas source');
        for (let i = 0; i < indices.length; i += 3) {
            const n = triangleNormal(t.points, t.corners, i);
            let d = 0;
            for (let k = 1; k < 3; k++) if (Math.abs(n[k]) > Math.abs(n[d])) d = k;
            const sign = n[d] < 0 ? -1 : 1;
            sides[i / 3] = sign * (d + 1);
            // The positive axes use (-Z,Y), (X,-Z) and (X,Y) in local units.
            for (let j = i; j < i + 3; j++) {
                const [x, y, z] = t.points[t.corners[j]];
                uv[2 * j] = sign * (d === 0 ? -z : x);
                uv[2 * j + 1] = d === 1 ? -z : y;
            }
        }
    }
    return { uv, sides };
}

/** Group edge-connected faces without changing the source. UV pairs follow the
 * original triangle corners, even when one render vertex needs multiple charts. */
export function atlasCharts(mesh: Surface, t: Topology, source: 'box' | 'uv', cuts?: Uint8Array) {
    const { uv, sides } = project(mesh, t, source);
    const { accept, signs, leaves } = detector(uv);
    const charts: Chart[] = [];
    const assigned = new Uint8Array(leaves.length),
        tried = new Uint16Array(leaves.length);
    function same(i: number, j: number) {
        return uv[2 * i] === uv[2 * j] && uv[2 * i + 1] === uv[2 * j + 1];
    }
    function claim(face: number, chart: number) {
        assigned[face] = 1;
        if (!cuts) return;
        // A path around the endpoint of a marked seam must not rejoin
        // its two sides in the same planar fallback chart.
        for (let i = 3 * face; i < 3 * face + 3; i++) {
            if (cuts[i] && t.twin[i] >= 0) tried[Math.floor(t.twin[i] / 3)] = chart;
        }
    }
    for (let seed = 0; seed < leaves.length; seed++) {
        if (assigned[seed]) continue;
        const chart = charts.length + 1;
        requireValue(chart <= MAX_CHARTS, 'UV atlas chart budget exceeded');
        requireValue(accept(seed, chart), 'Invalid UV chart seed');
        claim(seed, chart);
        const faces = [seed];
        const min: Point2 = [Infinity, Infinity],
            max: Point2 = [-Infinity, -Infinity];
        for (const face of faces) {
            const leaf = leaves[face];
            min[0] = Math.min(min[0], leaf.x0);
            min[1] = Math.min(min[1], leaf.y0);
            max[0] = Math.max(max[0], leaf.x1);
            max[1] = Math.max(max[1], leaf.y1);
            if (source === 'box')
                requireValue(signs[face] === 1, 'Inverted box projection on face ' + face);
            for (let i = 3 * face; i < 3 * face + 3; i++) {
                const j = t.twin[i];
                if (j < 0) continue;
                const other = Math.floor(j / 3);
                if (
                    assigned[other] ||
                    tried[other] === chart ||
                    signs[face] !== signs[other] ||
                    sides[face] !== sides[other] ||
                    !same(i, next(j)) ||
                    !same(next(i), j)
                )
                    continue;
                // A failed overlap can never become valid as this chart grows.
                tried[other] = chart;
                if (!accept(other, chart)) continue;
                claim(other, chart);
                faces.push(other);
            }
        }
        charts.push({ faces: faces.sort((a, b) => a - b), min, max });
    }
    return { uv, charts };
}

/** Return the first internal overlap of each chart, under one shared search budget. */
export function chartConflicts(uv: number[], charts: readonly { faces: number[] }[]) {
    requireValue(
        Array.isArray(charts) && charts.length > 0 && charts.length <= MAX_CHARTS,
        'UV atlas chart count'
    );
    const { accept, leaves } = detector(uv);
    const seen = new Uint8Array(leaves.length);
    const conflicts = new Map<number, number>();
    for (let i = 0; i < charts.length; i++) {
        requireValue(charts[i] && typeof charts[i] === 'object', 'Invalid UV atlas chart');
        list(charts[i].faces, 1, leaves.length);
        for (const id of charts[i].faces) {
            count(id, 0, leaves.length - 1);
            requireValue(!seen[id], 'Duplicate UV atlas face');
            seen[id] = 1;
            if (!conflicts.has(i) && !accept(id, i + 1)) conflicts.set(i, id);
        }
    }
    requireValue(!seen.includes(0), 'Missing UV atlas face');
    return conflicts;
}

/** Recheck final render coordinates within each island. Inter-chart gutters are
 * enforced by the packer. A rounding-induced intersection rejects the result. */
export function verifyAtlasCharts(uv: number[], charts: readonly { faces: number[] }[]): void {
    for (const [i, id] of chartConflicts(uv, charts))
        throw new RangeError('Overlapping packed UVs in chart ' + i + ' at face ' + id);
}
