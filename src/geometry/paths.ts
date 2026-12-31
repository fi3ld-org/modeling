import type { Point3 } from './types.ts';

/** Multi-source Dijkstra over validated adjacency. Distances saturate at
 * the radius. A decrease-key heap keeps at most one
 * entry per point regardless of the number of sources and routes. */
export function distances(
    points: Point3[],
    neighbors: number[][],
    seeds: number[],
    radius: number
) {
    const distance = new Float64Array(points.length).fill(radius);
    const heap: number[] = [];
    const slot = new Int32Array(points.length).fill(-1);
    function place(i: number, id: number) {
        heap[i] = id;
        slot[id] = i;
    }
    function offer(id: number, value: number) {
        if (value >= distance[id]) return;
        distance[id] = value;
        let i = slot[id] < 0 ? heap.length : slot[id];
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (distance[heap[parent]] <= value) break;
            place(i, heap[parent]);
            i = parent;
        }
        place(i, id);
    }
    for (const id of seeds) offer(id, 0);
    while (heap.length) {
        const id = heap[0];
        const last = heap.pop()!;
        slot[id] = -1;
        if (heap.length) {
            let i = 0;
            while (2 * i + 1 < heap.length) {
                let child = 2 * i + 1;
                if (child + 1 < heap.length && distance[heap[child + 1]] < distance[heap[child]])
                    child++;
                if (distance[last] <= distance[heap[child]]) break;
                place(i, heap[child]);
                i = child;
            }
            place(i, last);
        }
        for (const next of neighbors[id]) {
            if (distance[next] <= distance[id]) continue;
            const a = points[id],
                b = points[next];
            offer(next, distance[id] + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
        }
    }
    return distance;
}
