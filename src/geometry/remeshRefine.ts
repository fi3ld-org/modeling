import { dot, offset } from './math.ts';
import { aligned, attach, detach, edge, normal, pair, quality, sign } from './remeshNet.ts';
import { distance2, rendered } from './remeshProjection.ts';
import { MAX_VERTICES, requireValue } from './validation.ts';
import type { Net, Point, Slot, Triangle } from './remeshNet.ts';
import type { Point3 } from './types.ts';

export const MAX_FACES = 32768;

/** Split all long edges synchronously. Two cuts can triangulate the remaining
 * trapezoid either way. Prefer the better pair of triangles. */
function children(tri: Triangle, mid: (Slot | undefined)[], n: number): Triangle[] {
    let k = 0;
    while (!mid[k] || (n === 2 && !mid[(k + 1) % 3])) k++;
    const a = tri[k],
        b = tri[(k + 1) % 3],
        c = tri[(k + 2) % 3];
    const p = mid[k]!,
        q = mid[(k + 1) % 3]!,
        r = mid[(k + 2) % 3]!;
    if (n === 1)
        return [
            [a, p, c],
            [p, b, c],
        ];
    if (n === 3)
        return [
            [a, p, r],
            [p, b, q],
            [r, q, c],
            [p, q, r],
        ];
    const left: Triangle[] = [
        [a, p, q],
        [a, q, c],
    ];
    const right: Triangle[] = [
        [a, p, c],
        [p, q, c],
    ];
    const score = (pair: Triangle[]) => Math.min(quality(pair[0]), quality(pair[1]));
    return [[p, b, q], ...(score(left) >= score(right) ? left : right)];
}

function overflow(state: Net, reason: string, length: number, available: number): never {
    let area = 0,
        longest = 0;
    for (const { tri } of state.faces) {
        const n = normal(tri);
        area += Math.sqrt(dot(n, n)) / 2;
        for (let i = 0; i < 3; i++)
            longest = Math.max(longest, distance2(tri[i].point.p, tri[(i + 1) % 3].point.p));
    }
    // An equilateral triangle of side h has area sqrt(3)/4 * h^2. Protected
    // contours may need more faces, so this is deliberately just a hint.
    const target = Math.min(MAX_FACES, state.faces.size + 2 * available);
    const guess =
        available <= 0
            ? 0.76 * Math.sqrt(longest)
            : Math.sqrt((4 * area) / (Math.sqrt(3) * target));
    const hint = Math.max(length * 1.25, guess);
    throw new RangeError(
        'Remesh ' +
            reason +
            ' budget exceeded. ' +
            (hint <= 10000
                ? 'Try length ' + Number(hint.toPrecision(4)) + ' or simplify the input'
                : 'Simplify the input or reduce iterations')
    );
}

