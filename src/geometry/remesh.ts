import { collapseShort, flipEdges } from './remeshEdges.ts';
import { net, writeNet } from './remeshNet.ts';
import { MAX_FACES, relax, splitLong } from './remeshRefine.ts';
import {
    count,
    fields,
    finite,
    MAX_VERTICES,
    measure,
    positive,
    requireValue,
} from './validation.ts';
import type { Surface } from './surface.ts';
import type { MeshEstimate, Modifier } from './types.ts';

type Remesh = Extract<Modifier, { kind: 'remesh' }>;
const DEFAULT_SPLITS = 4096,
    DEFAULT_ITERATIONS = 4;

export function estimateRemesh(input: MeshEstimate, boundary: number, m: Remesh) {
    fields(m, 'kind length iterations smoothing featureAngle maxSplits');
    positive(m.length);
    const iterations = count(m.iterations === undefined ? DEFAULT_ITERATIONS : m.iterations, 1, 8);
    const budget = count(m.maxSplits === undefined ? DEFAULT_SPLITS : m.maxSplits, 0, 32768);
    if (m.smoothing !== undefined) finite(m.smoothing, 0, 1);
    if (m.featureAngle !== undefined) finite(m.featureAngle, 0, Math.PI);
    requireValue(input.triangles <= MAX_FACES, 'Remesh supports up to 32768 input triangles');
    // At most two new render slots and two faces per cut. Each face can
    // have at most four children in one round, each rim edge at most two.
    const triangles = Math.min(
        MAX_FACES,
        input.triangles + 2 * budget,
        input.triangles * 4 ** iterations
    );
    const vertices = Math.min(MAX_VERTICES, input.vertices + 2 * budget, 3 * triangles);
    return {
        size: measure(vertices, triangles),
        boundary: Math.min(vertices, boundary + budget, boundary * 2 ** iterations),
        work: triangles * iterations,
    };
}

export function remesh(
    mesh: Surface,
    {
        length,
        iterations = DEFAULT_ITERATIONS,
        smoothing = 0.5,
        featureAngle = Math.PI / 4,
        maxSplits = DEFAULT_SPLITS,
    }: Remesh
) {
    const state = net(mesh, featureAngle);
    for (let i = 0; i < iterations; i++) {
        const previous = state.expected;
        const firstNew = state.points.length;
        const cuts = splitLong(state, length, maxSplits);
        maxSplits -= cuts;
        collapseShort(state, length);
        const flipped = flipEdges(state, length);
        const moved = relax(state, length, smoothing, i === 0 ? state.points.length : firstNew);
        if (!cuts && state.expected === previous && !flipped && !moved) break;
    }
    writeNet(mesh, state);
}
