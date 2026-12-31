import type { RasterMaps } from './types.ts';

// Each 4×4 block stores six or seven scalar channels (RGB, ORM, optional
// height) and two octahedral coordinates per normal. No variable-length
// records, compressed runs or externally supplied offsets.
function blockLength(count: number) {
    return 8 * count + 28;
}

export function compactBytes(size: number, height: boolean) {
    return ((size * size) / 16) * blockLength(height ? 7 : 6);
}

/** Two byte endpoints per scalar plane, followed by a fixed pool of
 * 3 index bits per scalar plus 14 normal bits per texel. Equal endpoints
 * mean constant. Descending endpoints mark exact binary coverage (metal
 * boundaries, painted edges). The decoder infers the same bit allocation. */
function layout(bytes: Uint8Array, offset: number, count: number, bits: Uint8Array) {
    let spare = 0,
        used = 0;
    for (let i = 0; i < count; i++) {
        const range = bytes[offset + 2 * i + 1] - bytes[offset + 2 * i];
        bits[i] = range === 0 ? 0 : 1;
        used += bits[i];
        if (range <= 0) spare += 3 - bits[i];
    }
    const normal = Math.min(10, 7 + (spare >> 1));
    bits[count] = bits[count + 1] = normal;
    // Spend remaining bits on the largest current quantization step.
    // Once every scalar can round-trip, any residual bytes stay zero.
    let remaining = count * 3 + 14 - used - normal * 2;
    while (remaining-- > 0) {
        let best = 1,
            choice = -1;
        for (let i = 0; i < count; i++) {
            const span = bytes[offset + 2 * i + 1] - bytes[offset + 2 * i];
            if (span <= 0) continue;
            const step = span / ((1 << bits[i]) - 1);
            if (step > best) {
                best = step;
                choice = i;
            }
        }
        if (choice < 0) break;
        bits[choice]++;
    }
    return normal;
}

function endpoints(planes: Uint16Array, bytes: Uint8Array, offset: number, count: number) {
    for (let i = 0; i < count; i++) {
        let low = 255,
            high = 0;
        const start = i * 16;
        for (let j = start; j < start + 16; j++) {
            low = Math.min(low, planes[j]);
            high = Math.max(high, planes[j]);
        }
        let binary = low !== high;
        for (let j = start; binary && j < start + 16; j++)
            binary = planes[j] === low || planes[j] === high;
        bytes[offset++] = binary ? high : low;
        bytes[offset++] = binary ? low : high;
    }
}

// Fold the back hemisphere as well. This retains steep relief, creases
// and negative Z directions without taking a square root of 1-x²-y².
function project(rgb: Uint8Array, k: number, planes: Uint16Array, i: number, center: number) {
    let x = rgb[k] - 127.5,
        y = rgb[k + 1] - 127.5;
    const z = rgb[k + 2] - 127.5;
    const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
    x /= l1;
    y /= l1;
    if (z < 0) {
        const t = -z / l1;
        x += x < 0 ? -t : t;
        y += y < 0 ? -t : t;
    }
    planes[i] = Math.round(center + x * (x < 0 ? center : center - 1));
    planes[i + 16] = Math.round(center + y * (y < 0 ? center : center - 1));
}

function unproject(planes: Uint16Array, i: number, center: number, rgb: Uint8Array, k: number) {
    let x = planes[i] - center,
        y = planes[i + 16] - center;
    x /= x < 0 ? center : center - 1;
    y /= y < 0 ? center : center - 1;
    const z = 1 - Math.abs(x) - Math.abs(y);
    if (z < 0) {
        x += x < 0 ? -z : z;
        y += y < 0 ? -z : z;
    }
    const scale = 127.5 / Math.sqrt(x * x + y * y + z * z);
    rgb[k] = Math.round(127.5 + x * scale);
    rgb[k + 1] = Math.round(127.5 + y * scale);
    rgb[k + 2] = Math.round(127.5 + z * scale);
}

