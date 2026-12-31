import { cross, dot, offset } from './math.ts';
import { surface, vertex } from './surface.ts';
import { contours, topology, vertexNormal, verifyTopology } from './topology.ts';
import { requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { Surface } from './surface.ts';
import type { Point3 } from './types.ts';

/** Independent side UVs run once around each loop, with a hard crease along the rim. */
export function walls(out: Surface, loops: number[][], from: Point3[], to: Point3[]) {
    for (const loop of loops) {
        const lengths = [0];
        for (let i = 0; i < loop.length; i++) {
            const a = from[loop[i]],
                b = from[loop[(i + 1) % loop.length]];
            lengths.push(lengths[i] + Math.hypot(...offset(a, b, -1)));
        }
        const total = lengths[loop.length];
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i],
                b = loop[(i + 1) % loop.length];
            const u = lengths[i] / total,
                v = lengths[i + 1] / total;
            const start = vertex(out, from[a], u, 0);
            vertex(out, from[b], v, 0);
            vertex(out, to[b], v, 1);
            vertex(out, to[a], u, 1);
            out.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
        }
    }
}

export function triangleNormal(points: Point3[], corners: Uint32Array, i: number): Point3 {
    const center = points[corners[i]];
    return cross(
        offset(points[corners[i + 1]], center, -1),
        offset(points[corners[i + 2]], center, -1)
    );
}

/** A closed component would add an entirely separate shell. Keep solidify for sheets. */
function checkBoundary(t: Topology) {
    const touched = new Set(t.boundary.map((i) => t.corners[i]));
    for (const i of touched) {
        for (const n of t.adjacent[i]) touched.add(n);
    }
    requireValue(
        touched.size === t.points.length,
        'Solidify requires an open boundary on every component'
    );
}

export function solidify(mesh: Surface, thickness: number, shift = 0) {
    const t = topology(mesh);
    checkBoundary(t);
    const { points, ids, corners } = t;
    const loops = contours(t, t.boundary);
    const outer: Point3[] = [],
        inner: Point3[] = [];
    for (let i = 0; i < points.length; i++) {
        const n = vertexNormal(t, i);
        outer.push(offset(points[i], n, (thickness * (shift + 1)) / 2));
        inner.push(offset(points[i], n, (thickness * (shift - 1)) / 2));
    }
    const out = surface();
    for (const layer of [outer, inner]) {
        const start = out.positions.length / 3;
        for (let i = 0; i < ids.length; i++) {
            vertex(out, layer[ids[i]], mesh.uvs[i * 2], mesh.uvs[i * 2 + 1]);
        }
        for (const [a, b] of mesh.seams) out.seams.set(start + a, start + b);
        for (let i = 0; i < corners.length; i += 3) {
            const before = triangleNormal(points, corners, i),
                after = triangleNormal(layer, corners, i);
            requireValue(dot(before, after) > 0, 'Thickness would invert a face');
            const a = start + mesh.indices[i],
                b = start + mesh.indices[i + 1],
                c = start + mesh.indices[i + 2];
            if (layer === outer) out.indices.push(a, b, c);
            else out.indices.push(a, c, b);
        }
    }
    walls(out, loops, inner, outer);
    verifyTopology(out, points.length * 2, 0);
    Object.assign(mesh, out);
}
