import { smooth } from '../noise.ts';

const clamp = (x: number) => Math.max(0, Math.min(255, x));

/**
 * Match opposite ends of each scanline in value and first difference at
 * texel centers. Spread the offset into a band, diffusing it parallel to
 * the seam so individual edge pixels don't paint streaks across the tile.
 * The middle is never resampled or mirrored.
 */
function join(pixels: Float32Array, size: number, width: number, step: number, line: number) {
    const mask = size - 1;
    let bias = new Float32Array(size),
        next = new Float32Array(size);
    for (let channel = 0; channel < 3; channel++) {
        for (let y = 0; y < size; y++) {
            const a = line * y + channel,
                b = a + (size - 1) * step;
            const left = pixels[a],
                right = pixels[b];
            const dl = pixels[a + step] - left,
                dr = right - pixels[b - step];
            const avg = (left + right) * 0.5,
                slope = (dl + dr) * 0.5;
            // Avoid ironing out an already periodic high-frequency signal.
            const curvature =
                (Math.abs(pixels[a + 2 * step] - pixels[a + step] - dl) +
                    Math.abs(pixels[b - step] - pixels[b - 2 * step] - dr)) *
                0.5;
            // Estimate the lighting mismatch on pairs before comparing
            // individual texels. A strong weave can hide a color step.
            const coarse =
                (right + pixels[b - step] - left - pixels[a + step]) *
                0.25 *
                smooth(2, 16, curvature);
            const discrepancy = Math.max(
                Math.abs(left - right + 2 * coarse - slope),
                Math.abs(dl - dr)
            );
            const strength = smooth(1 + curvature, 2 + curvature * 1.5, discrepancy);
            const limit = Math.min(avg, 255 - avg) / 1.5;
            const gradient = Math.max(-limit, Math.min(limit, slope));
            const residual = (1 - strength) * coarse;
            const correction = residual + strength * (right - left + gradient) * 0.5;
            bias[y] = correction;
            pixels[a] = clamp(left + correction);
            pixels[b] = clamp(right - correction);
            pixels[a + step] = clamp(
                (1 - strength) * pixels[a + step] + residual + strength * (avg + 1.5 * gradient)
            );
            pixels[b - step] = clamp(
                (1 - strength) * pixels[b - step] - residual + strength * (avg - 1.5 * gradient)
            );
        }
        for (let k = 2; k < width; k++) {
            const taper = 1 - smooth(1, width, k);
            for (let y = 0; y < size; y++) {
                next[y] = (2 * bias[y] + bias[(y - 1) & mask] + bias[(y + 1) & mask]) * 0.25;
                const delta = next[y] * taper;
                const left = line * y + channel + k * step,
                    right = line * y + channel + (size - 1 - k) * step;
                pixels[left] = clamp(pixels[left] + delta);
                pixels[right] = clamp(pixels[right] - delta);
            }
            [bias, next] = [next, bias];
        }
    }
}

export function balance(base: Uint8Array, size: number, seam: number) {
    if (!seam) return new Uint8Array(base);
    const pixels = new Float32Array(base);
    const width = Math.max(2, Math.round(size * seam));
    join(pixels, size, width, 3, 3 * size);
    join(pixels, size, width, 3 * size, 3);
    const result = new Uint8Array(base.length);
    for (let i = 0; i < pixels.length; i++) result[i] = Math.round(clamp(pixels[i]));
    return result;
}
