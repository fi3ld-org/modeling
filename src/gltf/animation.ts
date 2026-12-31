import { check } from '../checks.ts';
import type { Channel, Stage } from '../compile.ts';
import type { Vec3 } from '../types.ts';
import type { Binary } from './binary.ts';
import type { ShapeNode } from './shapes.ts';
import type { CameraSamples } from './camera.ts';
import type { ClothWriter } from './cloth.ts';

/** From Godot's YXZ Euler transform to a glTF quaternion in XYZW order. */
export function quaternion([x, y, z]: Vec3) {
    const sx = Math.sin(x / 2),
        sy = Math.sin(y / 2),
        sz = Math.sin(z / 2);
    const cx = Math.cos(x / 2),
        cy = Math.cos(y / 2),
        cz = Math.cos(z / 2);
    return [
        sx * cy * cz + cx * sy * sz,
        cx * sy * cz - sx * cy * sz,
        cx * cy * sz - sx * sy * cz,
        cx * cy * cz + sx * sy * sz,
    ];
}

export function lookAt(position: Vec3, target: Vec3) {
    const [x, y, z] = target.map((n, i) => n - position[i]);
    const pitch = Math.atan2(y, Math.hypot(x, z));
    const yaw = x || z ? Math.atan2(-x, -z) : 0;
    // At a pole the player uses +Z as its camera up vector.
    const roll =
        Math.abs(Math.sin(pitch)) > 0.999
            ? Math.atan2(Math.sin(yaw), Math.cos(yaw) * Math.sin(pitch))
            : 0;
    return quaternion([pitch, yaw, roll]);
}

/** Match motion.gd's interpolation in local key time. */
export function vectorAt(track: Channel, index: number, t: number): Vec3 {
    const out: Vec3 = [0, 0, 0];
    writeCurve(track, index, t, out, 3, 0);
    return out;
}

function writeCurve(
    track: Channel,
    index: number,
    t: number,
    out: number[],
    width: number,
    offset = out.length
) {
    const { keys, interpolation } = track;
    const a = keys[index],
        b = keys[index + 1];
    const p = keys[Math.max(0, index - 1)],
        n = keys[Math.min(keys.length - 1, index + 2)];
    const smooth = interpolation === 'cubic' || interpolation === 'smooth';
    const f = smooth ? t * t * (3 - 2 * t) : t;
    for (let k = 1; k <= width; k++) {
        let value = a[k] + f * (b[k] - a[k]);
        if (interpolation === 'cubic')
            value += 0.5 * t * (1 - t) * ((1 - t) * (b[k] - p[k]) - t * (n[k] - a[k]));
        out[offset++] = value;
    }
}

/** Locate a source key on the float32 clock, including delayed starts and
 * held tails. Round after shifting to this instance of a repeating clip. */
export function valuesAt(track: Channel, time: number, base = 0): number[] {
    const { keys } = track;
    let a = 0,
        b = keys.length - 1;
    while (b - a > 1) {
        const mid = (a + b) >> 1;
        if (Math.fround(base + keys[mid][0]) <= time) a = mid;
        else b = mid;
    }
    const start = Math.fround(base + keys[a][0]),
        end = Math.fround(base + keys[b][0]);
    if (time >= end) return keys[b].slice(1);
    if (time <= start || track.interpolation === 'step') return keys[a].slice(1);
    const out: number[] = [];
    writeCurve(track, a, (time - start) / (end - start), out, keys[a].length - 1);
    return out;
}

// A continuous sampler must hold its approach up to the last float32 before
// a jump. Importers such as Blender 5.3 merge keys within 0.01 frames. If
// they keep the value after a reset, the entire preceding journey can vanish.
// Evaluate the actual curve a millisecond earlier too (separate at 12+ fps).
export function sampleBeforeCut(time: number, mark: (time: number) => void) {
    if (time > Math.fround(0.001)) mark(Math.fround(time - 0.001));
    const f = Float32Array.of(time);
    new Uint32Array(f.buffer)[0]--;
    mark(f[0]);
}

