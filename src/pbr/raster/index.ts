import { check, only } from '../../checks.ts';
import { compactBytes, encodeBlocks, decodeBlocks } from './blocks.ts';
import { encodeChunks, decodeChunks, validateChunks, extraBytes } from './chunks.ts';
import type { Raster, RasterMaps, RasterOptions } from './types.ts';

export type { Raster, RasterMaps, RasterOptions } from './types.ts';

const budget = 2_000_000;

function checkSize(size: number) {
    check([64, 128, 256, 512].includes(size), 'raster size');
}

export function checkCredit(text: string) {
    check(
        typeof text === 'string' &&
            text.length > 0 &&
            text.length <= 240 &&
            text === text.trim() &&
            !/[\/\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) &&
            !/(?:[a-z][a-z0-9+.-]*:\S|\bwww\.)/i.test(text),
        'raster needs a short plain credit without links or file paths'
    );
}

function bytes({ size, mode, height }: Raster) {
    return mode === 'lossless' ? size * size * (height ? 10 : 9) : compactBytes(size, height);
}

export function validateRaster(data: unknown): asserts data is Raster {
    only(data, 'size credit mode height data', 'raster');
    const value = data as Raster;
    checkSize(value.size);
    checkCredit(value.credit);
    check(value.mode === 'lossless' || value.mode === 'compact', 'raster mode');
    check(value.mode !== 'lossless' || value.size <= 256, 'lossless rasters must be at most 256');
    check(typeof value.height === 'boolean', 'raster height flag');
    validateChunks(value.data, bytes(value));
}

function plane(value: unknown, length: number) {
    check(value instanceof Uint8Array && value.byteLength === length, 'raster channel bytes');
}

/** Exact planes by default. Only an explicit compact or auto choice can
 * discard precision. The budget counts this raster object in UTF-8 JSON. */
export function rasterCredit(value: string) {
    check(typeof value === 'string' && value.length <= 240, 'raster credit');
    const credit = value.replace(
        /^Poly Haven · CC0 · https:\/\/polyhaven\.com\/a\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,80})$/,
        'Poly Haven · CC0 · $1'
    );
    checkCredit(credit);
    return credit;
}

export function encodeRaster(maps: RasterMaps, options: RasterOptions = {}): Raster {
    only(maps, 'size credit base orm normal height', 'raster maps');
    only(options, 'mode maxBytes', 'raster options');
    const { size, base, orm, normal, height } = maps;
    checkSize(size);
    const pixels = size * size;
    for (const map of [base, orm, normal]) plane(map, 3 * pixels);
    if (height !== undefined) plane(height, pixels);
    const credit = rasterCredit(maps.credit);
    const { mode = 'lossless', maxBytes = budget } = options;
    check(mode === 'auto' || mode === 'compact' || mode === 'lossless', 'raster mode');
    check(
        Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= budget,
        'raster byte budget'
    );
    const raster: Raster = {
        size,
        credit,
        mode: mode === 'auto' ? 'lossless' : mode,
        height: height !== undefined,
        data: [],
    };
    const estimate = () =>
        new TextEncoder().encode(JSON.stringify(raster)).length + extraBytes(bytes(raster));
    if (mode === 'auto' && estimate() > maxBytes) raster.mode = 'compact';
    check(estimate() <= maxBytes, 'raster exceeds byte budget, choose compact or a smaller size');
    const result = new Uint8Array(bytes(raster));
    if (raster.mode === 'lossless') {
        result.set(base);
        result.set(orm, 3 * pixels);
        result.set(normal, 6 * pixels);
        if (height) result.set(height, 9 * pixels);
    } else encodeBlocks(maps, result);
    raster.data = encodeChunks(result);
    return raster;
}

export function decodeRaster(raster: Raster): RasterMaps {
    validateRaster(raster);
    const { size, credit, height, data, mode } = raster;
    const input = decodeChunks(data, bytes(raster));
    if (mode === 'compact') return decodeBlocks(size, credit, height, input);
    const rgb = 3 * size * size;
    return {
        size,
        credit,
        base: input.slice(0, rgb),
        orm: input.slice(rgb, 2 * rgb),
        normal: input.slice(2 * rgb, 3 * rgb),
        ...(height ? { height: input.slice(3 * rgb) } : {}),
    };
}
