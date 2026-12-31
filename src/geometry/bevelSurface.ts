import { triangulate } from './extrude.ts';
import { cross, dot, normalize, offset, position, renderedNormal } from './math.ts';
import { surface, vertex } from './surface.ts';
import { next, previous } from './topology.ts';
import { requireValue } from './validation.ts';
import type { IndexedTopology } from './selection.ts';
import type { Surface } from './surface.ts';
import type { Point2, Point3 } from './types.ts';
import type { CornerPlan } from './bevelCorner.ts';

const narrow = 'Bevel would collapse or invert a face. Reduce width or use fewer segments';

/** Preserve the local texture scale of a trimmed source facet, even when
 * a corner crosses its triangulation diagonal. A render slot shared by
 * neighbors is evaluated once. Texture seams retain independent samples. */
function projected(mesh: Surface, t: IndexedTopology, i: number, p: Point3): Point2 {
    const j = next(i),
        k = previous(i);
    const a = t.points[t.corners[i]];
    const b = offset(t.points[t.corners[j]], a, -1),
        c = offset(t.points[t.corners[k]], a, -1);
    const d = offset(p, a, -1),
        n = cross(b, c);
    const y = dot(cross(d, c), n) / dot(n, n);
    const z = dot(cross(b, d), n) / dot(n, n);
    function channel(axis: number) {
        const { uvs, indices } = mesh;
        const u = uvs[2 * indices[i] + axis];
        return u + (uvs[2 * indices[j] + axis] - u) * y + (uvs[2 * indices[k] + axis] - u) * z;
    }
    return [channel(0), channel(1)];
}

/** Keep original face and render slots. Append only the extra cap facets,
 * the strips and their junctions. Point identity links smooth shading
 * through UV splits independently of position welding. */
