import { bounds, position } from './math.ts';
import { checkIds } from './selection.ts';
import { triangleNormal } from './shell.ts';
import { vertex } from './surface.ts';
import { topology } from './topology.ts';
import { fields, finite, MAX_VERTICES, measure, requireValue, tuple } from './validation.ts';
import type { Surface } from './surface.ts';
import type { Bounds, MeshEstimate, Point2, Point3, TopologyModifier } from './types.ts';

type Projection = Extract<TopologyModifier, { kind: 'projectUV' }>;
const MAX_SPLITS = 8192;

export function estimateUVCuts(size: MeshEstimate, copies = MAX_SPLITS) {
    const max = Math.min(
        MAX_VERTICES,
        size.vertices + copies,
        Math.max(size.vertices, 3 * size.triangles)
    );
    return measure(max, size.triangles);
}

export function estimateProjection(size: MeshEstimate, m: Projection) {
    fields(m, 'kind projection axis faces offset scale rotation');
    requireValue(
        ['planar', 'box', 'cylindrical', 'spherical'].includes(m.projection),
        'Unknown UV projection'
    );
    if (m.axis !== undefined) requireValue(['x', 'y', 'z'].includes(m.axis), 'Invalid UV axis');
    if (m.faces !== undefined) checkIds(m.faces, size.triangles);
    if (m.offset !== undefined) tuple(m.offset, 2);
    if (m.scale !== undefined) {
        tuple(m.scale, 2);
        for (const x of m.scale) finite(Math.abs(x), 0.00001, 1000);
    }
    if (m.rotation !== undefined) finite(m.rotation, -16 * Math.PI, 16 * Math.PI);
    const copies = m.faces ? 3 * m.faces.length : m.projection === 'planar' ? 0 : MAX_SPLITS;
    return estimateUVCuts(size, copies);
}

function unit(p: Point3, box: Bounds, axis: number) {
    return box.size[axis] ? (p[axis] - box.min[axis]) / box.size[axis] : 0.5;
}

/** Orthonormal charts looking towards the origin along each positive axis. */
function planar(p: Point3, box: Bounds, axis: number, flip: boolean): Point2 {
    const u = axis === 0 ? 1 - unit(p, box, 2) : unit(p, box, 0);
    const v = axis === 1 ? 1 - unit(p, box, 2) : unit(p, box, 1);
    return [flip ? 1 - u : u, v];
}

function radial(points: Point3[], box: Bounds, axis: number, sphere: boolean): Point2[] {
    const u = axis === 0 ? 2 : 0,
        v = axis === 1 ? 2 : 1;
    const threshold = Math.max(box.size[u], box.size[v]) * 1e-10;
    const values: Point2[] = [];
    const angles: number[] = [];
    for (const point of points) {
        const x = (point[u] - box.center[u]) * (axis === 0 ? -1 : 1);
        const y = (point[v] - box.center[v]) * (axis === 1 ? -1 : 1);
        const r = Math.hypot(x, y);
        const h = point[axis] - box.center[axis];
        const rise = sphere ? Math.atan2(h, r) / Math.PI + 0.5 : unit(point, box, axis);
        const t = Math.atan2(y, x) / (2 * Math.PI);
        const longitude = r <= threshold ? NaN : t < 0 ? 1 + t : t;
        if (Number.isFinite(longitude)) angles.push(longitude);
        values.push([longitude, rise]);
    }
    requireValue(angles.length > 0, 'UV projection lies on its axis');
    // Keep interpolation local on triangles across the wrap. At a pole the longitude belongs to
    // the incident triangle, so separate its render copies without splitting the shading group.
    const wrap = Math.max(...angles) - Math.min(...angles) > 0.5;
    const unwrap = (x: number) => (wrap && x < 0.5 ? x + 1 : x);
    const pole = angles.reduce((sum, x) => sum + unwrap(x), 0) / angles.length;
    for (const value of values) value[0] = Number.isNaN(value[0]) ? pole : unwrap(value[0]);
    return values;
}

/** Preserve every original render slot and append UV cuts only when required. */
export function uvWriter(mesh: Surface, selected?: ReadonlySet<number>) {
    const used = new Uint8Array(mesh.positions.length / 3);
    const cuts = new Map<string, number>();
    if (selected) {
        for (let i = 0; i < mesh.indices.length; i++)
            if (!selected.has(Math.floor(i / 3))) used[mesh.indices[i]] = 1;
    }

    return function assign(i: number, u: number, v: number) {
        const id = mesh.indices[i];
        if (!used[id]) {
            used[id] = 1;
            mesh.uvs[2 * id] = u;
            mesh.uvs[2 * id + 1] = v;
            return;
        }
        if (mesh.uvs[2 * id] === u && mesh.uvs[2 * id + 1] === v) return;
        const key = id + ',' + u + ',' + v;
        let copy = cuts.get(key);
        if (copy === undefined) {
            requireValue(
                cuts.size < MAX_SPLITS && mesh.positions.length < 3 * MAX_VERTICES,
                'UV split budget exceeded'
            );
            copy = vertex(mesh, position(mesh.positions, id), u, v);
            mesh.seams.set(copy, mesh.seams.get(id) ?? id);
            cuts.set(key, copy);
        }
        mesh.indices[i] = copy;
    };
}

export function projectUV(mesh: Surface, m: Projection) {
    const t = topology(mesh);
    const box = bounds(mesh.positions.map(Math.fround));
    const axis = 'xyz'.indexOf(m.axis ?? 'y');
    const { scale = [1, 1], offset = [0, 0], rotation = 0 } = m;
    const cos = Math.cos(rotation),
        sin = Math.sin(rotation);
    const selected = m.faces ? new Set(m.faces) : undefined;
    if (m.faces) checkIds(m.faces, t.corners.length / 3);
    const assign = uvWriter(mesh, selected);
    for (let i = 0; i < t.corners.length; i += 3) {
        if (selected && !selected.has(i / 3)) continue;
        const points = [
            t.points[t.corners[i]],
            t.points[t.corners[i + 1]],
            t.points[t.corners[i + 2]],
        ];
        let values: Point2[];
        if (m.projection === 'box') {
            const n = triangleNormal(t.points, t.corners, i);
            let d = 0;
            for (let k = 1; k < 3; k++) if (Math.abs(n[k]) > Math.abs(n[d])) d = k;
            values = points.map((p) => planar(p, box, d, n[d] < 0));
        } else if (m.projection === 'planar')
            values = points.map((p) => planar(p, box, axis, false));
        else values = radial(points, box, axis, m.projection === 'spherical');
        for (let k = 0; k < 3; k++) {
            const x = (values[k][0] - 0.5) * scale[0],
                y = (values[k][1] - 0.5) * scale[1];
            assign(
                i + k,
                finite(x * cos - y * sin + 0.5 + offset[0]),
                finite(x * sin + y * cos + 0.5 + offset[1])
            );
        }
    }
}
