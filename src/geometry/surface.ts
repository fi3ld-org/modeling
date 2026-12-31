import { cross, dot, normalize, offset, pointKey, position } from './math.ts';
import { checkPositions, requireValue } from './validation.ts';
import type { Mesh, Point3 } from './types.ts';

/** Duplicate vertices keep independent UVs while sharing smooth normals across chosen seams. */
export type Surface = Omit<Mesh, 'normals'> & {
    seams: Map<number, number>;
    analytic?: (p: Point3, vertex: number) => Point3;
    /** Exact tangent normals for only part of an otherwise faceted surface. */
    normalHints?: Map<number, Point3>;
};

export function surface(): Surface {
    return { positions: [], uvs: [], indices: [], seams: new Map() };
}

export function vertex(out: Surface, p: Point3, u: number, v: number): number {
    const index = out.positions.length / 3;
    out.positions.push(...p);
    out.uvs.push(u, v);
    return index;
}

export function weldForShading(out: Surface): Map<number, number> {
    const seen = new Map<string, number>();
    const seams = new Map<number, number>();
    for (let i = 0; i < out.positions.length / 3; i++) {
        const key = pointKey(out.positions, i);
        const first = seen.get(key);
        if (first === undefined) seen.set(key, i);
        else seams.set(i, first);
    }
    return seams;
}

/** Rows advance along V and columns along U. A collapsed end spans the entire row at one index. */
export function stitch(out: Surface, previous: number[], current: number[]): void {
    for (let i = 1; i < current.length; i++) {
        const a = previous[i - 1],
            b = previous[i],
            c = current[i],
            d = current[i - 1];
        if (a !== b) out.indices.push(a, b, c);
        if (c !== d) out.indices.push(a, c, d);
    }
}

export function grid(
    out: Surface,
    columns: number,
    rows: number,
    point: (i: number, j: number) => Point3,
    uv?: (i: number, j: number) => [number, number]
): void {
    let previous: number[] = [];
    for (let j = 0; j <= rows; j++) {
        const current: number[] = [];
        for (let i = 0; i <= columns; i++) {
            const [u, v] = uv ? uv(i, j) : [i / columns, j / rows];
            current.push(vertex(out, point(i, j), u, v));
        }
        if (j > 0) stitch(out, previous, current);
        previous = current;
    }
}

/** Corner-angle weighting keeps a quadrilateral's choice of diagonal from biasing its normals. */
export function normals(out: Surface, seams = out.seams): number[] {
    const { indices, positions } = out;
    const result = Array<number>(positions.length).fill(0);
    function add(index: number, direction: Point3, weight: number) {
        const k = (seams.get(index) ?? index) * 3;
        for (let j = 0; j < 3; j++) result[k + j] += direction[j] * weight;
    }
    for (let i = 0; i < indices.length; i += 3) {
        const a = position(positions, indices[i]);
        const ab = offset(position(positions, indices[i + 1]), a, -1);
        const ac = offset(position(positions, indices[i + 2]), a, -1);
        const n = cross(ab, ac);
        const area2 = Math.hypot(...n);
        requireValue(area2 > 0, 'Degenerate triangle at ' + i / 3);
        if (out.analytic) continue;
        const angleA = Math.atan2(area2, dot(ab, ac));
        const angleB = Math.atan2(area2, dot(ab, offset(ab, ac, -1)));
        add(indices[i], n, angleA / area2);
        add(indices[i + 1], n, angleB / area2);
        add(indices[i + 2], n, Math.atan2(area2, dot(ac, offset(ac, ab, -1))) / area2);
    }
    for (let i = 0; i < result.length; i += 3) {
        if (seams.has(i / 3)) continue;
        const hint = seams === out.seams ? out.normalHints?.get(i / 3) : undefined;
        if (out.analytic || hint) {
            const n = normalize(hint ?? out.analytic!(position(positions, i / 3), i / 3));
            for (let k = 0; k < 3; k++) result[i + k] = n[k];
            continue;
        }
        const length = Math.hypot(result[i], result[i + 1], result[i + 2]);
        requireValue(length > 0 && Number.isFinite(length), 'Unused vertex or opposing faces');
        for (let k = 0; k < 3; k++) result[i + k] /= length;
    }
    for (const [i, first] of seams) {
        for (let k = 0; k < 3; k++) result[3 * i + k] = result[3 * first + k];
    }
    return result;
}

export function finish(out: Surface): Mesh {
    const { positions, indices, uvs } = out;
    checkPositions(positions);
    for (let i = 0; i < positions.length; i++) positions[i] = Math.fround(positions[i]);
    return {
        positions,
        indices,
        normals: normals(out),
        uvs,
        ...(out.atlas && { atlas: out.atlas }),
    };
}
