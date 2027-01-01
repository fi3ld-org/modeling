import { check } from '../checks.ts';
import { quaternion as fromEuler } from '../gltf/animation.ts';
import { euler, quaternion, rotation } from './transforms.ts';
import { optional, vector } from './reader.ts';
import type { Visit } from './transforms.ts';
import type { Vec3 } from '../types.ts';

const tau = 2 * Math.PI;
const angularLimit = Math.cos((0.025 * Math.PI) / 360);
function dot(a: number[], b: number[]) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}
function slerp(a: number[], b: number[], t: number) {
    const product = dot(a, b);
    const angle = Math.acos(Math.min(1, Math.abs(product)));
    const weight = (s: number) => (angle < 1e-6 ? s : Math.sin(angle * s) / Math.sin(angle));
    const x = weight(1 - t),
        y = weight(t) * (product < 0 ? -1 : 1);
    return a.map((v, j) => v * x + b[j] * y);
}
function near(x: number, to: number) {
    return x + tau * Math.round((to - x) / tau);
}

/** Follow the nearer equivalent YXZ branch across ±π and through the
 * pitch poles. At a pole yaw and roll are determined only in combination. */
function continuous(r: Vec3, prior?: number[]): Vec3 {
    if (!prior) return r;
    const [x, y, z] = r;
    if (Math.abs(Math.cos(x)) < 1e-8) {
        const sign = Math.sign(x);
        const base = prior[1] - sign * prior[2];
        const d = (near(y, base) - base) / 2;
        return [near(x, prior[0]), prior[1] + d, prior[2] - sign * d];
    }
    const a = near(x, prior[0]),
        b = near(y, prior[1]),
        c = near(z, prior[2]);
    const d = near(Math.PI - x, prior[0]),
        e = near(y + Math.PI, prior[1]),
        f = near(z + Math.PI, prior[2]);
    return Math.hypot(a - prior[0], b - prior[1], c - prior[2]) <=
        Math.hypot(d - prior[0], e - prior[1], f - prior[2])
        ? [a, b, c]
        : [d, e, f];
}

type Curve = {
    visit: Visit;
    property: 'rotation' | 'scale' | 'position' | 'weights';
    times: Float32Array;
    values: Float32Array;
    width: number;
    method: 'LINEAR' | 'STEP' | 'CUBICSPLINE';
};
/** Convert glTF spherical and cubic tracks to editable piecewise-linear
 * keys. Test three interior samples so S-curves cannot pass on midpoint
 * agreement alone. Time subdivision uses the destination float32 clock. */
export function keys(curve: Curve, reserve: (n: number) => void) {
    const { visit, property, times, values, width, method } = curve;
    const rotate = property === 'rotation',
        cubic = method === 'CUBICSPLINE',
        step = method === 'STEP';
    const signs = vector(optional(visit.source.scale, [1, 1, 1]), 3, 'scale').map(Math.sign);
    const parent = visit.parent?.mirror;
    const frames: number[][] = [];
    function append(t: number, value: number[]) {
        check(frames.length < 2048, 'GLB animation exceeds 2048 keys. Bake shorter clips');
        reserve(value.length + 2);
        frames.push([t, ...value]);
        return value;
    }
    function raw(index: number, offset = 0) {
        const first = (cubic ? 3 * index + 1 + offset : index) * width;
        return Array.from(values.subarray(first, first + width));
    }
    function endpoint(i: number) {
        return rotate ? quaternion(raw(i)) : raw(i);
    }
    function convert(v: number[], prior?: number[]) {
        if (rotate) {
            const l = Math.hypot(...v);
            check(l > 1e-7, 'GLB undefined interpolated rotation');
            const m = rotation(v.map((x) => x / l));
            for (let i = 0; i < 3; i++) {
                for (let j = 0; j < 3; j++)
                    m[4 * i + j] *=
                        signs[i] *
                        (visit.mirror && i === 0 ? -1 : 1) *
                        (parent && j === 0 ? -1 : 1);
            }
            return continuous(euler(m), prior);
        }
        if (property === 'position') return parent ? [-v[0], v[1], v[2]] : v;
        if (property === 'scale')
            return v.map((x, j) => {
                const s = x * signs[j];
                check(
                    s >= 0.0001 - 1e-11 && s <= 1000,
                    'GLB animated scale crosses zero or exceeds scale range'
                );
                return Math.max(0.0001, s);
            });
        check(
            v.every((x) => x >= 0 && x <= 1),
            'GLB morph weights must be in [0,1]'
        );
        const sum = v.reduce((x, y) => x + y, 0);
        check(sum <= 1 + 5e-7, 'GLB additive morph weights cannot exceed one');
        return sum > 1 ? v.map((x) => x / sum) : v;
    }
    let a = endpoint(0);
    let first = convert(a);
    if (rotate && times.length > 1 && Math.abs(Math.cos(first[0])) < 1e-8)
        first = convert(a, convert(slerp(a, endpoint(1), 0.0001)));
    let last = append(times[0], first);
    for (let i = 1; i < times.length; i++) {
        const b = endpoint(i),
            start = times[i - 1],
            end = times[i],
            duration = end - start;
        const out = cubic ? raw(i - 1, 1) : [],
            incoming = cubic ? raw(i, -1) : [];
        function evaluate(time: number, hint: number[]) {
            const t = (time - start) / duration;
            if (!cubic) return convert(slerp(a, b, t), hint);
            const s = t * t * (3 - 2 * t);
            return convert(
                a.map(
                    (x, k) =>
                        x +
                        (b[k] - x) * s +
                        t * (1 - t) * duration * ((1 - t) * out[k] - t * incoming[k])
                ),
                hint
            );
        }
        function fits(t0: number, p: number[], t1: number, q: number[]) {
            for (const r of [0.25, 0.5, 0.75]) {
                const linear = p.map((v, k) => v + (q[k] - v) * r);
                const ref = evaluate(t0 + (t1 - t0) * r, linear);
                if (rotate) {
                    if (
                        Math.abs(dot(fromEuler(linear as Vec3), fromEuler(ref as Vec3))) <
                        angularLimit
                    )
                        return false;
                } else if (
                    linear.some(
                        (v, k) => Math.abs(v - ref[k]) > 0.0001 + 0.00001 * Math.abs(ref[k])
                    )
                )
                    return false;
            }
            return true;
        }
        function segment(t0: number, p: number[], t1: number, depth: number): number[] {
            const q = t1 === end ? convert(b, p) : evaluate(t1, p);
            if (fits(t0, p, t1, q)) return append(t1, q);
            const mid = Math.fround((t0 + t1) / 2);
            check(
                depth < 14 && mid > t0 && mid < t1,
                'GLB animation loses precision near a singularity. Bake the affected channel'
            );
            const r = segment(t0, p, mid, depth + 1);
            return segment(mid, r, t1, depth + 1);
        }
        last =
            step || (!rotate && !cubic)
                ? append(end, convert(b, last))
                : segment(start, last, end, 0);
        a = b;
    }
    return frames;
}
