import { cross, dot, offset } from './math.ts';
import { requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { Surface } from './surface.ts';
import type { Point2, Point3 } from './types.ts';

export function distance2(a: Point3, b: Point3) {
    const x = a[0] - b[0],
        y = a[1] - b[1],
        z = a[2] - b[2];
    return x * x + y * y + z * z;
}

export function rendered(a: Point3): Point3 {
    return [Math.fround(a[0]), Math.fround(a[1]), Math.fround(a[2])];
}

/** Project to the plane if inside, otherwise clamp to the nearest segment. Zero
 * barycentric coordinates also identify which sides of the fan to explore. */
export function closest(p: Point3, a: Point3, b: Point3, c: Point3) {
    const ab = offset(b, a, -1),
        ac = offset(c, a, -1),
        ap = offset(p, a, -1);
    const normal = cross(ab, ac),
        scale = dot(normal, normal);
    const u = dot(cross(ap, ac), normal) / scale,
        v = dot(cross(ab, ap), normal) / scale;
    if (u >= 0 && v >= 0 && u + v <= 1) {
        const q = offset(offset(a, ab, u), ac, v);
        return { p: q, d: distance2(p, q), w: [1 - u - v, u, v] };
    }
    const corners = [a, b, c];
    let d = Infinity,
        q = a;
    const w: Point3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
        const j = (k + 1) % 3,
            x = corners[k],
            line = offset(corners[j], x, -1);
        const t = Math.max(0, Math.min(1, dot(offset(p, x, -1), line) / dot(line, line)));
        const point = offset(x, line, t);
        const distance = distance2(p, point);
        if (distance < d) {
            d = distance;
            q = point;
            w[k] = 1 - t;
            w[j] = t;
            w[(k + 2) % 3] = 0;
        }
    }
    return { p: q, d, w };
}

/** An intrinsic walk from a known source face avoids snapping to the opposite
 * side of a thin object or to a different component. Never cross a protected edge.
 * The chosen point and UV are sampled on the same original triangle. */
export function projector(t: Topology, mesh: Surface, cuts: Uint8Array) {
    const { points, corners, twin } = t;
    const queue = new Uint32Array(corners.length / 3);
    const seen = new Uint32Array(queue.length);
    let stamp = 0,
        visits = 0;
    return (p: Point3, seed: number) => {
        queue[0] = seed;
        seen[seed] = ++stamp;
        let length = 1,
            best = Infinity,
            face = seed,
            point = p;
        let weights: number[] = [];
        for (let head = 0; head < length; head++) {
            requireValue(
                ++visits <= 4_194_304,
                'Remesh projection budget exceeded. Reduce iterations or simplify dense fans'
            );
            const id = queue[head],
                i = 3 * id;
            const hit = closest(
                p,
                points[corners[i]],
                points[corners[i + 1]],
                points[corners[i + 2]]
            );
            if (hit.d < best) {
                best = hit.d;
                point = hit.p;
                weights = hit.w;
                face = id;
            }
            if (best === 0) break;
            if (hit.d > best * (1 + 1e-8)) continue;
            for (let j = 0; j < 3; j++) {
                if (hit.w[(j + 2) % 3] > 1e-12 || cuts[i + j]) continue;
                const other = Math.floor(twin[i + j] / 3);
                if (other < 0 || seen[other] === stamp) continue;
                seen[other] = stamp;
                queue[length++] = other;
            }
        }
        const uv: Point2 = [0, 0];
        for (let j = 0; j < 3; j++) {
            const slot = mesh.indices[3 * face + j];
            uv[0] += mesh.uvs[2 * slot] * weights[j];
            uv[1] += mesh.uvs[2 * slot + 1] * weights[j];
        }
        return { p: rendered(point), d: best, uv, face };
    };
}
