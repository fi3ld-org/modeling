import { check, id, numbers, only, vector } from '../checks.ts';
import type { Point2 } from '../geometry/types.ts';

type Obstacle = { center: Point2; radius: number } | { center: Point2; size: Point2 };
type Impulse = { center: Point2; radius: number; height: number; time?: number };

/** A closed rectangular basin centered on local XZ. Rest water level is Y=0.
 * Distances are in metres, time in seconds. Obstacles describe solid footprints. */
export type Surf = {
    id: string;
    size: Point2;
    cells?: Point2;
    depth?: number;
    duration?: number;
    frames?: number;
    damping?: number;
    impulses: Impulse[];
    obstacles?: Obstacle[];
    foam?: number;
    seed?: number;
    material?: string;
    foamMaterial?: string;
};

export const GRAVITY = 9.81;
export const CFL = 0.4;

function integer(n: number, min: number, max: number, name: string) {
    check(Number.isInteger(n) && n >= min && n <= max, 'surf ' + name);
}

function inside([x, z]: Point2, [width, length]: Point2) {
    return Math.abs(x) <= width / 2 && Math.abs(z) <= length / 2;
}

function blocked(o: Obstacle, x: number, z: number) {
    const dx = x - o.center[0],
        dz = z - o.center[1];
    return 'radius' in o
        ? dx * dx + dz * dz <= o.radius * o.radius
        : Math.abs(dx) <= o.size[0] / 2 && Math.abs(dz) <= o.size[1] / 2;
}

export function validateSurf(value: unknown): asserts value is Surf {
    only(
        value,
        'id size cells depth duration frames damping impulses obstacles foam seed material foamMaterial',
        'surf'
    );
    const recipe = value as Surf;
    const {
        size,
        cells = [40, 28],
        depth = 0.8,
        duration = 2,
        frames = 9,
        damping = 0.18,
        impulses,
        obstacles = [],
        foam = 0,
        seed = 1,
    } = recipe;
    id(recipe.id);
    check(recipe.id.length <= 48 && recipe.id !== 'camera', 'surf id');
    if ('material' in recipe) id(recipe.material);
    if ('foamMaterial' in recipe) id(recipe.foamMaterial);
    vector(size, 2, 0.1, 1000);
    vector(cells, 2, 8, 64);
    check(cells.every(Number.isInteger), 'surf grid');
    numbers(depth, 0.02, 20, 'surf depth');
    numbers(duration, 0.1, 12, 'surf duration');
    numbers(damping, 0, 10, 'surf damping');
    integer(frames, 2, 9, 'frame count');
    integer(foam, 0, 48, 'foam count');
    integer(seed, 0, 0xffffffff, 'seed');
    const [nx, nz] = cells;
    const dx = size[0] / nx,
        dz = size[1] / nz;
    check((nx + 1) * (nz + 1) * frames <= 22000, 'surf mesh budget');
    const atRest = (duration * Math.sqrt(GRAVITY * depth) * (1 / dx + 1 / dz)) / CFL;
    check(atRest <= 768 && atRest * nx * nz <= 1_000_000, 'surf time step budget');
    check(Array.isArray(obstacles) && obstacles.length <= 16, 'surf obstacle count');
    for (const o of obstacles) {
        only(o, 'center radius size', 'surf obstacle');
        vector(o.center, 2);
        check(inside(o.center, size), 'surf obstacle center');
        if ('radius' in o) {
            check(!('size' in o), 'surf obstacle shape');
            numbers(o.radius, 0.001, 1000, 'surf obstacle radius');
        } else vector(o.size, 2, 0.001, 2000);
    }
    check(Array.isArray(impulses) && impulses.length <= 16, 'surf impulse count');
    for (const pulse of impulses) {
        only(pulse, 'center radius height time', 'surf impulse');
        vector(pulse.center, 2);
        check(
            inside(pulse.center, size) && !obstacles.some((o) => blocked(o, ...pulse.center)),
            'surf impulse center'
        );
        numbers(pulse.radius, 2 * Math.max(dx, dz), Math.hypot(...size), 'surf impulse radius');
        numbers(pulse.height, -0.7 * depth, 0.7 * depth, 'surf impulse height');
        if ('time' in pulse) numbers(pulse.time, 0, duration, 'surf impulse time');
    }
}

