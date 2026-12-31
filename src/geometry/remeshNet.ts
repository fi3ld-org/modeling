import { cross, dot, offset } from './math.ts';
import { distance2, projector } from './remeshProjection.ts';
import { surface, vertex } from './surface.ts';
import { next, topology, verifyTopology } from './topology.ts';
import { requireValue } from './validation.ts';
import type { Surface } from './surface.ts';
import type { Point2, Point3 } from './types.ts';

/** Points are welded. UV and smoothing groups belong to the separate render slots.
 * A point with multiple slots is pinned, so a mobile point always has one UV. */
export type Point = {
    id: number;
    p: Point3;
    star: Set<Face>;
    seed: number;
    open: boolean;
    pinned: boolean;
};
export type Slot = { id: number; point: Point; uv: Point2; shade: number };
export type Triangle = [Slot, Slot, Slot];
export type Face = { tri: Triangle; source: number };
export type Net = ReturnType<typeof net>;

// Includes deleted slots until compaction. 65536 input slots plus two per cut.
export function pair(a: number, b: number) {
    return Math.min(a, b) * 131072 + Math.max(a, b);
}
export function edge(a: Slot, b: Slot) {
    return pair(a.point.id, b.point.id);
}

export function normal([a, b, c]: Triangle) {
    return cross(offset(b.point.p, a.point.p, -1), offset(c.point.p, a.point.p, -1));
}

export function sign([a, b, c]: Triangle) {
    const f = Math.fround;
    const x = f(a.uv[0]),
        y = f(a.uv[1]);
    return Math.sign((f(b.uv[0]) - x) * (f(c.uv[1]) - y) - (f(c.uv[0]) - x) * (f(b.uv[1]) - y));
}

export function quality(tri: Triangle, n = normal(tri)) {
    const [a, b, c] = tri;
    const x = a.point.p,
        y = b.point.p,
        z = c.point.p;
    const d = distance2(x, y) + distance2(y, z) + distance2(z, x);
    // Squared triangle mean ratio, one for an equilateral triangle.
    return (12 * dot(n, n)) / (d * d);
}

export function aligned(n: Point3, m: Point3) {
    const d = dot(n, m);
    return d > 0 && d * d >= 0.5 * dot(n, n) * dot(m, m);
}

export function attach(faces: Set<Face>, source: number, tri: Triangle) {
    const face = { tri, source };
    faces.add(face);
    for (const slot of tri) slot.point.star.add(face);
    return face;
}

export function detach(faces: Set<Face>, face: Face) {
    faces.delete(face);
    for (const slot of face.tri) slot.point.star.delete(face);
}

export function net(mesh: Surface, angle: number) {
    const t = topology(mesh);
    const points: Point[] = t.points.map((p, id) => ({
        id,
        p,
        star: new Set(),
        seed: Math.floor(t.first[id] / 3),
        open: !!t.border[id].length,
        pinned: false,
    }));
    const slots: Slot[] = Array.from(t.ids, (x, id) => ({
        id,
        point: points[x],
        uv: [mesh.uvs[2 * id], mesh.uvs[2 * id + 1]],
        shade: mesh.seams.get(id) ?? id,
    }));
    const faces = new Set<Face>();
    const source: Triangle[] = [];
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const tri: Triangle = [
            slots[mesh.indices[i]],
            slots[mesh.indices[i + 1]],
            slots[mesh.indices[i + 2]],
        ];
        source.push(tri);
        attach(faces, i / 3, tri);
    }
    const cuts = new Uint8Array(t.corners.length);
    const locked = new Set<number>();
    const normals = source.map(normal),
        signs = source.map(sign),
        cosine = Math.cos(angle);
    for (let i = 0; i < cuts.length; i++) {
        const j = t.twin[i];
        if (j >= 0 && j < i) continue;
        const a = t.corners[i],
            b = t.corners[next(i)];
        if (
            j >= 0 &&
            angle > 0 &&
            mesh.indices[i] === mesh.indices[next(j)] &&
            mesh.indices[next(i)] === mesh.indices[j]
        ) {
            const l = Math.floor(i / 3),
                r = Math.floor(j / 3),
                n = normals[l],
                m = normals[r];
            if (signs[l] === signs[r] && dot(n, m) > cosine * Math.sqrt(dot(n, n) * dot(m, m)))
                continue;
        }
        cuts[i] = 1;
        if (j >= 0) cuts[j] = 1;
        points[a].pinned = points[b].pinned = true;
        locked.add(pair(a, b));
    }
    // One point and two faces disappear per interior collapse. Splitting a
    // boundary adds one edge and one face, every other cut adds two faces.
    return {
        points,
        slots,
        faces,
        locked,
        project: projector(t, mesh, cuts),
        boundary: t.boundary.length,
        active: slots.length,
        visits: 0,
        expected: points.length,
        euler2: 2 * points.length - source.length - t.boundary.length,
    };
}

export function writeNet(mesh: Surface, state: Net) {
    const { faces, slots, boundary, expected, euler2 } = state;
    const out = surface(),
        groups = new Map<number, number>();
    const ids = new Int32Array(slots.length).fill(-1);
    for (const { tri } of faces) {
        for (let i = 0; i < 3; i++) {
            ids[tri[i].id] = 0;
            state.locked.delete(edge(tri[i], tri[(i + 1) % 3]));
        }
    }
    requireValue(!state.locked.size, 'Remesh lost a protected edge');
    for (const slot of slots) {
        if (ids[slot.id] < 0) continue;
        const id = vertex(out, slot.point.p, ...slot.uv);
        ids[slot.id] = id;
        const other = groups.get(slot.shade);
        if (other === undefined) groups.set(slot.shade, id);
        else out.seams.set(id, other);
    }
    for (const face of faces) for (const slot of face.tri) out.indices.push(ids[slot.id]);
    requireValue(out.positions.length === 3 * state.active, 'Remesh lost a render seam');
    verifyTopology(out, expected, boundary);
    requireValue(
        2 * expected - faces.size - boundary === euler2,
        'Remesh changed surface topology'
    );
    Object.assign(mesh, out);
}
