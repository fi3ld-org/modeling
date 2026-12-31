import { cross, dot, offset } from './math.ts';
import { next, type Topology } from './topology.ts';

// Two real unknowns per chart point. Each triangle contributes two
// Cauchy-Riemann equations in its local orthonormal frame. Applying AᵀA
// directly from these rows avoids fill-in and a dense V by V matrix.
function multiply(ids: Uint32Array, rows: Float64Array, x: Float64Array, out: Float64Array) {
    out.fill(0);
    for (let i = 0; i < ids.length; i += 3) {
        const a = ids[i],
            b = ids[i + 1],
            c = ids[i + 2];
        const l = rows[i],
            u = rows[i + 1],
            v = rows[i + 2];
        const dx = x[b] - x[a],
            dy = x[b + 1] - x[a + 1];
        const p = u * dx - v * dy - l * (x[c] - x[a]);
        const q = v * dx + u * dy - l * (x[c + 1] - x[a + 1]);
        const bx = u * p + v * q,
            by = u * q - v * p;
        out[b] += bx;
        out[b + 1] += by;
        out[c] -= l * p;
        out[c + 1] -= l * q;
        out[a] += l * p - bx;
        out[a + 1] += l * q - by;
    }
}

/** Two distinct boundary pins remove translation, rotation and uniform
 * scaling. Use a diameter estimate in the initial embedding so the pins
 * do not collapse to neighboring seam copies. */
function pin(uv: Float64Array, border: Uint8Array, inverse: Float64Array) {
    function farthest(a: number) {
        let max = 0,
            which = -1;
        for (let i = 0; i < uv.length; i += 2) {
            if (!border[i / 2]) continue;
            const x = uv[i] - uv[a],
                y = uv[i + 1] - uv[a + 1];
            const d = x * x + y * y;
            if (d > max) {
                max = d;
                which = i;
            }
        }
        return which;
    }
    const a = farthest(0),
        b = a < 0 ? -1 : farthest(a);
    if (b < 0) return false;
    inverse[a / 2] = inverse[b / 2] = 0;
    return true;
}

/** Jacobi-preconditioned conjugate gradients in the free subspace.
 * A chart need not reach machine precision to improve the parameterization.
 * Its actual angular and area distortion are checked separately below. */
function relax(
    ids: Uint32Array,
    rows: Float64Array,
    x: Float64Array,
    inverse: Float64Array,
    area: number
) {
    const r = new Float64Array(x.length),
        p = new Float64Array(x.length),
        ap = new Float64Array(x.length);
    multiply(ids, rows, x, ap);
    let energy = 0;
    for (let i = 0; i < x.length; i++) {
        r[i] = -ap[i];
        p[i] = r[i] * inverse[i >> 1];
        energy += p[i] * r[i];
    }
    // A developed strip with zero intrinsic curvature starts solved.
    const stop = Math.max(area * 1e-22, energy * 1e-20);
    const limit = Math.min(192, x.length - 4);
    for (let step = 0; step < limit && energy > stop; step++) {
        multiply(ids, rows, p, ap);
        let denominator = 0;
        for (let i = 0; i < x.length; i++) denominator += p[i] * ap[i];
        if (!(denominator > 0)) break;
        const alpha = energy / denominator;
        let nextEnergy = 0;
        for (let i = 0; i < x.length; i++) {
            x[i] += alpha * p[i];
            r[i] -= alpha * ap[i];
            nextEnergy += r[i] * r[i] * inverse[i >> 1];
        }
        if (!(nextEnergy > stop)) break;
        const beta = nextEnergy / energy;
        for (let i = 0; i < x.length; i++) p[i] = r[i] * inverse[i >> 1] + beta * p[i];
        energy = nextEnergy;
    }
}

/** Develop the new corner from a known edge in breadth-first order.
 * This is exact for an unfolded cylinder, cone or curved sheet with
 * zero angle defect, even when the source has no useful texture map. */
function unfold(
    t: Topology,
    face: number,
    ids: Uint32Array,
    i: number,
    uv: Float64Array,
    corner: number
) {
    const a = ids[i + ((corner + 1) % 3)],
        b = ids[i + ((corner + 2) % 3)],
        c = ids[i + corner];
    const k = 3 * face + corner;
    const origin = t.points[t.corners[next(k)]];
    const edge = offset(t.points[t.corners[next(next(k))]], origin, -1);
    const arm = offset(t.points[t.corners[k]], origin, -1);
    const length = Math.hypot(...edge);
    if (i === 0) uv[b] = length;
    const dx = uv[b] - uv[a],
        dy = uv[b + 1] - uv[a + 1];
    const denom = length * Math.hypot(dx, dy);
    if (!(denom > 0)) return false;
    const x = dot(edge, arm) / denom,
        y = Math.hypot(...cross(edge, arm)) / denom;
    uv[c] = uv[a] + x * dx - y * dy;
    uv[c + 1] = uv[a + 1] + x * dy + y * dx;
    return true;
}

