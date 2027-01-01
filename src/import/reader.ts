import { check, finiteJson, record } from '../checks.ts';
import type { Warn } from './types.ts';

export type Data = Record<string, unknown>;
export function object(value: unknown, label: string): Data {
    record(value, 'GLB ' + label);
    return value;
}
export function array(value: unknown, limit: number, label: string): unknown[] {
    check(Array.isArray(value) && value.length <= limit, 'GLB ' + label);
    return value;
}
export function integer(value: unknown, min: number, max: number, label: string): number {
    check(
        typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
        'GLB ' + label
    );
    return value;
}
export function scalar(value: unknown, min: number, max: number, label: string): number {
    check(
        typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max,
        'GLB ' + label
    );
    return value;
}
export function vector(value: unknown, width: number, label: string): number[] {
    check(
        Array.isArray(value) && value.length === width && value.every(Number.isFinite),
        'GLB ' + label
    );
    return value;
}
export function index(list: unknown[], i: unknown, label: string): number {
    return integer(i, 0, list.length - 1, label + ' index');
}
export function at(list: unknown[], i: unknown, label: string): Data {
    return object(list[index(list, i, label)], label);
}
export function extensions(data: Data): Data {
    return data.extensions === undefined ? {} : object(data.extensions, 'extensions');
}
export function optional<T>(value: unknown, fallback: T): unknown {
    return value === undefined ? fallback : value;
}
const supported = new Set([
    'EXT_meshopt_compression',
    'KHR_mesh_quantization',
    'KHR_materials_unlit',
    'KHR_materials_transmission',
    'KHR_materials_clearcoat',
    'KHR_materials_ior',
    'KHR_materials_emissive_strength',
    'KHR_texture_transform',
]);

/** Snapshot bytes before the first await. No file paths, URLs or implicit
 * resource loading, even when valid glTF would allow another buffer. */
export async function readGlb(input: Uint8Array, warn: Warn) {
    check(
        input instanceof Uint8Array &&
            input.byteLength >= 28 &&
            input.byteLength <= 64 * 1024 * 1024,
        'GLB size (max 64 MiB)'
    );
    const bytes = new Uint8Array(input),
        data = new DataView(bytes.buffer);
    const u32 = (p: number) => data.getUint32(p, true);
    check(
        u32(0) === 0x46546c67 && u32(4) === 2 && u32(8) === bytes.length,
        'GLB 2.0 header or length'
    );
    let json: Uint8Array | undefined, bin: Uint8Array | undefined;
    for (let i = 12, chunk = 0; i < bytes.length; chunk++) {
        check(i + 8 <= bytes.length && chunk < 16, 'GLB chunk header');
        const size = u32(i),
            type = u32(i + 4);
        i += 8;
        check(size % 4 === 0 && i + size <= bytes.length, 'GLB chunk size or alignment');
        if (chunk === 0) {
            check(type === 0x4e4f534a && size <= 4 * 1024 * 1024, 'GLB JSON chunk (max 4 MiB)');
            json = bytes.subarray(i, i + size);
        } else if (type === 0x004e4942) {
            check(chunk === 1 && !bin, 'GLB binary chunk order');
            bin = bytes.subarray(i, i + size);
        } else {
            check(type !== 0x4e4f534a, 'GLB duplicate JSON');
            warn('Unrecognized optional GLB chunks were skipped.');
        }
        i += size;
    }
    check(json && bin, 'GLB requires embedded geometry in one binary chunk');
    let value: unknown;
    try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
    } catch {
        throw new RangeError('Invalid GLB JSON or UTF-8');
    }
    finiteJson(value, 4 * 1024 * 1024);
    const root = object(value, 'manifest');
    const asset = object(root.asset, 'asset');
    check(
        asset.version === '2.0' && (asset.minVersion === undefined || asset.minVersion === '2.0'),
        'GLB asset version'
    );
    const required = array(optional(root.extensionsRequired, []), 64, 'required extensions');
    const used = array(optional(root.extensionsUsed, []), 64, 'used extensions');
    for (const extension of [...required, ...used])
        check(
            typeof extension === 'string' && /^[A-Za-z0-9_]{1,100}$/.test(extension),
            'GLB extension name'
        );
    for (const extension of required)
        check(
            typeof extension === 'string' && used.includes(extension) && supported.has(extension),
            'GLB unsupported required extension ' + String(extension).slice(0, 100)
        );
    for (const extension of used) {
        if (!supported.has(extension as string))
            warn('Skipped optional ' + extension + ' extension.');
    }

    const compressed = used.includes('EXT_meshopt_compression');
    const buffers = array(root.buffers, compressed ? 2 : 1, 'expected one embedded buffer');
    const buffer = at(buffers, 0, 'buffer');
    check(buffer.uri === undefined, 'GLB external buffers are not supported');
    const length = integer(buffer.byteLength, 1, bin.length, 'buffer length');
    check(
        bin.length - length < 4 && bin.subarray(length).every((x) => x === 0),
        'GLB binary padding'
    );
    let raw: Uint8Array = bin.subarray(0, length);
    if (compressed) {
        const { unpackViews } = await import('./meshopt.ts');
        raw = await unpackViews(root, raw, buffers, required.includes('EXT_meshopt_compression'));
    }
    const views = array(root.bufferViews, 8192, 'buffer views').map((input) => {
        const item = object(input, 'buffer view');
        check(
            compressed || extensions(item).EXT_meshopt_compression === undefined,
            'GLB undeclared meshopt extension'
        );
        const start = integer(optional(item.byteOffset, 0), 0, raw.length, 'buffer view offset');
        const size = integer(item.byteLength, 1, raw.length - start, 'buffer view size');
        check(item.buffer === 0, 'GLB buffer index');
        const stride =
            item.byteStride === undefined
                ? 0
                : integer(item.byteStride, 4, 252, 'buffer view stride');
        check(stride % 4 === 0, 'GLB buffer view stride alignment');
        check(
            item.target === undefined || item.target === 34962 || item.target === 34963,
            'GLB buffer target'
        );
        return { start, size, stride, target: item.target };
    });
    function view(ref: unknown) {
        return views[index(views, ref, 'buffer view')];
    }
    function image(ref: unknown) {
        const { start, size, stride, target } = view(ref);
        check(
            !stride && target === undefined && size <= 16 * 1024 * 1024,
            'GLB embedded image view'
        );
        return raw.subarray(start, start + size);
    }
    function list(name: string, max: number): unknown[] {
        return array(optional(root[name], []), max, name);
    }
    return {
        root,
        image,
        view,
        list,
        bytes: new DataView(raw.buffer, raw.byteOffset, raw.byteLength),
        quantized: used.includes('KHR_mesh_quantization'),
    };
}
export type Glb = Awaited<ReturnType<typeof readGlb>>;
