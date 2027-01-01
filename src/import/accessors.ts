import { check } from '../checks.ts';
import { at, integer, object, optional, vector } from './reader.ts';
import type { Glb } from './reader.ts';

const widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
type Type = keyof typeof widths;
type Role = 'position' | 'direction' | 'uv' | 'joint' | 'weight' | 'index' | 'float' | 'quaternion';

function format(code: number, normalized: boolean, role: Role, quantized: boolean) {
    const small = code >= 5120 && code <= 5123;
    const unsigned = code === 5121 || code === 5123;
    if (role === 'index') return !normalized && (unsigned || code === 5125);
    if (role === 'joint') return !normalized && unsigned;
    if (code === 5126) return !normalized;
    if (role === 'quaternion') return small && normalized;
    if ((role === 'uv' || role === 'weight') && unsigned && normalized) return true;
    if (!quantized) return false;
    if (role === 'position' || role === 'uv') return small;
    return role === 'direction' && normalized && (code === 5120 || code === 5122);
}

function decode(view: DataView, code: number, normalize: boolean) {
    switch (code) {
        case 5120:
            return (p: number) =>
                normalize ? Math.max(-1, view.getInt8(p) / 127) : view.getInt8(p);
        case 5121:
            return (p: number) => view.getUint8(p) / (normalize ? 255 : 1);
        case 5122:
            return (p: number) =>
                normalize ? Math.max(-1, view.getInt16(p, true) / 32767) : view.getInt16(p, true);
        case 5123:
            return (p: number) => view.getUint16(p, true) / (normalize ? 65535 : 1);
        case 5125:
            return (p: number) => view.getUint32(p, true);
        default:
            return (p: number) => view.getFloat32(p, true);
    }
}
const bytes = (code: number) => (code < 5122 ? 1 : code < 5125 ? 2 : 4);

/** Checked before allocation. Each reference consumes budget independently,
 * even for sparse all-zero accessors or many primitives aliasing one view. */
export function accessors(doc: Glb) {
    const table = doc.list('accessors', 8192);
    let remaining = 24_000_000;
    function count(ref: unknown) {
        return integer(at(table, ref, 'accessor').count, 1, 3_000_000, 'accessor count');
    }
    function read(ref: unknown, type: Type, role: Role = 'float', expected?: number) {
        const a = at(table, ref, 'accessor'),
            n = count(ref),
            width = widths[type],
            size = width * n;
        const code = integer(a.componentType, 5120, 5126, 'component type');
        const normalized = optional(a.normalized, false);
        check(
            typeof normalized === 'boolean' && format(code, normalized, role, doc.quantized),
            'GLB ' + role + ' component type or normalization'
        );
        check(
            a.type === type && (expected === undefined || expected === n),
            'GLB ' + role + ' accessor shape or count'
        );
        for (const v of [a.min, a.max]) if (v !== undefined) vector(v, width, 'accessor bounds');
        const packed = width * bytes(code),
            attribute = role !== 'index' && role !== 'float' && role !== 'quaternion';
        check((remaining -= size) >= 0, 'GLB decoded attribute budget');
        const get = decode(doc.bytes, code, normalized);
        const allocate = () => (role === 'index' ? new Uint32Array(size) : new Float32Array(size));
        let result: ReturnType<typeof allocate>;
        if (a.bufferView !== undefined) {
            const v = doc.view(a.bufferView);
            const first = integer(optional(a.byteOffset, 0), 0, v.size, 'accessor offset');
            const stride = v.stride || packed;
            const start = v.start + first;
            check(!v.stride || attribute, 'GLB stride on non-vertex data');
            check(
                v.target === undefined ||
                    v.target === (attribute ? 34962 : role === 'index' ? 34963 : 0),
                'GLB buffer target mismatch'
            );
            check(
                first % bytes(code) === 0 &&
                    start % bytes(code) === 0 &&
                    (!attribute || (first % 4 === 0 && stride % 4 === 0)),
                'GLB accessor alignment'
            );
            check(
                stride >= packed && first + (n - 1) * stride + packed <= v.size,
                'GLB accessor range or stride'
            );
            result = allocate();
            for (let i = 0; i < n; i++)
                for (let j = 0; j < width; j++)
                    result[i * width + j] = get(start + i * stride + j * bytes(code));
        } else {
            check(a.byteOffset === undefined, 'GLB offset without buffer view');
            result = allocate();
        }
        if (a.sparse !== undefined) {
            const s = object(a.sparse, 'sparse accessor');
            const count = integer(s.count, 1, n, 'sparse count');
            function offset(row: Record<string, unknown>, alignment: number, stride: number) {
                const v = doc.view(row.bufferView);
                const first = integer(optional(row.byteOffset, 0), 0, v.size, 'sparse offset');
                check(
                    v.target === undefined &&
                        !v.stride &&
                        first % alignment === 0 &&
                        (first + v.start) % alignment === 0 &&
                        first + stride * count <= v.size,
                    'GLB sparse range or alignment'
                );
                return first + v.start;
            }
            const rows = object(s.indices, 'sparse indices');
            const kind = integer(rows.componentType, 5121, 5125, 'sparse index component');
            check(format(kind, false, 'index', false), 'GLB sparse index type');
            const keys = offset(rows, bytes(kind), bytes(kind));
            const values = offset(object(s.values, 'sparse values'), bytes(code), packed);
            const key = decode(doc.bytes, kind, false);
            let last = -1;
            for (let i = 0; i < count; i++) {
                const k = key(keys + i * bytes(kind));
                check(k > last && k < n, 'GLB sparse index order or range');
                for (let j = 0; j < width; j++)
                    result[k * width + j] = get(values + i * packed + j * bytes(code));
                last = k;
            }
        }
        if (role === 'index') {
            const restart = 2 ** (bytes(code) * 8) - 1;
            check(!result.includes(restart), 'GLB reserved restart index');
        } else check(result.every(Number.isFinite), 'GLB non-finite ' + role);
        return result;
    }
    return {
        count,
        indices: (ref: unknown) => read(ref, 'SCALAR', 'index') as Uint32Array,
        values: (ref: unknown, type: Type, role: Exclude<Role, 'index'> = 'float', n?: number) =>
            read(ref, type, role, n) as Float32Array,
    };
}
export type Streams = ReturnType<typeof accessors>;
