import { chartEdges, controlCharts, refineCharts } from './cageCharts.ts';
import { connect, creaseKeys, nextCorner, quadNormals } from './cageNet.ts';
import { edgeKey, position } from './math.ts';
import { verifyTopology } from './topology.ts';
import {
    checkPositions,
    checkUvs,
    count,
    fields,
    list,
    MAX_TRIANGLES,
    measure,
    requireValue,
} from './validation.ts';
import type { Charts } from './cageCharts.ts';
import type { ControlNet, QuadGraph } from './cageNet.ts';
import type { Surface } from './surface.ts';
import type { Cage, Point3 } from './types.ts';

function controls(cage: Cage, steps: number): ControlNet {
    const n = checkPositions(cage.positions);
    const corners = cage.quads;
    const maxFaces = MAX_TRIANGLES / (2 * steps * steps);
    list(corners, 4, 4 * maxFaces);
    const faces = count(corners.length / 4, 1, maxFaces);
    // Reject obviously excessive nets before allocating the adjacency or chart maps.
    measure(n + faces * (steps - 1) ** 2, 2 * faces * steps * steps);
    for (const id of corners) count(id, 0, n - 1);
    if (cage.cornerUVs !== undefined) checkUvs(cage.cornerUVs, corners.length);
    const creases = creaseKeys(cage.creases === undefined ? [] : cage.creases, n, corners.length);
    const points = Array.from({ length: n }, (_, i) => position(cage.positions, i));
    return { points, corners, creases, normals: quadNormals(points, corners) };
}

function add(target: Point3, p: Point3) {
    for (let k = 0; k < 3; k++) target[k] += p[k];
}

function average(...points: Point3[]): Point3 {
    const result: Point3 = [0, 0, 0];
    for (const p of points) add(result, p);
    for (let k = 0; k < 3; k++) result[k] /= points.length;
    return result;
}

/** All Catmull–Clark stencils use the previous net. Keep geometric IDs for old points,
 * then allocate one point per undirected edge and one per face in traversal order. */
function refine(net: ControlNet, graph: QuadGraph): ControlNet {
    const { points, corners } = net;
    const { edges, edgeAt } = graph;
    const n = points.length;
    const faces: Point3[] = [];
    const sums = points.map((): Point3 => [0, 0, 0]);
    const hard = points.map((): Point3 => [0, 0, 0]);
    const valence = new Uint32Array(n),
        sharp = new Uint32Array(n);
    for (let i = 0; i < corners.length; i += 4) {
        const center = average(
            points[corners[i]],
            points[corners[i + 1]],
            points[corners[i + 2]],
            points[corners[i + 3]]
        );
        faces.push(center);
        for (let j = i; j < i + 4; j++) add(sums[corners[j]], center);
    }
    const creases = new Set<number>();
    const midpoints: Point3[] = [];
    for (let e = 0; e < edges.length; e++) {
        const edge = edges[e];
        const i = edge.first;
        const a = corners[i],
            b = corners[nextCorner(i)];
        const p = points[a],
            q = points[b];
        valence[a]++;
        valence[b]++;
        // Twice this edge's midpoint contributes to the smooth rule at both ends.
        add(sums[a], p);
        add(sums[a], q);
        add(sums[b], p);
        add(sums[b], q);
        if (edge.sharp) {
            sharp[a]++;
            sharp[b]++;
            add(hard[a], q);
            add(hard[b], p);
            midpoints.push(average(p, q));
            if (edge.second !== -1) {
                creases.add(edgeKey(a, n + e));
                creases.add(edgeKey(b, n + e));
            }
        } else {
            midpoints.push(
                average(p, q, faces[Math.floor(i / 4)], faces[Math.floor(edge.second / 4)])
            );
        }
    }
    const moved = points.map((p, id): Point3 => {
        if (sharp[id] >= 3) return p;
        const degree = valence[id];
        const result: Point3 = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
            // Two hard neighbors use the cubic boundary mask. Otherwise use
            // (mean face point + 2 * mean edge midpoint + (degree - 3) * P) / degree.
            result[k] =
                sharp[id] === 2
                    ? (6 * p[k] + hard[id][k]) / 8
                    : (sums[id][k] / degree + (degree - 3) * p[k]) / degree;
        }
        return result;
    });
    const children: number[] = [];
    for (let i = 0; i < corners.length; i += 4) {
        for (let k = 0; k < 4; k++) {
            children.push(
                corners[i + k],
                n + edgeAt[i + k],
                n + edges.length + i / 4,
                n + edgeAt[i + ((k + 3) & 3)]
            );
        }
    }
    const next = moved.concat(midpoints, faces);
    return {
        points: next,
        corners: children,
        creases,
        normals: quadNormals(next, children, net.normals),
    };
}

/** Emit two triangles per final patch. Contiguous descendants make each source quad's range
 * exactly 2 * 4**levels triangles, including at the unsmoothed control level. */
function render(net: ControlNet, charts: Charts, boundary: number): Surface {
    const positions: number[] = [],
        indices: number[] = [];
    for (const point of charts.points) positions.push(...net.points[point]);
    const { slots, uvs, seams } = charts;
    for (let i = 0; i < slots.length; i += 4) {
        indices.push(slots[i], slots[i + 1], slots[i + 2], slots[i], slots[i + 2], slots[i + 3]);
    }
    const mesh = { positions, indices, uvs, seams };
    verifyTopology(mesh, net.points.length, boundary);
    return mesh;
}

export function planCage(cage: Cage) {
    fields(cage, 'kind positions quads levels creases cornerUVs modifiers');
    requireValue(cage.kind === 'cage', 'Expected a control cage');
    const levels = count(cage.levels, 0, 4);
    const steps = 2 ** levels;
    const control = controls(cage, steps);
    const graph = connect(control);
    const base = controlCharts(control, graph, cage.cornerUVs);
    const edges = chartEdges(base, graph, levels > 0),
        faces = control.corners.length / 4;
    // Each render edge gains steps - 1 samples, each face gets its own square interior.
    const estimate = measure(
        base.points.length + edges * (steps - 1) + faces * (steps - 1) ** 2,
        2 * faces * steps * steps
    );
    const boundary = graph.boundary * steps;
    const renderEdges = edges * steps + faces * (2 * steps * (steps - 1) + steps * steps);
    return {
        control,
        graph,
        estimate,
        boundary,
        renderEdges,
        create: (): Surface => {
            let net = control,
                charts = base;
            for (let level = 0; level < levels; level++) {
                const links = level === 0 ? graph : connect(net);
                charts = refineCharts(charts, links, net.points.length);
                net = refine(net, links);
            }
            requireValue(charts.points.length === estimate.vertices, 'Unexpected cage chart size');
            return render(net, charts, boundary);
        },
    };
}
