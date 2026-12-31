import { check, only, record } from '../checks.ts';
import { distances } from '../geometry/paths.ts';
import { topology, type Topology } from '../geometry/topology.ts';
import type { Mesh } from '../geometry/types.ts';
import { MAX_VERTICES } from '../geometry/validation.ts';
import type { SkinBinding, SkinReport, SkinWeights } from '../skin.ts';
import { distance2, type Capsule } from './capsule.ts';
import { anchorsOnMesh, components, sampleCount, smoothField } from './graph.ts';

type Surface = NonNullable<SkinBinding['surface']>;
type Paint = Map<number, [number, number][]>;

export function validateSurface(value: unknown, count: number) {
    record(value, 'skin surface');
    only(value, 'smooth seeds', 'skin surface');
    const { smooth = 4, seeds = [] } = value;
    check(
        typeof smooth === 'number' && Number.isInteger(smooth) && smooth >= 0 && smooth <= 16,
        'skin surface smoothing steps'
    );
    check(Array.isArray(seeds) && seeds.length <= count, 'skin surface seed count');
    const seen = new Set<number>();
    let total = 0;
    for (const seed of seeds) {
        only(seed, 'bone vertices', 'skin surface seed');
        const { bone, vertices } = seed;
        check(Number.isInteger(bone) && bone >= 0 && bone < count, 'skin surface seed bone');
        check(!seen.has(bone), 'duplicate skin surface seed bone');
        seen.add(bone);
        check(
            Array.isArray(vertices) && vertices.length > 0 && vertices.length <= 256,
            'skin surface seed size'
        );
        total += vertices.length;
        check(total <= 4096, 'skin surface seed budget');
        const ids = new Set<number>();
        for (const id of vertices) {
            check(Number.isInteger(id) && id >= 0 && id < MAX_VERTICES, 'skin surface seed ID');
            check(!ids.has(id), 'duplicate skin surface seed vertex');
            ids.add(id);
        }
    }
}

export const MAX_SURFACE_WORK = 32_000_000;

/** Reuse the same graph estimate across standalone and linked bindings. */
export function surfaceWork(graph: Topology, anchors: Capsule[], surface: Surface) {
    const vertices = graph.points.length;
    const edges = graph.adjacent.reduce((sum, row) => sum + row.length, 0) / 2;
    const explicit = new Map(surface.seeds?.map(({ bone, vertices }) => [bone, vertices]));
    for (const ids of explicit.values())
        for (const id of ids) check(id < vertices, 'seed ID outside final welded mesh');
    const samples = anchors.reduce((n, b, i) => n + (explicit.has(i) ? 0 : sampleCount(b)), 0);
    // Bound the dense channels and the scans of samples, paths and diffusion stencils before
    // any per-bone graph search. These are additional limits on top of the project pair budget.
    const cost =
        vertices * 2 * samples +
        anchors.length * ((vertices + 2 * edges) * (1 + (surface.smooth ?? 4)) + 2 * vertices);
    return { vertices, edges, explicit, cost };
}

function setup(graph: Topology, anchors: Capsule[], surface: Surface) {
    const { vertices, edges, explicit, cost } = surfaceWork(graph, anchors, surface);
    const budget = { remaining: MAX_SURFACE_WORK - cost };
    check(
        vertices * anchors.length <= 1_048_576 && budget.remaining >= 0,
        'skin surface work budget'
    );
    const { labels, count } = components(graph.adjacent);
    const report: SkinReport = {
        vertices,
        edges,
        components: count,
        fallbackComponents: 0,
        bones: anchors.map((_, bone) => ({
            bone,
            seeds: 0,
            vertices: 0,
            dominant: 0,
            totalWeight: 0,
            maxWeight: 0,
        })),
    };
    return { explicit, labels, report, budget };
}

/** Use the longer of the direct capsule distance and the path over the skin to its seeds.
 * Adding these distances would count the radial offset again at a bend and pinch joints. */
