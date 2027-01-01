import type { Vec3 } from './types.ts';

export function check(value: unknown, detail: string): asserts value {
    if (!value) throw new Error('Invalid simulation ' + detail);
}

/** Call only with dictionary IDs that have passed id(). Preserve the original
 * validation category and avoid wrapping aborts and foreign engine errors. */
export function failAt(path: string, reason: unknown): never {
    if (reason instanceof Error) {
        const message = path + ': ' + reason.message;
        if (reason.constructor === RangeError) throw new RangeError(message, { cause: reason });
        if (reason.constructor === Error) throw new Error(message, { cause: reason });
    }
    throw reason;
}
export function record(value: unknown, detail: string): asserts value is Record<string, unknown> {
    check(
        value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            Object.getPrototypeOf(value) === Object.prototype,
        detail
    );
}
export function only(value: unknown, keys: string, detail: string) {
    record(value, detail);
    const allowed = keys.split(' ');
    for (const key of Object.keys(value)) check(allowed.includes(key), detail + '.' + key);
}
/** Keep unknown recipe keys so the nested validator can reject them. */
export function without<T extends object, K extends keyof T>(source: T, ...keys: K[]): Omit<T, K> {
    const data = { ...source };
    for (const key of keys) delete data[key];
    return data;
}
export function isId(value: unknown): value is string {
    return (
        typeof value === 'string' &&
        /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(value) &&
        !(value in Object.prototype)
    );
}
export function id(value: unknown): asserts value is string {
    check(isId(value), 'ID');
}
export function numbers(value: unknown, low: number, high: number, detail: string) {
    check(
        typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high,
        detail
    );
}
export function vector(value: unknown, size = 3, min = -10000, max = 10000) {
    check(Array.isArray(value) && value.length === size, 'vector');
    for (const n of value) numbers(n, min, max, 'coordinate');
}
export function transform(t: { position?: Vec3; rotation?: Vec3; scale?: Vec3 }) {
    if (t.position !== undefined) vector(t.position);
    if (t.rotation !== undefined) vector(t.rotation);
    if (t.scale !== undefined) vector(t.scale, 3, 0.0001, 1000);
}
export function color(value: unknown) {
    check(typeof value === 'string' && /^#[a-fA-F0-9]{6}$/.test(value), 'sRGB color');
}
export function reference<T>(name: string, table: Record<string, T>, label: string) {
    check(isId(name), 'ID for ' + label);
    check(Object.hasOwn(table, name), 'missing ' + label + ' ' + name);
    return table[name];
}
export function dictionary<T>(table: Record<string, T>, max: number, label: string) {
    record(table, label);
    const keys = Object.keys(table);
    check(keys.length <= max, label + ' limit');
    for (const name of keys) id(name);
    return keys;
}
// A portable scene can carry several material map sets and imported meshes.
// The structure, geometry, texture, animation and instance limits are separate.
export const MAX_PROJECT_BYTES = 16_000_000;

// Most of a large project is ASCII mesh and texture data. Each other UTF-16
// unit adds at most two bytes. Encode only when that bound is inconclusive.
export function fitsUtf8(text: string, limit: number) {
    if (text.length > limit) return false;
    if (text.length * 3 <= limit) return true;
    const runs = /[\u0080-\uffff]+/g;
    let spare = limit - text.length;
    for (let i = 0; i < 1024 && spare >= 0; i++) {
        const run = runs.exec(text);
        if (!run) return true;
        spare -= run[0].length * 2;
    }
    return new TextEncoder().encode(text).length <= limit;
}

export function finiteJson(value: unknown, limit = MAX_PROJECT_BYTES) {
    let count = 0;
    function inspect(input: unknown, depth: number) {
        check(depth <= 24 && ++count < 350000, 'structure budget');
        if (typeof input === 'number') check(Number.isFinite(input), 'finite numbers');
        else if (typeof input === 'string') check(input.length <= 1024, 'text length');
        else if (Array.isArray(input)) for (const v of input) inspect(v, depth + 1);
        else if (typeof input === 'object') {
            record(input, 'data');
            for (const [k, v] of Object.entries(input)) {
                check(k.length <= 128 && !(k in Object.prototype), 'property');
                inspect(v, depth + 1);
            }
        } else check(typeof input === 'boolean', 'JSON value');
    }
    inspect(value, 0);
    check(fitsUtf8(JSON.stringify(value) ?? '', limit), 'byte budget');
}
