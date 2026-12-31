import { check } from '../checks.ts';
import { cross, normalize, X, Y } from '../geometry/math.ts';
import type { Vec3, VectorTrack } from '../types.ts';
import type { Settings } from './recipe.ts';

type Key = VectorTrack['keys'][number];

/** Uniform box and uniform solid angle. Consume the same draws for a point source,
 * zero spread and fixed ranges so changing one knob preserves the other attributes. */
export function launch(s: Settings, random: () => number) {
    const position: Vec3 = [0, 0, 0],
        velocity: Vec3 = [0, 0, 0];
    const axis = normalize(s.direction);
    const u = normalize(cross(axis, Math.abs(axis[1]) < 0.9 ? Y : X)),
        v = cross(axis, u);
    const cos = 1 - random() * (1 - Math.cos(s.cone));
    const sin = Math.sqrt(Math.max(0, 1 - cos * cos)),
        angle = 2 * Math.PI * random();
    const x = sin * Math.cos(angle),
        z = sin * Math.sin(angle);
    const between = ([low, high]: [number, number]) => low + random() * (high - low);
    const speed = between(s.speed);
    for (let i = 0; i < 3; i++) {
        position[i] = s.origin[i] + s.extent[i] * (2 * random() - 1);
        velocity[i] = speed * (axis[i] * cos + u[i] * x + v[i] * z);
    }
    if (s.floor) position[1] = Math.max(position[1], s.floor.height);
    // A looping particle needs a tiny, fully faded interval in which to return to its source.
    const life = Math.min(between(s.life), s.loop ? s.duration * (1 - 1e-5) : s.duration);
    return {
        position,
        velocity,
        life,
        size: between(s.size),
        phase: random() * 2 * Math.PI,
        frequency: 2 + random() * 2.5,
    };
}
export type Drop = ReturnType<typeof launch>;

/** Integrate v' = g + drag * (wind - v) for a constant forcing interval.
 * The small-z series avoids subtracting two nearly equal time values. */
function factors(dt: number, drag: number) {
    const z = drag * dt;
    if (z < 1e-4)
        return {
            phi: dt * (1 - z / 2 + (z * z) / 6 - (z * z * z) / 24),
            psi: dt * dt * (0.5 - z / 6 + (z * z) / 24),
        };
    const phi = -Math.expm1(-z) / drag;
    return { phi, psi: (dt - phi) / drag };
}

export function trajectory(s: Settings, drop: Drop) {
    const { floor, drag, flutter } = s;
    const { life, size, phase, frequency } = drop;
    const p: Vec3 = [...drop.position],
        v: Vec3 = [...drop.velocity];
    const a: Vec3 = [0, 0, 0];
    const keys: Key[] = [[0, ...p]];
    let t = 0,
        impacts = 0,
        settled = false;
    const tolerance = Math.min(0.002, Math.max(0.00005, size * 0.05));
    function bounce() {
        if (!floor) return;
        check(++impacts <= 24, 'particle impact budget');
        p[1] = floor.height;
        const keep = 1 - (floor.friction ?? 0.22);
        v[0] *= keep;
        v[2] *= keep;
        v[1] *= -(floor.bounce ?? 0.32);
        // Collapse the vanishing tail of inelastic bounces before subpixel chatter sets in.
        const down = -(s.gravity[1] + drag * s.wind[1]);
        if (v[1] < 0.01 || v[1] * v[1] < 0.0001 * down) {
            v[1] = 0;
            settled = true;
        }
    }
    if (floor && p[1] === floor.height && v[1] < 0) bounce();
    while (t < life) {
        check(keys.length <= 122, 'particle trajectory budget');
        const remaining = life - t;
        for (let i = 0; i < 3; i++) a[i] = s.gravity[i] + drag * (s.wind[i] - v[i]);
        const resting = floor && p[1] === floor.height && v[1] === 0;
        // The floor cancels downward acceleration. Let a settled marker take
        // the entire remaining interval when no other force curves its path.
        if (resting && !flutter) a[1] = Math.max(0, a[1]);
        // The chord error of constant acceleration is |a| * dt² / 8. Sample more
        // densely for small markers and curved paths with at most 96 regular steps.
        const bound = Math.hypot(...a) + Math.sqrt(3) * flutter;
        const step = Math.min(flutter ? 1 / 24 : life, Math.sqrt((8 * tolerance) / bound));
        let dt = Math.min(remaining, Math.max(life / 96, step));
        if (flutter) {
            const mid = frequency * (t + 0.5 * dt);
            a[0] += flutter * Math.sin(phase + mid);
            a[1] += flutter * Math.sin(phase * 2 + mid * 1.41);
            a[2] += flutter * Math.cos(phase + mid * 0.81);
            if (resting) a[1] = Math.max(0, a[1]);
        }
        let { phi, psi } = factors(dt, drag);
        const y = p[1] + (v[1] * dt + a[1] * psi);
        const landing =
            floor && (y < floor.height || (y === floor.height && v[1] + a[1] * phi < 0));
        if (landing) {
            // Start the next interval at the contact itself, even at high speed. Under
            // constant forcing there is at most one descending crossing from above.
            let lo = 0,
                hi = dt;
            for (let i = 0; i < 36; i++) {
                const h = (lo + hi) * 0.5;
                if (p[1] + (v[1] * h + a[1] * factors(h, drag).psi) > floor.height) lo = h;
                else hi = h;
            }
            dt = hi;
            ({ phi, psi } = factors(dt, drag));
        }
        for (let i = 0; i < 3; i++) {
            p[i] += v[i] * dt + a[i] * psi;
            v[i] += a[i] * phi;
        }
        if (landing) bounce();
        t = remaining - dt <= 1e-12 ? life : t + dt;
        keys.push([t, ...p]);
    }
    return { keys, impacts, settled };
}