/** Reject flipped or singular faces. The squared conformal residual
 * divided by UV area is k + 1/k - 2 for the local singular-value ratio k.
 * Compare its area-weighted integral with signed dominant-axis projection.
 * A nearly conformal chart can still shrink one end to a point, so bound
 * local texel density as well and match the chart's total surface area. */
function normalizeChart(
    ids: Uint32Array,
    rows: Float64Array,
    uv: Float64Array,
    area: number,
    reference: number
) {
    let mapped = 0,
        loss = 0,
        min = Infinity,
        max = 0;
    for (let i = 0; i < ids.length; i += 3) {
        const a = ids[i],
            b = ids[i + 1],
            c = ids[i + 2];
        const l = rows[i],
            u = rows[i + 1],
            v = rows[i + 2];
        const dx = uv[b] - uv[a],
            dy = uv[b + 1] - uv[a + 1];
        const ex = uv[c] - uv[a],
            ey = uv[c + 1] - uv[a + 1];
        const det = dx * ey - dy * ex;
        if (!(det > 0)) return false;
        const p = u * dx - v * dy - l * ex,
            q = v * dx + u * dy - l * ey;
        const stretch = (p * p + q * q) / det;
        if (!(stretch <= 0.33)) return false;
        const original = rows[ids.length + i / 3];
        loss += original * stretch;
        mapped += det;
        min = Math.min(min, det / original);
        max = Math.max(max, det / original);
    }
    const density = area / mapped;
    if (!(loss <= reference + area * 1e-9 && min * density >= 0.3 && max * density <= 3))
        return false;
    const scale = Math.sqrt(density);
    for (let i = 0; i < uv.length; i++) uv[i] *= scale;
    return true;
}

/** Faces in a newly opened patch come in flood order. A planar chart
 * instead starts with its injective, signed box projection. Local slots
 * may represent separate sectors of one welded point at a cut. */
export function solveChart(
    t: Topology,
    faces: number[],
    slots: Uint32Array,
    boundary: Uint8Array,
    projected?: number[]
) {
    const ids = new Uint32Array(3 * faces.length);
    const rows = new Float64Array(4 * faces.length);
    const local = new Map<number, number>();
    const border = new Uint8Array(ids.length);
    const diagonal = new Float64Array(ids.length);
    const draft = new Float64Array(2 * ids.length);
    let area = 0,
        reference = 0;
    for (let f = 0; f < faces.length; f++) {
        const i = f * 3,
            start = faces[f] * 3;
        let fresh = -1;
        for (let j = 0; j < 3; j++) {
            const key = slots[start + j];
            let slot = local.get(key);
            if (slot === undefined) {
                slot = local.size;
                local.set(key, slot);
                fresh = j;
                if (projected) {
                    draft[2 * slot] = projected[2 * (start + j)];
                    draft[2 * slot + 1] = projected[2 * (start + j) + 1];
                }
            }
            if (boundary[start + j]) border[slot] = 1;
            ids[i + j] = 2 * slot;
        }
        const origin = t.points[t.corners[start]];
        const ab = offset(t.points[t.corners[start + 1]], origin, -1);
        const ac = offset(t.points[t.corners[start + 2]], origin, -1);
        const normal = cross(ab, ac);
        const size = Math.hypot(...normal);
        if (size < 1e-9 * Math.max(dot(ab, ab), dot(ac, ac))) return;
        if (!projected && fresh >= 0 && !unfold(t, faces[f], ids, i, draft, fresh)) return;
        const length = Math.hypot(...ab),
            root = Math.sqrt(size);
        // Multiply by the opposite edge and divide by sqrt(double area)
        // so each equation is weighted by physical area, not face count.
        const l = length / root,
            u = dot(ab, ac) / (length * root),
            v = root / length;
        rows[i] = l;
        rows[i + 1] = u;
        rows[i + 2] = v;
        rows[ids.length + f] = size;
        diagonal[ids[i] / 2] += (l - u) * (l - u) + v * v;
        diagonal[ids[i + 1] / 2] += u * u + v * v;
        diagonal[ids[i + 2] / 2] += l * l;
        const cosine =
            Math.max(Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])) / size;
        reference += (size * (1 - cosine) * (1 - cosine)) / cosine;
        area += size;
    }
    const uv = draft.subarray(0, 2 * local.size);
    for (let i = 0; i < local.size; i++) diagonal[i] = 1 / diagonal[i];
    if (!pin(uv, border, diagonal)) return;
    relax(ids, rows, uv, diagonal, area);
    if (!normalizeChart(ids, rows, uv, area, reference)) return;
    return { uv, ids };
}
