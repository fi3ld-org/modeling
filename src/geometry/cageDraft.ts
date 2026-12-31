import { planCage } from './cage.ts';
import { UNIT } from './cageCharts.ts';
import { dot, edgeKey } from './math.ts';
import { estimateModifiers } from './modifiers.ts';
import { measure, requireValue } from './validation.ts';
import type { ControlNet, QuadGraph } from './cageNet.ts';
import type { Cage, Point2, Point3 } from './types.ts';

export type Draft = {
    net: ControlNet;
    graph: QuadGraph;
    cage: Cage & { cornerUVs: number[] };
    creases: Map<number, Point2>;
    orientation: Map<number, Point3>;
    boundary: number;
};

export type Corner = { point: number; uv: Point2 };

function checked(cage: Cage) {
    const plan = planCage(cage);
    estimateModifiers(
        plan.estimate,
        cage,
        cage.modifiers === undefined ? [] : cage.modifiers,
        plan
    );
    return plan;
}

/** Keep the original net available for traversal while writing a separate control buffer. */
export function begin(cage: Cage): Draft {
    const { control, graph } = checked(cage);
    const creases = new Map<number, Point2>();
    for (const [a, b] of cage.creases ?? []) creases.set(edgeKey(a, b), [a, b]);
    return {
        net: control,
        graph,
        cage: {
            kind: 'cage',
            levels: cage.levels,
            positions: cage.positions.slice(),
            quads: cage.quads.slice(),
            cornerUVs:
                cage.cornerUVs?.slice() ??
                Array.from({ length: 2 * cage.quads.length }, (_, i) => UNIT[i % 8]),
            ...(cage.modifiers && { modifiers: structuredClone(cage.modifiers) }),
        },
        creases,
        orientation: new Map(),
        boundary: graph.boundary,
    };
}

/** Before appending anything, bound output points and final render triangles. The full
 * preflight on commit also counts UV copies, smoothing sectors and later modifiers. */
export function reserve(d: Draft, extraPoints: number, extraQuads: number) {
    const n = 2 ** d.cage.levels;
    const faces = d.net.corners.length / 4 + extraQuads;
    measure(d.net.points.length + extraPoints + faces * (n - 1) ** 2, 2 * faces * n * n);
}

export function addPoint(d: Draft, p: Point3) {
    const id = d.cage.positions.length / 3;
    d.cage.positions.push(...p);
    return id;
}

export function crease(d: Draft, a: number, b: number) {
    const key = edgeKey(a, b);
    if (!d.creases.has(key)) d.creases.set(key, [a, b]);
}

export function writeQuad(
    d: Draft,
    corners: [Corner, Corner, Corner, Corner],
    normal: Point3,
    id = d.cage.quads.length / 4
) {
    for (let i = 0; i < 4; i++) {
        const slot = 4 * id + i;
        d.cage.quads[slot] = corners[i].point;
        d.cage.cornerUVs[2 * slot] = corners[i].uv[0];
        d.cage.cornerUVs[2 * slot + 1] = corners[i].uv[1];
    }
    d.orientation.set(id, normal);
}

export function commit(d: Draft): Cage {
    if (d.creases.size) d.cage.creases = [...d.creases.values()];
    const { control, graph } = checked(d.cage);
    requireValue(graph.boundary === d.boundary, 'Cage edit left an unexpected opening');
    const before = d.net.points.length - d.graph.edges.length + d.net.corners.length / 4;
    const after = control.points.length - graph.edges.length + control.corners.length / 4;
    requireValue(before === after, 'Cage edit changed surface connectivity');
    for (const [face, normal] of d.orientation) {
        requireValue(
            dot(normal, control.normals[face]) > 0,
            'Cage edit inverted quad ' + face + ' at render precision'
        );
    }
    return d.cage;
}
