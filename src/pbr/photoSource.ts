import { check, only } from '../checks.ts';
import { photoMaps, validatePhotoOptions, type PhotoOptions } from './photo/index.ts';
import { validateChunks, encodeChunks, decodeChunks } from './raster/chunks.ts';
import { rasterCredit, checkCredit, type RasterMaps } from './raster/index.ts';

/** Self-contained, editable RGB8 source. Preserve the uncorrected sample, not
 * the particular height, normal and ORM inferred from it on first import. */
export type PhotoSource = {
    size: number;
    credit: string;
    data: string[];
    options: PhotoOptions;
};

export function validatePhoto(value: unknown): asserts value is PhotoSource {
    only(value, 'size credit data options', 'photo texture');
    const v = value as PhotoSource;
    check([64, 128, 256, 512].includes(v.size), 'photo size');
    checkCredit(v.credit);
    validateChunks(v.data, v.size * v.size * 3);
    validatePhotoOptions(v.options);
}

export function encodePhoto(
    source: Pick<RasterMaps, 'size' | 'base' | 'credit'>,
    options: PhotoOptions = {}
): PhotoSource {
    only(source, 'size credit base', 'photo source');
    const { size, base } = source;
    check([64, 128, 256, 512].includes(size), 'photo size');
    check(base instanceof Uint8Array && base.byteLength === size * size * 3, 'photo RGB bytes');
    const credit = rasterCredit(source.credit);
    validatePhotoOptions(options);
    return { size, credit, data: encodeChunks(base), options: { ...options } };
}

export function developPhoto(value: PhotoSource): RasterMaps {
    validatePhoto(value);
    const { size, credit, data, options } = value;
    return photoMaps({ size, credit, base: decodeChunks(data, size * size * 3) }, options);
}
