import { check, color, numbers, only } from '../checks.ts';
import { checkTextureSize, rgb } from '../ink.ts';
import { clamp } from './noise.ts';
import { surface } from './surface.ts';

export type Finish = {
    kind: 'wood' | 'hammered' | 'brushed' | 'patina' | 'enamel' | 'fabric' | 'stone' | 'leather';
    scale?: number;
    detail?: number;
    wear?: number;
    roughness?: number;
    metallic?: number;
    relief?: number;
    direction?: 'u' | 'v' | 'radial';
};

// Intact substrate roughness and metallic response, followed by default wear.
const defaults: Record<Finish['kind'], [roughness: number, metallic: number, wear: number]> = {
    wood: [0.48, 0, 0.2],
    hammered: [0.31, 1, 0.18],
    brushed: [0.24, 1, 0.12],
    patina: [0.28, 1, 0.5],
    enamel: [0.15, 0, 0.08],
    fabric: [0.76, 0, 0.16],
    stone: [0.8, 0, 0.4],
    leather: [0.54, 0, 0.24],
};

export function validateFinish(value: unknown): void {
    only(value, 'kind scale detail wear roughness metallic relief direction', 'material finish');
    const f = value as Finish;
    check(typeof f.kind === 'string' && Object.hasOwn(defaults, f.kind), 'finish kind');
    if (f.scale !== undefined) {
        numbers(f.scale, 1, 8, 'finish scale');
        check(Number.isInteger(f.scale), 'integer finish scale');
    }
    for (const key of ['detail', 'wear', 'roughness', 'metallic', 'relief'] as const) {
        if (f[key] !== undefined) numbers(f[key], 0, key === 'relief' ? 3 : 1, 'finish ' + key);
    }
    if (f.direction !== undefined) {
        check(
            (f.kind === 'wood' || f.kind === 'brushed' || f.kind === 'fabric') &&
                (f.direction === 'u' ||
                    f.direction === 'v' ||
                    (f.kind === 'brushed' && f.direction === 'radial')),
            'finish direction'
        );
    }
}

// Uint8Array truncates on assignment. Bias by half a unit to round to
// the nearest byte without a separate rounding step on each channel.
function channel(x: number) {
    return 255 * clamp(x) + 0.5;
}

/** Periodic Sobel derivatives in UV units. Image rows grow downwards while
 * the OpenGL tangent-space green axis points up. Unit gain represents a
 * depth of 2.5% of the tile width over the full height range. */
export function normalFromHeight(height: Uint8Array, size: number, relief: number): Uint8Array {
    checkTextureSize(size);
    check(height instanceof Uint8Array && height.length === size * size, 'height channel');
    numbers(relief, 0, 3, 'normal relief');
    const out = new Uint8Array(size * size * 3);
    const mask = size - 1;
    const gain = (relief * 0.025 * size) / (8 * 255);
    for (let y = 0; y < size; y++) {
        const row = y * size,
            up = ((y - 1) & mask) * size,
            down = ((y + 1) & mask) * size;
        for (let x = 0; x < size; x++) {
            const l = (x - 1) & mask,
                r = (x + 1) & mask;
            const a = height[up + l],
                b = height[up + r],
                c = height[down + l],
                d = height[down + r];
            const nx = (a - b + c - d + 2 * (height[row + l] - height[row + r])) * gain;
            const ny = (c + d - a - b + 2 * (height[down + x] - height[up + x])) * gain;
            const z = 127.5 / Math.sqrt(1 + nx * nx + ny * ny);
            const i = 3 * (row + x);
            out[i] = 128 + nx * z;
            out[i + 1] = 128 + ny * z;
            out[i + 2] = 128 + z;
        }
    }
    return out;
}

/** RGB albedo in sRGB, linear occlusion/roughness/metallic, OpenGL normal
 * and one linear height channel. All maps share the same texel centers. */
export function finishPixels(finish: Finish, size: number, colors: [string, string], seed: number) {
    validateFinish(finish);
    checkTextureSize(size);
    check(Number.isSafeInteger(seed), 'finish seed');
    check(Array.isArray(colors) && colors.length === 2, 'finish palette');
    color(colors[0]);
    color(colors[1]);
    const [a, b] = colors.map(rgb);
    const [roughness, metallic, wear] = defaults[finish.kind];
    const sample = surface(size, seed, {
        kind: finish.kind,
        scale: finish.scale ?? 1,
        direction: finish.direction ?? 'u',
        detail: finish.detail ?? 0.8,
        wear: finish.wear ?? wear,
        roughness: finish.roughness ?? roughness,
        metallic: finish.metallic ?? metallic,
    });
    const base = new Uint8Array(size * size * 3);
    const orm = new Uint8Array(size * size * 3);
    const height = new Uint8Array(size * size);
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
            const s = sample((x + 0.5) / size, (y + 0.5) / size);
            const t = clamp(s.tone);
            const k = y * size + x,
                i = k * 3;
            for (let j = 0; j < 3; j++)
                base[i + j] = Math.min(255, (a[j] + (b[j] - a[j]) * t) * s.tint) + 0.5;
            orm[i] = channel(1 - s.cavity);
            orm[i + 1] = channel(s.roughness);
            orm[i + 2] = channel(s.metallic);
            height[k] = channel(s.height);
        }
    return { base, orm, normal: normalFromHeight(height, size, finish.relief ?? 1), height };
}
