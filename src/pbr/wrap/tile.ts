import type { PixelMaps } from '../../texture.ts';
import { linear } from '../photo/estimate.ts';

/**
 * Reduce the periodic source by whole powers of two when many source
 * texels land on each receiver texel. Keep a single footprint across all
 * projections and charts to avoid a filtering discontinuity at a cut.
 */
export function prepareTile(source: PixelMaps, footprint: number) {
    let reduction = 1;
    while (2 * reduction <= footprint && reduction < source.size) reduction *= 2;
    const size = source.size / reduction;
    let stride = 3;
    const orm = source.orm ? stride : 0;
    if (orm) stride += 3;
    const normal = source.normal ? stride : 0;
    if (normal) stride += 3;
    const height = source.height ? stride++ : 0;
    const data = new Float32Array(size * size * stride);
    const sum = new Float64Array(stride);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            sum.fill(0);
            for (let j = 0; j < reduction; j++) {
                let i = (reduction * y + j) * source.size + reduction * x;
                for (let k = 0; k < reduction; k++, i++) {
                    for (let c = 0; c < 3; c++) {
                        sum[c] += linear[source.data[3 * i + c]];
                        if (source.orm) sum[orm + c] += source.orm[3 * i + c];
                        if (source.normal) {
                            const b = source.normal[3 * i + c];
                            // Preserve the exact neutral axis of [128,128,255].
                            sum[normal + c] += b === 128 ? 0 : b - 127.5;
                        }
                    }
                    if (source.height) sum[height] += source.height[i];
                }
            }
            const start = (y * size + x) * stride;
            for (let c = 0; c < stride; c++) data[start + c] = sum[c] / (reduction * reduction);
        }
    }

    // Sample all maps at the same wrapped texel centers.
    const mask = size - 1;
    function read(u: number, v: number, out: Float64Array) {
        const x = u * size - 0.5,
            y = v * size - 0.5;
        const i = Math.floor(x),
            j = Math.floor(y);
        const a = (i & mask) * stride,
            b = ((i + 1) & mask) * stride;
        const top = (j & mask) * size * stride,
            bottom = ((j + 1) & mask) * size * stride;
        for (let c = 0; c < stride; c++) {
            const p = data[top + a + c],
                q = data[bottom + a + c];
            const l = p + (x - i) * (data[top + b + c] - p);
            const r = q + (x - i) * (data[bottom + b + c] - q);
            out[c] = l + (y - j) * (r - l);
        }
    }
    return { read, stride, orm, normal, height };
}

export type Tile = ReturnType<typeof prepareTile>;
