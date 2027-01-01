import { check, only } from './checks.ts';
import { rasterCredit, checkCredit } from './pbr/raster/index.ts';
import { encodeChunks, validateChunks, decodeChunks } from './pbr/raster/chunks.ts';

/** Lat-long 2:1, top to bottom, linear Radiance RGBE (one exponent per pixel).
 * Embedding the original channels keeps the same sky for real-time and stills. */
export type Panorama = {
    width: 128 | 256 | 512 | 1024;
    credit: string;
    data: string[];
};

function length(width: number) {
    check([128, 256, 512, 1024].includes(width), 'panorama width');
    return 2 * width * width;
}

export function encodePanorama(input: {
    width: Panorama['width'];
    height: number;
    rgbe: Uint8Array;
    credit: string;
}): Panorama {
    only(input, 'width height rgbe credit', 'panorama source');
    const { width, height, rgbe, credit } = input;
    check(
        height === width / 2 && rgbe instanceof Uint8Array && rgbe.length === length(width),
        'panorama shape'
    );
    return { width, credit: rasterCredit(credit), data: encodeChunks(rgbe) };
}

export function validatePanorama(value: unknown): asserts value is Panorama {
    only(value, 'width credit data', 'panorama');
    const image = value as Panorama;
    checkCredit(image.credit);
    validateChunks(image.data, length(image.width));
}

export function decodePanorama(value: Panorama) {
    validatePanorama(value);
    const { width, credit, data } = value;
    return { width, height: width / 2, credit, rgbe: decodeChunks(data, length(width)) };
}

// Radiance uses M * 2^(E-136). RGB9E5 uses M * 2^(E-24), with nine bits
// per mantissa and five shared exponent bits. Clamp outliers before scaling.
const scales = Array.from({ length: 256 }, (_, e) => {
    const exponent = Math.max(0, Math.min(31, e - 113));
    return { exponent, scale: e === 0 ? 0 : 2 ** (e - exponent - 112) };
});
export function packedSky(image: Panorama): Uint8Array {
    const { rgbe } = decodePanorama(image);
    const packed = new DataView(rgbe.buffer);
    for (let i = 0; i < rgbe.length; i += 4) {
        const { exponent, scale } = scales[rgbe[i + 3]];
        const r = Math.min(511, Math.round(rgbe[i] * scale));
        const g = Math.min(511, Math.round(rgbe[i + 1] * scale));
        const b = Math.min(511, Math.round(rgbe[i + 2] * scale));
        packed.setUint32(i, r | (g << 9) | (b << 18) | (exponent << 27), true);
    }
    return rgbe;
}
