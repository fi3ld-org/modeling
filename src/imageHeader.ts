import { check } from './checks.ts';

/** Guard the decode hook with declared dimensions from the embedded
 * header. The host decoder must enforce its own allocation limits too. */
export function dimensions(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg') {
    const b = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (mime === 'image/png') {
        check(
            bytes.length >= 33 &&
                b.getUint32(0) === 0x89504e47 &&
                b.getUint32(4) === 0x0d0a1a0a &&
                b.getUint32(8) === 13 &&
                b.getUint32(12) === 0x49484452,
            'PNG header'
        );
        return [b.getUint32(16), b.getUint32(20)];
    }
    check(bytes.length >= 4 && b.getUint16(0) === 0xffd8, 'JPEG header');
    let frame: number[] | undefined;
    for (let i = 2, k = 0; i + 4 <= bytes.length && k < 4096; k++) {
        check(bytes[i++] === 255, 'JPEG segment');
        while (bytes[i] === 255) i++;
        check(i + 3 <= bytes.length, 'JPEG header length');
        const code = bytes[i++],
            size = b.getUint16(i);
        check(size >= 2 && i + size <= bytes.length && code !== 0xd9, 'JPEG segment length');
        if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
            check(!frame && size >= 11 && size === 8 + 3 * bytes[i + 7], 'JPEG frame header');
            frame = [b.getUint16(i + 5), b.getUint16(i + 3)];
        }
        if (code === 0xda) {
            check(frame && size >= 8 && i + size + 2 < bytes.length, 'JPEG scan');
            return frame;
        }
        i += size;
    }
    throw new RangeError('JPEG has no supported frame header');
}

// PNG checksums cover the type and payload. The same table serves stored
// originals and generated glTF images.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value;
});
export function pngChecksum(data: Uint8Array) {
    let crc = -1;
    for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
    return ~crc >>> 0;
}
