export const clamp = (x: number) => Math.min(1, Math.max(0, x));
export function smooth(lo: number, hi: number, x: number) {
    const t = clamp((x - lo) / (hi - lo));
    return t * t * (3 - 2 * t);
}

// Separate seeded lattices keep coarse features fixed when a finer layer
// is limited by texture resolution. Values are in [0,1).
function random(seed: number, index: number) {
    let n = seed + Math.imul(index, 0x9e3779b9);
    n = Math.imul(n ^ (n >>> 16), 0x21f0aaad);
    n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
    return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}

function fade(t: number) {
    return t * t * t * (t * (t * 6 - 15) + 10);
}

// Coarse variations use gradient noise to avoid the flat spots and
// axis-aligned contours of interpolated scalar values.
function swells(seed: number, n: number) {
    const stride = n + 1;
    const gx = new Float32Array(stride * stride),
        gy = new Float32Array(stride * stride);
    for (let i = 0; i < gx.length; i++) {
        const k = (Math.floor(i / stride) % n) * n + ((i % stride) % n);
        const angle = 2 * Math.PI * random(seed, k);
        gx[i] = Math.cos(angle);
        gy[i] = Math.sin(angle);
    }
    return (u: number, v: number) => {
        const x = (u - Math.floor(u)) * n,
            y = (v - Math.floor(v)) * n;
        const i = Math.min(n - 1, Math.floor(x)),
            j = Math.min(n - 1, Math.floor(y));
        const a = x - i,
            b = y - j;
        const left = j * stride + i,
            right = left + 1;
        const s = fade(a);
        const top =
            (gx[left] * a + gy[left] * b) * (1 - s) + (gx[right] * (a - 1) + gy[right] * b) * s;
        const bottom =
            (gx[left + stride] * a + gy[left + stride] * (b - 1)) * (1 - s) +
            (gx[right + stride] * (a - 1) + gy[right + stride] * (b - 1)) * s;
        return Math.max(-1, Math.min(1, 1.8 * (top + fade(b) * (bottom - top))));
    };
}

/** Periodic smooth value noise in [-1,1]. Duplicate just the last row
 * and column so sampling remains a four-value lookup across a wrap. */
function lattice(seed: number, w: number, h: number) {
    const stride = w + 1;
    const values = new Float32Array(stride * (h + 1));
    for (let j = 0; j <= h; j++)
        for (let i = 0; i <= w; i++)
            values[j * stride + i] = 2 * random(seed, (j % h) * w + (i % w)) - 1;
    return (u: number, v: number) => {
        const x = (u - Math.floor(u)) * w,
            y = (v - Math.floor(v)) * h;
        const i = Math.min(w - 1, Math.floor(x)),
            j = Math.min(h - 1, Math.floor(y));
        const a = fade(x - i),
            b = fade(y - j);
        const k = j * stride + i,
            l = k + stride;
        const top = values[k] + a * (values[k + 1] - values[k]);
        const bottom = values[l] + a * (values[l + 1] - values[l]);
        return top + b * (bottom - top);
    };
}

/** Jittered Voronoi points with a one-cell halo. Offsets in [.24,.76]
 * put the nearest site in the 3x3 search. Any omitted site's squared
 * distance exceeds that nearest distance by more than .38. */
function cellular(seed: number, n: number) {
    const stride = n + 2,
        sites = new Float32Array(stride * stride * 3);
    for (let y = -1; y <= n; y++)
        for (let x = -1; x <= n; x++) {
            const i = 3 * ((y + 1) * stride + x + 1);
            const key = 3 * (((y + n) % n) * n + ((x + n) % n));
            sites[i] = 0.24 + 0.52 * random(seed, key);
            sites[i + 1] = 0.24 + 0.52 * random(seed, key + 1);
            sites[i + 2] = 2 * random(seed, key + 2) - 1;
        }
    const result = { distance: 0, gap: 0, tint: 0 };
    return (u: number, v: number) => {
        const x = (u - Math.floor(u)) * n,
            y = (v - Math.floor(v)) * n;
        const i = Math.min(n - 1, Math.floor(x)),
            j = Math.min(n - 1, Math.floor(y));
        let first = Infinity,
            second = Infinity,
            site = 0;
        for (let row = 0; row < 3; row++) {
            let k = 3 * ((j + row) * stride + i);
            for (let col = 0; col < 3; col++, k += 3) {
                const du = x - i + 1 - col - sites[k],
                    dv = y - j + 1 - row - sites[k + 1];
                const d = du * du + dv * dv;
                if (d < first) {
                    second = first;
                    first = d;
                    site = k;
                } else if (d < second) second = d;
            }
        }
        result.distance = Math.sqrt(first);
        result.gap = Math.min(0.35, second - first);
        result.tint = sites[site + 2];
        return result;
    };
}

export function fields(size: number, scale: number, seed: number) {
    const base = (seed >>> 0) ^ Math.imul(Math.floor(seed / 4294967296), 0x7f4a7c15);
    let next = 0;
    const stream = () => base + Math.imul(++next, 0x6a09e667);
    const periods = (count: number, pixels = 2) =>
        Math.min(Math.floor(size / pixels), count * scale);
    return {
        periods,
        waves: (count: number) => swells(stream(), periods(count, 4)),
        noise: (x: number, y = x) => lattice(stream(), periods(x), periods(y)),
        cells: (count: number) => cellular(stream(), periods(count, 4)),
    };
}
