import { cross, dot, normalize } from './math.ts';
import { estimateModifiers } from './modifiers.ts';
import { grid, surface } from './surface.ts';
import type { Surface } from './surface.ts';
import {
    checkPositions,
    count,
    fields,
    finite,
    list,
    measure,
    requireValue,
} from './validation.ts';
import type { Nurbs, Point2, Point3 } from './types.ts';

function knots(input: number[] | undefined, n: number, p: number) {
    const length = n + p + 1;
    if (input === undefined)
        return Array.from({ length }, (_, i) => Math.min(1, Math.max(0, (i - p) / (n - p))));
    list(input, length, length);
    let repeat = 0;
    for (let i = 0; i < length; i++) {
        const t = finite(input[i], 0, 1);
        if (i <= p || i >= n) requireValue(t === (i <= p ? 0 : 1), 'Expected clamped NURBS knots');
        else requireValue(t > 0 && t < 1, 'Interior NURBS knot must lie inside (0,1)');
        if (i && t !== input[i - 1])
            requireValue(t - input[i - 1] >= 1e-6 - Number.EPSILON, 'NURBS knot order or spacing');
        repeat = i && t === input[i - 1] ? repeat + 1 : 1;
        if (i > p && i < n) requireValue(repeat <= Math.max(1, p - 1), 'NURBS knot multiplicity');
    }
    return input.slice();
}

/** Resolve the finite control lattice and render budget before allocating any grid. */
function layout(mesh: Nurbs) {
    fields(mesh, 'kind columns rows positions weights degree knotsU knotsV segments modifiers');
    requireValue(mesh.kind === 'nurbs', 'Expected a NURBS patch');
    const columns = count(mesh.columns, 2, 32),
        rows = count(mesh.rows, 2, 32);
    const n = columns * rows;
    list(mesh.positions, 3 * n, 3 * n);
    checkPositions(mesh.positions);
    if (mesh.weights !== undefined) {
        list(mesh.weights, n, n);
        for (const value of mesh.weights) finite(value, 1e-4, 1e4);
    }
    const { degree = [Math.min(3, columns - 1), Math.min(3, rows - 1)], segments = [24, 24] } =
        mesh;
    list(degree, 2, 2);
    list(segments, 2, 2);
    const p = count(degree[0], 1, Math.min(5, columns - 1)),
        q = count(degree[1], 1, Math.min(5, rows - 1));
    const u = count(segments[0]),
        v = count(segments[1]);
    return {
        degree: [p, q] as Point2,
        knotsU: knots(mesh.knotsU, columns, p),
        knotsV: knots(mesh.knotsV, rows, q),
        segments: [u, v] as Point2,
    };
}

function budget([u, v]: Point2) {
    const estimate = measure((u + 1) * (v + 1), 2 * u * v);
    return {
        estimate,
        boundary: 2 * (u + v),
        renderEdges: estimate.vertices + estimate.triangles - 1,
    };
}

export function nurbsLayout(mesh: Nurbs) {
    const resolved = layout(mesh);
    const plan = budget(resolved.segments);
    estimateModifiers(
        plan.estimate,
        mesh,
        mesh.modifiers === undefined ? [] : mesh.modifiers,
        plan
    );
    return resolved;
}

/** Active B-spline basis on the right span at an interior knot, or left at the upper end.
 * The final recurrence also gives both terms of the first derivative for each basis. */
function basis(knots: number[], degree: number, t: number) {
    finite(t, 0, 1);
    let span = degree;
    while (span < knots.length - degree - 2 && t >= knots[span + 1]) span++;
    let values = [1];
    const derivatives = new Array<number>(degree + 1).fill(0);
    for (let d = 1; d <= degree; d++) {
        const next = new Array<number>(d + 1).fill(0);
        for (let i = 0; i < d; i++) {
            const start = span - d + 1 + i;
            const a = knots[start],
                b = knots[start + d];
            const f = values[i] / (b - a);
            next[i] += (b - t) * f;
            next[i + 1] += (t - a) * f;
            if (d === degree) {
                derivatives[i] -= degree * f;
                derivatives[i + 1] += degree * f;
            }
        }
        values = next;
    }
    return { first: span - degree, values, derivatives };
}
type Basis = ReturnType<typeof basis>;

