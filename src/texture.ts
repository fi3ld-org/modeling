import type { Texture, Pattern } from './types.ts';
import { prepareInk, rgb } from './ink.ts';
import { finishPixels } from './pbr/index.ts';
import { decodeRaster } from './pbr/raster/index.ts';
import { developPhoto } from './pbr/photoSource.ts';
import type { WrapReport } from './pbr/wrap/index.ts';
import { without } from './checks.ts';
import { decodePrint } from './print.ts';

export function randomSource(seed: number) {
    let n = seed >>> 0;
    return () => {
        n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
        return n / 4294967296;
    };
}

/** Keep the generated RGB pattern as the reference for every eraser. */
export type PixelMaps = {
    size: number;
    data: Uint8Array;
    alpha?: Uint8Array;
    orm?: Uint8Array;
    normal?: Uint8Array;
    height?: Uint8Array;
    wrap?: WrapReport;
};
export function texturePixels(t: Exclude<Texture, { kind: 'wrap' | 'image' }>): PixelMaps {
    const size = t.size ?? 128;
    const ink = t.strokes !== undefined ? prepareInk(t.strokes, size) : undefined;
    if (t.kind === 'print') {
        const { data, alpha } = decodePrint(without(t, 'kind', 'strokes'));
        return { size, data: ink ? ink.paint(data) : data, ...(alpha && { alpha }) };
    }
    if (t.kind === 'raster' || t.kind === 'photo') {
        const { base, orm, normal, height } =
            t.kind === 'photo'
                ? developPhoto(without(t, 'kind', 'strokes'))
                : decodeRaster(without(t, 'kind', 'strokes'));
        return { size, data: ink ? ink.paint(base) : base, orm, normal, ...(height && { height }) };
    }
    if (t.kind === 'finish') {
        const { base, ...maps } = finishPixels(t.finish, size, t.colors, t.seed ?? 1);
        return { size, data: ink ? ink.paint(base) : base, ...maps };
    }
    const base = pattern(t, size);
    return { size, data: ink ? ink.paint(base) : base };
}

/** Periodic value noise. Both coordinates wrap, including fractional octave boundaries. */
function pattern(t: Texture & Pattern, size: number) {
    const data = new Uint8Array(size * size * 3);
    const [a, b] = t.colors.map(rgb);
    if (t.colors[0] === t.colors[1]) {
        for (let i = 0; i < data.length; i += 3) {
            data[i] = a[0];
            data[i + 1] = a[1];
            data[i + 2] = a[2];
        }
        return data;
    }
    const random = randomSource(t.seed ?? 1);
    const grids = [4, 8, 16, 32, 64].map((n) => ({
        n,
        grid: Float32Array.from({ length: n * n }, random),
    }));
    const smooth = (x: number) => x * x * (3 - 2 * x);
    const tau = Math.PI * 2;
    const k = Math.max(1, Math.round(t.frequency ?? 6));
    for (let i = 0; i < size * size; i++) {
        const u = (i % size) / size,
            v = Math.floor(i / size) / size;
        let noise = 0,
            amp = 0.516129;
        for (const { n, grid } of grids) {
            const x = Math.floor(u * n),
                y = Math.floor(v * n),
                fu = smooth(u * n - x),
                fv = smooth(v * n - y);
            const x2 = (x + 1) % n,
                y2 = (y + 1) % n;
            noise +=
                amp *
                ((1 - fv) * (grid[y * n + x] * (1 - fu) + grid[y * n + x2] * fu) +
                    fv * (grid[y2 * n + x] * (1 - fu) + grid[y2 * n + x2] * fu));
            amp *= 0.5;
        }
        const w =
            t.kind === 'grain'
                ? 0.55 * noise + 0.45 * random()
                : t.kind === 'ridges'
                  ? Math.pow(0.5 + 0.5 * Math.sin(u * k * tau), 4)
                  : t.kind === 'tiles'
                    ? (u * k + (Math.floor(v * k) % 2) * 0.5) % 1 < 0.05 || (v * k) % 1 < 0.06
                        ? 0.1
                        : 0.7 + 0.3 * noise
                    : t.kind === 'marble'
                      ? 0.5 + 0.5 * Math.sin(tau * (v * k + noise * 2))
                      : noise;
        for (let c = 0; c < 3; c++) data[i * 3 + c] = Math.round(a[c] + w * (b[c] - a[c]));
    }
    return data;
}
