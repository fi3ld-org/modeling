import type { Texture } from './types.ts';

export function randomSource(seed: number) {
    let n = seed >>> 0;
    return () => {
        n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
        return n / 4294967296;
    };
}
function rgb(color: string) {
    return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
}

/** Periodic value noise. Both coordinates wrap, including fractional octave boundaries. */
export function texturePixels(t: Texture) {
    const size = t.size ?? 128;
    const random = randomSource(t.seed ?? 1);
    const data = new Uint8Array(size * size * 3);
    const [a, b] = t.colors.map(rgb);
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
    return { size, data };
}
