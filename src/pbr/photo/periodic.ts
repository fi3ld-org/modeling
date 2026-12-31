// Compare the repeat boundary with ordinary transitions inside the sample.
// Check the bend as well as the step. The two-pixel average sees a lighting
// jump even when a strong alternating weave hides it.
function continuous(data: Uint8Array | Float32Array, size: number, step: number, line: number) {
    const edge = [0, 0, 0, 0],
        peak = [0, 0, 0, 0],
        floor = [Infinity, Infinity, Infinity, Infinity],
        energy = [0, 0, 0, 0];
    for (let i = 0; i < size; i++) {
        if (i === 1 || i === size - 1) continue;
        const cur = i * step,
            prev = ((i - 1) & (size - 1)) * step;
        let jump = 0,
            bend = 0,
            coarse = 0;
        const bias = [0, 0, 0];
        for (let j = 0; j < size; j++) {
            for (let c = 0; c < 3; c++) {
                const k = j * line + c;
                const a = data[k + prev - step],
                    b = data[k + prev],
                    d = data[k + cur],
                    e = data[k + cur + step];
                const delta = d - b;
                bias[c] += delta;
                jump += delta * delta;
                bend += (e - d - delta) ** 2 + (delta - b + a) ** 2;
                coarse += ((e + d - b - a) * 0.5) ** 2;
            }
        }
        // A consistent tint step can hide inside high-variance grain.
        const tint = (bias[0] ** 2 + bias[1] ** 2 + bias[2] ** 2) / size;
        const loss = [jump, bend * 0.5, coarse, tint];
        for (let c = 0; c < loss.length; c++) {
            if (!i) edge[c] = loss[c];
            else {
                peak[c] = Math.max(peak[c], loss[c]);
                floor[c] = Math.min(floor[c], loss[c]);
                energy[c] += loss[c];
            }
        }
    }
    // Both an abrupt jump and an anomalously flat stripe are visible.
    // Ignore one byte of quantization in either comparison.
    return edge.every(
        (value, i) =>
            value <= Math.min(1.3 * peak[i], (4 * energy[i]) / (size - 3)) + 3 * size &&
            4 * value + 3 * size >= floor[i]
    );
}

// Register the two end strips by their contrast-normalized gradients.
// The bounded grid samples at most 64 lines x 32 points per candidate.
function overlap(data: Uint8Array, size: number, step: number, line: number) {
    if (continuous(data, size, step, line)) return;
    const min = Math.max(4, Math.ceil(size / 20)),
        max = size / 4;
    const score = new Float64Array(max + 2);
    for (let width = min - 1; width <= max + 1; width++) {
        let aa = 0,
            bb = 0,
            ab = 0;
        for (let y = 0; y < size - 1; y += Math.ceil(size / 64)) {
            for (let x = 0; x < width - 1; x += Math.ceil(width / 32)) {
                const r = y * line + x * step;
                for (let c = 0; c < 3; c++) {
                    const p = r + c,
                        q = p + (size - width) * step;
                    const dx = data[p + step] - data[p],
                        dy = data[p + line] - data[p];
                    const ex = data[q + step] - data[q],
                        ey = data[q + line] - data[q];
                    aa += dx * dx + dy * dy;
                    bb += ex * ex + ey * ey;
                    ab += dx * ex + dy * ey;
                }
            }
        }
        score[width] = ab / Math.max(1, Math.sqrt(aa * bb));
    }
    let best = min;
    // Keep the largest useful part of a pattern when several periods match.
    for (let i = min + 1; i <= max; i++)
        if (score[i] - score[best] > (0.65 * (i - best)) / size) best = i;
    if (score[best] < 0.45) return { width: size / 6, correlation: 0 };
    const left = score[best - 1],
        right = score[best + 1];
    const curvature = 2 * score[best] - left - right;
    // Refine the gradient match to a subpixel period.
    const delta =
        curvature > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (right - left)) / curvature)) : 0;
    return { width: Math.max(min, Math.min(max, best + delta)), correlation: score[best] };
}

function join(
    input: Float32Array,
    size: number,
    fit: ReturnType<typeof overlap>,
    step: number,
    line: number,
    wrap: boolean
) {
    if (!fit) return input;
    const { width, correlation } = fit;
    const period = size - width;
    const count = Math.round(width);
    // Fit a slow exposure trend separately from the grain. Use a smoothed
    // estimate across scanlines so single flecks cannot leave long trails.
    const delta = new Float32Array(size);
    const radius = size >> 4;
    for (let channel = 0; channel < 3; channel++) {
        for (let y = 0; y < size; y++) {
            let d = 0;
            for (let x = 0; x < count; x++) {
                const p = y * line + x * step + channel;
                d += input[p + (size - count) * step] - input[p];
            }
            delta[y] = d / (count * (size - count));
        }
        for (let y = 0; y < size; y++) {
            let slope = 0;
            for (let j = y - radius; j <= y + radius; j++)
                slope += delta[wrap ? j & (size - 1) : Math.max(0, Math.min(size - 1, j))];
            slope /= 2 * radius + 1;
            const start = y * line + channel;
            for (let x = 0; x < size; x++) input[start + x * step] -= slope * (x + 0.5 - size / 2);
        }
    }
    // A repeat under uneven light can already line up once the trend
    // is gone. Keep its exact texel spacing, especially at the Nyquist limit.
    if (continuous(input, size, step, line)) return input;
    const output = new Float32Array(input.length);
    for (let channel = 0; channel < 3; channel++) {
        for (let y = 0; y < size; y++) {
            const start = y * line + channel;
            const at = (i: number) => input[start + step * Math.max(0, Math.min(size - 1, i))];
            let level = 0;
            for (let x = 0; x < count; x++) level += at(x) + at(x + size - count);
            level /= 2 * count;
            function sample(x: number) {
                const i = Math.floor(x),
                    t = x - i;
                const a = at(i - 1),
                    b = at(i),
                    c = at(i + 1),
                    d = at(i + 2);
                return (
                    b +
                    0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
                );
            }
            for (let i = 0; i < size; i++) {
                const x = ((i + 0.5) * period) / size + width * 0.5;
                let value;
                if (x >= width && x <= period) value = sample(x - 0.5);
                else {
                    // Opposite sides evaluate the same continuous function.
                    // The blend has zero first and second derivatives at both ends.
                    const left = x < width ? x : x - period;
                    const t = left / width;
                    const w = t * t * t * (10 + t * (6 * t - 15));
                    const blend = (1 - w) * sample(left + period - 0.5) + w * sample(left - 0.5);
                    // The variance of two equally strong details drops by
                    // 2w(1-w)(1-correlation) when mixed. Recover half the
                    // first-order contrast loss. This limits gain to 1.125
                    // when the two strips have very different textures.
                    const gain = 1 + 0.5 * w * (1 - w) * (1 - correlation);
                    value = level + (blend - level) * gain;
                }
                output[start + i * step] = value;
            }
        }
    }
    return output;
}

export function periodicTile(input: Uint8Array, size: number) {
    const x = overlap(input, size, 3, 3 * size),
        y = overlap(input, size, 3 * size, 3);
    if (!x && !y) return new Uint8Array(input);
    const horizontal = join(new Float32Array(input), size, x, 3, 3 * size, !y);
    const image = join(horizontal, size, y, 3 * size, 3, true);
    const result = new Uint8Array(input.length);
    for (let i = 0; i < image.length; i++)
        result[i] = Math.round(Math.max(0, Math.min(255, image[i])));
    return result;
}
