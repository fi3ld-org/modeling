import { clamp } from '../noise.ts';

export function decodeByte(value: number) {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export const linear = Float32Array.from({ length: 256 }, (_, i) => decodeByte(i));

export function luminance(rgb: Uint8Array, i: number) {
    return 0.2126 * linear[rgb[i]] + 0.7152 * linear[rgb[i + 1]] + 0.0722 * linear[rgb[i + 2]];
}

// Perceptual lightness keeps shadow detail. This is a shape cue, not a
// measurement of distance or reflectance from a calibrated light source.
export function lightness(rgb: Uint8Array) {
    const out = new Float32Array(rgb.length / 3);
    for (let p = 0; p < out.length; p++) {
        const y = luminance(rgb, p * 3);
        out[p] = y > 216 / 24389 ? (116 * Math.cbrt(y) - 16) / 100 : y * (24389 / 2700);
    }
    return out;
}

// Separable running sum, wrapping a tile or reflecting an unjoined photograph.
export function blur(data: Float32Array, size: number, radius: number, reflect = false) {
    const tmp = new Float32Array(data.length),
        result = new Float32Array(data.length);
    const mask = (reflect ? size * 2 : size) - 1,
        width = 2 * radius + 1,
        index = new Uint16Array(size + width);
    for (let k = 0; k < index.length; k++) {
        const x = (k - radius) & mask;
        index[k] = x < size ? x : mask - x;
    }
    function pass(input: Float32Array, output: Float32Array, step: number, stride: number) {
        for (let i = 0; i < size; i++) {
            const line = i * stride;
            let sum = 0;
            for (let k = 0; k < width; k++) sum += input[line + step * index[k]];
            for (let j = 0; j < size; j++) {
                output[line + j * step] = sum / width;
                sum += input[line + step * index[j + width]] - input[line + step * index[j]];
            }
        }
    }
    pass(data, tmp, 1, size);
    pass(tmp, result, size, 1);
    return result;
}

export function estimateHeight(
    light: Float32Array,
    size: number,
    contrast: number,
    detail: number
) {
    const radius = size >> 4;
    const broad = detail ? blur(blur(light, size, radius), size, radius) : null;
    let min = Infinity,
        max = -Infinity;
    const value = (p: number) => light[p] - (broad ? detail * broad[p] : 0);
    for (let p = 0; p < light.length; p++) {
        const v = value(p);
        min = Math.min(min, v);
        max = Math.max(max, v);
    }
    // At most a twofold automatic gain. A flat color yields flat relief,
    // and faint quantization is not stretched across the full depth range.
    const midpoint = (min + max) * 0.5,
        gain = contrast / Math.max(0.5, max - min);
    const height = new Uint8Array(light.length);
    for (let p = 0; p < height.length; p++)
        height[p] = Math.round(255 * clamp(0.5 + (value(p) - midpoint) * gain));
    return height;
}

/** Use local fine contrast as a roughness prior, independent of the
 * artist's choice of height polarity, depth gain or material class. */
export function grainRoughness(light: Float32Array, size: number) {
    const radius = Math.max(1, size >> 7);
    const residual = blur(light, size, radius);
    for (let i = 0; i < residual.length; i++) residual[i] = Math.abs(residual[i] - light[i]);
    const grain = blur(residual, size, radius);
    for (let i = 0; i < grain.length; i++) grain[i] = 0.44 + (0.45 * grain[i]) / (grain[i] + 0.055);
    return grain;
}

/** Estimate cosine-weighted visibility using eight horizon angles at
 * dyadic distances. Match the displacement units of normalFromHeight. */
export function visibility(height: Uint8Array, size: number, relief: number, gain: number) {
    const out = new Uint8Array(height.length);
    if (!relief || !gain) return out.fill(255);
    const scale = (relief * 0.025 * size) / 255,
        mask = size - 1;
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
            const p = y * size + x;
            let hidden = 0;
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    if (!dx && !dy) continue;
                    let horizon = 0;
                    for (let step = 1; step <= size / 8; step *= 2) {
                        const q = ((y + dy * step) & mask) * size + ((x + dx * step) & mask);
                        horizon = Math.max(horizon, (height[q] - height[p]) / step);
                    }
                    const rise = horizon * scale;
                    hidden += (rise * rise) / (dx * dx + dy * dy + rise * rise);
                }
            out[p] = Math.round(255 * (1 - (gain * hidden) / 8));
        }
    return out;
}
