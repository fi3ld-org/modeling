import { check, MAX_PROJECT_BYTES, numbers, only } from './checks.ts';
import { dimensions, pngChecksum } from './imageHeader.ts';
import { checkCredit, rasterCredit } from './pbr/raster/index.ts';
import { decodeChunks, encodeChunks, extraBytes, validateChunks } from './pbr/raster/chunks.ts';

const edges = [64, 128, 256, 512, 1024, 2048, 4096] as const;
export type ImageSize = (typeof edges)[number];
export function checkImageSize(size: number): asserts size is ImageSize {
    check(edges.includes(size as ImageSize), 'image size');
}

export type ImagePlane = {
    mimeType: 'image/png' | 'image/jpeg';
    bytes: number;
    data: string[];
};

type Channels<T> = {
    /** Longest edge in the player. Original images retain their own dimensions. */
    size: number;
    credit: string;
    base: T;
    alpha?: boolean;
    normal?: T;
    orm?: T;
    height?: T;
    /** A separate red-channel occlusion map overrides the red channel of ORM. */
    ao?: T;
    occlusion?: number;
};

export type ImageSource = { kind: 'image' } & Channels<ImagePlane>;
export type ImageMaps = Channels<Uint8Array>;
export const IMAGE_PIXEL_LIMIT = 64 * 1024 * 1024;
const fields = 'size credit base normal orm height ao alpha occlusion';
const planes = ['base', 'normal', 'orm', 'height', 'ao'] as const;

function inspect(bytes: Uint8Array, mimeType: ImagePlane['mimeType']) {
    const [width, height] = dimensions(bytes, mimeType);
    check(
        width > 0 && height > 0 && width <= 4096 && height <= 4096,
        'image dimensions (max 4096)'
    );
    // Reject partial transfers before the player sees them. The player also
    // requires a successful codec decode before replacing the current scene.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (mimeType === 'image/png') {
        let payload = false;
        for (let i = 8; ; ) {
            check(i + 12 <= bytes.length, 'PNG chunk');
            const start = i;
            const type = view.getUint32(i + 4);
            const length = view.getUint32(i);
            i += 12 + length;
            check(i <= bytes.length && (start === 8 || type !== 0x49484452), 'PNG chunk length');
            check(
                view.getUint32(i - 4) === pngChecksum(bytes.subarray(start + 4, i - 4)),
                'PNG checksum'
            );
            if (type === 0x49444154 && length) payload = true;
            if (type === 0x49454e44) {
                check(payload && !length && i === bytes.length, 'PNG image data');
                break;
            }
        }
    } else {
        check(view.getUint16(bytes.length - 2) === 0xffd9, 'JPEG end marker');
    }
    return width * height;
}

function settings(value: ImageSource | ImageMaps) {
    checkImageSize(value.size);
    if ('alpha' in value) check(typeof value.alpha === 'boolean', 'image alpha');
    if ('occlusion' in value) {
        check(value.ao || value.orm, 'occlusion requires an image map');
        numbers(value.occlusion, 0, 1, 'image occlusion');
    }
    check(value.base, 'image base');
}

/** Keep encoded bytes in the document. No intermediate RGBA copy or
 * platform decoder is required by the compiler or the glTF exporter. */
export function encodeImage(input: ImageMaps): ImageSource {
    only(input, fields, 'image maps');
    settings(input);
    let remaining = MAX_PROJECT_BYTES,
        pixels = 0;
    function encode(bytes: Uint8Array): ImagePlane {
        check(bytes instanceof Uint8Array && bytes.length, 'image bytes');
        check((remaining -= extraBytes(bytes.length)) >= 0, 'image byte budget');
        const mimeType = bytes[0] === 137 ? 'image/png' : 'image/jpeg';
        pixels += inspect(bytes, mimeType);
        check(pixels <= IMAGE_PIXEL_LIMIT, 'image pixel budget');
        return { mimeType, bytes: bytes.length, data: encodeChunks(bytes) };
    }
    const { size, credit, base, alpha, normal, orm, height, ao, occlusion } = input;
    return {
        kind: 'image',
        size,
        credit: rasterCredit(credit),
        base: encode(base),
        ...(alpha !== undefined && { alpha }),
        ...(normal !== undefined && { normal: encode(normal) }),
        ...(orm !== undefined && { orm: encode(orm) }),
        ...(height !== undefined && { height: encode(height) }),
        ...(ao !== undefined && { ao: encode(ao) }),
        ...(occlusion !== undefined && { occlusion }),
    };
}

export function validateImage(value: ImageSource) {
    only(value, 'kind ' + fields, 'image texture');
    check(value.kind === 'image', 'image kind');
    settings(value);
    checkCredit(value.credit);
    let pixels = 0,
        remaining = MAX_PROJECT_BYTES;
    for (const key of planes) {
        if (!(key in value)) continue;
        const plane = value[key]!;
        only(plane, 'mimeType data bytes', 'image plane');
        const { mimeType, bytes, data } = plane;
        check(mimeType === 'image/png' || mimeType === 'image/jpeg', 'image format');
        check(
            Number.isSafeInteger(bytes) && bytes > 0 && (remaining -= extraBytes(bytes)) >= 0,
            'image byte budget'
        );
        validateChunks(data, bytes);
        pixels += inspect(decodeChunks(data, bytes), mimeType);
        check(pixels <= IMAGE_PIXEL_LIMIT, 'image pixel budget');
    }
    return pixels;
}
