import { check } from '../checks.ts';
import { array, extensions, integer, object, optional } from './reader.ts';
import type { Data } from './reader.ts';

const feature = 'EXT_meshopt_compression';
const MiB = 1024 * 1024;
const align = (n: number) => Math.ceil(n / 4) * 4;

function layout(view: Data, codec: Data, length: number, start: number) {
    const stride = integer(codec.byteStride, 2, 256, 'meshopt stride');
    const count = integer(codec.count, 1, 3_000_000, 'meshopt count');
    check(length === stride * count && length <= 16 * MiB, 'GLB meshopt view size (max 16 MiB)');
    const mode = codec.mode,
        filter = optional(codec.filter, 'NONE');
    if (mode === 'ATTRIBUTES') {
        check(
            start % 4 === 0 &&
                stride % 4 === 0 &&
                (view.byteStride === undefined || (view.byteStride === stride && stride <= 252)) &&
                (view.target === undefined || view.target === 34962),
            'GLB meshopt attribute alignment, stride or target'
        );
        check(
            filter === 'NONE' ||
                filter === 'EXPONENTIAL' ||
                (filter === 'OCTAHEDRAL' && (stride === 4 || stride === 8)) ||
                (filter === 'QUATERNION' && stride === 8),
            'GLB meshopt attribute filter or width'
        );
    } else {
        check(
            mode === 'INDICES' || (mode === 'TRIANGLES' && count % 3 === 0),
            'GLB meshopt mode or triangle count'
        );
        check(
            (stride === 2 || stride === 4) &&
                start % stride === 0 &&
                view.byteStride === undefined &&
                (view.target === undefined || view.target === 34963) &&
                filter === 'NONE',
            'GLB meshopt index layout or filter'
        );
    }
    return { stride, count, mode, filter };
}

/** Allocate only after charging every compressed and decoded view, even
 * when several descriptors alias the same bytes. Redirect the private
 * manifest to isolated aligned ranges so accessors share the normal reader. */
export async function unpackViews(
    root: Data,
    raw: Uint8Array,
    buffers: unknown[],
    required: boolean
) {
    let fallback = 0;
    if (buffers.length === 2) {
        const placeholder = object(buffers[1], 'meshopt fallback buffer');
        check(
            required &&
                placeholder.uri === undefined &&
                object(extensions(placeholder)[feature], 'meshopt fallback extension').fallback ===
                    true,
            'GLB expected a virtual meshopt fallback buffer'
        );
        fallback = integer(placeholder.byteLength, 1, 64 * MiB, 'meshopt fallback length');
    }
    const jobs = [];
    const first = align(raw.length);
    let next = first,
        consumed = 0;
    for (const entry of array(root.bufferViews, 8192, 'buffer views')) {
        const view = object(entry, 'buffer view');
        const id = integer(view.buffer, 0, buffers.length - 1, 'meshopt destination buffer');
        const size = id === 0 ? raw.length : fallback;
        const start = integer(optional(view.byteOffset, 0), 0, size, 'meshopt output offset');
        const length = integer(view.byteLength, 1, size - start, 'meshopt output range');
        const data = extensions(view)[feature];
        if (data === undefined) {
            check(id === 0, 'GLB missing compressed bytes on virtual meshopt buffer');
            continue;
        }
        const codec = object(data, 'meshopt compression');
        check(codec.buffer === 0, 'GLB meshopt source must be embedded');
        const offset = integer(
            optional(codec.byteOffset, 0),
            0,
            raw.length,
            'meshopt input offset'
        );
        const bytes = integer(
            codec.byteLength,
            1,
            Math.min(16 * MiB, raw.length - offset),
            'meshopt input size'
        );
        const format = layout(view, codec, length, start);
        jobs.push({ view, offset, bytes, length, out: next, ...format });
        next += align(length);
        consumed += bytes;
        check(
            next - first <= 32 * MiB && next <= 64 * MiB && consumed <= 64 * MiB,
            'GLB meshopt byte budget (32 MiB decoded, 64 MiB total)'
        );
    }
    if (!jobs.length) return raw;
    const { MeshoptDecoder } = await import('meshoptimizer/decoder');
    check(MeshoptDecoder.supported, 'GLB meshopt decoder needs WebAssembly');
    await MeshoptDecoder.ready;
    const binary = new Uint8Array(next);
    binary.set(raw);
    for (const { view, out, length, offset, bytes, stride, count, mode, filter } of jobs) {
        try {
            MeshoptDecoder.decodeGltfBuffer(
                binary.subarray(out, out + length),
                count,
                stride,
                raw.subarray(offset, offset + bytes),
                mode,
                filter
            );
        } catch {
            throw new RangeError('GLB malformed meshopt stream');
        }
        view.buffer = 0;
        view.byteOffset = out;
    }
    return binary;
}