export function encodeBlocks(maps: RasterMaps, bytes: Uint8Array) {
    const { size, base, orm, normal, height } = maps;
    const count = height ? 7 : 6;
    const planes = new Uint16Array(16 * (count + 2)),
        bits = new Uint8Array(count + 2);
    let offset = 0;
    for (let y = 0; y < size; y += 4)
        for (let x = 0; x < size; x += 4) {
            const start = y * size + x;
            for (let t = 0; t < 16; t++) {
                const pixel = start + (t >> 2) * size + (t & 3);
                for (let c = 0; c < 3; c++) {
                    planes[c * 16 + t] = base[pixel * 3 + c];
                    planes[48 + c * 16 + t] = orm[pixel * 3 + c];
                }
                if (height) planes[96 + t] = height[pixel];
            }
            endpoints(planes, bytes, offset, count);
            const center = 1 << (layout(bytes, offset, count, bits) - 1);
            for (let t = 0; t < 16; t++) {
                const pixel = start + (t >> 2) * size + (t & 3);
                project(normal, pixel * 3, planes, count * 16 + t, center);
            }
            let at = offset + 2 * count;
            for (let c = 0; c < count + 2; c++) {
                const width = bits[c];
                if (!width) continue;
                const low = c < count ? bytes[offset + 2 * c] : 0,
                    span = c < count ? bytes[offset + 2 * c + 1] - low : 0;
                const levels = (1 << width) - 1;
                let packed = 0,
                    used = 0;
                for (let j = 16 * c; j < 16 * c + 16; j++) {
                    const index =
                        c < count ? Math.round(((planes[j] - low) * levels) / span) : planes[j];
                    packed |= index << used;
                    used += width;
                    while (used >= 8) {
                        bytes[at++] = packed;
                        packed >>>= 8;
                        used -= 8;
                    }
                }
            }
            offset += blockLength(count);
        }
}

export function decodeBlocks(
    size: number,
    credit: string,
    withHeight: boolean,
    bytes: Uint8Array
): RasterMaps {
    const pixels = size * size;
    const base = new Uint8Array(pixels * 3),
        orm = new Uint8Array(pixels * 3),
        normal = new Uint8Array(pixels * 3);
    const height = withHeight ? new Uint8Array(pixels) : undefined;
    const count = withHeight ? 7 : 6;
    const planes = new Uint16Array(16 * (count + 2)),
        bits = new Uint8Array(count + 2);
    let offset = 0;
    for (let y = 0; y < size; y += 4)
        for (let x = 0; x < size; x += 4) {
            const center = 1 << (layout(bytes, offset, count, bits) - 1);
            let at = offset + 2 * count;
            for (let c = 0; c < count + 2; c++) {
                const low = c < count ? bytes[offset + 2 * c] : 0,
                    span = c < count ? bytes[offset + 2 * c + 1] - low : 0;
                const width = bits[c],
                    levels = (1 << width) - 1;
                if (!width) {
                    planes.fill(low, 16 * c, 16 * c + 16);
                    continue;
                }
                let packed = 0,
                    used = 0;
                for (let j = 16 * c; j < 16 * c + 16; j++) {
                    while (used < width) {
                        packed |= bytes[at++] << used;
                        used += 8;
                    }
                    const index = packed & levels;
                    packed >>>= width;
                    used -= width;
                    planes[j] = c < count ? low + Math.round((index * span) / levels) : index;
                }
            }
            const start = y * size + x;
            for (let t = 0; t < 16; t++) {
                const pixel = start + (t >> 2) * size + (t & 3);
                for (let c = 0; c < 3; c++) {
                    base[pixel * 3 + c] = planes[c * 16 + t];
                    orm[pixel * 3 + c] = planes[48 + c * 16 + t];
                }
                if (height) height[pixel] = planes[96 + t];
                unproject(planes, count * 16 + t, center, normal, pixel * 3);
            }
            offset += blockLength(count);
        }
    return { size, credit, base, orm, normal, ...(height ? { height } : {}) };
}
