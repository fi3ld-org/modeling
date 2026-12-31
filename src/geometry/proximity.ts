import { cross, dot, normalize, offset } from './math.ts';
import { bound, entry, pierce, probe, project, tree } from './proximityTree.ts';
import { pair } from './proximityPair.ts';
import { count, fields, finite, list, MAX_VERTICES, requireValue } from './validation.ts';
import type { Branch, Tree } from './proximityTree.ts';
import type { Mesh, Point3 } from './types.ts';

export type SurfaceHit = {
    triangle: number;
    point: Point3;
    barycentric: Point3;
    normal: Point3;
    faceNormal: Point3;
    distance: number;
};

function hit(
    data: Tree,
    triangle: number,
    barycentric: Point3,
    point: Point3,
    distance: number
): SurfaceHit {
    const canonical = ([x, y, z]: Point3): Point3 => [
        x === 0 ? 0 : x,
        y === 0 ? 0 : y,
        z === 0 ? 0 : z,
    ];
    const [a, b, c] = data.faces[triangle];
    const faceNormal = normalize(cross(offset(b, a, -1), offset(c, a, -1)));
    const n: Point3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        const j = 3 * data.indices[3 * triangle + i];
        for (let k = 0; k < 3; k++) n[k] += barycentric[i] * data.normals[j + k];
    }
    const normal = dot(n, n) > 1e-24 ? normalize(n) : faceNormal;
    return {
        triangle,
        barycentric: canonical(barycentric),
        point: canonical(point),
        normal: canonical(normal),
        faceNormal: canonical(faceNormal),
        distance,
    };
}

function vector(p: Point3) {
    list(p, 3, 3);
    for (const x of p) finite(x, -1_000_000, 1_000_000);
}

function range(max: number, min = 0) {
    requireValue(
        max === Infinity || (Number.isFinite(max) && max >= 0),
        'Invalid maximum surface distance'
    );
    finite(min, 0, Math.min(max, Number.MAX_VALUE));
}

/** Reusable, independent geometry snapshot. Each node bound or triangle
 * examined spends one unit, including misses. The budget is cumulative. */
export class SurfaceIndex {
    #tree: Tree;
    #work = 0;
    #limit: number;

    constructor(mesh: Mesh, options: { maxWork?: number } = {}) {
        fields(options, 'maxWork');
        const { maxWork = 2 ** 27 } = options;
        this.#limit = count(maxWork, 1, 2 ** 29);
        this.#tree = tree(mesh);
    }

    get work() {
        return this.#work;
    }

    #charge(amount: number) {
        requireValue(
            this.#work + amount <= this.#limit,
            'Surface query budget exceeded. Reduce samples or mesh density'
        );
        this.#work += amount;
    }

    #search(origin: Point3, max: number, ray?: ReturnType<typeof probe>, any = false) {
        const data = this.#tree;
        let best = max,
            triangle = -1;
        let point: Point3 = [0, 0, 0],
            weights: Point3 = [0, 0, 0];
        const lower = (node: Branch) => (ray ? entry(node, ray) : bound(node, origin));
        const visit = (node: Branch, d: number): boolean => {
            if (!Number.isFinite(d) || d > best + 32 * Number.EPSILON * Math.max(1, best))
                return false;
            if (node.children) {
                this.#charge(2);
                const [a, b] = node.children;
                const x = lower(a),
                    y = lower(b);
                return x <= y ? visit(a, x) || visit(b, y) : visit(b, y) || visit(a, x);
            }
            for (let i = node.start; i < node.end; i++) {
                this.#charge(1);
                const face = data.order[i],
                    vertices = data.faces[face];
                let distance: number, barycentric: Point3, p: Point3;
                if (ray) {
                    const r = pierce(ray, vertices, max);
                    if (!r) continue;
                    distance = r.t;
                    barycentric = r.weights;
                    p = offset(origin, ray.direction, distance);
                } else {
                    const r = project(origin, vertices);
                    distance = Math.sqrt(r.d);
                    if (distance > max) continue;
                    barycentric = r.w as Point3;
                    p = r.p;
                }
                // Equal hits choose the first authored face, regardless of spatial order.
                const tolerance = 32 * Number.EPSILON * (ray ? Math.max(1, distance) : distance);
                if (
                    triangle >= 0 &&
                    (distance > best + tolerance ||
                        (distance >= best - tolerance && face >= triangle))
                )
                    continue;
                best = distance;
                point = p;
                triangle = face;
                weights = barycentric;
                if (any) return true;
            }
            return false;
        };
        this.#charge(1);
        visit(data.root, lower(data.root));
        return triangle < 0 ? null : { triangle, weights, point, distance: best };
    }

    closest(point: Point3, maxDistance = Infinity): SurfaceHit | null {
        vector(point);
        range(maxDistance);
        const result = this.#search(point, maxDistance);
        return result
            ? hit(this.#tree, result.triangle, result.weights, result.point, result.distance)
            : null;
    }

    /** Euclidean distances in input order. Missing samples are Infinity. */
    distances(points: readonly Point3[], maxDistance = Infinity): Float64Array {
        range(maxDistance);
        requireValue(
            Array.isArray(points) && points.length <= MAX_VERTICES,
            'Invalid surface point batch'
        );
        const out = new Float64Array(points.length);
        for (let i = 0; i < points.length; i++) {
            vector(points[i]);
            out[i] = this.#search(points[i], maxDistance)?.distance ?? Infinity;
        }
        return out;
    }

    #trace(origin: Point3, direction: Point3, max: number, min: number, any: boolean) {
        vector(origin);
        vector(direction);
        range(max, min);
        const largest = Math.max(
            Math.abs(direction[0]),
            Math.abs(direction[1]),
            Math.abs(direction[2])
        );
        requireValue(largest > 0, 'Undefined ray direction');
        const d: Point3 =
            largest < 1e-100
                ? [direction[0] / largest, direction[1] / largest, direction[2] / largest]
                : direction;
        return this.#search(origin, max, probe(origin, normalize(d), min), any);
    }

    /** Both sides, normalized direction, closed interval in local units.
     * Coplanar rays count only an initial contact at the origin. */
    ray(
        origin: Point3,
        direction: Point3,
        maxDistance = Infinity,
        minDistance = 0
    ): SurfaceHit | null {
        const result = this.#trace(origin, direction, maxDistance, minDistance, false);
        return result
            ? hit(this.#tree, result.triangle, result.weights, result.point, result.distance)
            : null;
    }

    occluded(origin: Point3, direction: Point3, maxDistance = Infinity, minDistance = 0): boolean {
        return this.#trace(origin, direction, maxDistance, minDistance, true) !== null;
    }

    /** Unsigned distance in one frame. A nested shell can be separated
     * even if its solid interior overlaps. Charges only the calling index,
     * including 16 extra units per exact triangle-pair test. */
    clearance(
        other: SurfaceIndex,
        maxDistance = Infinity
    ): { distance: number; a: SurfaceHit; b: SurfaceHit } | null {
        range(maxDistance);
        requireValue(other instanceof SurfaceIndex, 'Expected a surface index');
        const witness = pair(this.#tree, other.#tree, maxDistance, (n) => this.#charge(n));
        if (!witness) return null;
        const { distance, first, second, a, b } = witness;
        return {
            distance,
            a: hit(this.#tree, first, a.weights, a.point, distance),
            b: hit(other.#tree, second, b.weights, b.point, distance),
        };
    }
}
