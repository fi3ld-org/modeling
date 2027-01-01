import { check, MAX_PROJECT_BYTES } from '../checks.ts';
import { at, index, integer } from './reader.ts';
import type { Glb } from './reader.ts';
import type { ImportGlbOptions } from './types.ts';
import { extraBytes } from '../pbr/raster/chunks.ts';
import { dimensions } from '../imageHeader.ts';

export function images(doc: Glb, { size = 128, decodeImage }: ImportGlbOptions) {
    const images = doc.list('images', 512);
    const cache = new Map<number, Uint8Array>();
    const formats = new Map<number, string>();
    let pixelBudget = 64 * 1024 * 1024,
        outputBudget = 8 * 1024 * 1024,
        inputBudget = 64 * 1024 * 1024;
    function resolve(ref: unknown) {
        const id = index(images, ref, 'image');
        const image = at(images, id, 'image');
        check(
            image.uri === undefined,
            'GLB external images are not supported. Embed the images or omit textures'
        );
        const mimeType = image.mimeType;
        check(
            mimeType === 'image/jpeg' || mimeType === 'image/png',
            'GLB image must be PNG or JPEG'
        );
        const view = integer(image.bufferView, 0, 8191, 'image view');
        check(
            !formats.has(view) || formats.get(view) === mimeType,
            'GLB conflicting image formats'
        );
        formats.set(view, mimeType);
        return { id, view, mimeType } as const;
    }
    async function read(info: ReturnType<typeof resolve>) {
        const existing = cache.get(info.view);
        if (existing) return existing;
        check(
            decodeImage,
            'GLB embedded textures need a decodeImage hook or explicit textures: omit'
        );
        const bytes = doc.image(info.view);
        check((inputBudget -= bytes.length) >= 0, 'GLB image byte budget');
        const [w, h] = dimensions(bytes, info.mimeType);
        check(
            w > 0 &&
                h > 0 &&
                w <= 8192 &&
                h <= 8192 &&
                w * h <= 16 * 1024 * 1024 &&
                (pixelBudget -= w * h) >= 0 &&
                (outputBudget -= size * size) >= 0,
            'GLB decoded image budget'
        );
        const result = await decodeImage({
            bytes: bytes.slice(),
            mimeType: info.mimeType,
            index: info.id,
            size,
        });
        check(
            result instanceof Uint8Array && result.length === size * size * 4,
            'GLB decoder must return square RGBA8 pixels'
        );
        const pixels = new Uint8Array(result);
        cache.set(info.view, pixels);
        return pixels;
    }
    // Count each copy saved, even when two materials reuse only a subset
    // of the same input maps. Bound allocation before encoding their chunks.
    let available = MAX_PROJECT_BYTES;
    function original(info: ReturnType<typeof resolve>) {
        const bytes = doc.image(info.view);
        check((available -= extraBytes(bytes.length)) >= 0, 'GLB original image byte budget');
        const [width, height] = dimensions(bytes, info.mimeType);
        check((pixelBudget -= width * height) >= 0, 'GLB original image pixel budget');
        return bytes;
    }
    return { resolve, read, original };
}
