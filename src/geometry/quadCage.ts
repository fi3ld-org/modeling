import { planCage } from './cage.ts';
import { cross, dot, offset } from './math.ts';
import { faceOf, uvAt, uvSign } from './quadMatch.ts';
import { quadPlan } from './quadPlan.ts';
import { FIRST, LAST, interpolate, stripQuads } from './quadStrip.ts';
import { finish } from './surface.ts';
import { next } from './topology.ts';
import { MAX_VERTICES, requireValue } from './validation.ts';
import type { QuadOptions } from './quadPlan.ts';
import type { Cage, Mesh, Point2, Point3 } from './types.ts';

type Corner = { point: number; uv: Point2 };
type Plan = ReturnType<typeof quadPlan>;

/** Place one geometric sample on each marked edge. Its UVs come from the
 * current face, independently of any other chart across the edge. */
function controls({ t, marked, sharp }: Plan) {
    const positions = t.points.flat();
    const creases: Point2[] = [];
    const middle = new Int32Array(marked.length).fill(-1);
    for (let i = 0; i < marked.length; i++) {
        const j = t.twin[i];
        if (!marked[i] || j > i) continue;
        const a = t.points[t.corners[i]],
            b = t.points[t.corners[next(i)]];
        const id = positions.length / 3;
        middle[i] = id;
        if (j >= 0) middle[j] = id;
        for (let k = 0; k < 3; k++) positions.push((a[k] + b[k]) / 2);
    }
    for (const i of sharp) {
        const a = t.corners[i],
            b = t.corners[next(i)];
        if (marked[i]) creases.push([a, middle[i]], [middle[i], b]);
        else creases.push([a, b]);
    }
    return { positions, middle, creases };
}

function pieces(mesh: Mesh, plan: Plan): Cage {
    const { normals, t, marked, cells, levels } = plan;
    const { positions, middle, creases } = controls(plan);
    const quads: number[] = [],
        cornerUVs: number[] = [];
    const at = (i: number): Corner => ({ point: t.corners[i], uv: uvAt(mesh, i) });
    function midpoint(i: number): Corner {
        const a = uvAt(mesh, i),
            b = uvAt(mesh, next(i));
        return { point: middle[i], uv: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    }
    function sample({ point: i }: Corner): Point3 {
        return [
            Math.fround(positions[i * 3]),
            Math.fround(positions[i * 3 + 1]),
            Math.fround(positions[i * 3 + 2]),
        ];
    }
    function verify(a: Corner, b: Corner, c: Corner, source: number) {
        const p = sample(a);
        const n = cross(offset(sample(b), p, -1), offset(sample(c), p, -1));
        const f = faceOf(source),
            i = 3 * f;
        requireValue(
            dot(n, normals[f]) > 0,
            'Quad conversion folds face ' + f + ' at render precision'
        );
        const sign = uvSign(uvAt(mesh, i), uvAt(mesh, i + 1), uvAt(mesh, i + 2));
        requireValue(
            !sign || uvSign(a.uv, b.uv, c.uv) === sign,
            'Quad conversion folds UVs on face ' + f + ' at render precision'
        );
    }
    function emit(a: Corner, b: Corner, c: Corner, d: Corner, left: number, right: number) {
        verify(a, b, c, left);
        verify(a, c, d, right);
        for (const corner of [a, b, c, d]) {
            quads.push(corner.point);
            cornerUVs.push(...corner.uv);
        }
    }
    for (const [index, sides] of cells.entries()) {
        const k = sides.findIndex((i) => marked[i]);
        const n = sides.length;
        if (k === -1) {
            emit(at(sides[0]), at(sides[1]), at(sides[2]), at(sides[3]), sides[0], sides[2]);
            continue;
        }
        if (n === 4 && !marked[sides[(k + 1) % 4]]) {
            if (plan.linear[index] < 0) {
                const corners = sides.map(at);
                const m = midpoint(sides[k ? 3 : 0]),
                    n = midpoint(sides[k ? 1 : 2]);
                function diagonal(f: number): Corner {
                    const a = corners[0],
                        b = corners[2],
                        point = positions.length / 3;
                    positions.push(...interpolate(t.points[a.point], t.points[b.point], f));
                    return { point, uv: interpolate(a.uv, b.uv, f) as Point2 };
                }
                for (const { quad, left, right } of stripQuads(
                    corners,
                    k,
                    m,
                    n,
                    diagonal(FIRST),
                    diagonal(LAST)
                )) {
                    emit(quad[0], quad[1], quad[2], quad[3], sides[left], sides[right]);
                }
                continue;
            }
            const a = sides[k],
                b = sides[(k + 1) % 4],
                c = sides[(k + 2) % 4],
                d = sides[(k + 3) % 4];
            emit(at(a), midpoint(a), midpoint(c), at(d), a, d);
            emit(midpoint(a), at(b), at(c), midpoint(c), b, c);
            continue;
        }
        // A warped pair keeps the old diagonal. Averaging all four positions
        // would move the center away from the original surface and chart.
        const anchors = n === 3 ? sides : [sides[0], sides[2]];
        const center: Corner = { point: positions.length / 3, uv: [0, 0] };
        const sum: Point3 = [0, 0, 0];
        for (const i of anchors) {
            const p = t.points[t.corners[i]],
                uv = uvAt(mesh, i);
            for (let j = 0; j < 3; j++) sum[j] += p[j];
            for (let j = 0; j < 2; j++) center.uv[j] += uv[j];
        }
        positions.push(...sum.map((v) => v / anchors.length));
        for (let j = 0; j < 2; j++) center.uv[j] /= anchors.length;
        for (let j = 0; j < n; j++) {
            const i = sides[j],
                before = sides[(j + n - 1) % n];
            emit(at(i), midpoint(i), center, midpoint(before), i, before);
        }
    }
    return {
        kind: 'cage',
        levels,
        positions,
        quads,
        cornerUVs,
        ...(creases.length && { creases }),
    };
}

/** Recover editable quad patches from a rendered mesh. Existing welded IDs
 * come first. New boundary samples and interior controls append in order. */
export function quadCage(mesh: Mesh, options: QuadOptions = {}): Cage {
    const plan = quadPlan(mesh, options);
    const { stats, t } = plan;
    requireValue(
        plan.mode !== 'pairs' || !stats.unmatched,
        'Quad conversion left ' +
            stats.unmatched +
            ' unmatched triangles, first face ' +
            stats.firstUnmatched +
            '. Use mode auto for conforming cuts (' +
            stats.quads +
            ' quads)'
    );
    requireValue(
        stats.quads <= plan.maxQuads,
        'Quad conversion needs ' +
            stats.quads +
            ' control quads. Simplify the input or raise maxQuads'
    );
    requireValue(
        stats.points <= MAX_VERTICES,
        'Quad conversion needs ' + stats.points + ' control points. Simplify the input'
    );
    requireValue(
        stats.quads * 4 ** plan.levels <= 65536,
        'Quad subdivision budget exceeded. Reduce levels or simplify the input'
    );
    const cage = pieces(mesh, plan);
    const { control, graph, create } = planCage(cage);
    const euler = t.points.length - (t.corners.length + t.boundary.length) / 2 + stats.triangles;
    requireValue(
        control.points.length === stats.points &&
            graph.boundary === plan.boundary &&
            control.corners.length === 4 * stats.quads &&
            stats.points - graph.edges.length + stats.quads === euler,
        'Quad conversion changed surface connectivity'
    );
    // Validate the actual requested Catmull–Clark stencils, render precision
    // and shading before handing back an editable recipe.
    finish(create());
    return cage;
}