function solve(graph: Topology, anchors: Capsule[], surface: Surface, paint: Paint) {
    const { explicit, labels, report, budget } = setup(graph, anchors, surface);
    const { points, adjacent } = graph;
    const { vertices, components } = report;
    const field = new Float64Array(vertices * anchors.length);
    const covered = new Uint8Array(vertices);
    const seeded = new Uint8Array(components);
    const closest = new Uint32Array(components);
    const best = new Float64Array(components).fill(Infinity);
    for (let bone = 0; bone < anchors.length; bone++) {
        const anchor = anchors[bone];
        const seeds = explicit.get(bone) ?? anchorsOnMesh(graph, anchor, budget);
        report.bones[bone].seeds = seeds.length;
        for (const id of seeds) seeded[labels[id]] = 1;
        const path = distances(points, adjacent, seeds, Infinity);
        for (let i = 0; i < vertices; i++) {
            const score = distance2(anchor, ...points[i]);
            field[bone * vertices + i] = Math.max(score, (path[i] * path[i]) / anchor.radius2);
            if (score <= 1) covered[i] = 1;
            const component = labels[i];
            if (score < best[component]) {
                best[component] = score;
                closest[component] = bone;
            }
        }
    }
    for (const present of seeded) if (!present) report.fallbackComponents++;
    let uncovered = 0;
    const locked = new Uint8Array(vertices);
    for (let i = 0; i < vertices; i++) {
        const manual = paint.get(i);
        if (manual) {
            locked[i] = 1;
            for (let j = i; j < field.length; j += vertices) field[j] = 0;
            for (const [bone, weight] of manual) field[bone * vertices + i] = weight;
            continue;
        }
        if (!covered[i]) uncovered++;
        if (!seeded[labels[i]]) {
            // Unanchored islands (e.g. a button) follow one closest bone as a unit.
            for (let j = i; j < field.length; j += vertices) field[j] = 0;
            field[closest[labels[i]] * vertices + i] = 1;
            continue;
        }
        let min = Infinity;
        for (let j = i; j < field.length; j += vertices) min = Math.min(min, field[j]);
        let sum = 0;
        for (let j = i; j < field.length; j += vertices) {
            field[j] = Math.exp(-2 * (field[j] - min));
            sum += field[j];
        }
        for (let j = i; j < field.length; j += vertices) field[j] /= sum;
    }
    smoothField(graph, field, locked, surface.smooth ?? 4);
    return { field, report, uncovered };
}

export function bindSurface(
    mesh: Mesh,
    surface: Surface,
    anchors: Capsule[],
    paint: Paint,
    output: SkinWeights
) {
    const graph = topology(mesh);
    for (const id of paint.keys())
        check(id < graph.points.length, 'painted vertex ID outside final welded mesh');
    const { report, field, uncovered } = solve(graph, anchors, surface, paint);
    const { bones, weights } = output;
    const first = new Int32Array(report.vertices).fill(-1);
    const top = new Float64Array(4);
    for (let vertex = 0; vertex < graph.ids.length; vertex++) {
        const id = graph.ids[vertex],
            slot = vertex * 4;
        if (first[id] !== -1) {
            bones.copyWithin(slot, first[id], first[id] + 4);
            weights.copyWithin(slot, first[id], first[id] + 4);
            continue;
        }
        first[id] = slot;
        const manual = paint.get(id);
        if (manual) {
            for (let j = 0; j < manual.length; j++) {
                bones[slot + j] = manual[j][0];
                weights[slot + j] = manual[j][1];
            }
        } else {
            top.fill(0);
            for (let b = 0; b < anchors.length; b++) {
                // Tie at render precision, rather than breaking symmetry with the order of
                // floating-point additions in the smoothing stencil.
                const w = Math.fround(field[b * report.vertices + id]);
                if (w <= top[3]) continue;
                let j = 3;
                while (j > 0 && w > top[j - 1]) {
                    top[j] = top[j - 1];
                    bones[slot + j] = bones[slot + j - 1];
                    j--;
                }
                top[j] = w;
                bones[slot + j] = b;
            }
            const sum = top[0] + top[1] + top[2] + top[3];
            for (let j = 0; j < 4; j++) {
                weights[slot + j] = top[j] / sum;
                if (!weights[slot + j]) bones[slot + j] = 0;
            }
        }
        report.bones[bones[slot]].dominant++;
        for (let j = slot; j < slot + 4; j++) {
            if (!weights[j]) continue;
            const item = report.bones[bones[j]];
            item.vertices++;
            item.totalWeight += weights[j];
            item.maxWeight = Math.max(item.maxWeight, weights[j]);
        }
    }
    return { ...output, painted: paint.size, report, uncovered };
}
