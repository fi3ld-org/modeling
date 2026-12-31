import { dot, normalize, offset } from './math.ts';
import { distances } from './paths.ts';
import { triangleNormal } from './shell.ts';
import { next, previous, type Topology } from './topology.ts';
import type { Surface } from './surface.ts';

/** Start with natural boundaries, sharp features, authored cuts and UV
 * discontinuities. A texture discontinuity can supply the generator of
 * a cylinder even when the mesh itself is watertight. */
function boundaries(mesh: Surface, t: Topology, seams?: Uint8Array) {
    const cuts = new Uint8Array(t.corners.length);
    const normals = Array.from({ length: cuts.length / 3 }, (_, f) =>
        normalize(triangleNormal(t.points, t.corners, 3 * f))
    );
    function same(i: number, j: number) {
        const a = 2 * mesh.indices[i],
            b = 2 * mesh.indices[j];
        return mesh.uvs[a] === mesh.uvs[b] && mesh.uvs[a + 1] === mesh.uvs[b + 1];
    }
    for (let i = 0; i < cuts.length; i++) {
        const j = t.twin[i];
        if (j < 0) cuts[i] = 1;
        else if (
            i < j &&
            (seams?.[i] ||
                !same(i, next(j)) ||
                !same(next(i), j) ||
                dot(normals[Math.floor(i / 3)], normals[Math.floor(j / 3)]) < 0.5)
        )
            cuts[i] = cuts[j] = 1;
    }
    return cuts;
}

/** Walk each radial fan in both directions up to the nearest cuts. Two
 * sectors may belong to one connected chart but need distinct unknowns. */
function sectors(t: Topology, cuts: Uint8Array) {
    const slots = new Uint32Array(cuts.length);
    for (let i = 0; i < slots.length; i++) {
        if (slots[i]) continue;
        let j = i;
        slots[i] = i + 1;
        while (!cuts[j]) {
            j = next(t.twin[j]);
            if (slots[j]) break;
            slots[j] = i + 1;
        }
        j = i;
        while (!cuts[previous(j)]) {
            j = t.twin[previous(j)];
            if (slots[j]) break;
            slots[j] = i + 1;
        }
    }
    return slots;
}

function components(t: Topology, cuts: Uint8Array) {
    const seen = new Uint8Array(cuts.length / 3);
    const groups: number[][] = [];
    for (let seed = 0; seed < seen.length; seed++) {
        if (seen[seed]) continue;
        const faces = [seed];
        seen[seed] = 1;
        let open = false;
        for (const face of faces) {
            for (let i = 3 * face; i < 3 * face + 3; i++) {
                if (cuts[i]) {
                    open = true;
                    continue;
                }
                const neighbor = Math.floor(t.twin[i] / 3);
                if (!seen[neighbor]) {
                    seen[neighbor] = 1;
                    faces.push(neighbor);
                }
            }
        }
        // Closed shells will use the separate dominant-axis patches.
        if (open) groups.push(faces);
    }
    return groups;
}

/** Find exactly two simple boundary rings. Slits and branching boundaries
 * already supply cuts and must not be interpreted as annular ends. */
function rings(t: Topology, cuts: Uint8Array, faces: number[]) {
    const following = new Map<number, number>();
    for (const f of faces) {
        for (let i = 3 * f; i < 3 * f + 3; i++) {
            if (!cuts[i]) continue;
            const a = t.corners[i];
            if (following.has(a)) return;
            following.set(a, t.corners[next(i)]);
        }
    }
    if (following.size < 6) return;
    const loops: number[][] = [];
    for (const start of following.keys()) {
        if (loops.length === 2) return;
        const ring: number[] = [];
        let at = start;
        do {
            const to = following.get(at);
            if (to === undefined) return;
            following.delete(at);
            ring.push(at);
            at = to;
        } while (at !== start);
        loops.push(ring);
    }
    return loops.length === 2 ? loops : undefined;
}

/** A sleeve or pipe imported without texture coordinates needs one slit
 * joining the ends. Work only on this component. The sum of graph sizes
 * over all patches is bounded by the original corner count. */
function openSleeve(t: Topology, cuts: Uint8Array, faces: number[]) {
    const pair = rings(t, cuts, faces);
    if (!pair) return false;
    const local = new Map<number, number>();
    for (const f of faces)
        for (let i = 3 * f; i < 3 * f + 3; i++) {
            const point = t.corners[i];
            if (!local.has(point)) local.set(point, local.size);
        }
    // V - E + F = 0 excludes handles.
    if (2 * local.size !== faces.length + pair[0].length + pair[1].length) return false;
    const points = Array.from(local.keys(), (id) => t.points[id]);
    const neighbors: number[][] = points.map(() => []),
        arcs: number[][] = points.map(() => []);
    for (const f of faces)
        for (let i = 3 * f; i < 3 * f + 3; i++) {
            if (cuts[i]) continue;
            const slot = local.get(t.corners[i])!;
            neighbors[slot].push(local.get(t.corners[next(i)])!);
            arcs[slot].push(i);
        }
    const distance = distances(
        points,
        neighbors,
        pair[0].map((id) => local.get(id)!),
        Infinity
    );
    let at = local.get(pair[1][0])!;
    for (const id of pair[1]) {
        const index = local.get(id)!;
        if (distance[index] < distance[at]) at = index;
    }
    const path: number[] = [];
    while (distance[at] > 0) {
        let cost = Infinity,
            best = -1;
        for (let j = 0; j < neighbors[at].length; j++) {
            const to = neighbors[at][j];
            if (distance[to] >= distance[at]) continue;
            const score = distance[to] + Math.hypot(...offset(points[to], points[at], -1));
            if (score < cost) {
                best = j;
                cost = score;
            }
        }
        if (best < 0) return false;
        path.push(arcs[at][best]);
        at = neighbors[at][best];
    }
    for (const i of path) cuts[i] = cuts[t.twin[i]] = 1;
    return path.length > 0;
}

export function naturalPatches(mesh: Surface, t: Topology, seams?: Uint8Array) {
    const cuts = boundaries(mesh, t, seams);
    let patches = components(t, cuts),
        changed = false;
    for (const faces of patches) if (openSleeve(t, cuts, faces)) changed = true;
    if (changed) patches = components(t, cuts);
    return { cuts, slots: sectors(t, cuts), patches };
}