/** glTF interpolates rotations on the shortest arc. Sample within a span so full turns survive. */
function rotationSamples(track: Channel) {
    const times: number[] = [],
        values: number[] = [];
    const { keys, interpolation } = track;
    function write(time: number, euler: Vec3) {
        const q = quaternion(euler);
        if (
            values.length &&
            q.reduce((dot, v, i) => dot + v * values[values.length - 4 + i], 0) < 0
        ) {
            for (let i = 0; i < 4; i++) q[i] *= -1;
        }
        times.push(time);
        values.push(...q);
    }
    write(Math.fround(keys[0][0]), [keys[0][1], keys[0][2], keys[0][3]]);
    for (let i = 1; i < keys.length; i++) {
        const a = keys[i - 1],
            b = keys[i];
        const delta = Math.abs(b[1] - a[1]) + Math.abs(b[2] - a[2]) + Math.abs(b[3] - a[3]);
        const smooth = interpolation === 'cubic' || interpolation === 'smooth';
        const steps =
            interpolation === 'step'
                ? 1
                : Math.min(16, Math.max(smooth ? 8 : 1, Math.ceil(delta / (Math.PI / 4))));
        for (let j = 1; j <= steps; j++) {
            const t = j / steps;
            const time = Math.fround(a[0] + t * (b[0] - a[0]));
            if (j < steps && (time <= times[times.length - 1] || time >= Math.fround(b[0])))
                continue;
            write(time, vectorAt(track, i - 1, t));
        }
    }
    return { times, values, cubic: false };
}

function curved(track: Channel) {
    return (
        track.keys.length > 1 &&
        (track.interpolation === 'smooth' || track.interpolation === 'cubic')
    );
}

// Bound the entire added grid before allocating sample buffers. Count each
// candidate even when its float32 time will coincide with an authored key.
function gridCost(track: Channel, width: number, rate: number) {
    let end = -1;
    for (const key of track.keys) {
        const time = Math.fround(key[0]);
        check(time >= 0 && time <= 86400 && time > end, 'glTF key times');
        end = time;
    }
    const start = Math.fround(track.keys[0][0]);
    return (Math.ceil(end * rate) - Math.floor(start * rate) - 1) * (width + 1);
}

function vectorSamples(track: Channel, width: number, rate?: number) {
    const { keys, interpolation } = track;
    const cubic = !rate && curved(track);
    const times: number[] = [],
        values: number[] = [];
    for (let i = 0; i < keys.length; i++) {
        const prev = keys[Math.max(0, i - 1)],
            cur = keys[i],
            next = keys[Math.min(keys.length - 1, i + 1)];
        check(cur.length === width + 1, 'glTF key width');
        const start = Math.fround(cur[0]);
        times.push(start);
        const tangent = (dt: number) => {
            for (let k = 1; k <= width; k++) {
                const value = dt && interpolation === 'cubic' ? (next[k] - prev[k]) / (2 * dt) : 0;
                check(Number.isFinite(Math.fround(value)), 'glTF tangent');
                values.push(value);
            }
        };
        // glTF Hermite tangents are derivatives per second, including on nonuniform keys.
        if (cubic) tangent(Math.fround(cur[0]) - Math.fround(prev[0]));
        for (let k = 1; k <= width; k++) values.push(cur[k]);
        if (cubic) tangent(Math.fround(next[0]) - Math.fround(cur[0]));
        if (rate) {
            const end = Math.fround(next[0]);
            // Sample on the common clip clock, preserving off-grid source keys.
            // At late times more than one tick can round to the same instant.
            for (let tick = Math.floor(start * rate) + 1; tick < end * rate; tick++) {
                const time = Math.fround(tick / rate);
                if (time <= times[times.length - 1] || time >= end) continue;
                times.push(time);
                writeCurve(track, i, (time - start) / (end - start), values, width);
            }
        }
    }
    return { times, values, cubic };
}

