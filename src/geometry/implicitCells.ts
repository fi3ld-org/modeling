import { cross, dot, normalize, offset, position } from './math.ts';
import { triangleNormal } from './shell.ts';
import { surface, vertex } from './surface.ts';
import { verifyTopology, vertexNormal } from './topology.ts';
import { requireValue } from './validation.ts';
import type { ImplicitLayout } from './implicit.ts';
import type { Topology } from './topology.ts';
import type { Point3 } from './types.ts';

// Corner bits encode X + 2Y + 4Z. Walk each face CCW from outside the cell.
const faces = [
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
];
const edges = [0, 1, 2].flatMap((axis) =>
    [0, 1, 2, 3, 4, 5, 6, 7]
        .filter((start) => !(start & (1 << axis)))
        .map((start) => ({ start, axis, end: start + (1 << axis) }))
);
const sides = faces.map((face) =>
    face.map((a, i) => {
        const b = face[(i + 1) % 4];
        return edges.findIndex((e) => e.start === Math.min(a, b) && e.end === Math.max(a, b));
    })
);

/** Enumerate the legal triangulations of one contour. A diagonal on a cell
 * face could also be used from the neighboring cell, creating a four-way
 * edge. The 256 sign patterns need at most 16 choices per contour. */
function choices(loop: number[]): number[][] {
    if (loop.length === 2) return [[]];
    const start = loop[0],
        end = loop[loop.length - 1];
    const result: number[][] = [];
    for (let i = 1; i < loop.length - 1; i++) {
        const mid = loop[i];
        if (
            sides.some(
                (face) =>
                    face.includes(mid) &&
                    ((i > 1 && face.includes(start)) || (i < loop.length - 2 && face.includes(end)))
            )
        )
            continue;
        const left = choices(loop.slice(0, i + 1)),
            right = choices(loop.slice(i));
        for (const a of left) for (const b of right) result.push([start, mid, end, ...a, ...b]);
    }
    return result;
}

/** Each intersection has exactly one successor. On a checkerboard face,
 * connect around each negative corner, identically from either side. */
function cell(mask: number) {
    const inside = (corner: number) => mask & (1 << corner);
    const next = new Map<number, number>();
    for (const [f, face] of faces.entries())
        for (let i = 0; i < 4; i++) {
            if (inside(face[i]) || !inside(face[(i + 1) % 4])) continue;
            let j = (i + 1) % 4;
            while (inside(face[(j + 1) % 4])) j = (j + 1) % 4;
            next.set(sides[f][i], sides[f][j]);
        }
    const crossings = [...next.keys()];
    const loops: number[][][] = [];
    let triangles = 0;
    for (const edge of crossings) {
        if (!next.has(edge)) continue;
        let current = edge;
        const loop = [];
        do {
            loop.push(current);
            const other = next.get(current)!;
            next.delete(current);
            current = other;
        } while (current !== edge);
        loops.push(choices(loop));
        triangles += loop.length - 2;
    }
    const vertices = crossings.filter((e) => edges[e].start === 0).length;
    return { crossings, loops, vertices, triangles };
}

// Pure combinatorics, independent of any particular grid or user geometry.
const cases = Array<ReturnType<typeof cell>>(256);

function classify(
    { dimensions: [nx, ny, nz], maxTriangles, maxVertices }: ImplicitLayout,
    grid: Float64Array
) {
    const active = new Uint32Array(maxTriangles);
    const plane = nx * ny;
    let count = 0,
        vertices = 0,
        triangles = 0;
    for (let z = 0; z < nz - 1; z++)
        for (let y = 0; y < ny - 1; y++) {
            let i = z * plane + y * nx;
            for (let x = 0; x < nx - 1; x++, i++) {
                const mask =
                    Number(grid[i] < 0) |
                    (Number(grid[i + 1] < 0) << 1) |
                    (Number(grid[i + nx] < 0) << 2) |
                    (Number(grid[i + nx + 1] < 0) << 3) |
                    (Number(grid[i + plane] < 0) << 4) |
                    (Number(grid[i + plane + 1] < 0) << 5) |
                    (Number(grid[i + plane + nx] < 0) << 6) |
                    (Number(grid[i + plane + nx + 1] < 0) << 7);
                if (mask === 0 || mask === 255) continue;
                const pattern = (cases[mask] ??= cell(mask));
                // Count a shared edge once, from the cell at its lower endpoint.
                triangles += pattern.triangles;
                vertices += pattern.vertices;
                requireValue(
                    triangles <= maxTriangles && vertices <= maxVertices,
                    'Implicit mesh budget exceeded. Reduce resolution or increase maxTriangles'
                );
                active[count++] = (i << 8) | mask;
            }
        }
    requireValue(count > 0, 'Empty implicit surface. Check subtractions or increase resolution');
    return { active: active.subarray(0, count), vertices };
}