export function buildBevel(
    mesh: Surface,
    t: IndexedTopology,
    plan: CornerPlan,
    chosen: number[],
    normals: Point3[],
    smooth: boolean,
    maxCopies: number
) {
    const out = surface();
    out.positions = mesh.positions.slice();
    out.uvs = mesh.uvs.slice();
    out.indices = mesh.indices.slice();
    const changed: number[] = [];
    const shades = new Map<Point3, number>();
    const hints = new Map<number, Point3>();
    function shade(id: number, n: Point3) {
        const key = out.seams.get(id) ?? id;
        const prior = hints.get(key);
        hints.set(key, prior ? offset(prior, n) : n);
    }
    function group(p: Point3, id: number) {
        const first = shades.get(p);
        if (first === undefined) shades.set(p, id);
        else out.seams.set(id, first);
        return id;
    }
    function add(p: Point3, u: number, v: number) {
        const id = vertex(out, p, u, v);
        return smooth ? group(p, id) : id;
    }
    const used = new Map<number, Map<Point3, number>>();
    function trim(i: number, p: Point3) {
        const old = mesh.indices[i];
        let slots = used.get(old);
        const exists = slots?.get(p);
        if (exists !== undefined) return exists;
        const [u, v] = projected(mesh, t, i, p);
        let id = old;
        if (!slots) {
            slots = new Map();
            used.set(old, slots);
            for (let k = 0; k < 3; k++) out.positions[3 * old + k] = p[k];
            out.uvs[2 * old] = u;
            out.uvs[2 * old + 1] = v;
        } else {
            requireValue(maxCopies-- > 0, 'Bevel UV split budget exceeded. Reduce edge selection');
            id = vertex(out, p, u, v);
        }
        slots.set(p, id);
        return group(p, id);
    }
    function check(i: number, n: Point3) {
        const actual = renderedNormal(out.positions, out.indices, i);
        const area = Math.hypot(...actual);
        requireValue(
            area > 0,
            'Bevel collapsed at render precision. Check width or reduce segments'
        );
        requireValue(dot(n, actual) > 1e-8 * area, narrow);
        changed.push(i / 3);
    }
    function face(a: number, b: number, c: number, n: Point3) {
        out.indices.push(a, b, c);
        check(out.indices.length - 3, n);
    }

    for (let i = 0; i < mesh.indices.length; i += 3) {
        if (!plan.source.has(i) && !plan.source.has(i + 1) && !plan.source.has(i + 2)) continue;
        const n = normals[i / 3];
        const poly: number[] = [];
        for (let j = i; j < i + 3; j++) {
            const seq = plan.source.get(j);
            if (seq) for (const p of seq) poly.push(trim(j, p));
            else poly.push(mesh.indices[j]);
            const a = t.points[t.corners[j]],
                b = t.points[t.corners[next(j)]];
            const x = seq?.at(-1) ?? a,
                y = plan.source.get(next(j))?.[0] ?? b;
            const before = offset(b, a, -1);
            requireValue(
                dot(before, offset(y, x, -1)) > 1e-7 * dot(before, before),
                'Bevel width consumes edge ' + t.edgeIds[j] + '. Reduce width'
            );
        }
        let order = [0, 1, 2];
        if (poly.length > 3) {
            const origin = t.points[t.corners[i]];
            const x = normalize(offset(t.points[t.corners[i + 1]], origin, -1)),
                y = cross(n, x);
            try {
                order = triangulate(
                    poly.map((slot): Point2 => {
                        const delta = offset(position(out.positions, slot), origin, -1);
                        return [dot(delta, x), dot(delta, y)];
                    })
                );
            } catch (error) {
                if (!(error instanceof RangeError)) throw error;
                throw new RangeError(narrow);
            }
        }
        for (let k = 0; k < 3; k++) out.indices[i + k] = poly[order[k]];
        check(i, n);
        for (let j = 3; j < order.length; j += 3)
            face(poly[order[j]], poly[order[j + 1]], poly[order[j + 2]], n);
    }
    for (const [id, first] of mesh.seams) if (!used.has(id)) out.seams.set(id, first);

    for (const i of chosen) {
        const j = t.twin[i];
        const a = plan.ends.get(i)!,
            b = plan.ends.get(j)!;
        const s = a.length - 1;
        const axis = offset(t.points[t.corners[j]], t.points[t.corners[i]], -1);
        const left = normals[Math.floor(i / 3)],
            right = normals[Math.floor(j / 3)];
        const n = normalize(offset(left, right));
        const sweep = Math.acos(dot(left, right));
        function rail(k: number) {
            requireValue(
                dot(offset(b[s - k], a[k], -1), axis) > 1e-7 * dot(axis, axis),
                'Bevel rails cross on edge ' + t.edgeIds[i] + '. Reduce width'
            );
            const ids = [add(a[k], k / s, 0), add(b[s - k], k / s, 1)];
            if (smooth) {
                // Sample the tangent of the circle, not the adjacent
                // chord. This keeps the original faces visually flat.
                const l = Math.sin((sweep * (s - k)) / s),
                    r = Math.sin((sweep * k) / s);
                const direction = normalize(
                    offset([l * left[0], l * left[1], l * left[2]], right, r)
                );
                for (const id of ids) shade(id, direction);
            }
            return ids;
        }
        let start = rail(0);
        for (let k = 1; k <= s; k++) {
            if (!smooth && k > 1) start = rail(k - 1);
            const end = rail(k);
            face(start[0], end[0], end[1], n);
            face(start[0], end[1], start[1], n);
            start = end;
        }
    }
    for (const { points, indices, uv, normal, ball } of plan.caps) {
        const slot = (i: number) => add(points[i], ...uv[i]);
        const ids = smooth ? points.map((_, i) => slot(i)) : undefined;
        if (ids && ball)
            for (const [i, id] of ids.entries()) {
                if (hints.has(out.seams.get(id) ?? id)) continue;
                shade(
                    id,
                    ball.radius > 0
                        ? offset(points[i], ball.center, -1)
                        : offset(ball.center, points[i], -1)
                );
            }
        const at = (k: number) => (ids ? ids[indices[k]] : slot(indices[k]));
        for (let i = 0; i < indices.length; i += 3) face(at(i), at(i + 1), at(i + 2), normal);
    }
    if (hints.size) out.normalHints = hints;
    return { out, changed };
}
