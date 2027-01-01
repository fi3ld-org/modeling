import { check } from '../../checks.ts';

// Each full 1024-character JSON string holds exactly 768 bytes. Encoding
// directly into bounded ASCII buffers also works without DOM or Node APIs.
const width = 1024;
// Standard, unpadded base64 avoids the punctuation that introduces API
// keys in plain-text credential checks. Existing URL-safe resources still
// decode, but a resource must use a single alphabet across all its chunks.
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const codes = new Uint8Array(64);
const values = new Uint8Array(128);
for (let i = 0; i < 64; i++) {
    codes[i] = alphabet.charCodeAt(i);
    values[codes[i]] = i;
}
values[45] = 62; // -
values[95] = 63; // _

export function extraBytes(bytes: number) {
    const characters = Math.ceil((bytes * 4) / 3);
    // Include brackets separately in the JSON header, here only quotes and commas.
    return characters + 3 * Math.ceil(characters / width) - 1;
}

export function encodeChunks(bytes: Uint8Array) {
    const chars = new Uint8Array(width);
    const text = new TextDecoder();
    const data: string[] = [];
    for (let i = 0; i < bytes.length; ) {
        let j = 0;
        const end = Math.min(i + 768, bytes.length);
        while (i < end) {
            const n = end - i;
            const a = bytes[i++],
                b = n >= 2 ? bytes[i++] : 0,
                c = n >= 3 ? bytes[i++] : 0;
            chars[j++] = codes[a >>> 2];
            chars[j++] = codes[((a & 3) << 4) | (b >>> 4)];
            if (n >= 2) chars[j++] = codes[((b & 15) << 2) | (c >>> 6)];
            if (n >= 3) chars[j++] = codes[c & 63];
        }
        data.push(text.decode(chars.subarray(0, j)));
    }
    return data;
}

export function validateChunks(data: unknown, bytes: number) {
    const count = Math.ceil((bytes * 4) / 3);
    check(Array.isArray(data) && data.length === Math.ceil(count / width), 'raster chunk count');
    let standard = false,
        legacy = false;
    for (let i = 0; i < data.length; i++) {
        const text = data[i];
        check(
            typeof text === 'string' &&
                text.length === Math.min(width, count - i * width) &&
                /^[A-Za-z0-9+/_-]+$/.test(text),
            'raster chunk'
        );
        standard ||= /[+/]/.test(text);
        legacy ||= /[-_]/.test(text);
        check(!standard || !legacy, 'mixed raster chunk alphabets');
    }
    if (bytes % 3) {
        const last = data[data.length - 1];
        const extra = bytes % 3 === 1 ? 15 : 3;
        check((values[last.charCodeAt(last.length - 1)] & extra) === 0, 'raster tail bits');
    }
}

/** Only called after checking exact sizes, alphabet and unused bits. */
export function decodeChunks(data: string[], bytes: number) {
    const result = new Uint8Array(bytes);
    let offset = 0;
    for (const text of data) {
        for (let i = 0; i < text.length; i += 4) {
            const a = values[text.charCodeAt(i)],
                b = values[text.charCodeAt(i + 1)];
            result[offset++] = (a << 2) | (b >>> 4);
            if (i + 2 >= text.length) break;
            const c = values[text.charCodeAt(i + 2)];
            result[offset++] = (b << 4) | (c >>> 2);
            if (i + 3 < text.length) result[offset++] = (c << 6) | values[text.charCodeAt(i + 3)];
        }
    }
    return result;
}