/** One dry guard cell on all sides. A face adjacent to a dry cell is a
 * reflecting boundary, including every interior obstacle. */
export function grid(recipe: Surf) {
    validateSurf(recipe);
    const {
        cells = [40, 28],
        depth = 0.8,
        duration = 2,
        frames = 9,
        damping = 0.18,
        obstacles = [],
    } = recipe;
    const [nx, nz] = cells,
        [width, length] = recipe.size;
    const dx = width / nx,
        dz = length / nz;
    const stride = nx + 2,
        count = (nz + 2) * stride;
    const wet = new Uint8Array(count);
    const active: number[] = [];
    const x = (i: number) => ((i % stride) - 0.5) * dx - width / 2;
    const z = (i: number) => (Math.floor(i / stride) - 0.5) * dz - length / 2;
    const cell = (x: number, z: number) =>
        1 +
        Math.min(nx - 1, Math.floor((x + width / 2) / dx)) +
        (1 + Math.min(nz - 1, Math.floor((z + length / 2) / dz))) * stride;
    const occupied = new Uint8Array(obstacles.length);
    for (let row = 1; row <= nz; row++) {
        for (let col = 1; col <= nx; col++) {
            const i = row * stride + col;
            let solid = false;
            for (let j = 0; j < obstacles.length; j++) {
                if (blocked(obstacles[j], x(i), z(i))) {
                    occupied[j] = 1;
                    solid = true;
                }
            }
            if (!solid) {
                active.push(i);
                wet[i] = 1;
            }
        }
    }
    check(occupied.every(Boolean), 'surf obstacle below grid resolution');
    check(active.length > 0, 'surf basin is completely blocked');
    return {
        nx,
        nz,
        dx,
        dz,
        stride,
        count,
        x,
        z,
        cell,
        depth,
        duration,
        frames,
        damping,
        wet,
        active,
    };
}

export type Grid = ReturnType<typeof grid>;

/** A compact impulse redistributes water between its core and its rim.
 * Traverse only connected cells inside the footprint. A wall must not
 * transmit a disturbance, even when it clips the negative lobe. */
export function footprint(g: Grid, pulse: Impulse) {
    const [x, z] = pulse.center;
    const start = g.cell(x, z);
    check(g.wet[start], 'surf impulse center on dry cell');
    const queue = [start],
        seen = new Uint8Array(g.count);
    seen[start] = 1;
    const shape: number[] = [];
    let positive = 0,
        negative = 0;
    const distance = (i: number) => ((g.x(i) - x) ** 2 + (g.z(i) - z) ** 2) / pulse.radius ** 2;
    for (let n = 0; n < queue.length; n++) {
        const i = queue[n],
            d = distance(i);
        const value = (1 - d) ** 3 * (1 - 5 * d);
        shape.push(value);
        if (value > 0) positive += value;
        else negative -= value;
        for (const j of [i - 1, i + 1, i - g.stride, i + g.stride]) {
            if (g.wet[j] && !seen[j] && distance(j) < 1) {
                seen[j] = 1;
                queue.push(j);
            }
        }
    }
    check(positive > 0 && negative > 0, 'surf impulse needs wet cells at its core and rim');
    let peak = 0;
    for (let n = 0; n < shape.length; n++) {
        if (shape[n] < 0) shape[n] *= positive / negative;
        peak = Math.max(peak, Math.abs(shape[n]));
    }
    const scale = pulse.height / peak;
    return { cells: queue, delta: shape.map((v) => v * scale) };
}
