import { check } from '../checks.ts';
import type { Channel, Stage } from '../compile.ts';
import type { Vec3 } from '../types.ts';
import type { Binary } from './binary.ts';
import type { ShapeNode } from './shapes.ts';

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
            b = keys[i],
            p = keys[Math.max(0, i - 2)],
            n = keys[Math.min(i + 1, keys.length - 1)];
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
            const angles: Vec3 = [0, 0, 0];
            for (let k = 1; k <= 3; k++) {
                const f = smooth ? t * t * (3 - 2 * t) : t;
                angles[k - 1] = a[k] + f * (b[k] - a[k]);
                if (interpolation === 'cubic') {
                    angles[k - 1] +=
                        0.5 * t * (1 - t) * ((1 - t) * (b[k] - p[k]) - t * (n[k] - a[k]));
                }
            }
            write(time, angles);
        }
    }
    return { times, values, cubic: false };
}

function vectorSamples(track: Channel, width: number) {
    const { keys, interpolation } = track;
    const cubic = keys.length > 1 && (interpolation === 'smooth' || interpolation === 'cubic');
    const times: number[] = [],
        values: number[] = [];
    for (let i = 0; i < keys.length; i++) {
        const prev = keys[Math.max(0, i - 1)],
            cur = keys[i],
            next = keys[Math.min(keys.length - 1, i + 1)];
        check(cur.length === width + 1, 'glTF key width');
        times.push(Math.fround(cur[0]));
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
    }
    return { times, values, cubic };
}

export function animation(
    stage: Stage,
    ids: Map<string, number>,
    shapeNodes: Map<string, ShapeNode>,
    bin: Binary
) {
    const channels: object[] = [],
        samplers: object[] = [];
    // Instantiated models share their original key arrays. Reuse the binary sampler,
    // keeping only the target channel per instance.
    const cached = new Map<Channel['keys'], { key: string; sampler: number }>();
    for (const track of stage.channels) {
        const pivot = ids.get(track.node);
        if (pivot === undefined || track.node === 'camera' || track.property === 'target') continue;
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
        const found = cached.get(track.keys);
        if (found?.key === key) {
            channels.push({ sampler: found.sampler, target: { node, path } });
            continue;
        }
        const { times, values, cubic } = rotation
            ? rotationSamples(track)
            : vectorSamples(track, width);
        const duration = Math.fround(track.duration);
        if (duration > times[times.length - 1]) {
            times.push(duration);
            if (cubic) {
                const zeros = Array(width).fill(0);
                values.push(...zeros, ...values.slice(-2 * width, -width), ...zeros);
            } else values.push(...values.slice(-width));
        }
        check(times[0] >= 0 && times.every((t, i) => !i || t > times[i - 1]), 'glTF key times');
        const input = bin.accessor(times, 'SCALAR', undefined, {
            min: [times[0]],
            max: [times[times.length - 1]],
        });
        // glTF packs all the weights at a key as consecutive scalars, including
        // each whole tangent vector before/after the values for CUBICSPLINE.
        const output = bin.accessor(values, shape ? 'SCALAR' : rotation ? 'VEC4' : 'VEC3');
        const interpolation = cubic
            ? 'CUBICSPLINE'
            : track.interpolation === 'step'
              ? 'STEP'
              : 'LINEAR';
        const sampler = samplers.push({ input, output, interpolation }) - 1;
        cached.set(track.keys, { key, sampler });
        channels.push({ sampler, target: { node, path } });
    }
    return channels.length ? [{ channels, samplers }] : undefined;
}
