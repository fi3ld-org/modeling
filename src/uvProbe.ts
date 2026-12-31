import { check, numbers, only, vector } from './checks.ts';
import type { Mesh, Point2, Point3 } from './geometry/types.ts';
import { checkIndices, checkPositions, checkUvs, requireValue } from './geometry/validation.ts';

export type UVQuery = { point: Point2; repeat?: number; offset?: number; limit?: number };
export type UVBatch = { points: Point2[]; repeat?: number };
type Chart = Pick<Mesh, 'positions' | 'indices' | 'uvs'>;
type UVHit = { triangle: number; uv: Point2; barycentric: Point3; point: Point3 };

// A unit quad of two triangles with the largest material scale needs up to
// 2 * 1001² box tests. Limit total work even when only one result is wanted.
const MAX_CANDIDATES = 4_000_000;
const ROUNDING = 8 * Number.EPSILON;

function validatePoints(value: { repeat?: number }, points: Point2[]) {
    if ('repeat' in value) {
        numbers(value.repeat, 0.001, 1000, 'UV repeat (0.001..1000)');
        for (const point of points) vector(point, 2, 0, 1);
    } else for (const point of points) vector(point, 2);
}

export function validateUVBatch(q: unknown): asserts q is UVBatch {
    only(q, 'points repeat', 'UV batch');
    const batch = q as UVBatch;
    check(
        Array.isArray(batch.points) && batch.points.length > 0 && batch.points.length <= 64,
        'UV batch size (1..64)'
    );
    validatePoints(batch, batch.points);
}

export function validateUVQuery(q: unknown): asserts q is UVQuery {
    only(q, 'point repeat offset limit', 'UV query');
    const query = q as UVQuery;
    validatePoints(query, [query.point]);
    if ('offset' in query) {
        numbers(query.offset, 0, MAX_CANDIDATES, 'UV offset');
        check(Number.isInteger(query.offset), 'UV offset');
    }
    if ('limit' in query) {
        numbers(query.limit, 1, 32, 'UV page size (1..32)');
        check(Number.isInteger(query.limit), 'UV page size');
    }
}

// Evaluate each shared edge relative to the same point in both incident
// triangles. Allow only double arithmetic roundoff, relative to the products
// and the reconstruction of the unwrapped coordinate, never a texel radius.
function side(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    x: number,
    y: number,
    dx: number,
    dy: number,
    sign: number
) {
    const left = (ax - x) * (by - y),
        right = (ay - y) * (bx - x);
    const area = sign * (left - right);
    const error =
        ROUNDING * (Math.abs(left) + Math.abs(right)) +
        dx * Math.abs(by - ay) +
        dy * Math.abs(bx - ax);
    return Math.abs(area) <= error ? 0 : area;
}

// On an exceptionally thin chart, subtracting the query from both endpoints
// can erase a short edge. Recompute the signed area without that translation,
// retaining the small terms when two large products cancel.
function narrowSide(ax: number, ay: number, bx: number, by: number, x: number, y: number) {
    let sum = 0,
        correction = 0;
    for (const term of [ax * by, -ay * bx, bx * y, -by * x, x * ay, -y * ax]) {
        const next = sum + term;
        correction += Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
        sum = next;
    }
    return sum + correction;
}

type Page = { offset: number; limit: number; hits: UVHit[] };

function hit(mesh: Chart, i: number, barycentric: Point3, x: number, y: number): UVHit {
    const { indices, uvs, positions } = mesh;
    const a = indices[i],
        b = indices[i + 1],
        c = indices[i + 2];
    const edge = barycentric.indexOf(0);
    if (edge >= 0 && !barycentric.includes(1)) {
        // Once accepted on an edge, interpolate on its longer axis. Dividing by
        // the face area would magnify tiny wrap errors on narrow triangles.
        const j = (edge + 1) % 3,
            k = (edge + 2) % 3;
        const start = indices[i + j] * 2,
            end = indices[i + k] * 2;
        const u = Math.fround(uvs[start]),
            v = Math.fround(uvs[start + 1]);
        const du = Math.fround(uvs[end]) - u,
            dv = Math.fround(uvs[end + 1]) - v;
        const ratio = Math.abs(du) > Math.abs(dv) ? (x - u) / du : (y - v) / dv;
        barycentric[k] = Math.max(0, Math.min(1, ratio));
        barycentric[j] = 1 - barycentric[k];
    }
    const [r, s, t] = barycentric;
    const value = (data: number[], stride: number, k: number) =>
        r * Math.fround(data[a * stride + k]) +
            s * Math.fround(data[b * stride + k]) +
            t * Math.fround(data[c * stride + k]) || 0;
    return {
        triangle: i / 3,
        barycentric,
        uv: [value(uvs, 2, 0), value(uvs, 2, 1)],
        point: [value(positions, 3, 0), value(positions, 3, 1), value(positions, 3, 2)],
    };
}

