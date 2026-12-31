import { check } from '../checks.ts';
import type { Channel, Stage } from '../compile.ts';
import { dot, offset } from '../geometry/math.ts';
import type { Vec3 } from '../types.ts';
import { lookAt, vectorAt } from './animation.ts';

export type CameraSamples = { times: number[]; values: number[]; interpolation: 'STEP' | 'LINEAR' };
type View = { time: number; direction: Vec3; rotation: number[] };
const MAX_SAMPLES = 32768;
const MIN_DISTANCE_SQUARED = 0.00001;
// Probe the shortest-arc glTF interpolation to 0.003 degrees. Quaternion
// distance is half the angular change of the camera basis.
const CLOSE = Math.cos((0.003 * Math.PI) / 360);

function value(track: Channel | undefined, fallback: Vec3, time: number): Vec3 {
    if (!track) return fallback;
    const keys = track.keys;
    let a = 0,
        b = keys.length - 1;
    while (b - a > 1) {
        const mid = (a + b) >> 1;
        if (Math.fround(keys[mid][0]) <= time) a = mid;
        else b = mid;
    }
    const start = Math.fround(keys[a][0]),
        end = Math.fround(keys[b][0]);
    if (time >= end || time <= start || track.interpolation === 'step') {
        const key = keys[time >= end ? b : a];
        return [key[1], key[2], key[3]];
    }
    return vectorAt(track, a, (time - start) / (end - start));
}

function product(a: number[], b: number[]) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

function close(a: View, b: View, p: View) {
    const c = product(a.rotation, b.rotation);
    const angle = Math.acos(Math.min(1, Math.abs(c)));
    const start = product(a.rotation, p.rotation);
    if (angle < 1e-8) return Math.abs(start) >= CLOSE;
    const t = (p.time - a.time) / (b.time - a.time);
    const end = product(b.rotation, p.rotation) * (c < 0 ? -1 : 1);
    return (
        Math.abs(start * Math.sin((1 - t) * angle) + end * Math.sin(t * angle)) >=
        CLOSE * Math.sin(angle)
    );
}

// Each span has one cubic (or lower degree) eye-to-target vector. A very
// short excursion across the pole threshold or through the eye can fit
// between all probes. Bound both tests over the entire span using the
// Bernstein coefficients of the squared vector and its vertical component.
function needsSplit(a: Vec3, left: Vec3, right: Vec3, b: Vec3) {
    const c: Vec3 = [0, 0, 0],
        d: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        // Recover the interior control points from samples at 1/4 and 3/4.
        const l = 64 * left[i] - 27 * a[i] - b[i],
            r = 64 * right[i] - a[i] - 27 * b[i];
        c[i] = (3 * l - r) / 72;
        d[i] = (3 * r - l) / 72;
    }
    const points = [a, c, d, b],
        choose = [1, 3, 3, 1];
    let inside = false,
        outside = false;
    for (let k = 0; k <= 6; k++) {
        let weight = 0,
            length = 0,
            vertical = 0;
        for (let i = Math.max(0, k - 3); i <= Math.min(k, 3); i++) {
            const j = k - i,
                w = choose[i] * choose[j];
            weight += w;
            length += w * dot(points[i], points[j]);
            vertical += w * points[i][1] * points[j][1];
        }
        if (length < weight * MIN_DISTANCE_SQUARED * (1 - 1e-12)) return true;
        const cone = vertical - 0.999 ** 2 * length;
        if (cone > 1e-12 * length) inside = true;
        if (cone < -1e-12 * length) outside = true;
    }
    return inside && outside;
}

// A mixed stepped/continuous sampler can only have one glTF interpolation
// mode. Keep the left pose right up to the last float32 before a cut.
function before(time: number) {
    const f = Float32Array.of(time);
    new Uint32Array(f.buffer)[0]--;
    return f[0];
}

export function cameraMotion(stage: Stage) {
    const { camera } = stage;
    const tracks = stage.channels.filter((t) => t.node === 'camera');
    const move = tracks.find((t) => t.property === 'position'),
        aim = tracks.find((t) => t.property === 'target');
    const position = value(move, camera.position, 0);
    const rotation = lookAt(position, value(aim, camera.target, 0));
    if (!tracks.length) return { position, rotation };

    const discrete = tracks.every((t) => t.keys.length === 1 || t.interpolation === 'step');
    const knots = new Set([0]);
    for (const track of tracks) {
        knots.add(Math.fround(track.duration));
        for (const [i, key] of track.keys.entries()) {
            const time = Math.fround(key[0]);
            knots.add(time);
            if (!discrete && i && track.interpolation === 'step') knots.add(before(time));
        }
    }
    function at(time: number): View {
        const eye = value(move, camera.position, time),
            target = value(aim, camera.target, time);
        const direction = offset(target, eye, -1);
        check(
            dot(direction, direction) >= MIN_DISTANCE_SQUARED,
            'glTF animated camera needs a distinct target throughout the shot'
        );
        return { time, direction, rotation: lookAt(eye, target) };
    }
    const samples: CameraSamples = {
        times: [],
        values: [],
        interpolation: discrete ? 'STEP' : 'LINEAR',
    };
    let prior: number[] | undefined;
    function write(p: View) {
        check(samples.times.length < MAX_SAMPLES, 'glTF camera sample budget, simplify the shot');
        const q = p.rotation;
        prior = prior && product(prior, q) < 0 ? q.map((v) => -v) : q;
        samples.times.push(p.time);
        samples.values.push(...prior);
    }
    function span(a: View, b: View, depth: number) {
        const middle = Math.fround((a.time + b.time) / 2);
        if (!discrete && middle > a.time && middle < b.time) {
            const mid = at(middle),
                width = b.time - a.time;
            const l = at(a.time + 0.25 * width),
                r = at(a.time + 0.75 * width);
            if (
                !close(a, b, mid) ||
                !close(a, b, l) ||
                !close(a, b, r) ||
                needsSplit(a.direction, l.direction, r.direction, b.direction)
            ) {
                check(depth < 64, 'glTF camera time precision, simplify the shot');
                span(a, mid, depth + 1);
                span(mid, b, depth + 1);
                return;
            }
        }
        write(b);
    }
    let previous = at(0);
    write(previous);
    for (const time of [...knots].sort((a, b) => a - b).slice(1)) {
        const next = at(time);
        span(previous, next, 0);
        previous = next;
    }
    return { position, rotation, samples };
}
