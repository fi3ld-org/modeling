import { cross, dot, edgeKey, normalize, offset } from './math.ts';
import { count, list, MAX_VERTICES, requireValue } from './validation.ts';
import type { Point3 } from './types.ts';

/** Quad connectivity never includes render diagonals, shading splits or UV copies. */
export type ControlNet = {
    points: Point3[];
    corners: number[];
    creases: Set<number>;
    normals: Point3[];
};

export type QuadEdge = { first: number; second: number; sharp: boolean };
export type QuadGraph = { edges: QuadEdge[]; edgeAt: Uint32Array; boundary: number };

export const nextCorner = (i: number) => ((i & 3) === 3 ? i - 3 : i + 1);
const previousCorner = (i: number) => ((i & 3) === 0 ? i + 3 : i - 1);

export function creaseKeys(pairs: [number, number][], vertices: number, corners: number) {
    list(pairs, 0, corners);
    const keys = new Set<number>();
    for (const pair of pairs) {
        list(pair, 2, 2);
        const a = count(pair[0], 0, vertices - 1),
            b = count(pair[1], 0, vertices - 1);
        const key = edgeKey(a, b);
        requireValue(a !== b && !keys.has(key), 'Invalid or duplicate cage crease');
        keys.add(key);
    }
    return keys;
}

/** A control quad may be warped. Its projection along the area normal must remain convex,
 * with consistent winding at every corner. Validate in the precision used for rendering. */
export function quadNormals(points: Point3[], corners: number[], parents?: Point3[]) {
    count(points.length, 4, MAX_VERTICES);
    const seen = new Set<string>();
    const p = points.map(([x, y, z], i): Point3 => {
        const q: Point3 = [Math.fround(x), Math.fround(y), Math.fround(z)];
        const key = q.join();
        requireValue(!seen.has(key), 'Coincident cage point ' + i + ' at render precision');
        seen.add(key);
        return q;
    });
    const normals: Point3[] = [];
    for (let i = 0; i < corners.length; i += 4) {
        const a = p[corners[i]],
            b = p[corners[i + 1]],
            c = p[corners[i + 2]],
            d = p[corners[i + 3]];
        const area = cross(offset(c, a, -1), offset(d, b, -1));
        const ab = offset(b, a, -1),
            bc = offset(c, b, -1),
            cd = offset(d, c, -1),
            da = offset(a, d, -1);
        requireValue(
            dot(cross(ab, bc), area) > 0 &&
                dot(cross(bc, cd), area) > 0 &&
                dot(cross(cd, da), area) > 0 &&
                dot(cross(da, ab), area) > 0,
            'Collapsed, crossing or concave cage quad ' + i / 4
        );
        if (parents)
            requireValue(
                dot(area, parents[Math.floor(i / 16)]) > 0,
                'Subdivision folds cage quad ' + Math.floor(i / 16)
            );
        normals.push(normalize(area));
    }
    return normals;
}

/** Walk each point's entire fan starting at its outgoing boundary edge when present.
 * Multiple disconnected fans at a point cannot share a subdivision stencil. */
function checkFans(first: Int32Array, counts: Uint32Array, twin: Int32Array) {
    for (let v = 0; v < first.length; v++) {
        const start = first[v];
        requireValue(start !== -1, 'Unused cage vertex ' + v);
        const open = twin[start] === -1;
        let i = start,
            left = counts[v];
        do {
            i = twin[previousCorner(i)];
            left--;
        } while (left && i !== -1 && i !== start);
        requireValue(
            !left && (open ? i === -1 : i === start && counts[v] >= 3),
            'Non-manifold cage vertex ' + v
        );
    }
}

export function connect(net: ControlNet): QuadGraph {
    const { points, corners, creases, normals } = net;
    const ids = new Map<number, number>();
    const edges: QuadEdge[] = [];
    const edgeAt = new Uint32Array(corners.length);
    const twin = new Int32Array(corners.length).fill(-1);
    const first = new Int32Array(points.length).fill(-1);
    const counts = new Uint32Array(points.length);
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i],
            b = corners[nextCorner(i)],
            key = edgeKey(a, b);
        first[a] = i;
        counts[a]++;
        const found = ids.get(key);
        if (found === undefined) {
            edgeAt[i] = edges.length;
            ids.set(key, edges.length);
            edges.push({ first: i, second: -1, sharp: creases.has(key) });
        } else {
            const edge = edges[found];
            const j = edge.first;
            requireValue(edge.second === -1, 'Non-manifold cage edge');
            requireValue(
                corners[j] === b,
                'Inconsistent cage winding at quad ' + Math.floor(i / 4)
            );
            requireValue(
                dot(normals[Math.floor(i / 4)], normals[Math.floor(j / 4)]) > -1 + 1e-10,
                'Cage folds back on an adjacent quad'
            );
            edge.second = i;
            edgeAt[i] = found;
            twin[i] = j;
            twin[j] = i;
        }
    }
    for (const key of creases)
        requireValue(ids.has(key), 'Cage crease must follow an existing edge');
    let boundary = 0;
    for (const edge of edges) {
        if (edge.second !== -1) continue;
        edge.sharp = true;
        boundary++;
        first[corners[edge.first]] = edge.first;
    }
    checkFans(first, counts, twin);
    return { edges, edgeAt, boundary };
}