export function splitLong(state: Net, length: number, available: number) {
    const { faces, points, slots, locked } = state;
    const cut = new Map<number, Point>();
    const render = new Map<number, Slot>(),
        shading = new Map<number, number>();
    const limit = ((length * 4) / 3) ** 2;
    for (const face of [...faces]) {
        const { tri, source } = face;
        const mid: (Slot | undefined)[] = [];
        let count = 0;
        for (let k = 0; k < 3; k++) {
            const a = tri[k],
                b = tri[(k + 1) % 3];
            if (distance2(a.point.p, b.point.p) <= limit) continue;
            count++;
            const key = edge(a, b);
            let point = cut.get(key);
            if (!point) {
                if (cut.size >= available) overflow(state, 'maxSplits', length, 0);
                const p = rendered(offset(a.point.p, offset(b.point.p, a.point.p, -1), 0.5));
                point = {
                    id: points.length,
                    p,
                    star: new Set(),
                    seed: source,
                    open: true,
                    pinned: locked.delete(key),
                };
                if (point.pinned) {
                    locked.add(pair(a.point.id, point.id));
                    locked.add(pair(b.point.id, point.id));
                }
                points.push(point);
                cut.set(key, point);
                state.expected++;
                state.boundary++;
            } else {
                point.open = false;
                state.boundary--;
            }
            const copy = pair(a.id, b.id);
            let slot = render.get(copy);
            if (!slot) {
                if (++state.active > MAX_VERTICES) overflow(state, 'vertex', length, 0);
                const group = pair(a.shade, b.shade);
                const shade = shading.get(group) ?? slots.length;
                shading.set(group, shade);
                slot = {
                    id: slots.length,
                    point,
                    shade,
                    uv: [(a.uv[0] + b.uv[0]) / 2, (a.uv[1] + b.uv[1]) / 2],
                };
                slots.push(slot);
                render.set(copy, slot);
            }
            mid[k] = slot;
        }
        if (!count) continue;
        if (faces.size + count > MAX_FACES)
            overflow(state, 'triangle', length, available - cut.size);
        const before = normal(tri),
            uv = sign(tri);
        detach(faces, face);
        for (const child of children(tri, mid, count)) {
            requireValue(
                aligned(before, normal(child)),
                'Remesh split would collapse or invert a face at render precision'
            );
            requireValue(
                !uv || sign(child) === uv,
                'Remesh split would collapse or invert UVs at render precision'
            );
            attach(faces, source, child);
        }
    }
    return cut.size;
}

/** Relax only in the tangent plane, then sample the original surface. Accept
 * sequentially so even two moving neighbors cannot invert their shared faces. */
export function relax(state: Net, length: number, smoothing: number, firstNew: number) {
    let moved = false;
    for (const point of state.points) {
        const { star, p } = point;
        if (point.pinned || !star.size || (smoothing === 0 && point.id < firstNew)) continue;
        const delta: Point3 = [0, 0, 0],
            n: Point3 = [0, 0, 0];
        let slot: Slot | undefined;
        for (const { tri } of star) {
            const k = tri.findIndex((a) => a.point === point);
            slot = tri[k];
            const q = tri[(k + 1) % 3].point.p,
                m = normal(tri);
            for (let j = 0; j < 3; j++) {
                delta[j] += q[j] - p[j];
                n[j] += m[j];
            }
        }
        if (!slot || !dot(n, n)) continue;
        const tangent = offset(delta, n, -dot(delta, n) / dot(n, n));
        const step = Math.min(
            smoothing / star.size,
            (0.4 * length) / Math.sqrt(dot(tangent, tangent))
        );
        const q = offset(p, tangent, step);
        if (distance2(p, q) < 1e-20 * length * length && point.id < firstNew) continue;
        const hit = state.project(q, point.seed);
        if (distance2(p, hit.p) === 0) continue;
        if (hit.d > (0.12 * length) ** 2 || distance2(p, hit.p) > (0.5 * length) ** 2) continue;
        const proposed: Slot = { ...slot, point: { ...point, p: hit.p }, uv: hit.uv };
        let before = 1,
            after = 1,
            valid = true;
        for (const { tri } of star) {
            // Relaxation must not put a previously short edge back in the cut queue.
            const neighbor = tri[(tri.indexOf(slot) + 1) % 3].point.p;
            if (
                distance2(hit.p, neighbor) >
                Math.max(((length * 4) / 3) ** 2, distance2(p, neighbor))
            ) {
                valid = false;
                break;
            }
            const changed = tri.map((s) => (s === slot ? proposed : s)) as Triangle;
            const m = normal(tri),
                r = normal(changed);
            if (!aligned(m, r) || sign(tri) !== sign(changed)) {
                valid = false;
                break;
            }
            before = Math.min(before, quality(tri, m));
            after = Math.min(after, quality(changed, r));
        }
        if (!valid || after < before * 0.8) continue;
        point.p = hit.p;
        point.seed = hit.face;
        slot.uv = hit.uv;
        moved = true;
    }
    return moved;
}