function evaluate(mesh: Nurbs, u: Basis, v: Basis, controls?: Point2[]) {
    const position: Point3 = [0, 0, 0],
        tangentU: Point3 = [0, 0, 0],
        tangentV: Point3 = [0, 0, 0];
    const { positions, weights, columns } = mesh;
    let denominator = 0,
        anchor = 0,
        largest = 0;
    for (let j = 0; j < v.values.length; j++)
        for (let i = 0; i < u.values.length; i++) {
            const index = (v.first + j) * columns + u.first + i;
            const c = u.values[i] * v.values[j] * (weights?.[index] ?? 1);
            denominator += c;
            if (c > largest) {
                largest = c;
                anchor = 3 * index;
            }
        }
    requireValue(denominator > 0, 'NURBS weight sum');
    // Work relative to the most influential pole. This avoids subtracting two large
    // translations when differentiating a small feature far from the origin.
    let sumU = 0,
        sumV = 0,
        massU = 0,
        massV = 0;
    const radius: Point3 = [0, 0, 0],
        variationU: Point3 = [0, 0, 0],
        variationV: Point3 = [0, 0, 0];
    for (let j = 0; j < v.values.length; j++)
        for (let i = 0; i < u.values.length; i++) {
            const index = (v.first + j) * columns + u.first + i;
            const w = weights?.[index] ?? 1;
            const c = (u.values[i] * v.values[j] * w) / denominator;
            if (c > 0) controls?.push([index, c]);
            // A pole with zero position influence can still affect an endpoint tangent.
            const du = (u.derivatives[i] * v.values[j] * w) / denominator;
            const dv = (u.values[i] * v.derivatives[j] * w) / denominator;
            sumU += du;
            sumV += dv;
            massU += Math.abs(du);
            massV += Math.abs(dv);
            for (let k = 0; k < 3; k++) {
                const delta = positions[3 * index + k] - positions[anchor + k];
                position[k] += c * delta;
                tangentU[k] += du * delta;
                tangentV[k] += dv * delta;
                radius[k] += c * Math.abs(delta);
                variationU[k] += Math.abs(du * delta);
                variationV[k] += Math.abs(dv * delta);
            }
        }
    // At a cusp, roundoff from cancelling derivative terms can mimic a tiny tangent
    // with an arbitrary direction. Compare each component with the magnitude of the
    // terms that produced it, keeping a very small but well-resolved axis valid.
    const tolerance = 64 * Number.EPSILON;
    let resolvedU = false,
        resolvedV = false;
    for (let k = 0; k < 3; k++) {
        tangentU[k] -= position[k] * sumU;
        tangentV[k] -= position[k] * sumV;
        resolvedU ||= Math.abs(tangentU[k]) > tolerance * (variationU[k] + massU * radius[k]);
        resolvedV ||= Math.abs(tangentV[k]) > tolerance * (variationV[k] + massV * radius[k]);
        position[k] += positions[anchor + k];
    }
    const area = cross(tangentU, tangentV);
    requireValue(
        resolvedU &&
            resolvedV &&
            Math.hypot(...area) > 1e-12 * Math.hypot(...tangentU) * Math.hypot(...tangentV),
        'Singular NURBS tangents'
    );
    const normal = normalize(area);
    controls?.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    return { position, normal, tangentU, tangentV };
}

/** Evaluate the source patch before tessellation and downstream modifiers. Tangents are
 * the derivatives with respect to normalized u and v. Only the normal is normalized. */
export function sampleNurbs(mesh: Nurbs, u: number, v: number) {
    const { degree, knotsU, knotsV } = nurbsLayout(mesh);
    const controls: Point2[] = [];
    const result = evaluate(
        mesh,
        basis(knotsU, degree[0], u),
        basis(knotsV, degree[1], v),
        controls
    );
    return { ...result, controls };
}

function face(p: number[], a: number, b: number, c: number): Point3 {
    const i = 3 * a,
        j = 3 * b,
        k = 3 * c;
    return cross(
        [p[j] - p[i], p[j + 1] - p[i + 1], p[j + 2] - p[i + 2]],
        [p[k] - p[i], p[k + 1] - p[i + 1], p[k + 2] - p[i + 2]]
    );
}

function checkGrid(out: Surface, normals: Point3[]) {
    const { indices, positions } = out;
    const rendered = positions.map(Math.fround);
    for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i],
            b = indices[i + 1],
            c = indices[i + 2];
        const n = face(rendered, a, b, c);
        requireValue(
            dot(n, face(positions, a, b, c)) > 0,
            'Collapsed or inverted NURBS face ' + i / 3 + ' at render precision'
        );
        requireValue(
            dot(n, normals[a]) > 0 || dot(n, normals[b]) > 0 || dot(n, normals[c]) > 0,
            'NURBS face ' + i / 3 + ' opposes the surface. Increase segments or check the poles.'
        );
    }
}

export function planNurbs(mesh: Nurbs) {
    const { degree, segments, knotsU, knotsV } = layout(mesh);
    const [u, v] = segments;
    return {
        ...budget(segments),
        create() {
            const out = surface();
            const bu = Array.from({ length: u + 1 }, (_, i) => basis(knotsU, degree[0], i / u));
            const bv = Array.from({ length: v + 1 }, (_, j) => basis(knotsV, degree[1], j / v));
            const normals: Point3[] = [];
            grid(out, u, v, (i, j) => {
                const sample = evaluate(mesh, bu[i], bv[j]);
                normals.push(sample.normal);
                return sample.position;
            });
            checkGrid(out, normals);
            out.analytic = (_, index) => normals[index];
            return out;
        },
    };
}
