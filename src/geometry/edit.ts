import { dot, edgeKey, offset, position } from './math.ts';
import { checkIds, countKind, elementVertices, indexed } from './selection.ts';
import { triangleNormal } from './shell.ts';
import { surface, vertex } from './surface.ts';
import { next, previous, setPoints, topology, verifyTopology } from './topology.ts';
import { requireValue } from './validation.ts';
import type { Surface } from './surface.ts';
import type { Point3, TopologyModifier } from './types.ts';

type SelectionTransform = Extract<TopologyModifier, { kind: 'transformSelection' }>;

/** Scale about the pivot, rotate in local YXZ order and finally translate. */
export function transformSelection(mesh: Surface, edit: SelectionTransform) {
    const t = indexed(mesh);
    const { kind, ids } = edit.selection;
    checkIds(ids, countKind(t, kind));
    const selected = new Set(ids.flatMap((id) => elementVertices(t, kind, id)));
    const pivot: Point3 = [0, 0, 0];
    if (edit.pivot) {
        for (let k = 0; k < 3; k++) pivot[k] = edit.pivot[k];
    } else {
        // Compute in point order so changing the order of selection cannot change a transform.
        for (let i = 0; i < t.points.length; i++)
            if (selected.has(i)) {
                for (let k = 0; k < 3; k++) pivot[k] += t.points[i][k];
            }
        for (let k = 0; k < 3; k++) pivot[k] /= selected.size;
    }
    const { rotation = [0, 0, 0], translation = [0, 0, 0], scale = [1, 1, 1] } = edit;
    const sin = rotation.map(Math.sin),
        cos = rotation.map(Math.cos);
    const moved = t.points.slice();
    for (const id of selected) {
        const p = offset(t.points[id], pivot, -1);
        for (let k = 0; k < 3; k++) p[k] *= scale[k];
        for (const axis of [2, 0, 1]) {
            const a = (axis + 1) % 3,
                b = (axis + 2) % 3;
            const x = p[a],
                y = p[b];
            p[a] = x * cos[axis] - y * sin[axis];
            p[b] = x * sin[axis] + y * cos[axis];
        }
        const q = offset(offset(p, pivot), translation);
        moved[id] = [Math.fround(q[0]), Math.fround(q[1]), Math.fround(q[2])];
    }
    // Rigid rotations of complete faces can point in any direction. Across a partial selection,
    // retain the orientation of the adjacent triangles, allowing a right-angle fold.
    for (let i = 0; i < t.corners.length; i += 3) {
        const a = selected.has(t.corners[i]);
        if (a === selected.has(t.corners[i + 1]) && a === selected.has(t.corners[i + 2])) continue;
        const before = triangleNormal(t.points, t.corners, i),
            after = triangleNormal(moved, t.corners, i);
        requireValue(
            dot(before, after) >= -1e-8 * Math.hypot(...before) * Math.hypot(...after),
            'Selection would invert face ' + i / 3
        );
    }
    setPoints(mesh, t.ids, moved);
    verifyTopology(mesh, t.points.length, t.boundary.length);
}

/** Keep surviving render vertices and triangles in source order. A deleted seam representative
 * hands its smoothing group to the first surviving member, independently of UV values. */
export function deleteFaces(mesh: Surface, faces: number[]) {
    checkIds(faces, mesh.indices.length / 3);
    requireValue(faces.length < mesh.indices.length / 3, 'Cannot delete every face');
    topology(mesh);
    const removed = new Set(faces);
    const indices = mesh.indices.filter((_, i) => !removed.has(Math.floor(i / 3)));
    const remap = new Int32Array(mesh.positions.length / 3).fill(-1);
    for (const index of indices) remap[index] = 0;
    const groups = new Map<number, number>();
    const out = surface();
    for (let i = 0; i < remap.length; i++) {
        if (remap[i] === -1) continue;
        const id = vertex(out, position(mesh.positions, i), mesh.uvs[i * 2], mesh.uvs[i * 2 + 1]);
        remap[i] = id;
        const key = mesh.seams.get(i) ?? i;
        const first = groups.get(key);
        if (first === undefined) groups.set(key, id);
        else out.seams.set(id, first);
    }
    out.indices = indices.map((i) => remap[i]);
    topology(out);
    Object.assign(mesh, out);
}

function edgeAt(mesh: Surface, i: number, seams: boolean) {
    const a = mesh.indices[i],
        b = mesh.indices[next(i)];
    return seams ? edgeKey(mesh.seams.get(a) ?? a, mesh.seams.get(b) ?? b) : edgeKey(a, b);
}

/** Bisect each incident triangle on both sides. A split seam gets two UV samples and a single
 * welded point. Keep the first child in its source face slot and append the remaining children. */
export function splitEdges(mesh: Surface, edges: number[], ratio = 0.5) {
    const t = indexed(mesh);
    checkIds(edges, t.edges.length);
    const middle = new Map<number, number>();
    let boundary = t.boundary.length;
    for (const id of [...edges].sort((a, b) => a - b)) {
        const i = t.edges[id],
            j = t.twin[i];
        const a = t.points[t.corners[i]],
            b = t.points[t.corners[next(i)]];
        const p = offset(a, offset(b, a, -1), ratio);
        function insert(corner: number, weight: number) {
            const l = 2 * mesh.indices[corner],
                r = 2 * mesh.indices[next(corner)];
            const uv = (k: number) => mesh.uvs[l + k] * (1 - weight) + mesh.uvs[r + k] * weight;
            return vertex(mesh, p, uv(0), uv(1));
        }
        const first = insert(i, ratio);
        middle.set(i, first);
        if (j === -1) boundary++;
        else if (edgeAt(mesh, i, false) === edgeAt(mesh, j, false)) middle.set(j, first);
        else {
            const second = insert(j, 1 - ratio);
            middle.set(j, second);
            if (edgeAt(mesh, i, true) === edgeAt(mesh, j, true)) mesh.seams.set(second, first);
        }
    }
    const src = mesh.indices,
        out = src.slice();
    const children: [parent: number, child: number][] = [];
    for (let start = 0; start < src.length; start += 3) {
        const cuts = [start, start + 1, start + 2].filter((i) => middle.has(i));
        if (!cuts.length) continue;
        children.push([start, start]);
        for (let j = 0; j < cuts.length; j++) children.push([start, out.length + 3 * j]);
        // Put a lone cut first, or rotate so the two consecutive cuts are first.
        const i = cuts.length === 2 && next(cuts[0]) !== cuts[1] ? cuts[1] : cuts[0];
        const a = src[i],
            b = src[next(i)],
            c = src[previous(i)];
        const p = middle.get(i)!;
        if (cuts.length === 1) {
            out[start] = a;
            out[start + 1] = p;
            out[start + 2] = c;
            out.push(p, b, c);
        } else {
            const q = middle.get(next(i))!;
            out[start] = p;
            out[start + 1] = b;
            out[start + 2] = q;
            if (cuts.length === 2) out.push(a, p, q, a, q, c);
            else {
                const r = middle.get(previous(i))!;
                out.push(a, p, r, r, q, c, p, q, r);
            }
        }
    }
    mesh.indices = out;
    const result = verifyTopology(mesh, t.points.length + edges.length, boundary);
    for (const [parent, child] of children) {
        const before = triangleNormal(t.points, t.corners, parent);
        const after = triangleNormal(result.points, result.corners, child);
        requireValue(
            dot(before, after) > 0,
            'Edge split would invert face ' + parent / 3 + ' at render precision'
        );
    }
}