/** Prefer compact triangles and avoid turning back against the field. */
function best(options: number[][], points: Point3[], normals: Point3[]) {
    let winner = options[0],
        bestScore = -Infinity;
    if (options.length === 1) return winner;
    for (const candidate of options) {
        let score = Infinity;
        for (let i = 0; i < candidate.length; i += 3) {
            const a = candidate[i],
                b = candidate[i + 1],
                c = candidate[i + 2];
            const ab = offset(points[b], points[a], -1),
                ac = offset(points[c], points[a], -1);
            const normal = cross(ab, ac);
            const alignment =
                dot(normal, normals[a]) + dot(normal, normals[b]) + dot(normal, normals[c]);
            const shape = dot(ab, ab) + dot(ac, ac) - dot(ab, ac);
            score = Math.min(score, alignment / shape);
            if (score <= bestScore) break;
        }
        if (score > bestScore) {
            winner = candidate;
            bestScore = score;
        }
    }
    return winner;
}

/** A normal stencil can cross two sides of a thin wall. First restore the
 * local fan. At very acute rims even that average may shade a whole face
 * backwards. Turn only opposing normals just past that face's tangent. */
function stabilize(t: Topology, gradients: Point3[], fallback: Set<number>) {
    if (!fallback.size) return;
    for (const id of fallback) gradients[id] = vertexNormal(t, id);
    const { points, corners } = t;
    for (let pass = 0; pass < 3; pass++) {
        let changed = false;
        for (let i = 0; i < corners.length; i += 3) {
            const a = corners[i],
                b = corners[i + 1],
                c = corners[i + 2];
            if (!fallback.has(a) && !fallback.has(b) && !fallback.has(c)) continue;
            const face = triangleNormal(points, corners, i);
            if (dot(gradients[a], face) + dot(gradients[b], face) + dot(gradients[c], face) > 0)
                continue;
            const n = normalize(face);
            for (const id of [a, b, c]) {
                const d = dot(gradients[id], n);
                if (d > 0) continue;
                gradients[id] = normalize(offset(gradients[id], n, 0.05 - d));
                changed = true;
            }
        }
        if (!changed) break;
    }
}

/** March the same numbered intersection on all four incident cells.
 * The halo leaves a full centered-difference stencil at both endpoints. */
export function polygonize(layout: ImplicitLayout, grid: Float64Array, guard: number) {
    const {
        dimensions: [nx, ny],
        origin,
        step,
    } = layout;
    const { active, vertices } = classify(layout, grid);
    const strides = [1, nx, nx * ny];
    const corner = Array.from(
        { length: 8 },
        (_, i) => (i & 1) + ((i >> 1) & 1) * nx + (i >> 2) * nx * ny
    );
    const out = surface();
    const gradients: Point3[] = [];
    const ids = new Map<number, number>();
    function crossing(index: number, axis: number) {
        const key = 3 * index + axis;
        const known = ids.get(key);
        if (known !== undefined) return known;
        const end = index + strides[axis];
        const a = grid[index],
            b = grid[end];
        // Keep intersections off exact lattice corners, even at float32
        // precision, without globally shifting or scaling the field.
        const t = Math.max(guard, Math.min(1 - guard, a / (a - b)));
        const p: Point3 = [index % nx, Math.floor(index / nx) % ny, Math.floor(index / (nx * ny))];
        p[axis] += t;
        const u = p[0] / (nx - 1),
            v = p[1] / (ny - 1);
        const n: Point3 = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
            const d = strides[k];
            p[k] = Math.fround(origin[k] + step * p[k]);
            n[k] =
                (1 - t) * (grid[index + d] - grid[index - d]) + t * (grid[end + d] - grid[end - d]);
        }
        // A feature narrower than the normal stencil can have a second
        // boundary next to this one. Respect the actual sign crossing.
        if (n[axis] * (b - a) <= 0) n[axis] = 2 * (b - a);
        gradients.push(normalize(n));
        const id = vertex(out, p, u, v);
        ids.set(key, id);
        return id;
    }
    const fallback = new Set<number>();
    const local: number[] = [],
        points: Point3[] = [],
        normals: Point3[] = [];
    for (const item of active) {
        const pattern = cases[item & 255],
            base = item >>> 8;
        for (const e of pattern.crossings) {
            const { start, axis } = edges[e];
            const id = crossing(base + corner[start], axis);
            local[e] = id;
            points[e] = position(out.positions, id);
            normals[e] = gradients[id];
        }
        for (const options of pattern.loops) {
            const triangles = best(options, points, normals);
            for (let i = 0; i < triangles.length; i += 3) {
                const a = triangles[i],
                    b = triangles[i + 1],
                    c = triangles[i + 2];
                out.indices.push(local[a], local[b], local[c]);
                const n = cross(offset(points[b], points[a], -1), offset(points[c], points[a], -1));
                for (let j = i; j < i + 3; j++) {
                    const e = triangles[j];
                    if (dot(normals[e], n) <= 0) fallback.add(local[e]);
                }
            }
        }
    }
    const t = verifyTopology(out, vertices, 0);
    stabilize(t, gradients, fallback);
    out.analytic = (_, i) => gradients[i];
    return out;
}
