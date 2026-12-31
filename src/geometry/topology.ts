import { cross, dot, edgeKey, normalize, offset, pointKey } from './math.ts';
import { checkPositions, requireValue } from './validation.ts';
import type { Point3 } from './types.ts';
import type { Surface } from './surface.ts';

export const next = (corner: number) => (corner % 3 === 2 ? corner - 2 : corner + 1);
export const previous = (corner: number) => (corner % 3 === 0 ? corner + 2 : corner - 1);

/** Render indices split at UV cuts and sharp edges. Operations use welded point indices. */
export type Topology = {
    points: Point3[];
    ids: Uint32Array;
    corners: Uint32Array;
    twin: Int32Array;
    first: Int32Array;
    adjacent: number[][];
    border: number[][];
    boundary: number[];
};

export function topology(mesh: Pick<Surface, 'positions' | 'indices'>): Topology {
    const { positions, indices } = mesh;
    const vertices = checkPositions(positions);
    const welded = new Map<string, number>();
    const ids = new Uint32Array(vertices);
    const points: Point3[] = [];
    for (let i = 0; i < vertices; i++) {
        const key = pointKey(positions, i);
        const existing = welded.get(key);
        if (existing !== undefined) {
            ids[i] = existing;
            continue;
        }
        welded.set(key, points.length);
        ids[i] = points.length;
        points.push([
            Math.fround(positions[i * 3]),
            Math.fround(positions[i * 3 + 1]),
            Math.fround(positions[i * 3 + 2]),
        ]);
    }
    // Every render slot needs at least one corner, even if a used slot happens to share its
    // position. This keeps UV cut budgets and the counts in inspection pages consistent.
    const referenced = new Uint8Array(vertices);
    const corners = Uint32Array.from(indices, (i) => {
        referenced[i] = 1;
        return ids[i];
    });
    const twin = new Int32Array(corners.length).fill(-1);
    const count = new Uint32Array(points.length);
    const first = new Int32Array(points.length).fill(-1);
    const adjacent: number[][] = points.map(() => []);
    const border: number[][] = points.map(() => []);
    const boundary: number[] = [];
    const edges = new Map<number, number>();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i],
            b = corners[next(i)];
        requireValue(a !== b, 'Collapsed edge at face ' + Math.floor(i / 3));
        if (i % 3 === 0) {
            const normal = cross(
                offset(points[b], points[a], -1),
                offset(points[corners[i + 2]], points[a], -1)
            );
            requireValue(Math.hypot(...normal) > 0, 'Degenerate face ' + i / 3);
        }
        count[a]++;
        first[a] = i;
        const key = edgeKey(a, b),
            j = edges.get(key);
        if (j === undefined) {
            adjacent[a].push(b);
            adjacent[b].push(a);
            edges.set(key, i);
        } else {
            requireValue(twin[j] === -1, 'Non-manifold edge');
            requireValue(corners[j] === b, 'Inconsistent winding');
            twin[i] = j;
            twin[j] = i;
        }
    }
    for (const i of edges.values()) {
        if (twin[i] !== -1) continue;
        const a = corners[i],
            b = corners[next(i)];
        boundary.push(i);
        border[a].push(b);
        border[b].push(a);
        first[a] = i;
    }

    // Starting at the outgoing boundary edge follows an open fan from one end to the other.
    for (let a = 0; a < points.length; a++) {
        const open = border[a].length !== 0;
        requireValue(
            open ? border[a].length === 2 : adjacent[a].length >= 3,
            'Non-manifold vertex'
        );
        let i = first[a],
            left = count[a];
        do {
            i = twin[previous(i)];
            left--;
        } while (left > 0 && i !== -1 && i !== first[a]);
        requireValue(left === 0 && i === (open ? -1 : first[a]), 'Disconnected vertex fan');
    }
    requireValue(!referenced.includes(0), 'Unused render vertex');
    return { points, ids, corners, twin, first, adjacent, border, boundary };
}

/** Write to every render copy without changing shading or texture seams. */
export function setPoints(mesh: Surface, ids: Uint32Array, points: Point3[]) {
    for (let i = 0; i < ids.length; i++) {
        const p = points[ids[i]];
        for (let k = 0; k < 3; k++) mesh.positions[i * 3 + k] = p[k];
    }
}

/** Angle-weighted normal from the current welded neighborhood. */
export function vertexNormal(t: Topology, index: number): Point3 {
    const { points, first, corners, twin } = t;
    const result: Point3 = [0, 0, 0],
        center = points[index];
    let i = first[index];
    do {
        const a = offset(points[corners[next(i)]], center, -1);
        const b = offset(points[corners[previous(i)]], center, -1);
        const n = cross(a, b);
        const length = Math.hypot(...n);
        requireValue(length > 0, 'Collapsed face in vertex fan');
        const factor = Math.atan2(length, dot(a, b)) / length;
        for (let k = 0; k < 3; k++) result[k] += n[k] * factor;
        i = twin[previous(i)];
    } while (i !== -1 && i !== first[index]);
    return normalize(result);
}

/** Return ordered point loops given the directed boundary edges of one or more regions. */
export function contours(t: Topology, edges: number[]): number[][] {
    const successors = new Map<number, number>();
    for (const i of edges) {
        const a = t.corners[i],
            b = t.corners[next(i)];
        requireValue(!successors.has(a), 'Branching boundary');
        successors.set(a, b);
    }
    const loops: number[][] = [];
    for (const start of successors.keys()) {
        let v = start;
        const loop: number[] = [];
        do {
            const b = successors.get(v);
            requireValue(b !== undefined, 'Broken boundary');
            loop.push(v);
            successors.delete(v);
            v = b;
        } while (v !== start);
        requireValue(loop.length >= 3, 'Boundary needs three edges');
        loops.push(loop);
    }
    return loops;
}

/** Check the geometry at final float32 precision, including unexpected point collisions. */
export function verifyTopology(mesh: Surface, expectedPoints: number, expectedBorder: number) {
    const t = topology(mesh);
    requireValue(
        t.points.length === expectedPoints && t.boundary.length === expectedBorder,
        'Modifier merged points or changed a boundary'
    );
    return t;
}
