import { check } from '../checks.ts';
import { MAX_CLOTH_FRAMES, MAX_CLOTH_SAMPLES } from './clothLimits.ts';

type Attributes<T> = { positions: T; normals: T };
type Packed = Attributes<Float32Array>;
type Encoding = { targets: Attributes<number[]>[]; weights: number[][] };
export type ClothBasis = Encoding & { maxPositionError: number; maxNormalDegrees: number };
type Mode = { direction: Float64Array; coefficients: Float64Array };

const f32 = Math.fround;
const RAD = Math.PI / 180;
const MAX_POSITION = 0.001;
const MAX_DEGREES = 1;
// Work in common units. A unit vector perturbed by less than sin(theta)
// turns by at most theta. Leave headroom for the final float32 encoding.
const NORMAL_UNIT = MAX_POSITION / Math.sin(MAX_DEGREES * RAD);
const THRESHOLD = (0.875 * MAX_POSITION) ** 2;
const MAX_TARGETS = 96;
// Vertex-mode pairs per sweep. At most two orthogonalization sweeps
// and two candidate audits, each working on just one frame at a time.
const MAX_PROJECTIONS = 4_000_000;
const attributes = ['positions', 'normals'] as const;

function validate(base: Attributes<ArrayLike<number>>, frames: Packed) {
    const size = base?.positions?.length;
    check(
        Number.isInteger(size) &&
            size >= 3 &&
            size <= 3 * 65536 &&
            size % 3 === 0 &&
            base.normals?.length === size,
        'glTF cloth base attribute lengths'
    );
    check(
        frames?.positions instanceof Float32Array &&
            frames.normals instanceof Float32Array &&
            frames.positions.length === frames.normals.length,
        'glTF cloth frame attributes'
    );
    const count = frames.positions.length / size;
    check(
        Number.isInteger(count) &&
            count >= 1 &&
            count <= MAX_CLOTH_FRAMES &&
            frames.positions.length <= 3 * MAX_CLOTH_SAMPLES,
        'glTF cloth frame budget or length'
    );

    // Read each base component once at the precision written to the GLB.
    const rest = { positions: new Float32Array(size), normals: new Float32Array(size) };
    for (const key of attributes)
        for (let i = 0; i < size; i++) {
            const value = base[key][i];
            check(Number.isFinite(value), 'glTF cloth base component');
            rest[key][i] = value;
        }
    let peak = 0,
        amplitude = 0;
    for (const data of [rest, frames]) {
        const { positions: p, normals: n } = data;
        for (let i = 0; i < p.length; i += 3) {
            const unit = n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2];
            check(Math.abs(unit - 1) < 0.001, 'glTF cloth unit normal');
            for (let j = i; j < i + 3; j++) {
                check(Math.abs(p[j]) <= 100000, 'glTF cloth position');
                if (data === rest) continue;
                const change = Math.max(
                    Math.abs(p[j] - rest.positions[j % size]),
                    NORMAL_UNIT * Math.abs(n[j] - rest.normals[j % size])
                );
                if (change > amplitude) {
                    peak = Math.floor(j / size);
                    amplitude = change;
                }
            }
        }
    }
    return { rest, count, peak, stationary: amplitude === 0 };
}

function direct(rest: Packed, frames: Packed, count: number): Encoding {
    const size = rest.positions.length;
    const targets: Encoding['targets'] = [],
        ids: number[] = [];
    for (let t = 0; t < count; t++) {
        const start = t * size;
        const matches = (target: Attributes<ArrayLike<number>>) => {
            for (let i = 0; i < size; i++)
                if (
                    frames.positions[start + i] !== target.positions[i] ||
                    frames.normals[start + i] !== target.normals[i]
                )
                    return false;
            return true;
        };
        if (matches(rest)) {
            ids.push(-1);
            continue;
        }
        let id = targets.findIndex(matches);
        if (id < 0) {
            id = targets.length;
            targets.push({
                positions: Array.from(frames.positions.subarray(start, start + size)),
                normals: Array.from(frames.normals.subarray(start, start + size)),
            });
        }
        ids.push(id);
    }
    return { targets, weights: ids.map((id) => targets.map((_, j) => Number(j === id))) };
}

