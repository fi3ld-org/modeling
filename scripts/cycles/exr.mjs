import { inflateSync } from 'node:zlib';

// Read only our renderer's flat, origin-zero RGBA float scanlines, with
// ZIP, ZIPS or no compression. The image is produced in a private directory.
// File layout: https://openexr.com/en/latest/OpenEXRFileLayout.html
function expect(ok) {
    if (!ok) throw new Error('Inconsistent standalone Cycles EXR');
}

function header(bytes, width, height) {
    // Blender may set the long-name flag even for plain RGBA plates.
    // Tiled, deep and multipart streams still require a different layout.
    const version = bytes.readUInt32LE(4);
    expect(bytes.readUInt32LE(0) === 20000630 && (version === 2 || version === 0x402));
    const maxName = version === 2 ? 31 : 255;
    const attrs = new Map();
    let offset = 8;
    const word = () => {
        const end = bytes.indexOf(0, offset);
        expect(end >= offset && end - offset <= maxName);
        const text = bytes.toString('latin1', offset, end);
        offset = end + 1;
        return text;
    };
    for (let name = word(); name; name = word()) {
        const tag = word();
        const length = bytes.readUInt32LE(offset);
        offset += 4;
        expect(offset + length <= Math.min(bytes.length, 65536) && !attrs.has(name));
        attrs.set(name, { tag, data: bytes.subarray(offset, offset + length) });
        offset += length;
    }
    const attr = (name, tag, size) => {
        const field = attrs.get(name);
        expect(field?.tag === tag && field.data.length === size);
        return field.data;
    };
    const rect = attr('dataWindow', 'box2i', 16);
    expect(
        rect.readBigUInt64LE(0) === 0n &&
            rect.readInt32LE(8) === width - 1 &&
            rect.readInt32LE(12) === height - 1
    );
    expect(attr('lineOrder', 'lineOrder', 1)[0] === 0);
    const channels = attr('channels', 'chlist', 73);
    for (let i = 0; i < 4; i++) {
        const at = i * 18;
        expect(channels[at] === 'ABGR'.charCodeAt(i) && channels[at + 1] === 0);
        // Full floats, no chroma subsampling.
        expect(
            channels.readInt32LE(at + 2) === 2 &&
                channels.readUInt32LE(at + 10) === 1 &&
                channels.readUInt32LE(at + 14) === 1
        );
    }
    expect(channels[72] === 0);
    const kind = attr('compression', 'compression', 1)[0];
    expect([0, 2, 3].includes(kind));
    return { offset, lines: kind === 3 ? 16 : 1, compressed: kind !== 0 };
}

function unpack(source, expected, compressed) {
    // Writers leave incompressible blocks in their original representation.
    if (source.length === expected) return source;
    expect(compressed && source.length > 0 && source.length < expected);
    const packed = inflateSync(source, { maxOutputLength: expected });
    expect(packed.length === expected);
    // Undo prediction directly into the even then odd bytes. Carry the last
    // value across halves. Buffer stores wrap to a byte at each step.
    const result = Buffer.allocUnsafe(expected);
    let value = 128,
        i = 0;
    for (let parity = 0; parity < 2; parity++) {
        for (let j = parity; j < expected; j += 2) {
            value += packed[i++] - 128;
            result[j] = value;
        }
    }
    return result;
}

// Consume one scanline at a time. Avoid another whole-image float copy.
export function readFrame(bytes, width, height, consume) {
    expect(
        Number.isInteger(width) &&
            Number.isInteger(height) &&
            width > 0 &&
            height > 0 &&
            width <= 8192 &&
            height <= 8192 &&
            width * height <= 16_777_216
    );
    const { offset, lines, compressed } = header(bytes, width, height);
    const entries = Math.ceil(height / lines);
    let next = offset + entries * 8;
    for (let i = 0; i < entries; i++) {
        const at = Number(bytes.readBigUInt64LE(offset + 8 * i));
        const first = i * lines,
            count = Math.min(lines, height - first);
        expect(at === next && bytes.readInt32LE(at) === first);
        const length = bytes.readUInt32LE(at + 4);
        next = at + 8 + length;
        expect(next <= bytes.length);
        const pixels = unpack(bytes.subarray(at + 8, next), width * count * 16, compressed);
        for (let y = 0; y < count; y++) {
            const start = y * width * 16;
            consume(first + y, pixels.subarray(start, start + width * 16));
        }
    }
    expect(next === bytes.length);
}

// An EXR export still has to validate the entire image. Scan linear RGB
// directly so that it does not allocate and compress a discarded preview.
export function validateFrame(bytes, width, height) {
    readFrame(bytes, width, height, (_, row) => {
        const values = new DataView(row.buffer, row.byteOffset, row.byteLength);
        for (let i = width * 4; i < row.byteLength; i += 4) {
            if (!Number.isFinite(values.getFloat32(i, true)))
                throw new Error('Non-finite light in EXR output');
        }
    });
}
