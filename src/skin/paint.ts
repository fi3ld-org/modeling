import { check, only } from '../checks.ts';
import { MAX_VERTICES } from '../geometry/validation.ts';

export const SLOTS = 4;
export const MAX_PAINTED = 4096;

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

/** A batch can paint a linked mesh before it defines its donor. Validate
 * the stroke buffers before editing them and resolve the exact bone count
 * against the final document. */
export function readStrokes(paint: unknown, count: number) {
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
        const entries = distribution(weights, count);
        for (const id of vertices) {
            check(Number.isInteger(id) && id >= 0 && id < MAX_VERTICES, 'skin vertex ID');
            check(!overrides.has(id), 'duplicate painted vertex');
            overrides.set(id, entries);
        }
    }
    return overrides;
}
