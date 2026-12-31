import { bounds, cross, dot, edgeKey, offset, pointKey, position } from './math.ts';
import { checkIndices, checkPositions, checkUvs, finite, list, measure } from './validation.ts';
import type { Mesh, MeshReport } from './types.ts';

function disjointSets(n: number) {
    const parent = new Int32Array(n).fill(-1);
    function root(i: number): number {
        while (parent[i] >= 0) {
            if (parent[parent[i]] >= 0) parent[i] = parent[parent[i]];
            i = parent[i];
        }
        return i;
    }
    function join(a: number, b: number) {
        let i = root(a),
            j = root(b);
        if (i === j) return;
        if (parent[i] > parent[j]) [i, j] = [j, i];
        parent[i] += parent[j];
        parent[j] = i;
    }
    return { join, root };
}

function next(index: number) {
    return index % 3 === 2 ? index - 2 : index + 1;
}

/** Measure geometric topology at the precision the renderer sees, independent of UV/normal splits. */
export function inspectMesh(mesh: Mesh): MeshReport {
    const { positions, indices, normals, uvs } = mesh;
    const vertices = checkPositions(positions);
    const triangles = checkIndices(indices, vertices);
    checkUvs(uvs, vertices);
    list(normals, positions.length, positions.length);
    for (const n of normals) finite(n);

    const points = new Map<string, number>();
    const ids = new Uint32Array(vertices);
    const positions32 = positions.map(Math.fround);
    for (let i = 0; i < vertices; i++) {
        const key = pointKey(positions32, i);
        const id = points.get(key) ?? points.size;
        points.set(key, id);
        ids[i] = id;
    }
    const box = bounds(positions32);
    const corners = indices.map((i) => ids[i]);
    const edges = new Map<number, { start: number; count: number; balance: number }>();
    const components = disjointSets(points.size);
    // A vertex can join disconnected fans even if every edge has two incident faces.
    const fans = disjointSets(corners.length);
    const invalid = new Set<number>();
    let area = 0,
        signedVolume = 0,
        degenerateTriangles = 0;
    for (let i = 0; i < corners.length; i++) {
        if (i % 3 === 0) {
            const a = position(positions32, indices[i]);
            const b = position(positions32, indices[i + 1]);
            const c = position(positions32, indices[i + 2]);
            const n = cross(offset(b, a, -1), offset(c, a, -1));
            const faceArea = Math.hypot(...n) / 2;
            if (faceArea === 0) degenerateTriangles++;
            area += faceArea;
            signedVolume += dot(offset(a, box.center, -1), n) / 6;
        }
        const a = corners[i],
            b = corners[next(i)];
        components.join(a, b);
        const key = edgeKey(a, b);
        const edge = edges.get(key);
        const direction = a < b ? 1 : -1;
        if (!edge) {
            edges.set(key, { start: i, count: 1, balance: direction });
            continue;
        }
        edge.count++;
        edge.balance += direction;
        const j = edge.start;
        const same = a === corners[j];
        fans.join(i, same ? j : next(j));
        fans.join(next(i), same ? next(j) : j);
        if (edge.count > 2) {
            invalid.add(a);
            invalid.add(b);
        }
    }
    let boundaryEdges = 0,
        nonManifoldEdges = 0,
        inconsistentEdges = 0;
    for (const { count, balance } of edges.values()) {
        if (count === 1) boundaryEdges++;
        else if (count > 2) nonManifoldEdges++;
        else if (balance !== 0) inconsistentEdges++;
    }
    const first = new Int32Array(points.size).fill(-1);
    for (let i = 0; i < corners.length; i++) {
        const v = corners[i];
        const fan = fans.root(i);
        if (first[v] === -1) first[v] = fan;
        else if (first[v] !== fan) invalid.add(v);
    }
    let componentCount = 0;
    for (let i = 0; i < points.size; i++) {
        if (components.root(i) === i) componentCount++;
        if (first[i] === -1) invalid.add(i);
    }
    return {
        ...measure(vertices, triangles),
        ...box,
        area,
        signedVolume,
        weldedVertices: points.size,
        boundaryEdges,
        nonManifoldEdges,
        nonManifoldVertices: invalid.size,
        inconsistentEdges,
        degenerateTriangles,
        components: componentCount,
        eulerCharacteristic: points.size - edges.size + triangles,
        closed: !(
            boundaryEdges ||
            nonManifoldEdges ||
            invalid.size ||
            inconsistentEdges ||
            degenerateTriangles
        ),
    };
}