function significant(row: Float64Array) {
    for (let i = 0; i < row.length; i += 3)
        if (row[i] ** 2 + row[i + 1] ** 2 + row[i + 2] ** 2 > THRESHOLD) return true;
    return false;
}

/** Incremental modified Gram-Schmidt. Start at the largest displacement,
 * then visit every frame once. Reorthogonalize only when adding a direction.
 * Later modes have zero weight on earlier frames, so no dense sample matrix
 * or factorization of a frame-by-frame covariance matrix is needed. */
function factor(rest: Packed, frames: Packed, count: number, peak: number, limit: number) {
    const size = rest.positions.length;
    const row = new Float64Array(2 * size);
    const modes: Mode[] = [];
    for (let step = 0; step < count; step++) {
        const t = (peak + step) % count,
            start = t * size;
        for (let i = 0; i < size; i++) {
            row[i] = frames.positions[start + i] - rest.positions[i];
            row[size + i] = (frames.normals[start + i] - rest.normals[i]) * NORMAL_UNIT;
        }
        for (let pass = 0; pass < 2; pass++) {
            for (const { direction, coefficients } of modes) {
                let value = 0;
                for (let i = 0; i < row.length; i++) value += row[i] * direction[i];
                coefficients[t] += value;
                for (let i = 0; i < row.length; i++) row[i] -= value * direction[i];
            }
            if (modes.length && !significant(row)) break;
            if (pass === 0) continue;
            if (modes.length >= limit) return null;
            let sum = 0;
            for (let i = 0; i < row.length; i++) sum += row[i] * row[i];
            const length = Math.sqrt(sum);
            const direction = new Float64Array(row.length),
                coefficients = new Float64Array(count);
            for (let i = 0; i < row.length; i++) direction[i] = row[i] / length;
            coefficients[t] = length;
            modes.push({ direction, coefficients });
        }
    }
    return modes;
}

/** Each signed coefficient c in [lo,hi] contributes
 *     c*d = lo*d + ((c-lo)/(hi-lo)) * ((hi-lo)*d).
 * Fold all constant terms into one extra target with weight one. Thus
 * every slider stays in [0,1] without needing two targets for every mode. */
function encode(rest: Packed, modes: Mode[], count: number, split: boolean): Encoding {
    const size = rest.positions.length;
    const bias = new Float64Array(2 * size);
    const targets: Encoding['targets'] = [];
    const weights = Array.from({ length: count }, () => [] as number[]);
    function endpoint(
        direction: Float64Array,
        scale: number,
        coefficients?: Float64Array,
        offset = 0
    ) {
        const positions = new Array<number>(size),
            normals = new Array<number>(size);
        for (let i = 0; i < size; i++) {
            positions[i] = f32(rest.positions[i] + direction[i] * scale);
            normals[i] = f32(rest.normals[i] + (direction[i + size] * scale) / NORMAL_UNIT);
        }
        targets.push({ positions, normals });
        for (let t = 0; t < count; t++)
            weights[t].push(
                coefficients ? f32(Math.max(0, (coefficients[t] - offset) / scale)) : 1
            );
    }
    for (const { direction, coefficients } of modes) {
        const min = Math.min(0, ...coefficients),
            max = Math.max(0, ...coefficients);
        if (split) {
            // A signed pair avoids subtracting two large values to express
            // very small offsets around zero.
            if (max > 0) endpoint(direction, max, coefficients);
            if (min < 0) endpoint(direction, min, coefficients);
        } else {
            // Orient the larger excursion positively to minimize the bias.
            const offset = max >= -min ? min : max;
            const far = max >= -min ? max : min;
            endpoint(direction, far - offset, coefficients, offset);
            if (offset !== 0)
                for (let i = 0; i < bias.length; i++) bias[i] += direction[i] * offset;
        }
    }
    if (bias.some((x) => x !== 0)) endpoint(bias, 1);
    return { targets, weights };
}

/** Audit actual GLB deltas, including high-precision accumulation and
 * float32 multiply-add steps with the base added first or last. This
 * catches cancellation on large translated meshes.
 * A null encoding represents sparse one-hot playback of the raw endpoints. */
