import { nextCorner } from './cageNet.ts';
import { requireValue, MAX_VERTICES } from './validation.ts';
import type { ControlNet, QuadEdge, QuadGraph } from './cageNet.ts';

/** Corners select render slots. Render slots refer back to geometric points. Only UV cuts
 * within a smooth fan share shading normals. A crease separates two such fans. */
export type Charts = {
    slots: Uint32Array;
    points: number[];
    uvs: number[];
    seams: Map<number, number>;
};

/** Join the two sides of each smooth directed edge at both endpoints. A lone interior
 * crease ending at a vertex leaves a single connected fan at that endpoint. */
function smoothFans(size: number, graph: QuadGraph) {
    const parents = Uint32Array.from({ length: size }, (_, i) => i);
    function root(i: number): number {
        while (i !== parents[i]) {
            parents[i] = parents[parents[i]];
            i = parents[i];
        }
        return i;
    }
    for (const { first: i, second: j, sharp } of graph.edges) {
        if (!sharp) {
            parents[root(i)] = root(nextCorner(j));
            parents[root(j)] = root(nextCorner(i));
        }
    }
    return root;
}

export const UNIT = [0, 0, 1, 0, 1, 1, 0, 1] as const;

export function controlCharts(net: ControlNet, graph: QuadGraph, cornerUVs?: number[]): Charts {
    const { corners } = net;
    const fan = smoothFans(corners.length, graph);
    const first = new Int32Array(corners.length).fill(-1);
    const assigned = new Uint8Array(net.points.length);
    const lookup = new Map<string, number>();
    const slots = new Uint32Array(corners.length);
    const points = net.points.map((_, i) => i);
    const uvs = Array<number>(points.length * 2);
    const seams = new Map<number, number>();
    for (let i = 0; i < corners.length; i++) {
        const point = corners[i],
            group = fan(i);
        const u = cornerUVs?.[2 * i] ?? UNIT[2 * (i & 3)];
        const v = cornerUVs?.[2 * i + 1] ?? UNIT[2 * (i & 3) + 1];
        const key = group + ',' + u + ',' + v;
        let slot = lookup.get(key);
        if (slot === undefined) {
            // Preserve the source vertex IDs, even when the first quad traverses them out of order.
            slot = point;
            if (assigned[point]) {
                requireValue(points.length < MAX_VERTICES, 'Cage exceeds the render vertex budget');
                slot = points.length;
                points.push(point);
            }
            assigned[point] = 1;
            lookup.set(key, slot);
            if (first[group] === -1) first[group] = slot;
            else seams.set(slot, first[group]);
            uvs[2 * slot] = u;
            uvs[2 * slot + 1] = v;
        }
        slots[i] = slot;
    }
    return { slots, points, uvs, seams };
}

function split(edge: QuadEdge, slots: Uint32Array, refining = true) {
    const { first: i, second: j } = edge;
    return (
        j !== -1 &&
        ((refining && edge.sharp) ||
            slots[i] !== slots[nextCorner(j)] ||
            slots[nextCorner(i)] !== slots[j])
    );
}

export function chartEdges(chart: Charts, graph: QuadGraph, refining: boolean) {
    let count = graph.edges.length;
    // At level zero an isolated crease can have two smooth endpoints. The two sides
    // still share a render edge until the first Catmull–Clark midpoint is inserted.
    for (const edge of graph.edges) if (split(edge, chart.slots, refining)) count++;
    return count;
}

/** Bilinear face-varying interpolation. Preserve both sides of each UV seam even when
 * the interpolated coordinates happen to agree at its midpoint. */
export function refineCharts(chart: Charts, graph: QuadGraph, pointCount: number): Charts {
    const { slots } = chart;
    const points = chart.points.slice(),
        uvs = chart.uvs.slice(),
        seams = new Map(chart.seams);
    const middle = new Uint32Array(slots.length);
    function midpoint(i: number, point: number) {
        const a = 2 * slots[i],
            b = 2 * slots[nextCorner(i)];
        middle[i] = points.length;
        points.push(point);
        uvs.push((uvs[a] + uvs[b]) * 0.5, (uvs[a + 1] + uvs[b + 1]) * 0.5);
    }
    for (let e = 0; e < graph.edges.length; e++) {
        const edge = graph.edges[e];
        const { first: i, second: j } = edge;
        midpoint(i, pointCount + e);
        if (j === -1) continue;
        if (!split(edge, slots)) middle[j] = middle[i];
        else {
            midpoint(j, pointCount + e);
            if (!edge.sharp) seams.set(middle[j], middle[i]);
        }
    }
    const children = new Uint32Array(4 * slots.length);
    for (let i = 0; i < slots.length; i += 4) {
        const center = points.length;
        points.push(pointCount + graph.edges.length + i / 4);
        let u = 0,
            v = 0;
        for (let k = 0; k < 4; k++) {
            const id = i + k;
            const slot = 2 * slots[id];
            u += uvs[slot];
            v += uvs[slot + 1];
            children[4 * id] = slots[id];
            children[4 * id + 1] = middle[id];
            children[4 * id + 2] = center;
            children[4 * id + 3] = middle[i + ((k + 3) & 3)];
        }
        uvs.push(0.25 * u, 0.25 * v);
    }
    return { points, uvs, seams, slots: children };
}
