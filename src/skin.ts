import { check, numbers, only, record, vector } from './checks.ts';
import { pointKey } from './geometry/math.ts';
import { checkMesh, MAX_VERTICES } from './geometry/validation.ts';
import type { Mesh, Point3 } from './geometry/types.ts';
import { capsule, distance2, type Capsule } from './skin/capsule.ts';
import { bindSurface, validateSurface } from './skin/surface.ts';

export type SkinBinding = {
    bones: { start: Point3; end?: Point3; radius: number }[];
    paint?: { vertices: number[]; weights: [bone: number, weight: number][] }[];
    /** Opt in to binding along welded mesh paths. Explicit seeds replace a bone's automatic seeds. */
    surface?: { smooth?: number; seeds?: { bone: number; vertices: number[] }[] };
};

export type SkinReport = {
    vertices: number;
    edges: number;
    components: number;
    fallbackComponents: number;
    bones: {
        bone: number;
        seeds: number;
        vertices: number;
        dominant: number;
        totalWeight: number;
        maxWeight: number;
    }[];
};

/** Four contiguous slots per render vertex. Counts refer to unique welded points. */
export type SkinWeights = {
    bones: Uint32Array;
    weights: Float32Array;
    uncovered: number;
    painted: number;
    /** Surface diagnostics count the final four-slot distributions, including paint. */
    report?: SkinReport;
};

const SLOTS = 4;
const MAX_PAINTED = 4096;
const MAX_PAIRS = 8_000_000;
const LIMIT = 100_000;

type Influence = [bone: number, weight: number];

function distribution(input: unknown, count: number) {
    check(
        Array.isArray(input) && input.length >= 1 && input.length <= SLOTS,
        'skin influence count'
    );
    const result: Influence[] = [];
    for (const pair of input) {
        check(Array.isArray(pair) && pair.length === 2, 'skin influence pair');
        const [bone, weight] = pair;
        check(Number.isInteger(bone) && bone >= 0 && bone < count, 'skin bone index');
        check(!result.some(([i]) => i === bone), 'duplicate skin influence');
        check(Number.isFinite(weight) && weight > 0, 'positive skin weight');
        result.push([bone, weight]);
    }
    result.sort(([i, a], [j, b]) => b - a || i - j);
    // Relative weights can be arbitrarily large or small. Scale before summing to prevent
    // overflow, and refuse a painted influence that would vanish at render precision.
    const max = result[0][1];
    const total = result.reduce((sum, [, w]) => sum + w / max, 0);
    for (const entry of result) {
        entry[1] = Math.fround(entry[1] / max / total);
        check(entry[1] > 0, 'skin weight underflows float32');
    }
    return result;
}

function readBinding(value: unknown) {
    record(value, 'skin');
    only(value, 'bones paint surface', 'skin');
    const { bones, paint = [] } = value;
    check(Array.isArray(bones) && bones.length >= 1 && bones.length <= 64, 'skin bone count');
    if (value.surface !== undefined) validateSurface(value.surface, bones.length);
    for (const bone of bones) {
        only(bone, 'start end radius', 'skin bone');
        vector(bone.start, 3, -LIMIT, LIMIT);
        if (bone.end !== undefined) vector(bone.end, 3, -LIMIT, LIMIT);
        numbers(bone.radius, 0.00001, LIMIT, 'skin radius');
    }
    check(Array.isArray(paint) && paint.length <= MAX_PAINTED, 'skin paint count');
    const overrides = new Map<number, Influence[]>();
    for (const stroke of paint) {
        only(stroke, 'vertices weights', 'skin paint');
        const { vertices, weights } = stroke;
        check(
            Array.isArray(vertices) && vertices.length >= 1 && vertices.length <= 256,
            'skin stroke size'
        );
        check(overrides.size + vertices.length <= MAX_PAINTED, 'skin paint budget');
        const entries = distribution(weights, bones.length);
        for (const id of vertices) {
            check(Number.isInteger(id) && id >= 0 && id < MAX_VERTICES, 'skin vertex ID');
            check(!overrides.has(id), 'duplicate painted vertex');
            overrides.set(id, entries);
        }
    }
    return overrides;
}

/** Validate a binding independently of the final mesh. */
export function validateSkin(value: unknown): asserts value is SkinBinding {
    readBinding(value);
}

function automatic(
    anchors: Capsule[],
    scores: Float64Array,
    output: SkinWeights,
    slot: number,
    x: number,
    y: number,
    z: number
) {
    const { bones, weights } = output;
    scores.fill(Infinity);
    // A stable four-slot insertion keeps lower bone indices first on an exact tie.
    for (let i = 0; i < anchors.length; i++) {
        const score = distance2(anchors[i], x, y, z);
        if (score >= scores[SLOTS - 1]) continue;
        let j = SLOTS - 1;
        while (j > 0 && score < scores[j - 1]) {
            scores[j] = scores[j - 1];
            bones[slot + j] = bones[slot + j - 1];
            j--;
        }
        scores[j] = score;
        bones[slot + j] = i;
    }
    const nearest = scores[0];
    if (nearest > 1) output.uncovered++;
    // Subtract the best score so even a point far from all anchors has one term equal to 1.
    let total = 0;
    for (let j = 0; j < SLOTS; j++) {
        scores[j] = Math.exp(-2 * (scores[j] - nearest));
        total += scores[j];
    }
    for (let j = 0; j < SLOTS; j++) {
        weights[slot + j] = scores[j] / total;
        if (!weights[slot + j]) bones[slot + j] = 0;
    }
}

/** Bind after all modifiers. The first occurrence of each float32 point has the same ID as
 * inspectTopology. UV islands and hard-normal splits receive bit-identical influence slots. */
export function bindSkin(mesh: Mesh, binding: SkinBinding): SkinWeights {
    const overrides = readBinding(binding);
    const { vertices } = checkMesh(mesh);
    check(vertices * binding.bones.length <= MAX_PAIRS, 'skin pair budget');
    const anchors = binding.bones.map(capsule);
    const first = new Map<string, number>();
    const scores = new Float64Array(SLOTS);
    const output: SkinWeights = {
        bones: new Uint32Array(vertices * SLOTS),
        weights: new Float32Array(vertices * SLOTS),
        uncovered: 0,
        painted: 0,
    };
    if (binding.surface !== undefined) {
        return bindSurface(mesh, binding.surface, anchors, overrides, output);
    }
    const { bones, weights } = output;
    const { positions } = mesh;
    for (let i = 0; i < vertices; i++) {
        const key = pointKey(positions, i);
        const slot = i * SLOTS;
        const earlier = first.get(key);
        if (earlier !== undefined) {
            bones.copyWithin(slot, earlier, earlier + SLOTS);
            weights.copyWithin(slot, earlier, earlier + SLOTS);
            continue;
        }
        const paint = overrides.get(first.size);
        first.set(key, slot);
        if (paint) {
            output.painted++;
            for (let j = 0; j < paint.length; j++) {
                bones[slot + j] = paint[j][0];
                weights[slot + j] = paint[j][1];
            }
        } else {
            const p = 3 * i;
            automatic(
                anchors,
                scores,
                output,
                slot,
                Math.fround(positions[p]),
                Math.fround(positions[p + 1]),
                Math.fround(positions[p + 2])
            );
        }
    }
    check(output.painted === overrides.size, 'painted vertex ID outside final welded mesh');
    return output;
}
