import { border, triangulate } from './extrude.ts';
import { dot, renderedNormal } from './math.ts';
import { stitch, surface, vertex } from './surface.ts';
import { verifyTopology } from './topology.ts';
import { count, fields, finite, list, measure, positive, requireValue } from './validation.ts';
import type { Axis, Geometry, Point2, Point3 } from './types.ts';
import type { Surface } from './surface.ts';

type Revolve = Extract<Geometry, { kind: 'revolve' }>;
const TURN = 2 * Math.PI;

/** At fixed height each profile edge sweeps a polygonal ring. Between
 * consecutive heights its radius is linear, so the closest approach to
 * any other wall occurs at one of their endpoints. Reserve a few Float32
 * ulps there before rotating a thin shell away from a coordinate axis. */
function clearance(points: Point2[]) {
    const separate = (r: number, s: number) =>
        requireValue(
            Math.abs(r - s) > 1e-6 * Math.max(r, s),
            'Revolve walls are too close at render precision. Increase the radial gap'
        );
    for (let i = 0; i < points.length; i++) {
        const j = (i + 1) % points.length;
        const [a, y] = points[i],
            [b, z] = points[j];
        if (y === z) separate(a, b);
        for (let k = 0; k < points.length; k++) {
            if (k === i || k === j) continue;
            const [r, h] = points[k];
            if (h < Math.min(y, z) || h > Math.max(y, z)) continue;
            if (y === z) {
                separate(r, a);
                separate(r, b);
            } else {
                const t = (h - y) / (z - y);
                separate(r, (1 - t) * a + t * b);
            }
        }
    }
}

/** Normalize winding without losing the association with authored IDs.
 * If the section touches the axis, put the one unswept edge last. */
function section({ profile, creases }: Revolve) {
    const points = border(profile),
        n = points.length;
    const sharp = new Set<number>();
    if (creases !== undefined) {
        list(creases, 0, n);
        for (const id of creases) sharp.add(count(id, 0, n - 1));
        requireValue(sharp.size === creases.length, 'Duplicate revolve crease');
    }
    const ids = points.map((_, i) => i);
    if (points[0].some((x, k) => x !== Math.fround(profile[0][k]))) ids.reverse();
    let poles = 0,
        first = ids.indexOf(0);
    for (let i = 0; i < n; i++) {
        const radius = profile[ids[i]][0];
        if (radius !== 0) positive(radius);
        else {
            poles++;
            if (points[(i + n - 1) % n][0] === 0) first = i;
        }
    }
    requireValue(
        !poles || (poles === 2 && points[first][0] === 0 && points[(first + n - 1) % n][0] === 0),
        'Revolve needs a positive profile or exactly two adjacent points on the axis'
    );
    const path = points.map((_, i) => points[(first + i) % n]);
    const hard = path.map((_, i) => !creases || sharp.has(ids[(first + i) % n]));
    clearance(path);
    const spans = poles ? n - 1 : n;
    const distances = [0],
        normals: Point2[] = [];
    for (let i = 0; i < spans; i++) {
        const [a, y] = path[i],
            [b, z] = path[(i + 1) % n];
        const length = Math.hypot(b - a, z - y);
        distances.push(distances[i] + length);
        normals.push([(z - y) / length, (a - b) / length]);
    }
    return { path, hard, poles, spans, distances, normals };
}

/** Rotate +X towards -Z about Y, +X towards +Y about Z, or +Y
 * towards +Z about X. Each transform preserves orientation. */
function axial(axis: Axis, x: number, y: number, z: number): Point3 {
    if (axis === 'x') return [y, x, -z];
    if (axis === 'z') return [x, -z, y];
    return [x, y, z];
}

function verify(out: Surface, directions: Point3[]) {
    const { indices, uvs, positions } = out;
    for (let i = 0; i < indices.length; i += 3) {
        const normal = renderedNormal(positions, indices, i);
        for (let k = 0; k < 3; k++)
            requireValue(
                dot(normal, directions[indices[i + k]]) > 0,
                'Revolve face reversed at render precision. Increase wall thickness or sharpen the profile'
            );
        const a = 2 * indices[i],
            b = 2 * indices[i + 1],
            c = 2 * indices[i + 2];
        const det =
            (uvs[b] - uvs[a]) * (uvs[c + 1] - uvs[a + 1]) -
            (uvs[c] - uvs[a]) * (uvs[b + 1] - uvs[a + 1]);
        requireValue(
            det > 0,
            'Revolve UV collapsed at render precision. Enlarge the smallest feature'
        );
    }
}

