import { check, only } from './checks.ts';
import { checkCredit, rasterCredit } from './pbr/raster/index.ts';
import { encodeChunks, decodeChunks, validateChunks } from './pbr/raster/chunks.ts';

/** RGB8 print plus an optional straight alpha plane. Indexed sources store
 * an interleaved RGB(A) palette followed by one unsigned byte per texel. */
export type PrintSource = {
    size: number;
    credit: string;
    alpha: boolean;
    colors?: number;
    data: string[];
};
export type PrintPixels = { size: number; credit: string; data: Uint8Array; alpha?: Uint8Array };

function count(size: number) {
    check([64, 128, 256, 512, 1024].includes(size), 'print size');
    return size * size;
}
function paletteSize(colors: number) {
    check(Number.isInteger(colors) && colors >= 1 && colors <= 256, 'print palette size');
}

function read(value: unknown, decode: boolean) {
    only(value, 'size credit alpha colors data', 'print source');
    const { size, credit, alpha, colors, data } = value as PrintSource;
    const pixels = count(size),
        channels = alpha ? 4 : 3;
    checkCredit(credit);
    check(typeof alpha === 'boolean', 'print alpha flag');
    if (colors !== undefined) paletteSize(colors);
    const length = colors === undefined ? pixels * channels : colors * channels + pixels;
    validateChunks(data, length);
    if (!decode && colors === undefined) return;
    const bytes = decodeChunks(data, length);
    if (colors !== undefined && colors < 256) {
        for (let i = colors * channels; i < length; i++)
            check(bytes[i] < colors, 'print palette index');
    }
    return bytes;
}
export function validatePrint(value: unknown): asserts value is PrintSource {
    read(value, false);
}

export function decodePrint(source: PrintSource): PrintPixels {
    const bytes = read(source, true)!;
    const { size, credit, colors } = source;
    const n = size * size;
    if (colors === undefined)
        return {
            size,
            credit,
            data: bytes.subarray(0, n * 3),
            ...(source.alpha && { alpha: bytes.subarray(n * 3) }),
        };
    const data = new Uint8Array(n * 3);
    const alpha = source.alpha ? new Uint8Array(n) : undefined;
    const width = alpha ? 4 : 3;
    for (let i = 0; i < n; i++) {
        const j = bytes[colors * width + i] * width;
        data[i * 3] = bytes[j];
        data[i * 3 + 1] = bytes[j + 1];
        data[i * 3 + 2] = bytes[j + 2];
        if (alpha) alpha[i] = bytes[j + 3];
    }
    return { size, credit, data, ...(alpha && { alpha }) };
}

type Color = [number, number, number, number];
type Bin = { n: number; color: Color; group: number; slot: number };
const factors = [0.3, 0.59, 0.11, 1];

function histogram({ size, data, alpha }: PrintPixels, limit: number) {
    const slots = new Uint32Array(size * size);
    const bins: Bin[] = [];
    const lookup = new Map<number, number>();
    const opaque = alpha === undefined || alpha.every((a) => a === 255);
    // Keep fine artwork exact even when many colors are nearly identical.
    // Cap the number of bins for photographs and high-entropy inputs.
    for (const exact of [true, false]) {
        bins.length = 0;
        lookup.clear();
        for (let i = 0; i < slots.length; i++) {
            const r = data[3 * i],
                g = data[3 * i + 1],
                b = data[3 * i + 2],
                a = alpha?.[i] ?? 255;
            const key = exact
                ? r | (g << 8) | (b << 16) | (a << 24)
                : opaque
                  ? (r >> 3) | ((g >> 3) << 5) | ((b >> 3) << 10)
                  : (r >> 4) |
                    ((g >> 4) << 4) |
                    ((b >> 4) << 8) |
                    ((a === 0 ? 0 : a === 255 ? 15 : 1 + Math.floor(((a - 1) * 14) / 254)) << 12);
            let slot = lookup.get(key);
            if (slot === undefined) {
                slot = bins.length;
                lookup.set(key, slot);
                bins.push({ n: 1, color: [r, g, b, a], slot, group: 0 });
            } else {
                const bin = bins[slot];
                bin.n++;
                bin.color[0] += r;
                bin.color[1] += g;
                bin.color[2] += b;
                bin.color[3] += a;
            }
            slots[i] = slot;
            if (exact && bins.length > 4096) break;
        }
        if (!exact || bins.length <= 4096) break;
    }
    for (const bin of bins) {
        for (let k = 0; k < 4; k++) bin.color[k] /= bin.n;
        // Never mix fully clear and opaque texels when the palette allows
        // both. Reserve another class for antialiasing with three entries.
        const a = bin.color[3];
        bin.group =
            limit === 1 ? 0 : limit === 2 ? Number(a >= 128) : a === 0 ? 0 : a === 255 ? 1 : 2;
    }
    return { bins, slots };
}