function scan(mesh: Chart, q: UVBatch, page?: Page) {
    requireValue(mesh && typeof mesh === 'object', 'Expected a mesh for UV lookup');
    const { positions, indices, uvs } = mesh;
    const vertices = checkPositions(positions);
    checkIndices(indices, vertices);
    checkUvs(uvs, vertices);
    const { repeat } = q;
    const scale = repeat ?? 1;
    const points =
        repeat === undefined
            ? q.points
            : q.points.map(([u, v]) => [u === 1 ? 0 : u, v === 1 ? 0 : v]);
    const counts = new Array<number>(points.length).fill(0);
    let collapsed = 0,
        work = 0;
    for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i],
            b = indices[i + 1],
            c = indices[i + 2];
        const ax = Math.fround(uvs[2 * a]),
            ay = Math.fround(uvs[2 * a + 1]);
        const bx = Math.fround(uvs[2 * b]),
            by = Math.fround(uvs[2 * b + 1]);
        const cx = Math.fround(uvs[2 * c]),
            cy = Math.fround(uvs[2 * c + 1]);
        const sign = Math.sign(
            (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) || narrowSide(ax, ay, bx, by, cx, cy)
        );
        if (!sign) {
            collapsed++;
            continue;
        }
        const loX = Math.min(ax, bx, cx) * scale,
            hiX = Math.max(ax, bx, cx) * scale;
        const loY = Math.min(ay, by, cy) * scale,
            hiY = Math.max(ay, by, cy) * scale;
        for (let p = 0; p < points.length; p++) {
            const u = points[p][0],
                v = points[p][1];
            const padX = ROUNDING * Math.max(Math.abs(loX), Math.abs(hiX), Math.abs(u));
            const padY = ROUNDING * Math.max(Math.abs(loY), Math.abs(hiY), Math.abs(v));
            let x0 = 0,
                x1 = 0,
                y0 = 0,
                y1 = 0;
            if (repeat === undefined) {
                if (u < loX - padX || u > hiX + padX || v < loY - padY || v > hiY + padY) continue;
            } else {
                x0 = Math.ceil(loX - u - padX);
                x1 = Math.floor(hiX - u + padX);
                y0 = Math.ceil(loY - v - padY);
                y1 = Math.floor(hiY - v + padY);
                // In particular, never walk millions of empty rows.
                if (x0 > x1 || y0 > y1) continue;
            }
            work += (x1 - x0 + 1) * (y1 - y0 + 1);
            requireValue(
                work <= MAX_CANDIDATES,
                'UV probe candidate budget exceeded. Reduce repeat or UV extent.'
            );
            for (let row = y0; row <= y1; row++) {
                const y = (v + row) / scale;
                const dy = ROUNDING * Math.max(Math.abs(y), Math.abs(v) / scale);
                for (let col = x0; col <= x1; col++) {
                    const x = (u + col) / scale;
                    const dx = ROUNDING * Math.max(Math.abs(x), Math.abs(u) / scale);
                    let wa = side(bx, by, cx, cy, x, y, dx, dy, sign);
                    if (wa < 0) continue;
                    let wb = side(cx, cy, ax, ay, x, y, dx, dy, sign);
                    if (wb < 0) continue;
                    let wc = side(ax, ay, bx, by, x, y, dx, dy, sign);
                    if (wc < 0) continue;
                    let sum = wa + wb + wc;
                    if (sum === 0) {
                        wa = sign * narrowSide(bx, by, cx, cy, x, y);
                        wb = sign * narrowSide(cx, cy, ax, ay, x, y);
                        wc = sign * narrowSide(ax, ay, bx, by, x, y);
                        sum = wa + wb + wc;
                        if (sum === 0 || Math.min(wa, wb, wc) < 0) continue;
                    }
                    const n = ++counts[p];
                    if (page && n > page.offset && page.hits.length < page.limit) {
                        page.hits.push(
                            hit(mesh, i, [wa / sum || 0, wb / sum || 0, wc / sum || 0], x, y)
                        );
                    }
                }
            }
        }
    }
    return { counts, collapsed };
}

/** Count all points in one pass. The candidate budget applies to the whole
 * batch and the collapsed count is per mesh, independent of batch size. */
export function probeUVs(mesh: Chart, q: UVBatch) {
    validateUVBatch(q);
    return scan(mesh, q);
}

/** Invert the compiled Float32 UV chart in bind space. Each incident triangle
 * counts once per matching unwrapped point, ordered by triangle, tile V, then U.
 * Zero-area UV triangles anywhere in the mesh are counted as collapsed and
 * skipped. The result excludes filtering, mipmaps, deformation and lighting. */
export function probeUV(mesh: Chart, q: UVQuery) {
    validateUVQuery(q);
    const { offset = 0, limit = 8 } = q;
    const hits: UVHit[] = [];
    const {
        counts: [total],
        collapsed,
    } = scan(mesh, { points: [q.point], repeat: q.repeat }, { offset, limit, hits });
    check(offset <= total, 'UV offset beyond last hit');
    const next = offset + hits.length;
    return { total, collapsed, hits, ...(next < total && { nextOffset: next }) };
}
