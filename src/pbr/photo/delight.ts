import { blur, decodeByte, linear, luminance } from './estimate.ts';

// Each 1/4096 bucket is narrower than one sRGB code even in the linear
// toe (1 / (12.92 * 255)). One threshold comparison rounds exactly while
// avoiding three fractional powers for every texel.
const next = Float64Array.from({ length: 256 }, (_, i) => decodeByte(i + 0.5));
const bucket = new Uint8Array(4097);
for (let i = 0, k = 0; i < bucket.length; i++) {
    if (i / 4096 >= next[k]) k++;
    bucket[i] = k;
}

/** Round a linear channel in [0,1] to an sRGB byte. */
export function srgb(value: number) {
    const i = bucket[Math.floor(4096 * value)];
    return value >= next[i] ? i + 1 : i;
}

/**
 * Assume broad, neutral illumination over a material with a locally stable
 * mean reflectance. Real pigment gradients can look like lighting too. Use
 * the amount to back off the correction on those images.
 */
export function removeLighting(rgb: Uint8Array, size: number, amount: number, reflect: boolean) {
    const light = new Float32Array(size * size);
    for (let p = 0; p < light.length; p++) light[p] = luminance(rgb, p * 3);
    const smooth = (data: Float32Array) => blur(data, size, size >> 4, reflect);

    // Clip outliers only in the estimator. Limit the effect of small
    // specular highlights and dark flecks on neighboring texels.
    const local = smooth(light);
    let mean = 0;
    for (let p = 0; p < light.length; p++) {
        light[p] = Math.max(local[p] / 4, Math.min(local[p] * 4, light[p]));
        mean += light[p];
    }
    mean /= light.length;

    // A tent filter suppresses grain. One residual correction restores
    // its response to broad gradients without passing the grain itself.
    const broad = smooth(smooth(light));
    const soft = smooth(smooth(broad));
    const out = new Uint8Array(rgb.length);
    for (let p = 0; p < light.length; p++) {
        const i = p * 3;
        const r = linear[rgb[i]],
            g = linear[rgb[i + 1]],
            b = linear[rgb[i + 2]];
        const estimate = Math.max(1e-5, broad[p] * 0.5, 2 * broad[p] - soft[p]);
        // Interpolate exposure in stops, bounded to ±2. Keep chromaticity
        // by limiting the common linear gain at the brightest channel.
        const ratio = Math.max(0.25, Math.min(4, mean / estimate));
        const gain = Math.min(ratio ** amount, 1 / Math.max(0.25, r, g, b));
        out[i] = srgb(r * gain);
        out[i + 1] = srgb(g * gain);
        out[i + 2] = srgb(b * gain);
    }
    return out;
}
