import { check } from '../../checks.ts';
import { cross, dot, offset, position } from '../../geometry/math.ts';
import type { Mesh, Point2 } from '../../geometry/types.ts';
import { checkMesh } from '../../geometry/validation.ts';

function span(x: number, y: number, z: number) {
    return Math.floor(Math.max(x, y, z) - Math.min(x, y, z)) + 1;
}

function edge(a: Point2, b: Point2, x: number, y: number) {
    return (a[0] - x) * (b[1] - y) - (b[0] - x) * (a[1] - y);
}

// Half-open edges in a consistent UV winding. Two triangles that just share
// an edge never compete for the same texel, including a mirrored chart.
function inclusive(a: Point2, b: Point2, sign: number) {
    return sign * (a[1] === b[1] ? a[0] - b[0] : b[1] - a[1]) > 0;
}

/** Zero is empty, positive is face + 1, negative means ambiguous. */
export function rasterize(mesh: Mesh, size: number) {
    const { vertices } = checkMesh(mesh);
    const { indices, normals, uvs } = mesh;
    const positions = mesh.positions.map(Math.fround);
    const uv: Point2[] = [];
    for (let i = 0; i < vertices; i++) {
        const n = position(normals, i);
        check(Math.abs(dot(n, n) - 1) < 0.001, 'bake needs unit target normals');
        const u = uvs[2 * i],
            v = uvs[2 * i + 1];
        check(u >= 0 && u <= 1 && v >= 0 && v <= 1, 'bake target UVs must be packed in 0..1');
        uv.push([Math.fround(u) * size, Math.fround(v) * size]);
    }

    // Bound even many coincident or needle-like triangles before visiting texels.
    let candidates = 0;
    for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i],
            b = indices[i + 1],
            c = indices[i + 2];
        const p = position(positions, a);
        const n = cross(
            offset(position(positions, b), p, -1),
            offset(position(positions, c), p, -1)
        );
        check(dot(n, n) > 0, 'degenerate bake target triangle');
        candidates += span(uv[a][0], uv[b][0], uv[c][0]) * span(uv[a][1], uv[b][1], uv[c][1]);
        check(candidates <= 4_000_000, 'bake UV work budget, pack islands or reduce size');
    }

    const owner = new Int32Array(size * size);
    const weights = new Float64Array(3 * size * size);
    let occupied = 0,
        overlaps = 0,
        degenerateUV = 0;
    for (let i = 0; i < indices.length; i += 3) {
        const a = uv[indices[i]],
            b = uv[indices[i + 1]],
            c = uv[indices[i + 2]];
        const area = edge(a, b, c[0], c[1]);
        if (Math.abs(area) <= 1e-12) {
            degenerateUV++;
            continue;
        }
        const sign = Math.sign(area);
        const bc = inclusive(b, c, sign),
            ca = inclusive(c, a, sign),
            ab = inclusive(a, b, sign);
        const x0 = Math.ceil(Math.min(a[0], b[0], c[0]) - 0.5);
        const y0 = Math.ceil(Math.min(a[1], b[1], c[1]) - 0.5);
        const x1 = Math.floor(Math.max(a[0], b[0], c[0]) - 0.5);
        const y1 = Math.floor(Math.max(a[1], b[1], c[1]) - 0.5);
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const u = sign * edge(b, c, x + 0.5, y + 0.5);
                if (u < 0 || (!u && !bc)) continue;
                const v = sign * edge(c, a, x + 0.5, y + 0.5);
                if (v < 0 || (!v && !ca)) continue;
                const w = sign * edge(a, b, x + 0.5, y + 0.5);
                if (w < 0 || (!w && !ab)) continue;
                const p = y * size + x;
                if (owner[p]) {
                    if (owner[p] > 0) overlaps++;
                    owner[p] = -1;
                    continue;
                }
                occupied++;
                owner[p] = i / 3 + 1;
                const sum = u + v + w;
                weights[3 * p] = u / sum;
                weights[3 * p + 1] = v / sum;
                weights[3 * p + 2] = w / sum;
            }
        }
    }
    check(occupied, 'bake needs UVs covering at least one texel center');
    return { positions, owner, weights, occupied, overlaps, degenerateUV };
}

// Multi-source, eight-connected growth. Only touch unclaimed gutters. A miss,
// flipped face or overlap remains visible and cannot propagate into a neighbor.
export function dilate(
    size: number,
    owner: Int32Array,
    normal: Uint8Array,
    ao: Uint8Array,
    radius: number
) {
    if (!radius) return 0;
    const queue = new Uint32Array(owner.length);
    let start = 0,
        end = 0;
    for (let i = 0; i < owner.length; i++) if (owner[i] > 0) queue[end++] = i;
    const seeds = end;
    for (let step = 0; step < radius && start < end; step++) {
        const stop = end;
        while (start < stop) {
            const p = queue[start++],
                x = p % size,
                y = Math.floor(p / size);
            for (let j = Math.max(0, y - 1); j <= Math.min(size - 1, y + 1); j++)
                for (let i = Math.max(0, x - 1); i <= Math.min(size - 1, x + 1); i++) {
                    const q = j * size + i;
                    if (owner[q]) continue;
                    owner[q] = -1;
                    queue[end++] = q;
                    normal.copyWithin(3 * q, 3 * p, 3 * p + 3);
                    ao[q] = ao[p];
                }
        }
    }
    return end - seeds;
}
