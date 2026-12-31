import { check, numbers, only } from '../../checks.ts';
import { normalFromHeight } from '../index.ts';
import { rasterCredit, type RasterMaps } from '../raster/index.ts';
import { removeLighting } from './delight.ts';
import { estimateHeight, grainRoughness, lightness, visibility } from './estimate.ts';
import { periodicTile } from './periodic.ts';
import { balance } from './seams.ts';

export type PhotoOptions = {
    /** Border fraction per side (minimum two texels when active). Zero disables edge correction. */
    seam?: number;
    /** Match a repeat by overlapping up to 25% per axis. Replaces seam correction. */
    periodic?: boolean;
    /** Fraction of estimated broad shading removed from base color only. Defaults to zero. */
    delight?: number;
    /** Which tones to raise. */
    direction?: 'light' | 'dark';
    /** Signed height range is scaled before normal and visibility estimation. */
    contrast?: number;
    /** Fraction of broad illumination removed from the height estimate. */
    detail?: number;
    /** Depth relative to the width of the tile, in units of 2.5%. */
    relief?: number;
    occlusion?: number;
    /** A specified value replaces the fine-grain roughness estimate. */
    roughness?: number;
    /** Always authored, defaulting to a dielectric. */
    metallic?: number;
};

export function validatePhotoOptions(value: unknown): asserts value is PhotoOptions {
    only(
        value,
        'seam periodic delight direction contrast relief detail occlusion roughness metallic',
        'photo options'
    );
    const options = value as PhotoOptions;
    if ('direction' in options)
        check(options.direction === 'light' || options.direction === 'dark', 'photo direction');
    if ('seam' in options) numbers(options.seam, 0, 0.25, 'photo seam');
    if ('periodic' in options) check(typeof options.periodic === 'boolean', 'photo periodic');
    for (const key of [
        'delight',
        'contrast',
        'relief',
        'detail',
        'occlusion',
        'roughness',
        'metallic',
    ] as const) {
        if (key in options)
            numbers(
                options[key],
                0,
                key === 'contrast' || key === 'relief' ? 3 : 1,
                'photo ' + key
            );
    }
}

/**
 * Estimate material detail from one sRGB color tile. Height, normals, AO
 * and inferred roughness are heuristics. Neither depth nor the material
 * class can be recovered uniquely from an uncalibrated photograph.
 */
export function photoMaps(
    source: Pick<RasterMaps, 'size' | 'base' | 'credit'>,
    options: PhotoOptions = {}
): RasterMaps {
    only(source, 'size base credit', 'photo source');
    validatePhotoOptions(options);
    const { size } = source;
    check([64, 128, 256, 512].includes(size), 'photo size');
    check(
        source.base instanceof Uint8Array && source.base.byteLength === size * size * 3,
        'photo RGB bytes'
    );
    const credit = rasterCredit(source.credit);
    const {
        seam = 0.125,
        periodic = false,
        delight = 0,
        direction = 'light',
        contrast = 1,
        detail = 0.65,
        relief = 1,
        occlusion = 0.7,
        roughness,
        metallic = 0,
    } = options;
    // Keep relief and roughness estimates independent of color correction.
    const tile = periodic ? periodicTile(source.base, size) : balance(source.base, size, seam);
    const light = lightness(tile);
    let base = tile;
    if (delight)
        base = periodic
            ? removeLighting(tile, size, delight, false)
            : balance(removeLighting(source.base, size, delight, !!seam), size, seam);
    const height = estimateHeight(
        light,
        size,
        direction === 'light' ? contrast : -contrast,
        detail
    );
    const ao = visibility(height, size, relief, occlusion);
    const grain = roughness === undefined ? grainRoughness(light, size) : undefined;
    const orm = new Uint8Array(base.length);
    for (let i = 0; i < height.length; i++) {
        orm[3 * i] = ao[i];
        orm[3 * i + 1] = Math.round(255 * (grain ? grain[i] : roughness!));
        orm[3 * i + 2] = Math.round(255 * metallic);
    }
    return { size, credit, base, height, orm, normal: normalFromHeight(height, size, relief) };
}
