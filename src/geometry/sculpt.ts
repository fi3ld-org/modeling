import { dot, normalize, offset } from './math.ts';
import { setPoints, topology, verifyTopology, vertexNormal } from './topology.ts';
import { fields, finite, list, positive, requireValue, tuple } from './validation.ts';
import type { Brush, MeshEstimate, Point3 } from './types.ts';
import type { Surface } from './surface.ts';
import type { Topology } from './topology.ts';

export const MAX_BRUSH_WORK = 8_388_608;

/** Inflate can inspect every incident face. Count that separately from testing each center. */
export function brushWork(strokes: Brush[], estimate: MeshEstimate, mirrored: boolean): number {
    list(strokes, 1, 64);
    let work = 0;
    for (const stroke of strokes) {
        const keys = 'mode center radius falloff ';
        requireValue(stroke && typeof stroke === 'object', 'Expected a brush');
        list(stroke.center, 3, 3);
        for (const c of stroke.center) finite(c, -100_000, 100_000);
        positive(stroke.radius);
        const { falloff = 'smooth' } = stroke;
        requireValue(['linear', 'smooth', 'constant'].includes(falloff), 'Brush falloff');
        work += estimate.vertices * (mirrored ? 2 : 1);
        switch (stroke.mode) {
            case 'inflate':
                fields(stroke, keys + 'amount');
                finite(stroke.amount);
                work += 3 * estimate.triangles;
                break;
            case 'drag':
                fields(stroke, keys + 'delta');
                tuple(stroke.delta, 3);
                break;
            case 'smooth':
                fields(stroke, keys + 'strength');
                finite(stroke.strength, 0, 1);
                work += 3 * estimate.triangles;
                break;
            case 'flatten':
                fields(stroke, keys + 'normal strength');
                tuple(stroke.normal, 3);
                normalize(stroke.normal);
                if (stroke.strength !== undefined) finite(stroke.strength, 0, 1);
                break;
            default:
                throw new RangeError('Unknown brush mode');
        }
    }
    return work;
}

function influence(stroke: Brush, v: Point3, center: Point3) {
    const d = Math.hypot(v[0] - center[0], v[1] - center[1], v[2] - center[2]);
    if (d >= stroke.radius) return 0;
    if (stroke.falloff === 'constant') return 1;
    const t = 1 - d / stroke.radius;
    return stroke.falloff === 'linear' ? t : t * t * (3 - 2 * t);
}

function smooth(t: Topology, index: number, strength: number): Point3 {
    // At full strength the two-neighbor mean can collapse a boundary triangle. Retain half
    // of the point's original position on the rim and smooth only along its contour.
    const boundary = t.border[index].length > 0;
    const neighbors = boundary ? t.border[index] : t.adjacent[index];
    const factor = boundary ? strength / 2 : strength;
    const mean: Point3 = [0, 0, 0];
    for (const n of neighbors) {
        const p = t.points[n];
        for (let k = 0; k < 3; k++) mean[k] += p[k];
    }
    for (let k = 0; k < 3; k++)
        mean[k] = (mean[k] / neighbors.length - t.points[index][k]) * factor;
    return mean;
}

function reflect(point: Point3, axis: number): Point3 {
    const p: Point3 = [...point];
    p[axis] *= -1;
    return p;
}

function stamp(t: Topology, brush: Brush, axis: number | undefined) {
    const center = brush.center;
    const other = axis === undefined ? center : reflect(center, axis);
    const normal = brush.mode === 'flatten' ? normalize(brush.normal) : ([0, 0, 0] as Point3);
    const move = (v: Point3): Point3 => {
        if (brush.mode === 'drag') return brush.delta;
        const strength = brush.mode === 'flatten' ? (brush.strength ?? 1) : 0;
        return offset([0, 0, 0], normal, dot(offset(center, v, -1), normal) * strength);
    };
    const next = t.points.slice();
    let touched = false;
    for (let i = 0; i < t.points.length; i++) {
        const p = t.points[i];
        const a = influence(brush, p, center);
        const b = axis === undefined ? 0 : influence(brush, p, other);
        const weight = Math.max(a, b);
        if (!weight) continue;
        touched = true;
        if (brush.mode === 'inflate') {
            next[i] = offset(p, vertexNormal(t, i), weight * brush.amount);
        } else if (brush.mode === 'smooth') {
            next[i] = offset(p, smooth(t, i, brush.strength), weight);
        } else {
            // Blend overlapping mirror stamps in one pass so the symmetry plane stays fixed.
            const delta = move(p);
            if (!b || axis === undefined) next[i] = offset(p, delta, a);
            else {
                const mirrored = reflect(move(reflect(p, axis)), axis);
                const k = weight / (a + b);
                next[i] = offset(offset(p, delta, a * k), mirrored, b * k);
            }
        }
    }
    requireValue(touched, 'Brush missed every vertex. Increase the radius or subdivide first.');
    t.points = next;
}

/** Stamps replace the point array, leaving the input frame available for layer capture. */
export function sculptPoints(t: Topology, strokes: Brush[], axis?: number) {
    const active = { ...t };
    for (const brush of strokes) stamp(active, brush, axis);
    return active.points;
}

export function sculpt(mesh: Surface, strokes: Brush[], axis?: number) {
    const t = topology(mesh);
    t.points = sculptPoints(t, strokes, axis);
    setPoints(mesh, t.ids, t.points);
    verifyTopology(mesh, t.points.length, t.boundary.length);
}