function mean(bins: Bin[]): Color {
    const c: Color = [0, 0, 0, 0];
    let colors = 0,
        count = 0;
    for (const { n, color } of bins) {
        const w = n * Math.max(1 / 64, (color[3] / 255) ** 2);
        for (let i = 0; i < 3; i++) c[i] += color[i] * w;
        c[3] += color[3] * n;
        colors += w;
        count += n;
    }
    for (let i = 0; i < 3; i++) c[i] /= colors;
    c[3] /= count;
    return c;
}
function cluster(bins: Bin[], depth = 0) {
    const center = mean(bins);
    const error = [0, 0, 0, 0];
    for (const { n, color } of bins) {
        const visible = Math.max(1 / 64, (color[3] / 255) ** 2);
        for (let k = 0; k < 4; k++)
            error[k] += n * (color[k] - center[k]) ** 2 * factors[k] * (k === 3 ? 1 : visible);
    }
    const score = bins.length === 1 || depth >= 18 ? 0 : Math.max(...error);
    const axis = error.indexOf(score);
    return { bins, center, axis, score, depth, group: bins[0].group };
}

/** Bounded weighted variance splits, followed by two centroid refinements.
 * At most 65,536 histogram bins, 18 split levels and 256 palette entries.
 * Each texel uses its histogram assignment, avoiding a per-pixel search. */
function quantize(bins: Bin[], limit: number) {
    const groups = [0, 1, 2]
        .map((g) => bins.filter((b) => b.group === g))
        .filter((group) => group.length)
        .map((group) => cluster(group));
    while (groups.length < limit) {
        let best = 0;
        for (let i = 1; i < groups.length; i++) if (groups[i].score > groups[best].score) best = i;
        const chosen = groups[best];
        if (chosen.score <= 1e-12) break;
        const { axis, center, depth } = chosen;
        const low: Bin[] = [],
            high: Bin[] = [];
        for (const b of chosen.bins) (b.color[axis] < center[axis] ? low : high).push(b);
        if (!low.length || !high.length) {
            chosen.score = 0;
            continue;
        }
        groups[best] = cluster(low, depth + 1);
        groups.push(cluster(high, depth + 1));
    }
    for (let pass = 0; pass < 2; pass++) {
        for (const g of groups) g.bins = [];
        for (const b of bins) {
            const [r, g, bv, a] = b.color;
            const visibility = Math.max(1 / 64, (a / 255) ** 2);
            let best = Infinity,
                slot = 0;
            for (let i = 0; i < groups.length; i++) {
                const cluster = groups[i];
                if (cluster.group !== b.group) continue;
                const c = cluster.center;
                const distance =
                    visibility *
                        (0.3 * (r - c[0]) ** 2 + 0.59 * (g - c[1]) ** 2 + 0.11 * (bv - c[2]) ** 2) +
                    (a - c[3]) ** 2;
                if (distance < best) {
                    best = distance;
                    slot = i;
                }
            }
            b.slot = slot;
            groups[slot].bins.push(b);
        }
        for (const g of groups) if (g.bins.length) g.center = mean(g.bins);
    }
    return groups.map((g) => g.center);
}

function indexed(source: PrintPixels, limit: number) {
    const { slots, bins } = histogram(source, limit);
    const entries = bins.length <= limit ? bins.map((b) => b.color) : quantize(bins, limit);
    // Merge rounded duplicates and discard any vacated clusters. Palette
    // order is defined by the first source texel using each final color.
    const palette: number[] = [],
        seen = new Map<number, number>();
    const mapping = new Uint8Array(entries.length);
    for (const bin of bins) {
        const [r, g, b, a] = entries[bin.slot].map(Math.round);
        const key = r | (g << 8) | (b << 16) | (a << 24);
        let slot = seen.get(key);
        if (slot === undefined) {
            slot = seen.size;
            seen.set(key, slot);
            palette.push(r, g, b);
            if (source.alpha) palette.push(a);
        }
        mapping[bin.slot] = slot;
    }
    const bytes = new Uint8Array(palette.length + slots.length);
    bytes.set(palette);
    for (let i = 0; i < slots.length; i++) bytes[palette.length + i] = mapping[bins[slots[i]].slot];
    return { colors: seen.size, data: encodeChunks(bytes) };
}

/** Omit colors for lossless RGB and optional straight alpha. A palette is
 * an explicit quality choice, lossless whenever all source colors fit. */
export function encodePrint(source: PrintPixels, options: { colors?: number } = {}): PrintSource {
    only(source, 'size credit data alpha', 'print pixels');
    only(options, 'colors', 'print options');
    const { size, data, alpha } = source;
    const n = count(size);
    const credit = rasterCredit(source.credit);
    check(data instanceof Uint8Array && data.length === 3 * n, 'print RGB bytes');
    check(
        alpha === undefined || (alpha instanceof Uint8Array && alpha.length === n),
        'print alpha bytes'
    );
    const base = { size, credit, alpha: alpha !== undefined };
    if (options.colors !== undefined) {
        paletteSize(options.colors);
        return { ...base, ...indexed(source, options.colors) };
    }
    if (!alpha) return { ...base, data: encodeChunks(data) };
    const bytes = new Uint8Array(n * 4);
    bytes.set(data);
    bytes.set(alpha, n * 3);
    return { ...base, data: encodeChunks(bytes) };
}
