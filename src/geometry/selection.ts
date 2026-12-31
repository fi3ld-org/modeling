import { contours, next, previous, topology } from './topology.ts';
import { dot, normalize } from './math.ts';
import { triangleNormal } from './shell.ts';
import { count, fields, list, MAX_TRIANGLES, MAX_VERTICES, requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type {
    Mesh,
    MeshEstimate,
    MeshSelection,
    Point3,
    TopologyKind,
    TopologySelector,
} from './types.ts';

/** First occurrence of each undirected edge in face order. Both corners resolve to the same ID. */
export type IndexedTopology = Omit<Topology, 'adjacent' | 'border'> & {
    edges: number[];
    edgeIds: Uint32Array;
    loops: number[][];
    boundaryIds: Int32Array;
};

export function indexed(mesh: Pick<Mesh, 'positions' | 'indices'>): IndexedTopology {
    const t = topology(mesh);
    const edges: number[] = [];
    const edgeIds = new Uint32Array(t.corners.length);
    for (let i = 0; i < t.corners.length; i++) {
        const j = t.twin[i];
        if (j >= 0 && j < i) continue;
        edgeIds[i] = edges.length;
        if (j >= 0) edgeIds[j] = edges.length;
        edges.push(i);
    }
    const loops = contours(t, t.boundary);
    const boundaryIds = new Int32Array(t.points.length).fill(-1);
    for (let i = 0; i < loops.length; i++) for (const id of loops[i]) boundaryIds[id] = i;
    // The ordered half-edges are enough for queries. Do not retain both temporary
    // neighbor lists per point for the lifetime of a prepared topology reader.
    const { points, ids, corners, twin, first, boundary } = t;
    return { points, ids, corners, twin, first, boundary, edges, edgeIds, loops, boundaryIds };
}

export function countKind(t: IndexedTopology, kind: TopologyKind) {
    switch (kind) {
        case 'vertex':
            return t.points.length;
        case 'edge':
            return t.edges.length;
        case 'face':
            return t.corners.length / 3;
        case 'boundary':
            return t.loops.length;
    }
}

export function checkIds(ids: number[], total: number) {
    list(ids, 1, 256);
    for (const id of ids) count(id, 0, total - 1);
    requireValue(new Set(ids).size === ids.length, 'Duplicate topology ID');
}

function upperBound(kind: TopologyKind, size: Pick<MeshEstimate, 'vertices' | 'triangles'>) {
    switch (kind) {
        case 'vertex':
            return size.vertices;
        case 'edge':
            return size.triangles * 3;
        case 'face':
            return size.triangles;
        case 'boundary':
            return Math.floor(size.vertices / 3);
        default:
            throw new RangeError('Unknown topology kind');
    }
}

export function checkSelection(selection: MeshSelection, size: MeshEstimate) {
    fields(selection, 'kind ids');
    checkIds(selection.ids, upperBound(selection.kind, size));
}

/** Check the request independently of a document. Actual element counts are verified on read. */
export function validateTopologySelector(value: unknown): asserts value is TopologySelector {
    requireValue(value && typeof value === 'object', 'Expected a topology selector');
    fields(value, 'kind ids around offset limit');
    const { kind = 'face', ids, around, offset = 0, limit = 8 } = value as TopologySelector;
    const max = { vertices: MAX_VERTICES, triangles: MAX_TRIANGLES };
    const capacity = upperBound(kind, max);
    count(offset, 0, 3 * max.triangles);
    count(limit, 1, 32);
    if (ids !== undefined) {
        requireValue(around === undefined, 'Choose either IDs or a neighborhood');
        checkIds(ids, capacity);
    }
    if (around !== undefined) {
        fields(around, 'kind id');
        count(around.id, 0, upperBound(around.kind, max) - 1);
    }
}

export function faceCorners(id: number) {
    return [3 * id, 3 * id + 1, 3 * id + 2];
}

export function edgeFaces(t: IndexedTopology, id: number) {
    const edge = t.edges[id],
        other = t.twin[edge];
    return other < 0 ? [Math.floor(edge / 3)] : [Math.floor(edge / 3), Math.floor(other / 3)];
}

/** Use the same angle for inspection and selection, independently of
 * smoothing groups or UV seams. Round sub-millidegree Float32 noise so a
 * regular dodecagon falls on the same side of the threshold on every edge. */
export function bendDegrees(t: IndexedTopology, i: number, normals?: Point3[]) {
    const j = t.twin[i];
    if (j < 0) return null;
    function direction(corner: number) {
        const face = Math.floor(corner / 3);
        return normals?.[face] ?? normalize(triangleNormal(t.points, t.corners, 3 * face));
    }
    const cosine = dot(direction(i), direction(j));
    const degrees = (Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI;
    return Math.round(degrees * 10000) / 10000;
}

export function elementVertices(t: IndexedTopology, kind: TopologyKind, id: number): number[] {
    switch (kind) {
        case 'vertex':
            return [id];
        case 'face':
            return faceCorners(id).map((i) => t.corners[i]);
        case 'boundary':
            return t.loops[id];
        case 'edge': {
            const edge = t.edges[id];
            return [t.corners[edge], t.corners[next(edge)]];
        }
    }
}

/** Walk the one-ring in winding order, including both ends of an open fan. */
export function incident(t: IndexedTopology, id: number) {
    const corners: number[] = [],
        edges: number[] = [],
        vertices: number[] = [];
    let i = t.first[id];
    do {
        corners.push(i);
        edges.push(t.edgeIds[i]);
        vertices.push(t.corners[next(i)]);
        const incoming = previous(i);
        i = t.twin[incoming];
        if (i === -1) {
            edges.push(t.edgeIds[incoming]);
            vertices.push(t.corners[incoming]);
            break;
        }
    } while (i !== t.first[id]);
    return { corners, edges, vertices };
}
