import { offset, position } from './math.ts';
import {
    bendDegrees,
    checkIds,
    countKind,
    edgeFaces,
    elementVertices,
    faceCorners,
    incident,
    indexed,
    validateTopologySelector,
} from './selection.ts';
import { triangleNormal } from './shell.ts';
import { next } from './topology.ts';
import { checkMesh, count } from './validation.ts';
import type { IndexedTopology } from './selection.ts';
import type {
    Mesh,
    Point2,
    Point3,
    TopologyItem,
    TopologyKind,
    TopologyPage,
    TopologySelector,
} from './types.ts';

const PREVIEW = 12;
const PAGE_CHARACTERS = 11_600;
type Attributes = Pick<Mesh, 'uvs' | 'normals'> & { indices: ArrayLike<number> };

function adjacent(
    t: IndexedTopology,
    kind: TopologyKind,
    around: NonNullable<TopologySelector['around']>
): number[] {
    const { id, kind: seed } = around;
    count(id, 0, countKind(t, seed) - 1);
    if (seed === 'vertex') {
        const ring = incident(t, id);
        switch (kind) {
            case 'vertex':
                return ring.vertices;
            case 'edge':
                return ring.edges;
            case 'face':
                return ring.corners.map((i) => Math.floor(i / 3));
            case 'boundary':
                return t.boundaryIds[id] === -1 ? [] : [t.boundaryIds[id]];
        }
    }
    const vertices = elementVertices(t, seed, id);
    if (kind === 'vertex') return vertices;
    if (seed === 'edge') {
        const start = t.edges[id];
        switch (kind) {
            case 'edge': {
                const neighbors = new Set(vertices.flatMap((v) => incident(t, v).edges));
                neighbors.delete(id);
                return [...neighbors];
            }
            case 'face':
                return edgeFaces(t, id);
            case 'boundary':
                return t.twin[start] === -1 ? [t.boundaryIds[t.corners[start]]] : [];
        }
    }
    if (seed === 'boundary') {
        if (kind === 'boundary') return [id];
        const starts = vertices.map((v) => t.first[v]);
        if (kind === 'edge') return starts.map((i) => t.edgeIds[i]);
        return [...new Set(starts.map((i) => Math.floor(i / 3)))];
    }
    const corners = faceCorners(id);
    if (kind === 'edge') return corners.map((i) => t.edgeIds[i]);
    if (kind === 'boundary')
        return [
            ...new Set(
                corners.filter((i) => t.twin[i] === -1).map((i) => t.boundaryIds[t.corners[i]])
            ),
        ];
    return corners.filter((i) => t.twin[i] >= 0).map((i) => Math.floor(t.twin[i] / 3));
}

function uv(mesh: Attributes, id: number): Point2 {
    return [mesh.uvs[id * 2], mesh.uvs[id * 2 + 1]];
}

function differs(values: number[], a: number, b: number, size: number) {
    for (let i = 0; i < size; i++)
        if (Math.fround(values[a * size + i]) !== Math.fround(values[b * size + i])) return true;
    return false;
}

