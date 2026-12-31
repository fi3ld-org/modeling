import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { displayPng, displayPixel } from '../scripts/cycles/display.mjs';
import { readFrame, validateFrame } from '../scripts/cycles/exr.mjs';
import { camera } from '../scripts/cycles/lighting.mjs';

const width = 13,
    height = 17;
const u32 = (n) => {
    const x = Buffer.alloc(4);
    x.writeUInt32LE(n);
    return x;
};
const tag = (name, type, data) =>
    Buffer.concat([Buffer.from(name + '\0' + type + '\0'), u32(data.length), data]);

function frame(compression, version = 2, nameLength = 0) {
    const channels = Buffer.alloc(73);
    for (let i = 0; i < 4; i++) {
        channels[18 * i] = 'ABGR'.charCodeAt(i);
        channels[18 * i + 2] = 2;
        channels[18 * i + 10] = channels[18 * i + 14] = 1;
    }
    const header = Buffer.concat([
        u32(20000630),
        u32(version),
        ...(nameLength ? [tag('x'.repeat(nameLength), 'string', Buffer.of(65))] : []),
        tag(
            'dataWindow',
            'box2i',
            Buffer.concat([u32(0), u32(0), u32(width - 1), u32(height - 1)])
        ),
        tag('channels', 'chlist', channels),
        tag('lineOrder', 'lineOrder', Buffer.of(0)),
        tag('compression', 'compression', Buffer.of(compression)),
        Buffer.of(0),
    ]);
    const rows = compression === 3 ? 16 : 1;
    const table = Buffer.alloc(8 * Math.ceil(height / rows));
    let offset = header.length + table.length;
    const parts = [header, table];
    for (let y = 0; y < height; y += rows) {
        table.writeBigUInt64LE(BigInt(offset), 8 * (y / rows));
        const count = Math.min(rows, height - y);
        const block = Buffer.alloc(count * width * 16);
        for (let l = 0; l < count; l++) {
            const color = [1, 3.141, 0.075, 0.5 + (l + y) / 32];
            for (let c = 0; c < 4; c++)
                for (let x = 0; x < width; x++)
                    block.writeFloatLE(color[c], (l * 4 + c) * width * 4 + x * 4);
        }
        let payload = block;
        if (compression && y + rows <= height) {
            const bytes = Buffer.concat([
                block.filter((_, i) => !(i % 2)),
                block.filter((_, i) => i % 2),
            ]);
            for (let i = bytes.length - 1; i > 0; i--) bytes[i] += 128 - bytes[i - 1];
            payload = deflateSync(bytes);
        }
        offset += 8 + payload.length;
        parts.push(u32(y), u32(payload.length), payload);
    }
    return Buffer.concat(parts);
}

test('standalone linear plate to tagged sRGB, with ZIP, single-line ZIP and uncompressed tails', () => {
    for (const mode of [3, 2, 0]) {
        const source = frame(mode);
        const before = Buffer.from(source);
        const png = displayPng(source, width, height, 'linear');
        assert.equal(png.readUInt32BE(16), width);
        assert.equal(png.readUInt32BE(20), height);
        assert.equal(png.toString('ascii', 37, 41), 'sRGB');
        const i = png.indexOf('IDAT');
        const end = i + 4 + png.readUInt32BE(i - 4);
        assert.equal(crc32(png.subarray(i, end)), png.readUInt32BE(end));
        const raw = inflateSync(png.subarray(i + 4, end));
        assert.deepEqual([...raw.subarray(0, 7)], [1, 188, 77, 255, 0, 0, 0]);
        assert.deepEqual(
            [...raw.subarray((height - 1) * (1 + width * 3)).subarray(0, 4)],
            [1, 255, 77, 255]
        );
        assert.deepEqual(source, before);
    }
});
test('flat reference plates accept only version two and its optional long-name flag', () => {
    const show = (v, n) => displayPng(frame(3, v, n), width, height, 'filmic');
    const reference = show(2, 31);
    assert.deepEqual(show(0x402, 255), reference);
    for (const [v, n] of [
        [2, 32],
        [0x402, 256],
        [3, 0],
        [0x202, 0],
        [0x802, 0],
        [0x1002, 0],
        [0x602, 0],
    ])
        assert.throws(() => show(v, n));
});
test('mismatched and incomplete frames cannot pass for a renderer result', () => {
    const source = frame(3);
    const parse = (data, w = width) => readFrame(data, w, height, () => {});
    for (const truncated of [2, 17, 114, source.length - 1])
        assert.throws(() => parse(source.subarray(0, truncated)));
    assert.throws(() => parse(frame(1)));
    assert.throws(() => parse(source, width + 1));
    const mismatch = Buffer.from(source);
    mismatch[mismatch.indexOf('chlist') + 11] = 90;
    assert.throws(() => parse(mismatch));
    assert.throws(() => parse(Buffer.concat([source, Buffer.of(0)])));
    assert.throws(() => parse(source, -10));
});
test('linear export checks every RGB channel without producing a preview', () => {
    for (const compression of [0, 2, 3]) {
        const source = frame(compression);
        const copy = Buffer.from(source);
        validateFrame(source, width, height);
        assert.deepEqual(source, copy);
        assert.throws(() => validateFrame(source.subarray(0, -1), width, height));
    }
    for (const channel of [0, 1, 2]) {
        const source = frame(0);
        source.writeFloatLE(channel ? Infinity : NaN, source.length - 4 - width * 4 * channel);
        assert.throws(() => validateFrame(source, width, height), /Non-finite/);
        assert.throws(() => displayPng(source, width, height, 'filmic'), /Non-finite/);
    }
});
test('all display responses are neutral, monotonic and finite, including HDR whites', () => {
    const grey = (t, v) => {
        const result = [];
        displayPixel(result, 0, t, v, v, v);
        assert.equal(result[1], result[0]);
        assert.equal(result[2], result[0]);
        return result[0];
    };
    for (let t of ['linear', 'filmic', 'reinhard', 'aces', 'agx']) {
        const values = [-1, 0, 0.03, 0.18, 0.5, 1, 2, 4, 8, 16.29, 70].map((v) => grey(t, v));
        assert.deepEqual(
            values,
            values.slice().sort((a, b) => a - b)
        );
        assert.equal(values[0], 0);
        assert.equal(values.at(-1), 255);
        assert.throws(() => grey(t, NaN));
    }
    assert.equal(grey('agx', 0.18), 118);
    assert.ok(grey('agx', 4) > grey('agx', 1));
    assert.ok(grey('agx', 4) < 255);
    assert.throws(() => grey('unknown', 1));
});
test('opt into a lens with a paired radius and focus distance', () => {
    const c = { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 3, 1], fov: 51 };
    assert.match(camera(c, 600, 400, 0.042, 3.59), /aperturesize="0.042" focaldistance="3.59"/);
    assert.doesNotMatch(camera(c, 600, 400), /focaldistance/);
    for (const bad of [[1], [-1, 1], [0, 20], [1, -0.3], [NaN, 3], [1, Infinity], [1e6, 5]]) {
        assert.throws(() => camera(c, 600, 400, ...bad));
    }
});
