import { planBufferMesh } from '../buffer.ts';
import { planCage } from './cage.ts';
import { planImplicit } from './implicit.ts';
import { planNurbs } from './nurbs.ts';
import { border, extrude } from './extrude.ts';
import { box, dome, plane, sphere, torus } from './primitives.ts';
import { lathe, loft } from './rings.ts';
import { planRevolve } from './revolve.ts';
import { planOutline } from './outline.ts';
import { letterOutlines } from './letters/index.ts';
import { tube } from './tube.ts';
import type { Surface } from './surface.ts';
import type { Geometry, MeshEstimate, Point2, Point3 } from './types.ts';
import {
    checkIndices,
    checkPositions,
    checkUvs,
    count,
    fields,
    flag,
    positive,
    list,
    measure,
    requireValue,
    tuple,
} from './validation.ts';

type Plan = {
    estimate: MeshEstimate;
    create: () => Surface;
    boundary?: number;
    renderEdges?: number;
};

function gridSize(columns: number, rows: number, faces = 1): MeshEstimate {
    return measure(faces * (columns + 1) * (rows + 1), 2 * columns * rows * faces);
}

function radialSize(spans: number, n: number, capped: boolean, poles = 0): MeshEstimate {
    const caps = capped ? 2 - poles : 0;
    return measure((spans + 1 + caps) * (n + 1) - poles * n, (2 * spans + caps - poles) * n);
}

function numberOfSegments(n = 32): number {
    return count(n, 3);
}

// Check the full ellipse, not just sampled vertices. Reflect the offset into
// the first quadrant. Squared distance is concave in sin²(theta), so its
// derivative changes sign at most once on [0, pi/2].
function checkDome(radius: number, [a, b]: Point2, [x, y]: Point2) {
    const cx = Math.abs(x),
        cy = Math.abs(y);
    if (Math.hypot(cx, cy) + Math.max(a, b) <= radius) return;
    let lo = 0,
        hi = Math.PI / 2;
    for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2,
            c = Math.cos(mid),
            s = Math.sin(mid);
        if (b * c * (cy + b * s) > a * s * (cx + a * c)) lo = mid;
        else hi = mid;
    }
    const distance = Math.hypot(cx + a * Math.cos(lo), cy + b * Math.sin(lo));
    requireValue(distance <= radius * (1 + 4 * Number.EPSILON), 'Dome ellipse exceeds the sphere');
}

function checkRadii(a: number, b: number, index: number, last: number): number {
    if (a === 0 && b === 0 && (index === 0 || index === last)) return 1;
    positive(a);
    positive(b);
    return 0;
}

function checkPath(path: Point3[], closed: boolean): number {
    const n = list(path, closed ? 3 : 2, 256);
    for (const p of path) tuple(p, 3);
    const spans = closed ? n : n - 1;
    for (let i = 0; i < spans; i++) {
        const a = path[i],
            b = path[(i + 1) % n];
        requireValue(
            a.some((v, k) => Math.fround(v) !== Math.fround(b[k])),
            'Tube path has a zero-length segment'
        );
    }
    return spans;
}

function meshSeams(positions: number[], indices: number[], pairs: [number, number][]) {
    const n = positions.length / 3;
    list(pairs, 0, n - 1);
    const seams = new Map<number, number>();
    for (const pair of pairs) {
        list(pair, 2, 2);
        const [slot, first] = pair;
        count(slot, 1, n - 1);
        count(first, 0, slot - 1);
        requireValue(!seams.has(slot), 'Duplicate smooth seam slot');
        for (let k = 0; k < 3; k++)
            requireValue(
                positions[slot * 3 + k] === positions[first * 3 + k],
                'Smooth seams must share the same position'
            );
        seams.set(slot, first);
    }
    for (const first of seams.values())
        requireValue(!seams.has(first), 'Smooth seams must point directly to the first slot');
    // Sharing a normal must not hide an otherwise unused render vertex.
    const used = new Uint8Array(n);
    for (const i of indices) used[i] = 1;
    requireValue(!used.includes(0), 'Unused vertex in smooth mesh');
    return seams;
}

