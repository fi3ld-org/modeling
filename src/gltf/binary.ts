import type { CompiledProject } from '../compile.ts';
import { rgba } from '../rgba.ts';

// https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
const BYTE = 5121,
    FLOAT = 5126,
    SHORT = 5123,
    UINT = 5125;
export const VERTEX = 34962,
    INDEX = 34963;
const align = (n: number) => Math.ceil(n / 4) * 4;
const text = new TextEncoder();
export const present = <T>(items: T[]) => (items.length ? items : undefined);

function concat(chunks: Uint8Array[]) {
    const data = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
    }
    return data;
}

// PNG chunks carry a CRC over type and payload, separate from the zlib Adler checksum.
function pngChunk(type: string, data: Uint8Array) {
    const bytes = concat([new Uint8Array(4), text.encode(type), data, new Uint8Array(4)]);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, data.length);
    let crc = -1;
    for (let i = 4; i < bytes.length - 4; i++) {
        crc ^= bytes[i];
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    view.setUint32(bytes.length - 4, ~crc);
    return bytes;
}

/** Portable RGB(A) encoding with stored DEFLATE blocks. No canvas, platform codec or external URI. */
export function png({ size, data, alpha }: CompiledProject['textures'][string]) {
    const head = new Uint8Array(13);
    const view = new DataView(head.buffer);
    view.setUint32(0, size);
    view.setUint32(4, size);
    head[8] = 8;
    head[9] = alpha ? 6 : 2;
    const stride = size * (alpha ? 4 : 3);
    if (alpha) data = rgba(data, alpha);
    const raw = new Uint8Array(size * (stride + 1));
    for (let y = 0; y < size; y++)
        raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    const zlib = [new Uint8Array([0x78, 0x01])];
    for (let start = 0; start < raw.length; start += 65535) {
        const chunk = raw.subarray(start, start + 65535);
        const n = chunk.length;
        zlib.push(
            new Uint8Array([Number(start + n === raw.length), n, n >>> 8, ~n, ~n >>> 8]),
            chunk
        );
    }
    let a = 1,
        b = 0;
    for (const v of raw) {
        a = (a + v) % 65521;
        b = (a + b) % 65521;
    }
    zlib.push(new Uint8Array([b >>> 8, b, a >>> 8, a]));
    return concat([
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', head),
        pngChunk('IDAT', concat(zlib)),
        pngChunk('IEND', new Uint8Array()),
    ]);
}

export class Binary {
    chunks: Uint8Array[] = [];
    views: object[] = [];
    accessors: object[] = [];
    size = 0;

    add(bytes: Uint8Array, target?: number) {
        const byteOffset = this.size;
        this.size += align(bytes.length);
        this.chunks.push(bytes);
        return this.views.push({ buffer: 0, byteOffset, byteLength: bytes.length, target }) - 1;
    }

    accessor(
        values: number[] | Float32Array | Uint8Array,
        type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4',
        target?: number,
        range?: { min: number[]; max: number[] }
    ) {
        let componentType: number, bytes: Uint8Array;
        if (values instanceof Uint8Array) {
            componentType = BYTE;
            bytes = values;
        } else {
            // The largest value of each unsigned index type is reserved for primitive restart.
            componentType =
                target !== INDEX ? FLOAT : values.some((i) => i >= 65535) ? UINT : SHORT;
            bytes = new Uint8Array(values.length * (componentType === SHORT ? 2 : 4));
            const view = new DataView(bytes.buffer);
            for (let i = 0; i < values.length; i++) {
                if (componentType === FLOAT) view.setFloat32(i * 4, values[i], true);
                else if (componentType === UINT) view.setUint32(i * 4, values[i], true);
                else view.setUint16(i * 2, values[i], true);
            }
        }
        const count = values.length / { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
        const bufferView = this.add(bytes, target);
        return this.accessors.push({ bufferView, componentType, type, count, ...range }) - 1;
    }

    // A frame per target gives an identity matrix: row i mixes only target i.
    // A sparse SCALAR accessor stores that diagonal in O(n) bytes and can be
    // shared by every full-rate cloth track in the same animation.
    identityWeights(frames: number) {
        const offsets = new Uint8Array(frames * 4);
        const values = new Uint8Array(frames * 4);
        const indexView = new DataView(offsets.buffer);
        const weightView = new DataView(values.buffer);
        for (let i = 0; i < frames; i++) {
            indexView.setUint32(i * 4, i * (frames + 1), true);
            weightView.setFloat32(i * 4, 1, true);
        }
        return (
            this.accessors.push({
                componentType: FLOAT,
                type: 'SCALAR',
                count: frames * frames,
                sparse: {
                    count: frames,
                    indices: { bufferView: this.add(offsets), componentType: UINT },
                    values: { bufferView: this.add(values) },
                },
            }) - 1
        );
    }

    glb(scene: object) {
        const json = text.encode(
            JSON.stringify({
                asset: { version: '2.0', generator: '@fi3ld-org/modeling' },
                ...scene,
                buffers: this.size ? [{ byteLength: this.size }] : undefined,
                bufferViews: present(this.views),
                accessors: present(this.accessors),
            })
        );
        const end = 20 + align(json.length);
        const result = new Uint8Array(end + (this.size ? 8 + this.size : 0));
        const header = new DataView(result.buffer);
        header.setUint32(0, 0x46546c67, true);
        header.setUint32(4, 2, true);
        header.setUint32(8, result.length, true);
        header.setUint32(12, align(json.length), true);
        header.setUint32(16, 0x4e4f534a, true);
        result.set(json, 20);
        result.fill(32, 20 + json.length, end);
        if (this.size) {
            header.setUint32(end, this.size, true);
            header.setUint32(end + 4, 0x004e4942, true);
            let cursor = end + 8;
            for (const chunk of this.chunks) {
                result.set(chunk, cursor);
                cursor += align(chunk.length);
            }
        }
        return result;
    }
}
