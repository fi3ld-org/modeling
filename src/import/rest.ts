import { check } from '../checks.ts';
import { local, product } from './transforms.ts';
import type { Part, Vec3 } from '../types.ts';
import type { Visit } from './transforms.ts';
import type { Warn } from './types.ts';
import type { Influences } from './skin.ts';

// glTF matrices are column-major, with an affine last row checked by
// the skin reader. Do not recover a pose by inverting a singular frame.
function invert(m: number[]) {
    const [a, b, c, , d, e, f, , g, h, i] = m;
    const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
    const norm = Math.max(...m.slice(0, 11).map(Math.abs));
    check(
        Number.isFinite(det) && det > 1e-8 * norm ** 3,
        'GLB singular, reflected or ill-conditioned inverse bind'
    );
    const k = 1 / det;
    const r = [
        (e * i - f * h) * k,
        (c * h - b * i) * k,
        (b * f - c * e) * k,
        0,
        (f * g - d * i) * k,
        (a * i - c * g) * k,
        (c * d - a * f) * k,
        0,
        (d * h - e * g) * k,
        (b * g - a * h) * k,
        (a * e - b * d) * k,
        0,
        0,
        0,
        0,
        1,
    ];
    for (let j = 0; j < 3; j++) r[j + 12] = -r[j] * m[12] - r[j + 4] * m[13] - r[j + 8] * m[14];
    return r;
}

const tolerance = 0.0001;

// Exported inverse binds accumulate quantization along the joint chain.
// One polar step removes tiny shear symmetrically. Both the individual
// correction and the accumulated error at each joint are checked.
function conformal(matrix: number[], initial: Part) {
    const s = initial.scale ?? [1, 1, 1];
    const mean = (s[0] + s[1] + s[2]) / 3;
    const scale = Math.abs(mean - 1) < tolerance ? 1 : mean;
    check(
        s.every((v) => Math.abs(v - scale) < scale * tolerance),
        'GLB nonuniform scale at posed joint'
    );
    const m = matrix.slice();
    for (let i = 0; i < 12; i++) m[i] /= scale;
    const inv = invert(m);
    for (let row = 0; row < 3; row++)
        for (let col = 0; col < 3; col++) {
            const i = row + 4 * col;
            const r = (m[i] + inv[4 * row + col]) / 2;
            check(
                Math.abs(m[i] - r) < tolerance,
                'GLB posed joint has shear or a different scale from its inverse bind'
            );
            m[i] = scale * r;
        }
    const result = local({ matrix: m }, false);
    check(!result.mirror, 'GLB reflected rest joint');
    return result;
}

type Rest = ReturnType<typeof local>;
export type Defaults = Map<string, Pick<Part, 'position' | 'rotation'>>;

/** Derive rest-local transforms from pairs of inverse binds. The skeleton
 * root remains in its authored frame. Never mutate the source transforms
 * while checking other primitives or skins that reference the same joint. */
export function restPlans(warn: Warn) {
    const plans = new Map<Visit, Rest | undefined>();
    function register(joint: Visit, candidate?: Rest) {
        if (!plans.has(joint)) plans.set(joint, candidate);
        else {
            const previous = plans.get(joint)?.matrix ?? joint.local;
            const current = candidate?.matrix ?? joint.local;
            check(
                previous.every(
                    (x, i) => Math.abs(current[i] - x) <= 1e-7 * Math.max(1, Math.abs(x))
                ),
                'GLB incompatible rest transforms on a shared joint'
            );
        }
    }
    function recover(root: Visit, inverse: Map<Visit, number[]>, frame: number[], unit: number) {
        check(inverse.has(root), 'GLB posed skin requires its root in the joint palette');
        const byJoint = new Map<Visit, Rest>();
        for (const [joint, bind] of inverse) {
            if (joint === root) {
                register(root);
                continue;
            }
            const parent = joint.parent && inverse.get(joint.parent);
            check(parent, 'GLB posed skin requires direct parent joints in the palette');
            // IBM(child) = inverse(local(child)) * IBM(parent).
            const rest = conformal(product(parent, invert(bind)), joint.part);
            register(joint, rest);
            byJoint.set(joint, rest);
        }
        for (const [joint, bind] of inverse) {
            let test = bind;
            for (let at = joint; at !== root; at = at.parent!)
                test = product(byJoint.get(at)!.matrix, test);
            test = product(root.local, test);
            check(
                test.every((x, i) => Math.abs(x - frame[i]) <= unit * tolerance),
                'GLB recovered rest pose exceeds inverse-bind precision'
            );
        }
        warn(
            'Rest transforms were recovered from inverse binds. Joint scale and shear roundoff within 0.0001 was removed.'
        );
    }
    function apply(): Defaults {
        const defaults: Defaults = new Map();
        for (const [{ name, part }, rest] of plans) {
            if (!rest) continue;
            const fallback: Pick<Part, 'position' | 'rotation'> = {};
            for (const key of ['position', 'rotation', 'scale'] as const) {
                const after = rest.part[key];
                if (key !== 'scale') {
                    const before: Vec3 = part[key] ?? [0, 0, 0];
                    if (before.some((v, i) => v !== (after?.[i] ?? 0))) fallback[key] = before;
                }
                if (after) part[key] = after;
                else delete part[key];
            }
            defaults.set(name, fallback);
        }
        return defaults;
    }
    return { register, recover, apply };
}

/** Fit to the authored default pose, including any initial morph weights.
 * The frame of joint j already equals jointWorld * inverseBind relative
 * to the skeleton parent. Apply the paint normalization used by the binder. */
export function posePositions(frames: number[][], source: Influences, slots: number[]) {
    return (p: number[]) => {
        const out = Array<number>(p.length).fill(0);
        const { weights, joints } = source;
        for (let i = 0; i < slots.length; i++) {
            const a = 4 * slots[i],
                j = 3 * i;
            let sum = 0;
            for (let k = a; k < a + 4; k++) {
                const w = weights[k];
                if (!w) continue;
                const m = frames[joints[k]];
                sum += w;
                for (let row = 0; row < 3; row++)
                    out[j + row] +=
                        w *
                        (m[row] * p[j] +
                            m[row + 4] * p[j + 1] +
                            m[row + 8] * p[j + 2] +
                            m[row + 12]);
            }
            for (let row = 0; row < 3; row++) out[j + row] /= sum;
        }
        return out;
    };
}