/** Validate counts and inputs before generation. Capture the same defaults in the builder. */
export function planShape(recipe: Geometry): Plan {
    requireValue(recipe && typeof recipe === 'object', 'Expected a geometry recipe');
    function shape(names: string) {
        fields(recipe, 'kind modifiers ' + names);
    }
    switch (recipe.kind) {
        case 'buffer':
            return planBufferMesh(recipe);
        case 'implicit':
            return planImplicit(recipe);
        case 'nurbs':
            return planNurbs(recipe);
        case 'cage':
            return planCage(recipe);
        case 'revolve':
            return planRevolve(recipe);
        case 'box': {
            shape('size bevel segments');
            const { size, bevel = 0, segments = bevel ? 3 : 1 } = recipe;
            tuple(size, 3);
            size.forEach(positive);
            if (bevel !== 0) positive(bevel);
            const limit = Math.min(...size) / 2;
            if (bevel >= limit)
                throw new RangeError(
                    `Bevel must leave a flat area on each face. Got ${bevel}, expected 0 <= bevel < ${limit}.`
                );
            count(segments);
            const n = bevel ? 2 * segments + 1 : segments;
            return { estimate: gridSize(n, n, 6), create: () => box(size, bevel, segments) };
        }
        case 'plane': {
            shape('size segments rings');
            const { size, segments = 1, rings = segments } = recipe;
            tuple(size, 2);
            size.forEach(positive);
            return {
                estimate: gridSize(count(segments), count(rings)),
                create: () => plane(size, segments, rings),
            };
        }
        case 'sphere': {
            shape('radius segments rings');
            const n = numberOfSegments(recipe.segments);
            const { radius, rings = Math.ceil(n / 2) } = recipe;
            positive(radius);
            return {
                estimate: radialSize(count(rings, 2), n, false, 2),
                create: () => sphere(radius, n, rings),
            };
        }
        case 'dome': {
            shape('radius radii offset segments rings');
            const n = numberOfSegments(recipe.segments);
            const { radius, radii, offset = [0, 0], rings = 6 } = recipe;
            positive(radius);
            tuple(radii, 2);
            radii.forEach(positive);
            tuple(offset, 2);
            count(rings);
            checkDome(radius, radii, offset);
            const estimate = measure(1 + n * rings, n * (2 * rings - 1));
            return {
                estimate,
                boundary: n,
                renderEdges: estimate.vertices + estimate.triangles - 1,
                create: () => dome(radius, radii, offset, n, rings),
            };
        }
        case 'torus': {
            shape('radius tube segments rings');
            const n = numberOfSegments(recipe.segments);
            const { radius, tube: r, rings = 12 } = recipe;
            positive(radius);
            positive(r);
            requireValue(r < radius, 'Tube radius must be smaller than the torus radius');
            return {
                estimate: gridSize(n, count(rings, 3)),
                create: () => torus(radius, r, n, rings),
            };
        }
        case 'cylinder': {
            shape('radius topRadius height segments');
            const { radius, height, topRadius = radius } = recipe;
            const n = numberOfSegments(recipe.segments);
            positive(radius);
            positive(height);
            if (topRadius !== 0) positive(topRadius);
            return {
                estimate: radialSize(1, n, true, topRadius === 0 ? 1 : 0),
                create: () =>
                    lathe(
                        [
                            [radius, -height / 2],
                            [topRadius, height / 2],
                        ],
                        n,
                        true
                    ),
            };
        }
        case 'lathe': {
            shape('profile segments capped');
            const { profile, capped = true } = recipe;
            const n = numberOfSegments(recipe.segments);
            const spans = list(profile, 2, 256) - 1;
            let poles = 0;
            for (let i = 0; i <= spans; i++) {
                tuple(profile[i], 2);
                const [r, y] = profile[i];
                if (i > 0) requireValue(y > profile[i - 1][1], 'Lathe profile must ascend in Y');
                poles += checkRadii(r, r, i, spans);
            }
            return {
                estimate: radialSize(spans, n, flag(capped), poles),
                create: () => lathe(profile, n, capped),
            };
        }
        case 'loft': {
            shape('sections segments steps capped');
            const { sections, steps = 1, capped = true } = recipe;
            const n = numberOfSegments(recipe.segments);
            const last = list(sections, 2, 256) - 1;
            let poles = 0;
            for (let i = 0; i <= last; i++) {
                tuple(sections[i], 3, 5);
                const [z, x, y] = sections[i];
                if (i > 0) requireValue(z > sections[i - 1][0], 'Loft sections must ascend in Z');
                poles += checkRadii(x, y, i, last);
            }
            requireValue(poles < sections.length, 'Loft requires a section with positive radii');
            return {
                estimate: radialSize(last * count(steps, 1, 32), n, flag(capped), poles),
                create: () => loft(sections, n, steps, capped),
            };
        }
        case 'tube': {
            shape('path radius segments steps capped closed');
            const { path, radius, steps = 1, closed = false, capped = !closed } = recipe;
            const n = numberOfSegments(recipe.segments);
            const spans = checkPath(path, flag(closed));
            requireValue(!(flag(capped) && closed), 'A closed tube cannot have end caps');
            const radii: number[] = Array.isArray(radius)
                ? radius
                : Array(path.length).fill(radius);
            list(radii, path.length, path.length);
            for (const v of radii) positive(v);
            return {
                estimate: radialSize(spans * count(steps, 1, 32), n, capped),
                create: () => tube(path, radii, n, steps, capped, closed),
            };
        }
        case 'outline':
            shape('islands depth steps');
            return planOutline(recipe);
        case 'lettering': {
            shape('text height depth steps tracking align width slant');
            const { depth, steps } = recipe;
            return planOutline({
                kind: 'outline',
                depth,
                steps,
                islands: letterOutlines(recipe),
            });
        }
        case 'extrude': {
            shape('polygon depth');
            const { polygon, depth } = recipe;
            positive(depth);
            const points = border(polygon);
            const n = points.length;
            return { estimate: measure(6 * n, 4 * n - 4), create: () => extrude(points, depth) };
        }
        case 'mesh': {
            shape('positions indices uvs smoothSeams');
            const { positions, indices, uvs, smoothSeams } = recipe;
            const n = checkPositions(positions);
            if (uvs !== undefined) checkUvs(uvs, n);
            const triangles = checkIndices(indices, n);
            const seams =
                smoothSeams === undefined ? undefined : meshSeams(positions, indices, smoothSeams);
            return {
                estimate: measure(n, triangles),
                create: () => ({
                    positions: positions.slice(),
                    indices: indices.slice(),
                    uvs: uvs ? uvs.slice() : Array(2 * n).fill(0),
                    seams: new Map(seams),
                }),
            };
        }
        default:
            throw new RangeError('Unknown geometry kind');
    }
}
