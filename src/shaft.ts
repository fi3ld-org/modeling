import { check, color, numbers, only, vector } from './checks.ts';
import type { Vec3 } from './types.ts';

/** A rectangular opening in local XY, swept along a displacement in local
 * units. A positive or negative Z component gives the volume its depth. */
export type Shaft = {
    size: [number, number];
    direction: Vec3;
    color?: string;
    density?: number;
    softness?: number;
    /** Scale of the far end relative to the aperture. One gives parallel light. */
    endScale?: number;
    dust?: number;
    dustSize?: number;
    seed?: number;
};

export function validateShaft(value: unknown): asserts value is Shaft {
    only(value, 'size direction color density softness endScale dust dustSize seed', 'shaft');
    const shaft = value as Shaft;
    vector(shaft.size, 2, 0.01, 200);
    vector(shaft.direction, 3, -200, 200);
    check(Math.abs(shaft.direction[2]) >= 0.01, 'shaft.direction depth');
    if (shaft.color !== undefined) color(shaft.color);
    if (shaft.density !== undefined) numbers(shaft.density, 0, 2, 'shaft.density');
    if (shaft.softness !== undefined) numbers(shaft.softness, 0, 0.5, 'shaft.softness');
    if (shaft.endScale !== undefined) numbers(shaft.endScale, 0.125, 16, 'shaft.endScale');
    if (shaft.dustSize !== undefined) numbers(shaft.dustSize, 0.0001, 0.1, 'shaft.dustSize');
    for (const key of ['dust', 'seed'] as const) {
        if (shaft[key] === undefined) continue;
        numbers(shaft[key], 0, key === 'dust' ? 256 : 0xffffffff, 'shaft.' + key);
        check(Number.isInteger(shaft[key]), 'shaft.' + key);
    }
}

/** Optical glow around a point, in local units. It casts no light. */
export type Halo = {
    diameter: number;
    color: string;
    energy?: number;
    rays?: number;
};

export function validateHalo(value: unknown): asserts value is Halo {
    only(value, 'diameter color energy rays', 'halo');
    const halo = value as Halo;
    color(halo.color);
    numbers(halo.diameter, 0.001, 200, 'halo diameter');
    if (halo.energy !== undefined) numbers(halo.energy, 0, 8, 'halo energy');
    if (halo.rays !== undefined) numbers(halo.rays, 0, 1, 'halo rays');
}
