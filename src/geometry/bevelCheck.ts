import { cross, dot, offset } from './math.ts';
import { triangleTree, type Branch, type Triangle } from './proximityTree.ts';
import { requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { Point3 } from './types.ts';

function sides([a, b, c]: Triangle): Triangle {
    return [offset(b, a, -1), offset(c, b, -1), offset(a, c, -1)];
}

/** A separating axis must leave a real gap. Include in-plane axes for
 * coplanar triangles and use differences relative to a local origin. */
function separate(a: Triangle, b: Triangle, skip?: Point3) {
    const u = sides(a),
        v = sides(b);
    const n = cross(u[0], u[1]),
        m = cross(v[0], v[1]);
    function gap(axis: Point3) {
        let low = Infinity,
            high = -Infinity,
            lo = Infinity,
            hi = -Infinity;
        let error = 0;
        function project(p: Point3) {
            const x = (p[0] - a[0][0]) * axis[0],
                y = (p[1] - a[0][1]) * axis[1],
                z = (p[2] - a[0][2]) * axis[2];
            error = Math.max(error, Math.abs(x), Math.abs(y), Math.abs(z));
            return x + y + z;
        }
        for (const p of a)
            if (p !== skip) {
                const d = project(p);
                low = Math.min(low, d);
                high = Math.max(high, d);
            }
        for (const p of b) {
            const d = project(p);
            lo = Math.min(lo, d);
            hi = Math.max(hi, d);
        }
        return Math.max(low - hi, lo - high) > 64 * Number.EPSILON * error;
    }
    if (gap(n) || gap(m)) return true;
    for (let i = 0; i < 3; i++) {
        if (gap(cross(n, u[i])) || gap(cross(m, v[i]))) return true;
        for (const edge of v) if (gap(cross(u[i], edge))) return true;
    }
    return false;
}

function safe(a: Triangle, b: Triangle) {
    const shared = a.filter((p) => b.includes(p));
    if (!shared.length) return separate(a, b);
    // If contact extends away from one shared point, it must reach the
    // opposite edge of at least one of the two triangles.
    if (shared.length === 1) return separate(a, b, shared[0]) && separate(b, a, shared[0]);
    if (shared.length === 3) return false;
    // Faces sharing an oriented edge can overlap only in a closed fold.
    const u = sides(a),
        v = sides(b);
    const n = cross(u[0], u[1]),
        m = cross(v[0], v[1]);
    return dot(n, m) > (1e-10 - 1) * Math.hypot(...n) * Math.hypot(...m);
}

/** Check all changed facets against the whole output at render precision,
 * including disconnected shells. Cap both tree visits and exact pair work. */
export function checkContacts(t: Topology, changed: number[]) {
    const faces = Array.from(
        { length: t.corners.length / 3 },
        (_, i): Triangle => [
            t.points[t.corners[3 * i]],
            t.points[t.corners[3 * i + 1]],
            t.points[t.corners[3 * i + 2]],
        ]
    );
    const { root, order } = triangleTree(faces);
    const visited = new Uint8Array(faces.length);
    let remaining = 8_388_608;
    function charge(work: number) {
        remaining -= work;
        requireValue(
            remaining >= 0,
            'Bevel contact budget exceeded. Reduce edge count or segments'
        );
    }
    for (const id of changed) {
        visited[id] = 1;
        const f = faces[id];
        const min: Point3 = [...f[0]],
            max: Point3 = [...f[0]];
        for (let k = 0; k < 3; k++) {
            min[k] = Math.min(f[0][k], f[1][k], f[2][k]);
            max[k] = Math.max(f[0][k], f[1][k], f[2][k]);
        }
        function search(node: Branch) {
            charge(1);
            for (let k = 0; k < 3; k++) if (node.max[k] < min[k] || node.min[k] > max[k]) return;
            if (node.children) {
                search(node.children[0]);
                search(node.children[1]);
                return;
            }
            candidates: for (let i = node.start; i < node.end; i++) {
                const other = order[i];
                if (visited[other]) continue;
                const g = faces[other];
                for (let k = 0; k < 3; k++) {
                    if (
                        Math.max(g[0][k], g[1][k], g[2][k]) < min[k] ||
                        Math.min(g[0][k], g[1][k], g[2][k]) > max[k]
                    )
                        continue candidates;
                }
                charge(16);
                requireValue(
                    safe(f, g),
                    'Bevel contact between faces ' + id + ' and ' + other + '. Reduce width'
                );
            }
        }
        search(root);
    }
}
