import { check } from '../checks.ts';
import { at, index, integer } from './reader.ts';
import type { Glb } from './reader.ts';
import type { GlbImage, ImportGlbOptions } from './types.ts';

/** Guard the decode hook with declared dimensions from the embedded
 * header. The host decoder must enforce its own allocation limits too. */
function dimensions(bytes: Uint8Array, mime: GlbImage['mimeType']) {
    const b = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (mime === 'image/png') {
        check(
            bytes.length >= 33 &&
                b.getUint32(0) === 0x89504e47 &&
                b.getUint32(4) === 0x0d0a1a0a &&
                b.getUint32(8) === 13 &&
                b.getUint32(12) === 0x49484452,
            'GLB PNG header'
        );
        return [b.getUint32(16), b.getUint32(20)];
    }
    check(bytes.length >= 4 && b.getUint16(0) === 0xffd8, 'GLB JPEG header');
    for (let i = 2, k = 0; i + 4 <= bytes.length && k < 4096; k++) {
        check(bytes[i++] === 255, 'GLB JPEG segment');
        while (bytes[i] === 255) i++;
        check(i + 3 <= bytes.length, 'GLB JPEG header length');
        const code = bytes[i++],
            size = b.getUint16(i);
        check(
            size >= 2 && i + size <= bytes.length && code !== 0xda && code !== 0xd9,
            'GLB JPEG segment length'
        );
        if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
            check(size >= 8, 'GLB JPEG frame header');
            return [b.getUint16(i + 5), b.getUint16(i + 3)];
        }
        i += size;
    }
    throw new RangeError('GLB JPEG has no supported frame header');
}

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
    return { resolve, read };
}