export function animation(
    stage: Stage,
    ids: Map<string, number>,
    shapeNodes: Map<string, ShapeNode>,
    bin: Binary,
    camera?: CameraSamples,
    sampleRate?: number,
    cloth?: ClothWriter
) {
    const channels: object[] = [],
        samplers: object[] = [];
    // Instantiated models share their original key arrays. Reuse the binary sampler,
    // keeping only the target channel per instance.
    const cached = new Map<Channel['keys'], Map<string, number>>();
    const plan: { track: Channel; width: number; rate?: number }[] = [];
    let remaining = 1_048_576; // 4 MiB of extra float32 times and values per animation
    function sample(
        times: number[],
        values: number[],
        type: 'SCALAR' | 'VEC3' | 'VEC4',
        interpolation: string
    ) {
        check(times[0] >= 0 && times.every((t, i) => !i || t > times[i - 1]), 'glTF key times');
        const input = bin.accessor(times, 'SCALAR', undefined, {
            min: [times[0]],
            max: [times[times.length - 1]],
        });
        const output = bin.accessor(values, type);
        return samplers.push({ input, output, interpolation }) - 1;
    }
    for (const track of stage.channels) {
        const pivot = ids.get(track.node);
        if (pivot === undefined || track.property === 'target') continue;
        const path = track.property === 'position' ? 'translation' : track.property;
        // A skinned mesh receives shape weights on its drawing node, and
        // transform keys on its pivot. The morph runs in local space first.
        const shape = path === 'weights' ? shapeNodes.get(track.node) : undefined;
        check(path !== 'weights' || shape, 'glTF shape channel');
        const node = shape?.node ?? pivot;
        const rotation = path === 'rotation';
        const width = shape?.count ?? (rotation ? 4 : 3);
        const key =
            path + '-' + width + '-' + track.duration + '-' + (track.interpolation ?? 'linear');
        const variants = cached.get(track.keys) ?? new Map<string, number>();
        let sampler = variants.get(key);
        if (sampler === undefined) {
            const rate = !rotation && curved(track) ? sampleRate : undefined;
            if (rate) {
                remaining -= gridCost(track, width, rate);
                check(
                    remaining >= 0,
                    'glTF sample budget, lower sampleRate or shorten the animation'
                );
            }
            sampler = plan.push({ track, width, rate }) - 1;
            variants.set(key, sampler);
            cached.set(track.keys, variants);
        }
        channels.push({ sampler, target: { node, path } });
    }
    for (const { track, width, rate } of plan) {
        const rotation = track.property === 'rotation';
        const { times, values, cubic } = rotation
            ? rotationSamples(track)
            : vectorSamples(track, width, rate);
        const duration = Math.fround(track.duration);
        if (duration > times[times.length - 1]) {
            times.push(duration);
            if (cubic) {
                const zeros = Array(width).fill(0);
                values.push(...zeros, ...values.slice(-2 * width, -width), ...zeros);
            } else values.push(...values.slice(-width));
        }
        const interpolation = cubic
            ? 'CUBICSPLINE'
            : track.interpolation === 'step'
              ? 'STEP'
              : 'LINEAR';
        // glTF packs all the weights at a key as consecutive scalars, including
        // each whole tangent vector before/after the values for CUBICSPLINE.
        sample(
            times,
            values,
            track.property === 'weights' ? 'SCALAR' : rotation ? 'VEC4' : 'VEC3',
            interpolation
        );
    }
    if (camera) {
        const sampler = sample(camera.times, camera.values, 'VEC4', camera.interpolation);
        channels.push({ sampler, target: { node: ids.get('camera'), path: 'rotation' } });
    }
    cloth?.animate(samplers, channels);
    return channels.length ? [{ channels, samplers }] : undefined;
}
