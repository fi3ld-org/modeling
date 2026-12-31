import { check } from '../checks.ts';
import type { Channel } from '../compile.ts';
import type { Motion, Vec3 } from '../types.ts';
import { quaternion, sampleBeforeCut, valuesAt } from './animation.ts';

export type Wave = Exclude<Motion, { wave: 'pose' }>;
type Key = [number, ...number[]];
const tau = 2 * Math.PI;
const f32 = Math.fround;

/** Match motion.gd's local clock at the actual times glTF can represent.
 * The first sample of a new loop owns the exact boundary. */
function clipAt(source: Channel, time: number): number[] {
    if (!source.loop) return valuesAt(source, time);
    let cycle = Math.floor(time / source.duration);
    if (f32((cycle + 1) * source.duration) <= time) cycle++;
    return valuesAt(source, time, cycle * source.duration);
}

function weight(m: Wave, time: number, index: number) {
    const x = Math.max(0, time - (m.delay ?? 0)) / m.period;
    const phase = (m.phase ?? 0) * index;
    if (m.wave === 'spin') return x + phase / tau;
    const oscillation = Math.sin(tau * x + phase);
    return m.wave === 'pulse' ? 0.5 * (oscillation + 1) : oscillation;
}

function largeTurn(a: Key, b: Key) {
    return Math.abs(b[1] - a[1]) + Math.abs(b[2] - a[2]) + Math.abs(b[3] - a[3]) > Math.PI / 4;
}

// For short arcs, the normalized sum of both quaternions is the SLERP midpoint.
function turn(a: Key, b: Key, mid: Key) {
    if (largeTurn(a, b)) return true;
    const q = (k: Key) => quaternion([k[1], k[2], k[3]]);
    const start = q(a),
        end = q(b),
        target = q(mid);
    let length = 0,
        dot = 0;
    for (let k = 0; k < 4; k++) {
        const sum = start[k] + end[k];
        length += sum * sum;
        dot += sum * target[k];
    }
    return Math.abs(dot) < Math.cos((0.005 * Math.PI) / 360) * Math.sqrt(length);
}

type Curve = {
    node: string;
    property: Channel['property'];
    source?: Channel;
    rest?: Vec3;
    waves: Wave[];
    phase: number;
};
type Clock = { duration: number; rate: number; reserve: (count: number) => void };

export function motionKeys(curve: Curve, { duration, rate, reserve }: Clock): Channel {
    const { node, property, source, rest, waves, phase } = curve;
    const rotation = property === 'rotation';
    const step = !waves.length && source?.interpolation === 'step';
    const curved = source?.interpolation === 'cubic' || source?.interpolation === 'smooth';
    const cost = rotation ? 5 : source?.property === 'weights' ? source.keys[0].length : 4;
    const times = new Set<number>();
    const cuts = new Set<number>();
    const end = f32(duration);
    function mark(t: number, cut = false) {
        const time = f32(t);
        check(Number.isFinite(time) && time >= 0, 'glTF motion time');
        if (time > end) return;
        if (cut && time > 0 && !step) {
            cuts.add(time);
            sampleBeforeCut(time, mark);
        }
        if (!times.has(time)) {
            reserve(cost);
            times.add(time);
        }
    }
    function grid(from: number, to: number, hz: number) {
        check(Number.isFinite(from) && from >= 0, 'glTF motion grid start');
        const last = Math.min(end, to) * hz;
        for (let tick = Math.floor(from * hz) + 1; tick < last; tick++) mark(tick / hz);
    }
    mark(0);
    mark(end);
    let start = end;
    for (const m of waves) {
        check(Number.isFinite(m.period) && m.period >= 0.01, 'glTF motion period');
        const delay = m.delay ?? 0;
        start = Math.min(start, delay);
        mark(delay);
        // Include enough samples per oscillation even when the requested rate
        // is exactly in phase with the wave and all ordinary samples coincide.
        if (m.wave !== 'spin' && 16 / m.period > rate) grid(delay, end, 16 / m.period);
    }
    if (start < end) grid(start, end, rate);
    if (source && source.keys.length > 1) {
        const { keys, loop, duration: period } = source;
        check(Number.isFinite(period) && period >= 0.001, 'glTF motion clip duration');
        const repeated = loop ? Math.ceil(end / period) : 0;
        const tail =
            source.interpolation === 'step' && keys.at(-1)![0] === period
                ? keys.at(-2)!
                : keys.at(-1)!;
        const reset = tail.some((v, i) => i > 0 && v !== keys[0][i]);
        for (let i = 0; i <= repeated; i++) {
            const base = i * period;
            if (f32(base) > end) break;
            if (i) mark(base, reset);
            let previous = -1;
            for (const [j, key] of keys.entries()) {
                const t = f32(base + key[0]);
                // A smooth span can coincide with its own chord at the
                // midpoint. Split once before probing shorter intervals.
                if (j && curved) mark((Math.min(t, end) + previous) / 2);
                if (t > end) break;
                check(
                    t > previous && (!loop || key[0] === period || t < f32(base + period)),
                    'glTF motion key time precision, shorten the animation'
                );
                if (!loop || key[0] !== period) mark(t, j > 0 && source.interpolation === 'step');
                previous = t;
            }
            if (!step && (curved || rotation))
                grid(base + keys[0][0], base + keys.at(-1)![0], rate);
        }
    }
    function at(t: number): Key {
        const v = source ? clipAt(source, t) : rest!.slice();
        if (waves.length) {
            const delta = [0, 0, 0];
            for (const m of waves) {
                const value = weight(m, t, phase);
                for (let k = 0; k < 3; k++) delta[k] += m.amount[k] * value;
            }
            for (let k = 0; k < 3; k++) {
                v[k] += delta[k];
                if (property === 'scale') v[k] = Math.max(0.001, v[k]);
            }
        }
        check(
            v.every((x) => Number.isFinite(f32(x))),
            'glTF motion value'
        );
        return [t, ...v];
    }
    const keys: Key[] = [at(0)];
    function span(a: Key, b: Key, depth: number) {
        const time = (a[0] + b[0]) / 2;
        const split = f32(time);
        if (!step && split > a[0] && split < b[0] && (curved || rotation || waves.length)) {
            const mid = at(time);
            const refine = rotation
                ? turn(a, b, mid)
                : mid.some(
                      (v, k) => k && Math.abs(v - (a[k] + b[k]) / 2) > 0.0001 + Math.abs(v) * 1e-6
                  );
            if (refine) {
                check(depth < 32, 'glTF motion precision, simplify the animation');
                reserve(cost);
                const key = at(split);
                span(a, key, depth + 1);
                span(key, b, depth + 1);
                return;
            }
        } else if (rotation && !step && !cuts.has(b[0])) {
            check(!largeTurn(a, b), 'glTF motion rotation loses precision, reduce angular speed');
        }
        keys.push(b);
    }
    const clock = [...times].sort((a, b) => a - b);
    for (let i = 1; i < clock.length; i++) span(keys.at(-1)!, at(clock[i]), 0);
    const common = {
        node,
        duration: end,
        loop: false,
        interpolation: step ? ('step' as const) : ('linear' as const),
    };
    if (property === 'weights') return { ...common, property, keys };
    return { ...common, property, keys: keys as [number, number, number, number][] };
}
