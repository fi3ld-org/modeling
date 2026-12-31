import { check, id, numbers, only, vector } from '../checks.ts';
import type { Point2 } from '../geometry/types.ts';
import type { Vec3 } from '../types.ts';

/** One local emitter, in metres and seconds. Extent is a box of half-widths.
 * The cone is a half-angle in radians. A mesh or model is reused by every particle. */
export type Particles = {
    id: string;
    preset?: 'spray' | 'rain' | 'sparks' | 'pollen' | 'fireflies';
    seed?: number;
    count?: number;
    duration?: number;
    loop?: boolean;
    origin?: Vec3;
    extent?: Vec3;
    direction?: Vec3;
    cone?: number;
    speed?: Point2;
    life?: Point2;
    size?: Point2;
    stretch?: Vec3;
    gravity?: Vec3;
    wind?: Vec3;
    drag?: number;
    flutter?: number;
    floor?: { height: number; bounce?: number; friction?: number };
    mesh?: string;
    material?: string;
    model?: string;
};

type Preset = Required<
    Pick<
        Particles,
        | 'origin'
        | 'extent'
        | 'direction'
        | 'cone'
        | 'speed'
        | 'size'
        | 'stretch'
        | 'gravity'
        | 'drag'
        | 'flutter'
        | 'duration'
    >
> & { span: Point2 };

const presets: Record<NonNullable<Particles['preset']>, Preset> = {
    spray: {
        duration: 1.9,
        origin: [0, 0, 0],
        extent: [0.07, 0, 0.07],
        direction: [0, 1, 0],
        cone: 0.31,
        speed: [4.6, 6.6],
        span: [0.61, 0.95],
        size: [0.018, 0.054],
        stretch: [1, 1.15, 1],
        gravity: [0, -9.81, 0],
        drag: 0.14,
        flutter: 0,
    },
    rain: {
        duration: 1.1,
        origin: [0, 5.4, 0],
        extent: [3, 0.4, 3],
        direction: [0, -1, 0],
        cone: 0.04,
        speed: [6, 8],
        span: [0.68, 0.95],
        size: [0.008, 0.015],
        stretch: [0.7, 7, 0.7],
        gravity: [0, -9.81, 0],
        drag: 0.28,
        flutter: 0,
    },
    sparks: {
        duration: 1.3,
        origin: [0, 0, 0],
        extent: [0.02, 0, 0.02],
        direction: [0, 1, 0],
        cone: 1.17,
        speed: [2.2, 7.8],
        span: [0.38, 0.95],
        size: [0.007, 0.024],
        stretch: [0.8, 1.7, 0.8],
        gravity: [0, -7.2, 0],
        drag: 0.9,
        flutter: 0,
    },
    pollen: {
        duration: 5,
        origin: [0, 1.6, 0],
        extent: [2, 0.7, 1.6],
        direction: [0, 1, 0],
        cone: Math.PI,
        speed: [0.04, 0.29],
        span: [0.7, 0.97],
        size: [0.007, 0.023],
        stretch: [1, 1, 1],
        gravity: [0, -0.18, 0],
        drag: 0.85,
        flutter: 0.22,
    },
    fireflies: {
        duration: 4,
        origin: [0, 1.35, 0],
        extent: [2, 0.6, 2],
        direction: [0, 1, 0],
        cone: Math.PI,
        speed: [0.15, 0.55],
        span: [0.76, 0.99],
        size: [0.016, 0.042],
        stretch: [1, 1, 1],
        gravity: [0, 0, 0],
        drag: 1.7,
        flutter: 1.4,
    },
};

function range(pair: Point2, min: number, max: number) {
    vector(pair, 2, min, max);
    check(pair[0] <= pair[1], 'particle range order');
}

export function settings(recipe: Particles) {
    only(
        recipe,
        'id preset seed count duration loop origin extent direction cone speed life size stretch gravity wind drag flutter floor mesh material model',
        'particles'
    );
    id(recipe.id);
    check(recipe.id.length <= 48 && recipe.id !== 'camera', 'particle id');
    const { preset = 'spray', seed = 1, count = 48, loop = true, wind = [0, 0, 0], floor } = recipe;
    check(typeof preset === 'string' && Object.hasOwn(presets, preset), 'particle preset');
    const base = presets[preset];
    const {
        duration = base.duration,
        origin = base.origin,
        extent = base.extent,
        direction = base.direction,
        cone = base.cone,
        speed = base.speed,
        size = base.size,
        stretch = base.stretch,
        gravity = base.gravity,
        drag = base.drag,
        flutter = base.flutter,
    } = recipe;
    check(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, 'particle seed');
    check(Number.isInteger(count) && count >= 1 && count <= 128, 'particle count');
    check(typeof loop === 'boolean', 'particle loop');
    numbers(duration, 0.1, 12, 'particle duration');
    const { life = [duration * base.span[0], duration * base.span[1]] } = recipe;
    vector(origin, 3, -1000, 1000);
    vector(extent, 3, 0, 1000);
    vector(direction);
    check(Math.hypot(...direction) >= 1e-6, 'particle direction');
    numbers(cone, 0, Math.PI, 'particle cone');
    range(speed, 0, 150);
    range(size, 0.001, 20);
    range(life, 0.02, duration);
    vector(stretch, 3, 0.01, 25);
    vector(gravity, 3, -50, 50);
    vector(wind, 3, -150, 150);
    numbers(drag, 0, 20, 'particle drag');
    numbers(flutter, 0, 20, 'particle flutter');
    if (floor !== undefined) {
        only(floor, 'height bounce friction', 'particle floor');
        numbers(floor.height, -2000, 2000, 'particle floor height');
        const roundoff = Number.EPSILON * (Math.abs(origin[1]) + extent[1]);
        check(origin[1] - extent[1] + roundoff >= floor.height, 'particle source below floor');
        if (floor.bounce !== undefined) numbers(floor.bounce, 0, 1, 'particle bounce');
        if (floor.friction !== undefined) numbers(floor.friction, 0, 1, 'particle friction');
    }
    for (const key of ['mesh', 'model', 'material'] as const) if (key in recipe) id(recipe[key]);
    check(
        !recipe.model || (!recipe.mesh && !recipe.material),
        'particle model conflicts with mesh or material'
    );
    return {
        preset,
        seed,
        count,
        duration,
        loop,
        origin,
        extent,
        direction,
        cone,
        speed,
        life,
        size,
        stretch,
        gravity,
        wind,
        drag,
        flutter,
        floor,
    };
}

export type Settings = ReturnType<typeof settings>;

/** Check the recipe without generating geometry or tracks. */
export function validateParticles(value: unknown): asserts value is Particles {
    settings(value as Particles);
}
