import { insetRegion } from './inset.ts';
import { cross, dot, normalize, offset } from './math.ts';
import { triangleNormal, walls } from './shell.ts';
import { surface, vertex } from './surface.ts';
import { contours, next, topology, verifyTopology } from './topology.ts';
import { count, finite, measure, positive, requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { MeshEstimate, Point3 } from './types.ts';
import type { Surface } from './surface.ts';

const MAX_CONTOUR = 2048;

export function estimateRegion(
    size: MeshEstimate,
    triangle: number,
    distance: number,
    inset = 0,
    selectedCount = size.triangles
) {
    count(triangle, 0, size.triangles - 1);
    finite(distance);
    if (distance !== 0) positive(Math.abs(distance));
    if (inset !== 0) positive(inset);
    requireValue(inset > 0 || distance !== 0, 'Provide an inset or a nonzero extrusion distance');
    // A connected patch of F triangles has at least F-1 internal edges. Each simple boundary
    // vertex contributes one outgoing edge, and at most two new cap copies at a UV cut.
    const edges = Math.min(MAX_CONTOUR, selectedCount + 2, size.vertices);
    const bands = distance !== 0 && inset !== 0 ? 2 : 1;
    return measure(
        size.vertices + Math.min(size.vertices, 2 * edges) + 4 * edges * bands,
        size.triangles + 2 * edges * bands
    );
}

function select(t: Topology, seed: number, requested?: Set<number>) {
    const { points, corners, twin } = t;
    const faces = corners.length / 3;
    count(seed, 0, faces - 1);
    const normal = normalize(triangleNormal(points, corners, seed * 3));
    const origin = points[corners[seed * 3]];
    let extent = 0;
    for (let k = 0; k < 3; k++) {
        const p = points[corners[seed * 3 + k]];
        extent = Math.max(extent, Math.hypot(...p), Math.hypot(...offset(p, origin, -1)));
    }
    const epsilon = extent * 1e-6;
    const seen = new Uint8Array(faces);
    const selected = new Uint8Array(faces);
    const queue = [seed];
    const region = new Set<number>();
    seen[seed] = selected[seed] = 1;
    for (const face of queue) {
        for (let i = 3 * face; i < 3 * face + 3; i++) {
            region.add(corners[i]);
            const edge = twin[i];
            if (edge === -1) continue;
            const candidate = Math.floor(edge / 3);
            if (requested && !requested.has(candidate)) continue;
            if (seen[candidate]) continue;
            seen[candidate] = 1;
            const k = candidate * 3;
            const n = normalize(triangleNormal(points, corners, k));
            if (dot(normal, n) < 1 - 1e-8) continue;
            let coplanar = true;
            for (let j = k; j < k + 3; j++) {
                if (Math.abs(dot(offset(points[corners[j]], origin, -1), normal)) > epsilon)
                    coplanar = false;
            }
            if (!coplanar) continue;
            selected[candidate] = 1;
            queue.push(candidate);
        }
    }
    requireValue(
        !requested || queue.length === requested.size,
        'Select a connected set of coplanar faces'
    );
    const edges: number[] = [];
    for (const face of queue) {
        for (let i = 3 * face; i < 3 * face + 3; i++) {
            if (twin[i] === -1 || !selected[Math.floor(twin[i] / 3)]) edges.push(i);
        }
    }
    count(edges.length, 3, MAX_CONTOUR);
    return { selected, region, edges, normal, origin };
}

/** Split only render vertices shared by stationary faces and the moving cap. */
function moveCap(mesh: Surface, t: Topology, selected: Uint8Array, moved: Point3[], edges: number) {
    const out = surface();
    const usage = new Uint8Array(t.ids.length);
    for (let i = 0; i < mesh.indices.length; i++) {
        usage[mesh.indices[i]] |= selected[Math.floor(i / 3)] ? 2 : 1;
    }
    const smooth = [new Map<number, number>(), new Map<number, number>()];
    function copy(id: number, moving: number) {
        const points = moving ? moved : t.points;
        const index = vertex(out, points[t.ids[id]], mesh.uvs[id * 2], mesh.uvs[id * 2 + 1]);
        const group = mesh.seams.get(id) ?? id;
        const first = smooth[moving].get(group);
        if (first === undefined) smooth[moving].set(group, index);
        else out.seams.set(index, first);
        return index;
    }
    // Keep source render slots stable. Only vertices used on both sides need new slots.
    for (let id = 0; id < usage.length; id++) copy(id, usage[id] === 2 ? 1 : 0);
    const extra = new Map<number, number>();
    for (let id = 0; id < usage.length; id++) {
        if (usage[id] !== 3) continue;
        requireValue(extra.size < 2 * edges, 'Too many region UV splits');
        extra.set(id, copy(id, 1));
    }
    out.indices = mesh.indices.map((id, i) =>
        selected[Math.floor(i / 3)] ? (extra.get(id) ?? id) : id
    );
    return out;
}

function checkWalls(t: Topology, edges: number[], normal: Point3, distance: number) {
    for (const i of edges) {
        const twin = t.twin[i];
        if (twin === -1) continue;
        const axis = offset(t.points[t.corners[next(i)]], t.points[t.corners[i]], -1);
        const wall = normalize(cross(axis, normal));
        const neighbor = normalize(triangleNormal(t.points, t.corners, 3 * Math.floor(twin / 3)));
        requireValue(
            dot(wall, neighbor) * Math.sign(distance) > -1 + 1e-8,
            'Wall overlaps an adjacent face. Add an inset.'
        );
    }
}

/** Move a connected, coplanar cap and insert a rim and/or walls, keeping existing face IDs. */
export function extrudeRegion(
    mesh: Surface,
    triangle: number,
    distance: number,
    inset = 0,
    requested?: number[]
) {
    const t = topology(mesh);
    const { points, corners } = t;
    const { selected, region, edges, normal, origin } = select(
        t,
        triangle,
        requested ? new Set(requested) : undefined
    );
    const loops = contours(t, edges);
    if (!inset) checkWalls(t, edges, normal, distance);
    if (distance < 0 && !t.boundary.length) {
        let minimum = 0;
        for (const p of points) minimum = Math.min(minimum, dot(offset(p, origin, -1), normal));
        requireValue(distance > minimum, 'Recess would cross the opposite side');
    }
    const rim = inset ? insetRegion(points, region, loops, normal, inset) : points;
    const moved = rim.slice();
    for (const id of region) moved[id] = offset(rim[id], normal, distance);
    for (let i = 0; i < selected.length; i++)
        if (selected[i]) {
            requireValue(
                dot(triangleNormal(moved, corners, 3 * i), normal) > 0,
                'Inset inverts a face'
            );
        }
    const out = moveCap(mesh, t, selected, moved, edges.length);
    if (inset) walls(out, loops, points, rim);
    if (distance) walls(out, loops, rim, moved);
    const bands = inset && distance ? 2 : 1;
    verifyTopology(out, points.length + edges.length * bands, t.boundary.length);
    Object.assign(mesh, out);
}
