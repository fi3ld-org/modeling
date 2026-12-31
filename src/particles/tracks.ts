import { compact } from '../surf/surface.ts';
import type { VectorTrack, Vec3 } from '../types.ts';
import type { Drop } from './flight.ts';
import type { Settings } from './recipe.ts';

type Key = VectorTrack['keys'][number];

/** Leave a positive scale for invertible transforms, including instanced models. */
export function sizes(s: Settings, drop: Drop) {
    const keys: Key[] = [];
    function at(age: number, factor: number) {
        const scale = (axis: number) => Math.max(0.0001, drop.size * factor * s.stretch[axis]);
        keys.push([age * drop.life, scale(0), scale(1), scale(2)]);
    }
    at(0, 0);
    switch (s.preset) {
        case 'fireflies':
            for (let i = 1; i < 24; i++) {
                const age = i / 24;
                const pulse = 0.5 + 0.5 * Math.sin(drop.phase + age * drop.frequency * 4);
                at(age, Math.min(1, 8 * age, 8 * (1 - age)) * (0.2 + 0.8 * pulse * pulse));
            }
            break;
        case 'pollen':
            at(0.12, 0.75);
            at(0.3, 1);
            at(0.72, 0.94);
            at(0.9, 0.52);
            break;
        case 'rain':
            at(0.04, 1);
            at(0.89, 1);
            break;
        case 'sparks':
            at(0.045, 1);
            at(0.34, 0.8);
            at(0.72, 0.41);
            break;
        case 'spray':
            at(0.06, 0.92);
            at(0.18, 1);
            at(0.58, 0.82);
            at(0.85, 0.56);
            break;
    }
    at(1, 0);
    return keys;
}

function split(keys: Key[], age: number): Vec3 {
    const end = keys.findIndex((k) => k[0] >= age);
    const a = keys[Math.max(0, end - 1)],
        b = keys[end];
    const f = end === 0 ? 0 : (age - a[0]) / (b[0] - a[0]);
    return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
}

/** Split the age curve at the clip boundary. Both ends lie on the same chord,
 * so a marker in mid-flight continues without a jump or a change in direction. */
export function track(
    s: Settings,
    node: string,
    property: 'position' | 'scale',
    keys: Key[],
    age: number
): VectorTrack {
    const duration = s.duration;
    const [life, x, y, z] = keys[keys.length - 1];
    const minimum = property === 'position' && s.floor ? s.floor.height : -Infinity;
    const pack = ([t, x, y, z]: Key): Key => [
        t,
        compact(x),
        Math.max(minimum, compact(y)),
        compact(z),
    ];
    let start = keys[0];
    let end: Key = [duration, x, y, z];
    if (s.loop) {
        // Hold the final pose at minimum scale. Recycle only during the last
        // 1/100000 of a life cycle, while the scale remains at its minimum.
        const reset = duration * (1 - 1e-5);
        if (life < reset) keys.push([reset, x, y, z]);
        keys.push([duration, start[1], start[2], start[3]]);
        const seam = split(keys, age);
        start = [0, ...seam];
        end = [duration, ...seam];
        keys.pop();
        for (const key of keys) key[0] = key[0] < age ? duration - age + key[0] : key[0] - age;
        keys.sort((a, b) => a[0] - b[0]);
    }
    const result = [pack(start)];
    for (const key of keys) {
        const t = Math.round(key[0] * 1e7) / 1e7;
        // A collision or phase split can land within a float32 tick of a key.
        if (
            Math.fround(t) <= Math.fround(result[result.length - 1][0]) ||
            Math.fround(t) >= Math.fround(duration)
        )
            continue;
        key[0] = t;
        result.push(pack(key));
    }
    result.push(pack(end));
    return { node, property, interpolation: 'linear', keys: result };
}
