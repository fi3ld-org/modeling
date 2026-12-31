import { check } from '../checks.ts';
import { cross, dot, edgeKey, offset } from '../geometry/math.ts';
import { next, previous, type Topology } from '../geometry/topology.ts';
import type { Capsule } from './capsule.ts';

/** Sample inside the segment so a shared joint alone cannot seed the neighboring limb. */
export function sampleCount(b: Capsule) {
    return Math.max(1, Math.min(16, Math.ceil(2 * Math.sqrt(b.length2 / b.radius2))));
}

/** Keep tied closest points, e.g. a whole ring of a round sleeve. Admit float32 roundoff
 * only along the tied ring. A global tolerance can jump a very narrow gap to another limb. */
export function anchorsOnMesh(
    { points, adjacent }: Topology,
    b: Capsule,
    budget: { remaining: number }
) {
    const count = sampleCount(b);
    const visit = new Uint8Array(points.length);
    const squared = new Float64Array(points.length);
    const stack: number[] = [];
    for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const x = b.start[0] + t * b.dx,
            y = b.start[1] + t * b.dy,
            z = b.start[2] + t * b.dz;
        let best = Infinity;
        for (let id = 0; id < points.length; id++) {
            const p = points[id];
            const dx = x - p[0],
                dy = y - p[1],
                dz = z - p[2];
            squared[id] = dx * dx + dy * dy + dz * dz;
            best = Math.min(best, squared[id]);
        }
        for (let id = 0; id < points.length; id++) {
            if (squared[id] !== best) continue;
            visit[id] = i + 1;
            stack.push(id);
        }
        while (stack.length) {
            const row = adjacent[stack.pop()!];
            budget.remaining -= row.length;
            check(budget.remaining >= 0, 'skin surface work budget');
            for (const other of row) {
                if (visit[other] === i + 1 || squared[other] > best * (1 + 1e-6)) continue;
                visit[other] = i + 1;
                stack.push(other);
            }
        }
    }
    const seeds: number[] = [];
    for (let id = 0; id < points.length; id++) if (visit[id]) seeds.push(id);
    return seeds;
}

export function components(adjacent: number[][]) {
    const labels = new Int32Array(adjacent.length).fill(-1);
    const stack: number[] = [];
    let count = 0;
    for (let id = 0; id < adjacent.length; id++) {
        if (labels[id] !== -1) continue;
        stack.push(id);
        labels[id] = count;
        while (stack.length) {
            for (const other of adjacent[stack.pop()!]) {
                if (labels[other] !== -1) continue;
                stack.push(other);
                labels[other] = count;
            }
        }
        count++;
    }
    return { labels, count };
}

/** Positive cotangents avoid overshoot on obtuse triangles and remove arbitrary diagonal
 * bias on rectangular grids. Normalize rows to a half step for stable Jacobi diffusion. */
function stencil({ points, corners, adjacent }: Topology) {
    const edges = new Map<number, number>();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i],
            b = corners[next(i)],
            c = points[corners[previous(i)]];
        const u = offset(points[a], c, -1),
            v = offset(points[b], c, -1);
        const cot = Math.max(0, dot(u, v)) / Math.hypot(...cross(u, v));
        const key = edgeKey(a, b);
        edges.set(key, (edges.get(key) ?? 0) + cot);
    }
    return adjacent.map((row, id) => {
        const weights = row.map((other) => edges.get(edgeKey(id, other))!);
        const sum = weights.reduce((s, w) => s + w, 0);
        return weights.map((w) => (sum ? w / (2 * sum) : 0.5 / row.length));
    });
}

/** Diffuse all bones before selecting four influences. Painting is a fixed boundary
 * condition. An alternating point buffer is sufficient even with 64 bones. */
export function smoothField(
    graph: Topology,
    field: Float64Array,
    painted: Uint8Array,
    steps: number
) {
    if (!steps) return;
    const { adjacent } = graph;
    const weights = stencil(graph);
    const vertices = adjacent.length;
    const spare = new Float64Array(vertices);
    for (let offset = 0; offset < field.length; offset += vertices) {
        const channel = field.subarray(offset, offset + vertices);
        let from = channel,
            to: Float64Array = spare;
        for (let pass = 0; pass < steps; pass++) {
            for (let i = 0; i < vertices; i++) {
                if (painted[i]) {
                    to[i] = from[i];
                    continue;
                }
                const row = adjacent[i],
                    coefficients = weights[i];
                let value = from[i] * 0.5;
                for (let j = 0; j < row.length; j++) value += from[row[j]] * coefficients[j];
                to[i] = value;
            }
            [from, to] = [to, from];
        }
        if (from !== channel) channel.set(from);
    }
}