function error(rest: Packed, frames: Packed, count: number, encoded: Encoding | null) {
    const size = rest.positions.length,
        sum = new Float64Array(size),
        rounded = new Float32Array(size),
        delayed = new Float32Array(size);
    let distance2 = 0,
        sine2 = 0;
    for (let t = 0; t < count; t++)
        for (const key of attributes) {
            const base = rest[key],
                source = frames[key],
                start = t * size;
            if (!encoded) {
                for (let i = 0; i < size; i++)
                    rounded[i] = sum[i] = base[i] + f32(source[start + i] - base[i]);
            } else {
                sum.set(base);
                rounded.set(base);
                delayed.fill(0);
                for (let j = 0; j < encoded.targets.length; j++) {
                    const w = encoded.weights[t][j];
                    if (w === 0) continue;
                    const endpoint = encoded.targets[j][key];
                    for (let i = 0; i < size; i++) {
                        const d = w * f32(endpoint[i] - base[i]);
                        sum[i] += d;
                        rounded[i] += f32(d);
                        delayed[i] += f32(d);
                    }
                }
                for (let i = 0; i < size; i++) delayed[i] += base[i];
            }
            for (const values of encoded ? [sum, rounded, delayed] : [sum, rounded]) {
                for (let i = 0; i < size; i += 3) {
                    const a = source[start + i],
                        b = source[start + i + 1],
                        c = source[start + i + 2];
                    const x = values[i],
                        y = values[i + 1],
                        z = values[i + 2];
                    if (key === 'positions') {
                        distance2 = Math.max(distance2, (x - a) ** 2 + (y - b) ** 2 + (z - c) ** 2);
                    } else {
                        if (!(a * x + b * y + c * z > 0)) return null;
                        const cross2 =
                            (a * y - b * x) ** 2 + (a * z - c * x) ** 2 + (b * z - c * y) ** 2;
                        sine2 = Math.max(
                            sine2,
                            cross2 / ((x * x + y * y + z * z) * (a * a + b * b + c * c))
                        );
                    }
                }
            }
        }
    const maxPositionError = Math.sqrt(distance2);
    const maxNormalDegrees = Math.asin(Math.sqrt(sine2)) / RAD;
    return maxPositionError < MAX_POSITION && maxNormalDegrees < MAX_DEGREES
        ? { maxPositionError, maxNormalDegrees }
        : null;
}

/** Absolute local XYZ arrays, one concatenated row per captured tick.
 * A null result requests the original frames with sparse one-hot weights.
 * Call exact for channels that carry other frame data such as tangents. */
export function clothBasis(
    base: Attributes<ArrayLike<number>>,
    frames: Packed,
    exact = false
): ClothBasis | null {
    check(typeof exact === 'boolean', 'glTF cloth exact mode');
    const { rest, count, peak, stationary } = validate(base, frames);
    if (!exact) {
        if (stationary)
            return {
                targets: [
                    { positions: Array.from(rest.positions), normals: Array.from(rest.normals) },
                ],
                weights: Array.from({ length: count }, () => [0]),
                maxPositionError: 0,
                maxNormalDegrees: 0,
            };
        if (count <= 8) {
            const encoded = direct(rest, frames, count);
            const measured = error(rest, frames, count, encoded);
            if (measured) return { ...encoded, ...measured };
        } else {
            // A dense result must save bytes over raw endpoints plus sparse
            // weights. Bound work before allocating modes or a weight table.
            const vertices = rest.positions.length / 3,
                width = 6 * vertices;
            const limit = Math.min(
                MAX_TARGETS,
                Math.floor(MAX_PROJECTIONS / (count * vertices)),
                Math.floor((count * width - 1) / (count + width))
            );
            const modes = factor(rest, frames, count, peak, limit);
            if (modes) {
                const signed = modes.filter((m) => m.coefficients.some((c) => c < 0)).length;
                // With one signed mode the pair costs no more than a bias.
                // With several, try the smaller encoding first. If it loses
                // precision, allow one bounded retry with independent pairs.
                for (const split of signed > 1 ? [false, true] : [true]) {
                    if (modes.length + (split ? signed : 1) > limit) continue;
                    const encoded = encode(rest, modes, count, split);
                    const measured = error(rest, frames, count, encoded);
                    if (measured) return { ...encoded, ...measured };
                }
            }
        }
    }
    check(error(rest, frames, count, null), 'glTF cloth precision. Recenter or rescale the fabric');
    return null;
}