function readItem(
    mesh: Attributes,
    t: IndexedTopology,
    kind: TopologyKind,
    id: number
): TopologyItem {
    const vertices = elementVertices(t, kind, id);
    const point = (index: number): Point3 => [...t.points[index]];
    switch (kind) {
        case 'vertex': {
            const ring = incident(t, id);
            const copies = new Set(ring.corners.map((i) => mesh.indices[i]));
            return {
                kind,
                id,
                position: point(id),
                boundary: t.boundaryIds[id] === -1 ? null : t.boundaryIds[id],
                valence: ring.edges.length,
                neighbors: ring.vertices.slice(0, PREVIEW),
                edges: ring.edges.slice(0, PREVIEW),
                faces: ring.corners.slice(0, PREVIEW).map((i) => Math.floor(i / 3)),
                renderCount: copies.size,
                copies: [...copies]
                    .slice(0, PREVIEW)
                    .map((i) => ({ id: i, uv: uv(mesh, i), normal: position(mesh.normals, i) })),
            };
        }
        case 'edge': {
            const i = t.edges[id],
                j = t.twin[i];
            const positions = vertices.map(point);
            const pairs =
                j === -1
                    ? []
                    : [
                          [mesh.indices[i], mesh.indices[next(j)]],
                          [mesh.indices[next(i)], mesh.indices[j]],
                      ];
            return {
                kind,
                id,
                vertices,
                positions,
                faces: edgeFaces(t, id),
                boundary: j === -1 ? t.boundaryIds[vertices[0]] : null,
                length: Math.hypot(...offset(positions[0], positions[1], -1)),
                bendDegrees: bendDegrees(t, i),
                split: pairs.some(([a, b]) => a !== b),
                uvSeam: pairs.some(([a, b]) => differs(mesh.uvs, a, b, 2)),
                normalSeam: pairs.some(([a, b]) => differs(mesh.normals, a, b, 3)),
            };
        }
        case 'face': {
            const corners = faceCorners(id);
            const renderVertices = corners.map((i) => mesh.indices[i]);
            const normal: Point3 = triangleNormal(t.points, t.corners, 3 * id);
            const length = Math.hypot(...normal);
            for (let k = 0; k < 3; k++) normal[k] /= length;
            return {
                kind,
                id,
                vertices,
                renderVertices,
                positions: vertices.map(point),
                uvs: renderVertices.map((i) => uv(mesh, i)),
                normal,
                area: length / 2,
                edges: corners.map((i) => t.edgeIds[i]),
                neighbors: corners.map((i) =>
                    t.twin[i] === -1 ? null : Math.floor(t.twin[i] / 3)
                ),
            };
        }
        case 'boundary': {
            let length = 0;
            for (let i = 0; i < vertices.length; i++) {
                const a = t.points[vertices[i]],
                    b = t.points[vertices[(i + 1) % vertices.length]];
                length += Math.hypot(...offset(a, b, -1));
            }
            const preview = vertices.slice(0, PREVIEW);
            return {
                kind,
                id,
                size: vertices.length,
                length,
                vertices: preview,
                edges: preview.map((v) => t.edgeIds[t.first[v]]),
            };
        }
    }
}

/** A read-only local topology page. Use nextOffset even if the previous page was short. */
export function inspectTopology(mesh: Mesh, selector: TopologySelector = {}): TopologyPage {
    validateTopologySelector(selector);
    checkMesh(mesh);
    return page(mesh, indexed(mesh), selector);
}

/** Snapshot once for related queries. Neither later edits to the source buffers nor changes to a
 * returned page can affect the private index. Prepare a fresh reader for a new mesh revision. */
export function prepareTopology(mesh: Mesh): (selector?: TopologySelector) => TopologyPage {
    checkMesh(mesh);
    const t = indexed(mesh);
    const snapshot: Attributes = {
        indices: Uint32Array.from(mesh.indices),
        normals: Array.from(mesh.normals),
        uvs: Array.from(mesh.uvs),
    };
    return (selector = {}) => {
        validateTopologySelector(selector);
        return page(snapshot, t, selector);
    };
}

function page(mesh: Attributes, t: IndexedTopology, selector: TopologySelector): TopologyPage {
    const { kind = 'face', around, offset = 0, limit = 8 } = selector;
    const capacity = countKind(t, kind);
    if (selector.ids) checkIds(selector.ids, capacity);
    const ids = around ? adjacent(t, kind, around) : selector.ids;
    const total = ids?.length ?? capacity;
    const items: TopologyItem[] = [];
    let used = 0;
    for (let i = offset; i < Math.min(total, offset + limit); i++) {
        const item = readItem(mesh, t, kind, ids ? ids[i] : i);
        used += JSON.stringify(item).length + 1;
        if (used > PAGE_CHARACTERS) break;
        items.push(item);
    }
    const cursor = offset + items.length;
    return {
        kind,
        counts: {
            vertices: t.points.length,
            edges: t.edges.length,
            faces: t.corners.length / 3,
            boundaries: t.loops.length,
            renderVertices: t.ids.length,
        },
        total,
        offset,
        items,
        ...(cursor < total ? { nextOffset: cursor } : {}),
    };
}
