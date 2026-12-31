import { cross, dot, edgeKey, offset } from './math.ts';
import { vertex, weldForShading } from './surface.ts';
import { previous, setPoints, topology, verifyTopology } from './topology.ts';
import { measure, requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { MeshEstimate, Point3 } from './types.ts';
import type { Surface } from './surface.ts';

/** Use Loop's original valence-dependent even stencil and the cubic boundary mask. */
function even(t: Topology, index: number): Point3 {
    const border = t.border[index].length > 0;
    const ring = border ? t.border[index] : t.adjacent[index];
    const n = ring.length;
    const beta = border ? 1 / 8 : (5 / 8 - (3 / 8 + Math.cos((2 * Math.PI) / n) / 4) ** 2) / n;
    const sum: Point3 = [0, 0, 0];
    for (const id of ring) {
        const p = t.points[id];
        for (let k = 0; k < 3; k++) sum[k] += p[k];
    }
    const p = t.points[index];
    for (let k = 0; k < 3; k++) sum[k] = p[k] * (1 - n * beta) + sum[k] * beta;
    return sum;
}

/** Opposite corners contribute one eighth each only on an interior edge. */
function odd(t: Topology, i: number, a: number, b: number): Point3 {
    const sum = offset(t.points[t.ids[a]], t.points[t.ids[b]]);
    const j = t.twin[i];
    if (j === -1) return offset([0, 0, 0], sum, 0.5);
    const across = offset(t.points[t.corners[previous(i)]], t.points[t.corners[previous(j)]]);
    return offset(offset([0, 0, 0], sum, 3 / 8), across, 1 / 8);
}

/** A linear split may round a midpoint outside a thin source triangle at renderer precision. */
function renderedNormal(p: number[], indices: number[], i: number): Point3 {
    const a = 3 * indices[i],
        b = 3 * indices[i + 1],
        c = 3 * indices[i + 2];
    const x = Math.fround(p[a]),
        y = Math.fround(p[a + 1]),
        z = Math.fround(p[a + 2]);
    return cross(
        [Math.fround(p[b]) - x, Math.fround(p[b + 1]) - y, Math.fround(p[b + 2]) - z],
        [Math.fround(p[c]) - x, Math.fround(p[c + 1]) - y, Math.fround(p[c + 2]) - z]
    );
}

/** Each render edge gets one midpoint. Unknown charts may split every edge. */
export function estimateRefinement(size: MeshEstimate, renderEdges?: number) {
    const edges = renderEdges ?? 3 * size.triangles;
    return {
        size: measure(size.vertices + edges, 4 * size.triangles),
        renderEdges: 2 * edges + 3 * size.triangles,
    };
}

/** Split a render edge once per UV island. Loop samples all stencils before moving old vertices. */
export function subdivide(out: Surface, loop: boolean, source?: Topology) {
    const t = loop ? (source ?? topology(out)) : undefined;
    const { indices, positions, uvs, seams } = out;
    const cache = new Map<number, number>();
    const shared = new Map<number, number>();
    function midpoint(a: number, b: number, edge: number): number {
        const key = edgeKey(a, b);
        const existing = cache.get(key);
        if (existing !== undefined) return existing;
        const p = 3 * a,
            q = 3 * b;
        const index = vertex(
            out,
            t
                ? odd(t, edge, a, b)
                : [
                      (positions[p] + positions[q]) / 2,
                      (positions[p + 1] + positions[q + 1]) / 2,
                      (positions[p + 2] + positions[q + 2]) / 2,
                  ],
            (uvs[2 * a] + uvs[2 * b]) / 2,
            (uvs[2 * a + 1] + uvs[2 * b + 1]) / 2
        );
        cache.set(key, index);
        if (!t) {
            const seam = edgeKey(seams.get(a) ?? a, seams.get(b) ?? b);
            const first = shared.get(seam);
            if (first === undefined) shared.set(seam, index);
            else seams.set(index, first);
        }
        return index;
    }
    out.indices = [];
    for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i],
            b = indices[i + 1],
            c = indices[i + 2];
        const ab = midpoint(a, b, i),
            bc = midpoint(b, c, i + 1),
            ca = midpoint(c, a, i + 2);
        out.indices.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
        if (!t) {
            const before = renderedNormal(positions, indices, i);
            for (let child = out.indices.length - 12; child < out.indices.length; child += 3) {
                requireValue(
                    dot(before, renderedNormal(positions, out.indices, child)) > 0,
                    'Subdivision would collapse or invert face ' + i / 3 + ' at render precision'
                );
            }
        }
    }
    if (t) {
        setPoints(
            out,
            t.ids,
            t.points.map((_, i) => even(t, i))
        );
        out.seams = weldForShading(out);
    }
    const previous = t ?? source;
    if (previous) {
        const edges = (indices.length + previous.boundary.length) / 2;
        return verifyTopology(out, previous.points.length + edges, 2 * previous.boundary.length);
    }
}
