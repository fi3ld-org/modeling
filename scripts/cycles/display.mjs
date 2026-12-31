import { crc32, deflateSync } from 'node:zlib';
import { readFrame } from './exr.mjs';

// SDR, with the default white levels from the player. Matrix coefficients
// and transfer curves adapted from Godot 4.7. See Godot.md for attribution.
const pivot = 0.18;
const shoulder = 0.82;
const toe = (1 / pivot - 1) * pivot ** 1.25;
const slope = 1.25 * shoulder;
const width = slope * ((16.29 - pivot) / shoulder) ** 2;
function agx(v) {
    if (v < pivot) {
        const p = v ** 1.25;
        return p / (p + toe);
    }
    const s = v - pivot;
    const rise = s * slope;
    return Math.min(1, pivot + (rise * (1 + s / width)) / (1 + rise / shoulder));
}
function film(v) {
    const square = 0.88 * v * v;
    return (square + 0.06 * v + 0.002) / (square + 0.6 * v + 0.06) - 1 / 30;
}
function aces(v) {
    return ((v + 0.0245786) * v - 0.000090537) / ((0.983729 * v + 0.432951) * v + 0.238081);
}
const acesWhite = aces(1.8);
const white = film(1);

function code(v) {
    if (v <= 0) return 0;
    if (v >= 1) return 255;
    return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
}

// The rounded sRGB code is monotone. An interval with identical endpoint
// codes is exact throughout. At a rounding boundary use the original curve.
const bins = 32768;
const codes = new Uint8Array(bins + 1);
for (let i = 0; i <= bins; ++i) codes[i] = code(i / bins);
function quantize(v) {
    if (v > 0 && v < 1) {
        const i = Math.floor(v * bins);
        if (codes[i] === codes[i + 1]) return codes[i];
    }
    return code(v);
}

export function displayPixel(out, offset, tone, r, g, b) {
    if (!Number.isFinite(r + g + b)) throw new Error('Non-finite light in EXR output');
    r = Math.max(0, r);
    g = Math.max(0, g);
    b = Math.max(0, b);
    switch (tone) {
        case 'agx': {
            const x = agx(0.544814746 * r + 0.373787398 * g + 0.081397855 * b);
            const y = agx(0.140416948 * r + 0.754137555 * g + 0.105445497 * b);
            const z = agx(0.08881042 * r + 0.178871756 * g + 0.732317824 * b);
            r = 1.964887412 * x - 0.855988496 * y - 0.108898916 * z;
            g = -0.299313365 * x + 1.326397965 * y - 0.0270846 * z;
            b = -0.164352743 * x - 0.238183969 * y + 1.402536712 * z;
            break;
        }
        case 'aces': {
            const x = aces(1.8 * (0.59719 * r + 0.35458 * g + 0.04823 * b)) / acesWhite;
            const y = aces(1.8 * (0.076 * r + 0.90834 * g + 0.01566 * b)) / acesWhite;
            const z = aces(1.8 * (0.0284 * r + 0.13383 * g + 0.83777 * b)) / acesWhite;
            r = 1.60475 * x - 0.53108 * y - 0.07367 * z;
            g = -0.10208 * x + 1.10813 * y - 0.00605 * z;
            b = -0.00327 * x - 0.07276 * y + 1.07602 * z;
            break;
        }
        case 'filmic':
            r = film(r) / white;
            g = film(g) / white;
            b = film(b) / white;
            break;
        // The modified Reinhard curve reduces to linear when white is one.
        case 'linear':
        case 'reinhard':
            break;
        default:
            throw new Error('Unsupported display tone');
    }
    out[offset] = quantize(r);
    out[offset + 1] = quantize(g);
    out[offset + 2] = quantize(b);
}

function chunk(tag, data = Buffer.alloc(0)) {
    const header = Buffer.alloc(8),
        checksum = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    header.write(tag, 4, 'ascii');
    checksum.writeUInt32BE(crc32(data, crc32(header.subarray(4))));
    return [header, data, checksum];
}

export function displayPng(exr, width, height, tone) {
    const stride = 1 + 3 * width;
    let raw;
    readFrame(exr, width, height, (y, row) => {
        raw ??= Buffer.alloc(height * stride);
        const start = y * stride + 1;
        // A raw EXR block can start at any byte offset, including on a
        // big-endian host. Keep one bounded little-endian view per row.
        const values = new DataView(row.buffer, row.byteOffset, row.byteLength);
        const channel = width * 4;
        for (let x = 0; x < width; x++) {
            displayPixel(
                raw,
                start + 3 * x,
                tone,
                values.getFloat32(3 * channel + x * 4, true),
                values.getFloat32(2 * channel + x * 4, true),
                values.getFloat32(channel + x * 4, true)
            );
        }
        // Sub filter is inexpensive for stills and compresses smooth gradients.
        raw[start - 1] = 1;
        for (let end = start + 3 * width - 1; end >= start + 3; end--) raw[end] -= raw[end - 3];
    });
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        ...chunk('IHDR', ihdr),
        ...chunk('sRGB', Buffer.from([0])),
        ...chunk('IDAT', deflateSync(raw, { level: 3 })),
        ...chunk('IEND'),
    ]);
}
