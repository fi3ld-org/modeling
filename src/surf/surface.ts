import type { Grid } from './grid.ts';

// Keep generated authoring data compact while preserving sub-millimetre
// displacements. The solver state remains double precision throughout.
export function compact(x: number) {
    return Math.round(x * 1e6) / 1e6 || 0;
}

/** Reuse one vertex per wet grid corner across all frames. Alternating
 * diagonals mean a given corner belongs to the same number of triangles
 * in each incident cell. Averaging their heights therefore conserves the
 * signed volume of the piecewise-linear surface, even around obstacles. */
export class Surface {
    private readonly g: Grid;
    private readonly corners: Int32Array;
    private readonly rest: number[] = [];
    private readonly count: number[] = [];
    private readonly indices: number[] = [];
    private readonly uvs: number[] = [];
    private readonly positions: number[][] = [];

    constructor(g: Grid) {
        this.g = g;
        const { stride, nx, nz } = g;
        const corners = (this.corners = new Int32Array(g.count).fill(-1));
        const vertex = (i: number) => {
            if (corners[i] === -1) {
                const x = (i % stride) - 1,
                    z = Math.floor(i / stride) - 1;
                corners[i] = this.count.length;
                this.count.push(0);
                this.rest.push(compact((x - nx / 2) * g.dx), 0, compact((z - nz / 2) * g.dz));
                this.uvs.push(compact(x / nx), compact(1 - z / nz));
            }
            this.count[corners[i]]++;
            return corners[i];
        };
        for (const i of g.active) {
            const a = vertex(i),
                b = vertex(i + 1),
                c = vertex(i + stride + 1),
                d = vertex(i + stride);
            if (((i % stride) + Math.floor(i / stride)) % 2 === 0)
                this.indices.push(a, c, b, a, d, c);
            else this.indices.push(a, d, b, b, d, c);
        }
    }

    frame(h: Float64Array) {
        const { g, corners } = this;
        const positions = this.rest.slice();
        for (const i of g.active) {
            const y = h[i] - g.depth;
            positions[3 * corners[i] + 1] += y;
            positions[3 * corners[i + 1] + 1] += y;
            positions[3 * corners[i + g.stride] + 1] += y;
            positions[3 * corners[i + g.stride + 1] + 1] += y;
        }
        for (let i = 0; i < this.count.length; i++) {
            positions[3 * i + 1] = compact(positions[3 * i + 1] / this.count[i]);
        }
        this.positions.push(positions);
        return { kind: 'mesh' as const, positions, indices: this.indices, uvs: this.uvs };
    }

    /** Sample the triangles and morph interpolation the viewer actually uses
     * so floating markers are not positioned on an unseen solver frame. */
    height(x: number, z: number, phase: number) {
        const { g, corners, positions } = this;
        const i = g.cell(x, z),
            k = g.stride;
        const u = (x - g.x(i)) / g.dx + 0.5,
            v = (z - g.z(i)) / g.dz + 0.5;
        const first = Math.floor(phase),
            t = phase - first;
        const from = positions[first],
            to = positions[Math.min(first + 1, positions.length - 1)];
        const value = (j: number) => {
            const p = 3 * corners[j] + 1;
            return from[p] + (to[p] - from[p]) * t;
        };
        const a = value(i),
            b = value(i + 1),
            c = value(i + k + 1),
            d = value(i + k);
        if (((i % k) + Math.floor(i / k)) % 2 === 0) {
            return v < u ? a * (1 - u) + b * (u - v) + c * v : a * (1 - v) + c * u + d * (v - u);
        }
        return u + v <= 1
            ? a * (1 - u - v) + b * u + d * v
            : b * (1 - v) + c * (u + v - 1) + d * (1 - u);
    }
}
