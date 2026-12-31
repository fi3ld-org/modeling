import { nurbsLayout } from './nurbs.ts';
import { count, fields, finite, list, requireValue } from './validation.ts';
import type { Nurbs } from './types.ts';

export type NurbsEdit =
    | {
          op: 'nurbs';
          id: string;
          points: [index: number, x: number, y: number, z: number, weight?: number][];
      }
    | { op: 'insertKnot'; id: string; axis: 'u' | 'v'; parameter: number; count?: number };

function replace(mesh: Nurbs, points: Extract<NurbsEdit, { op: 'nurbs' }>['points']) {
    const size = mesh.columns * mesh.rows;
    const seen = new Set<number>();
    list(points, 1, 256);
    requireValue(Object.keys(points).length === points.length, 'Expected a NURBS point list');
    for (const point of points) {
        list(point, 4, 5);
        requireValue(Object.keys(point).length === point.length, 'Expected a NURBS point tuple');
        const index = count(point[0], 0, size - 1);
        requireValue(!seen.has(index), 'Repeated NURBS control point');
        seen.add(index);
        for (let i = 1; i <= 3; i++) finite(point[i]!, -100_000, 100_000);
        if (point.length === 5) finite(point[4]!, 1e-4, 1e4);
    }
    const result = structuredClone(mesh);
    for (const [index, x, y, z, weight] of points) {
        result.positions[3 * index] = x;
        result.positions[3 * index + 1] = y;
        result.positions[3 * index + 2] = z;
        if (weight !== undefined) (result.weights ??= Array(size).fill(1))[index] = weight;
    }
    return result;
}

/** One Boehm insertion along every row (U) or column (V) on the private draft.
 * Outside the active span the two source indices coincide, leaving poles intact. */
function insert(
    mesh: Nurbs,
    u: boolean,
    knots: number[],
    degree: number,
    t: number,
    span: number,
    repeat: number
) {
    const lines = u ? mesh.rows : mesh.columns,
        length = u ? mesh.columns : mesh.rows;
    const stride = u ? 1 : mesh.columns;
    const size = lines * (length + 1);
    const positions = new Array<number>(3 * size);
    const weights = mesh.weights && new Array<number>(size);
    for (let i = 0; i <= length; i++) {
        const left = i <= span - degree ? i : i - 1;
        const right = i > span - repeat ? i - 1 : i;
        const alpha = left === right ? 0 : (t - knots[i]) / (knots[i + degree] - knots[i]);
        for (let line = 0; line < lines; line++) {
            const start = u ? line * length : line;
            const a = start + left * stride,
                b = start + right * stride;
            const dest = (u ? line * (length + 1) : line) + i * stride;
            const wa = mesh.weights?.[a] ?? 1,
                wb = mesh.weights?.[b] ?? 1;
            const x = (1 - alpha) * wa,
                y = alpha * wb;
            // Interpolate from the nearer endpoint. Summing x + y can round
            // below the minimum permitted weight for nearly equal inputs.
            const w = alpha <= 0.5 ? wa + (wb - wa) * alpha : wb + (wa - wb) * (1 - alpha);
            if (weights) weights[dest] = w;
            // Blend homogeneous coordinates, then divide by w. Start at the
            // more influential pole to retain detail at extreme weight ratios.
            for (let k = 0; k < 3; k++) {
                const p = mesh.positions[3 * a + k],
                    q = mesh.positions[3 * b + k];
                positions[3 * dest + k] = x >= y ? p + ((q - p) * y) / w : q + ((p - q) * x) / w;
            }
        }
    }
    mesh.positions = positions;
    if (weights) mesh.weights = weights;
    if (u) mesh.columns++;
    else mesh.rows++;
    knots.splice(span + 1, 0, t);
}

function refine(
    mesh: Nurbs,
    edit: Extract<NurbsEdit, { op: 'insertKnot' }>,
    layout: ReturnType<typeof nurbsLayout>
) {
    const { axis, parameter: t, count: times = 1 } = edit;
    requireValue(axis === 'u' || axis === 'v', 'Expected NURBS axis u or v');
    const u = axis === 'u',
        degree = layout.degree[u ? 0 : 1];
    const knots = u ? layout.knotsU : layout.knotsV;
    count(times, 1, Math.max(1, degree - 1));
    requireValue(
        (u ? mesh.columns : mesh.rows) + times <= 32,
        'NURBS control count after insertion'
    );
    requireValue(Number.isFinite(t) && t > 0 && t < 1, 'Expected an interior NURBS knot');
    const span = knots.findIndex((value) => value > t) - 1;
    const repeat = knots.filter((value) => value === t).length;
    requireValue(repeat + times <= Math.max(1, degree - 1), 'NURBS knot multiplicity');
    requireValue(
        repeat || Math.min(t - knots[span], knots[span + 1] - t) >= 1e-6 - Number.EPSILON,
        'NURBS knot spacing'
    );

    // Keep both resolved degrees and knot vectors. Recomputing defaults from
    // the larger net could change the polynomial order and the other spans.
    const result = structuredClone(mesh);
    result.degree = layout.degree;
    result.knotsU = layout.knotsU;
    result.knotsV = layout.knotsV;
    for (let i = 0; i < times; i++) insert(result, u, knots, degree, t, span + i, repeat + i);
    return result;
}

/** Edit the source lattice while preserving the sampling grid and modifier settings. */
export function applyNurbsEdit(mesh: Nurbs, edit: NurbsEdit): Nurbs {
    requireValue(
        edit && (edit.op === 'nurbs' || edit.op === 'insertKnot'),
        'Expected a NURBS edit'
    );
    fields(edit, edit.op === 'nurbs' ? 'op id points' : 'op id axis parameter count');
    requireValue(
        typeof edit.id === 'string' &&
            /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(edit.id) &&
            !(edit.id in Object.prototype),
        'Expected a NURBS mesh ID'
    );
    const layout = nurbsLayout(mesh);
    const result = edit.op === 'nurbs' ? replace(mesh, edit.points) : refine(mesh, edit, layout);
    nurbsLayout(result);
    return result;
}