function revolve(
    shape: ReturnType<typeof section>,
    segments: number,
    axis: Axis,
    start: number,
    angle: number
) {
    const { path, hard, poles, spans, distances, normals } = shape;
    const n = path.length,
        full = angle === TURN;
    const out = surface(),
        directions: Point3[] = [];
    const radii = path.map((p) => p[0]),
        heights = path.map((p) => p[1]);
    const inner = Math.min(...radii),
        outer = Math.max(...radii),
        bottom = Math.min(...heights);
    const height = full ? 0 : Math.max(...heights) - bottom,
        width = outer - inner;
    // Keep both cut sections in a band below the mantle. Full revolutions
    // use the complete unit square and repeat exactly at the angular seam.
    const length = distances[spans],
        total = height + length;
    const textureWidth = full ? angle * outer : Math.max(angle * outer, 2 * width);
    const arc = (angle * outer) / textureWidth;
    const clean = (v: number) => (Math.abs(v) < 1e-14 ? 0 : v);
    const turns = Array.from({ length: segments + 1 }, (_, i): Point2 => {
        const theta = full && i === segments ? start : start + (angle * i) / segments;
        return [clean(Math.cos(theta)), clean(Math.sin(theta))];
    });

    function add(p: Point3, normal: Point3, u: number, v: number) {
        directions.push(normal);
        return vertex(out, p, Math.fround(u), Math.fround(v));
    }
    function polar(k: number, r: number, h: number) {
        const [c, s] = turns[k];
        return axial(axis, c * r, h, -s * r);
    }

    let first: number[] = [];
    function row(i: number, face: number) {
        const j = i % n,
            [r, h] = path[j];
        const v = (height + distances[i]) / total;
        const result: number[] = [];
        const [dr, dh] = normals[face];
        if (r === 0) {
            // A pole is one welded point with a separate UV at the
            // midpoint of each wedge. No triangle spans the wrap in U.
            for (let k = 0; k < segments; k++) {
                const slot = add(
                    axial(axis, 0, h, 0),
                    axial(axis, 0, Math.sign(dh), 0),
                    (arc * (k + 0.5)) / segments,
                    v
                );
                if (k) out.seams.set(slot, result[0]);
                result.push(slot);
            }
            return result;
        }
        let x = dr,
            y = dh;
        if (!hard[j]) {
            const a = normals[(j + spans - 1) % spans],
                b = normals[j];
            x = a[0] + b[0];
            y = a[1] + b[1];
            requireValue(
                Math.hypot(x, y) > 1e-7,
                'Revolve corner is too sharp to smooth. Add a crease'
            );
        }
        for (let k = 0; k <= segments; k++) {
            const slot = add(polar(k, r, h), polar(k, x, y), (arc * k) / segments, v);
            if (i === n && !hard[0]) out.seams.set(slot, first[full ? k % segments : k]);
            else if (full && k === segments) out.seams.set(slot, result[0]);
            result.push(slot);
        }
        return result;
    }

    let prior: number[] = [];
    for (let i = 0; i < spans; i++) {
        const a = i === 0 || hard[i] ? row(i, i) : prior;
        if (i === 0) first = a;
        const b = row(i + 1, i);
        if (path[i][0] === 0) {
            for (let k = 0; k < segments; k++) out.indices.push(a[k], b[k + 1], b[k]);
        } else if (path[(i + 1) % n][0] === 0) {
            for (let k = 0; k < segments; k++) out.indices.push(a[k], a[k + 1], b[k]);
        } else stitch(out, a, b);
        prior = b;
    }
    if (!full) {
        const faces = triangulate(path);
        for (const k of [0, segments]) {
            const [c, s] = turns[k],
                sign = k ? -1 : 1;
            const normal = axial(axis, s * sign, 0, c * sign);
            const base = directions.length;
            for (const [r, h] of path)
                add(
                    polar(k, r, h),
                    normal,
                    (k ? 2 * width - (r - inner) : r - inner) / textureWidth,
                    (h - bottom) / total
                );
            for (let i = 0; i < faces.length; i += 3) {
                const a = base + faces[i],
                    b = base + faces[i + 1],
                    c = base + faces[i + 2];
                if (k) out.indices.push(a, c, b);
                else out.indices.push(a, b, c);
            }
        }
    }
    verify(out, directions);
    verifyTopology(out, (n - poles) * (segments + Number(!full)) + poles, 0);
    out.analytic = (_, slot) => directions[slot];
    return out;
}

export function planRevolve(recipe: Revolve) {
    fields(recipe, 'kind profile axis angle start segments creases modifiers');
    const { axis = 'y', start = 0, angle = TURN, segments = 32 } = recipe;
    requireValue(axis === 'x' || axis === 'y' || axis === 'z', 'Invalid revolve axis');
    count(segments, 3, 256);
    finite(start, -16 * Math.PI, 16 * Math.PI);
    finite(angle, 1e-5, TURN);
    requireValue(
        angle / segments >= 2e-6 && (angle === TURN || TURN - angle >= 2e-6),
        'Revolve angular step or gap too small. Reduce segments or use a full turn'
    );
    const shape = section(recipe);
    const { hard, spans, poles, path } = shape;
    const cuts = angle === TURN ? 0 : 2;
    // Shared rows omit one angular chain from the render-edge count.
    // Pole fans use one UV per wedge, including when both faces are flat.
    const shared = hard.slice(1, spans).filter((v) => !v).length;
    const vertices =
        (2 * spans - poles - shared) * (segments + 1) + poles * segments + cuts * path.length;
    const triangles = (2 * spans - poles) * segments + cuts * (path.length - 2);
    const renderEdges =
        (spans - poles) * (4 * segments + 1) +
        poles * 3 * segments -
        shared * segments +
        cuts * (2 * path.length - 3);
    return {
        estimate: measure(vertices, triangles),
        boundary: 0,
        renderEdges,
        create: () => revolve(shape, segments, axis, start, angle),
    };
}
