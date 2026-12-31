import { atlasCharts, chartConflicts, type Chart, type Charts } from './atlasCharts.ts';
import { solveChart } from './atlasLSCM.ts';
import { naturalPatches } from './atlasPatches.ts';
import { next, type Topology } from './topology.ts';
import { requireValue } from './validation.ts';
import type { Surface } from './surface.ts';
import type { Point2 } from './types.ts';

/** Use the same first-encounter order as inspectTopology, without building
 * another welded graph or confusing a render index with an edge ID. */
export function seamMask(t: Topology, seams?: number[]) {
    if (!seams) return;
    const mask = new Uint8Array(t.corners.length);
    const selected = new Set(seams);
    let id = 0;
    for (let i = 0; i < t.twin.length; i++) {
        const j = t.twin[i];
        if (j >= 0 && j < i) continue;
        if (!selected.delete(id++)) continue;
        mask[i] = 1;
        if (j >= 0) mask[j] = 1;
    }
    requireValue(!selected.size, 'Conformal seam edge outside welded mesh');
    return mask;
}

// A bounded orientation search limits wasted gutters on diagonally unrolled
// strips. Always include the unrotated frame and the longest edge direction.
function frame(uv: Float64Array, ids: Uint32Array) {
    let best = Infinity,
        angle = 0;
    function area(theta: number) {
        const c = Math.cos(theta),
            s = Math.sin(theta);
        let x0 = Infinity,
            x1 = -Infinity,
            y0 = Infinity,
            y1 = -Infinity;
        for (let i = 0; i < uv.length; i += 2) {
            const x = c * uv[i] - s * uv[i + 1],
                y = s * uv[i] + c * uv[i + 1];
            x0 = Math.min(x, x0);
            x1 = Math.max(x, x1);
            y0 = Math.min(y, y0);
            y1 = Math.max(y, y1);
        }
        const size = (x1 - x0) * (y1 - y0);
        if (size < best * (1 - 1e-10)) {
            best = size;
            angle = theta;
        }
    }
    for (let i = 0; i < 16; i++) area((i * Math.PI) / 32);
    let longest = 0,
        edge = 0;
    for (let i = 0; i < ids.length; i++) {
        const a = ids[i],
            b = ids[next(i)];
        const x = uv[b] - uv[a],
            y = uv[b + 1] - uv[a + 1];
        const d = x * x + y * y;
        if (d > longest) {
            longest = d;
            edge = -Math.atan2(y, x);
        }
    }
    area(edge);
    for (let step = Math.PI / 64; step > 1e-6; step *= 0.5) {
        const center = angle;
        area(center - step);
        area(center + step);
    }
    return angle;
}

function apply(
    out: number[],
    faces: number[],
    solution: NonNullable<ReturnType<typeof solveChart>>
): Chart {
    const { uv, ids } = solution;
    const angle = frame(uv, ids),
        c = Math.cos(angle),
        s = Math.sin(angle);
    const min: Point2 = [Infinity, Infinity],
        max: Point2 = [-Infinity, -Infinity];
    for (let i = 0; i < ids.length; i++) {
        const src = ids[i],
            dest = 6 * faces[Math.floor(i / 3)] + 2 * (i % 3);
        const x = c * uv[src] - s * uv[src + 1],
            y = s * uv[src] + c * uv[src + 1];
        out[dest] = x;
        out[dest + 1] = y;
        min[0] = Math.min(min[0], x);
        min[1] = Math.min(min[1], y);
        max[0] = Math.max(max[0], x);
        max[1] = Math.max(max[1], y);
    }
    return { faces: faces.sort((a, b) => a - b), min, max };
}

/** Each triangle enters at most one broad solve and one local solve.
 * Broad islands can merge complete planar charts, never partial charts.
 * A failed patch therefore has a deterministic, disjoint fallback with
 * exactly the original face membership and all explicit cuts intact. */
export function conformalCharts(
    mesh: Surface,
    t: Topology,
    seams?: Uint8Array
): { candidate: Charts; fallback: Charts } {
    const base = atlasCharts(mesh, t, 'box', seams);
    for (const chart of base.charts) chart.fallback = 'box';
    const owner = new Uint16Array(mesh.indices.length / 3);
    base.charts.forEach(({ faces }, i) => {
        for (const f of faces) owner[f] = i;
    });
    const { cuts, slots, patches } = naturalPatches(mesh, t, seams);
    const uv = base.uv.slice(),
        charts: Chart[] = [];
    const used = new Uint8Array(base.charts.length);
    for (const faces of patches) {
        const parts = new Set(faces.map((face) => owner[face]));
        let total = 0;
        for (const id of parts) total += base.charts[id].faces.length;
        if (total !== faces.length) continue;
        const solution = solveChart(t, faces, slots, cuts);
        if (!solution) continue;
        charts.push(apply(uv, faces, solution));
        for (const id of parts) used[id] = 1;
    }
    const border = new Uint8Array(t.twin.length);
    for (let i = 0; i < border.length; i++) {
        const j = t.twin[i];
        if (j < 0 || owner[Math.floor(i / 3)] !== owner[Math.floor(j / 3)]) border[i] = 1;
    }
    for (const [id, chart] of base.charts.entries()) {
        if (used[id]) continue;
        const solution = solveChart(t, chart.faces, t.corners, border, base.uv);
        charts.push(solution ? apply(uv, chart.faces, solution) : chart);
    }
    // Test a broad chart before packing. A spiral can wind over itself
    // with strictly positive local area on every single triangle.
    let overlaps: Map<number, number>;
    try {
        overlaps = chartConflicts(uv, charts);
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return { candidate: base, fallback: base };
    }
    if (seams) {
        const group = new Uint16Array(owner.length);
        charts.forEach(({ faces }, id) => {
            for (const f of faces) group[f] = id;
        });
        for (let i = 0; i < seams.length; i++) {
            const j = t.twin[i],
                id = group[Math.floor(i / 3)];
            if (!seams[i] || j < i || id !== group[Math.floor(j / 3)]) continue;
            const { min, max } = charts[id];
            const threshold = 1e-10 * Math.max(max[0] - min[0], max[1] - min[1]);
            const gap = (a: number, b: number) =>
                Math.hypot(uv[2 * a] - uv[2 * b], uv[2 * a + 1] - uv[2 * b + 1]);
            if (Math.max(gap(i, next(j)), gap(next(i), j)) <= threshold)
                overlaps.set(id, Math.floor(i / 3));
        }
    }
    const accepted: Chart[] = [];
    for (const [index, chart] of charts.entries()) {
        if (!overlaps.has(index)) {
            accepted.push(chart);
            continue;
        }
        const restored = new Set<number>();
        for (const face of chart.faces) {
            restored.add(owner[face]);
            for (let i = 6 * face; i < 6 * face + 6; i++) uv[i] = base.uv[i];
        }
        for (const id of restored) accepted.push(base.charts[id]);
    }
    accepted.sort((a, b) => a.faces[0] - b.faces[0]);
    return { candidate: { uv, charts: accepted }, fallback: base };
}
