import type { PixelMaps } from '../../texture.ts';

/**
 * The first gutter ring participates in bilinear filtering on a cut.
 * Continue a smooth triangle's affine UV mapping by at most one texel
 * instead of flattening its derivative there. Subpixel slivers and
 * rapidly changing tangent frames fall back to the nearest seed.
 */
export function continuation(
    size: number,
    packed: number[],
    indices: number[],
    normals: number[],
    tangents: Float32Array,
    weights: Float64Array,
    paint: (pixel: number, face: number) => void
) {
    const smooth = new Uint8Array(indices.length / 3);
    function stable(face: number) {
        for (let i = 0; i < 3; i++) {
            const a = 3 * face + i,
                b = 3 * face + ((i + 1) % 3);
            if (tangents[4 * a + 3] !== tangents[4 * b + 3]) return false;
            let dn = 0,
                dt = 0;
            for (let c = 0; c < 3; c++) {
                dn += normals[3 * indices[a] + c] * normals[3 * indices[b] + c];
                dt += tangents[4 * a + c] * tangents[4 * b + c];
            }
            if (dn < 0.95 || dt < 0.95) return false;
        }
        return true;
    }
    return (p: number, seed: number, face: number) => {
        if (!smooth[face]) smooth[face] = stable(face) ? 1 : 2;
        if (smooth[face] !== 1) return false;
        const i = 6 * face;
        const x = packed[i],
            y = packed[i + 1];
        const u = packed[i + 2] - x,
            v = packed[i + 3] - y,
            s = packed[i + 4] - x,
            t = packed[i + 5] - y;
        const det = size * (u * t - v * s);
        const dx = (p % size) - (seed % size),
            dy = Math.floor(p / size) - Math.floor(seed / size);
        const db = (dx * t - dy * s) / det,
            dc = (dy * u - dx * v) / det,
            da = -db - dc;
        if (Math.max(Math.abs(da), Math.abs(db), Math.abs(dc)) > 0.75) return false;
        weights[3 * p] = weights[3 * seed] + da;
        weights[3 * p + 1] = weights[3 * seed + 1] + db;
        weights[3 * p + 2] = weights[3 * seed + 2] + dc;
        paint(p, face);
        return true;
    };
}

/**
 * Extend the closest covered texel into unclaimed margins. For a given
 * row only the nearest horizontal seed can minimize Euclidean distance.
 * Ties go to the earlier seed in scan order. Never grow from a copy.
 */
export function fillMargin(
    pixels: PixelMaps,
    owner: Int32Array,
    radius: number,
    extend: ReturnType<typeof continuation>
) {
    if (!radius) return 0;
    const { size } = pixels;
    const nearest = new Int32Array(owner.length).fill(-1);
    for (let start = 0; start < owner.length; start += size) {
        let seed = -1;
        for (let p = start; p < start + size; p++) {
            if (owner[p] > 0) seed = p;
            nearest[p] = seed;
        }
        seed = -1;
        for (let p = start + size - 1; p >= start; p--) {
            if (owner[p] > 0) seed = p;
            if (seed !== -1 && (nearest[p] === -1 || seed - p < p - nearest[p])) nearest[p] = seed;
        }
    }
    let dilated = 0;
    for (let p = 0; p < owner.length; p++) {
        if (owner[p]) continue;
        let best = radius * radius + 1,
            seed = -1;
        for (let y = -radius; y <= radius; y++) {
            const q = p + y * size;
            if (q < 0 || q >= owner.length || nearest[q] === -1) continue;
            const x = nearest[q] - q;
            const d = x * x + y * y;
            if (d < best) {
                best = d;
                seed = nearest[q];
            }
        }
        if (seed === -1) continue;
        dilated++;
        if (best <= 2 && extend(p, seed, owner[seed] - 1)) continue;
        const from = 3 * seed,
            to = 3 * p;
        pixels.data.copyWithin(to, from, from + 3);
        pixels.orm?.copyWithin(to, from, from + 3);
        pixels.normal?.copyWithin(to, from, from + 3);
        if (pixels.height) pixels.height[p] = pixels.height[seed];
    }
    return dilated;
}
