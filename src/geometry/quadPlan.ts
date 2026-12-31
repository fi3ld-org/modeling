import { cross, dot, offset } from './math.ts';
import { matchFaces, quadSides, uvAt } from './quadMatch.ts';
import { canStrip } from './quadStrip.ts';
import { topology } from './topology.ts';
import { checkMesh, count, fields, finite, requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { Cage, Mesh } from './types.ts';

export type QuadOptions = {
    levels?: Cage['levels'];
    featureAngle?: number;
    maxAngle?: number;
    mode?: 'auto' | 'pairs' | 'split';
    maxQuads?: number;
};

/** A two-way cut changes the original diagonal. Use it only on a planar
 * patch whose UVs are one affine chart, including the fourth corner. */
function affine(t: Topology, mesh: Mesh, sides: number[]) {
    const [a, b, c, d] = sides.map((i) => t.points[t.corners[i]]);
    const x = offset(b, a, -1),
        y = offset(d, a, -1),
        z = offset(c, a, -1);
    const n = cross(x, y),
        area = dot(n, n);
    const u = dot(cross(z, y), n) / area,
        v = dot(cross(x, z), n) / area;
    // Scale by local spans. A distant object must pass the same check as
    // the same shape at the origin.
    const delta = offset(offset(z, x, -u), y, -v);
    if (dot(delta, delta) > 1e-14 * Math.max(dot(x, x), dot(y, y), dot(z, z))) return false;
    const uv = sides.map((i) => uvAt(mesh, i));
    for (let k = 0; k < 2; k++) {
        const x = uv[1][k] - uv[0][k],
            y = uv[3][k] - uv[0][k],
            z = uv[2][k] - uv[0][k];
        if (Math.abs(x * u + y * v - z) > 1e-7 * Math.max(Math.abs(x), Math.abs(y), Math.abs(z)))
            return false;
    }
    return true;
}

/** Propagating the opposite cut through affine pairs keeps long strips
 * editable, without forcing a whole component through another subdivision.
 * Warped pairs keep the diagonal with two interior samples where possible.
 * Fall back to a four-way cut for a skewed cell that cannot fit the strip. */
function patches(t: Topology, mesh: Mesh, match: Int32Array) {
    const owners = new Int32Array(t.corners.length);
    const cells: number[][] = [];
    let pairs = 0,
        firstUnmatched: number | undefined;
    for (let f = 0; f < match.length; f++) {
        const i = match[f];
        if (i !== -1 && t.twin[i] < i) continue;
        if (i === -1) firstUnmatched ??= f;
        else pairs++;
        const sides = i === -1 ? [3 * f, 3 * f + 1, 3 * f + 2] : quadSides(t, i);
        for (const k of sides) owners[k] = cells.length;
        cells.push(sides);
    }
    const marked = new Uint8Array(t.corners.length);
    const linear = new Int8Array(cells.length);
    const queue: number[] = [];
    function cut(i: number) {
        if (marked[i]) return;
        marked[i] = 1;
        queue.push(i);
        const j = t.twin[i];
        if (j >= 0) {
            marked[j] = 1;
            queue.push(j);
        }
    }
    for (const sides of cells) if (sides.length === 3) for (const i of sides) cut(i);
    for (let head = 0; head < queue.length; head++) {
        const i = queue[head],
            sides = cells[owners[i]];
        if (sides.length === 3) continue;
        const opposite = sides[(sides.indexOf(i) + 2) % 4];
        const owner = owners[i];
        if (!linear[owner])
            linear[owner] = affine(t, mesh, sides)
                ? 1
                : canStrip(t, mesh, sides, sides.indexOf(i) % 2)
                  ? -1
                  : -2;
        if (linear[owner] !== -2) cut(opposite);
        else for (const s of sides) cut(s);
    }
    return { cells, marked, pairs, firstUnmatched, linear };
}

export function quadPlan(mesh: Mesh, options: QuadOptions) {
    fields(options, 'levels featureAngle maxAngle mode maxQuads');
    const {
        levels = 0,
        featureAngle = Math.PI / 4,
        maxAngle = Math.PI / 6,
        mode = 'auto',
        maxQuads = 65536,
    } = options;
    count(levels, 0, 4);
    finite(featureAngle, 0, Math.PI);
    finite(maxAngle, 0, Math.PI);
    count(maxQuads, 1, 65536);
    requireValue(
        mode === 'auto' || mode === 'pairs' || mode === 'split',
        'Expected quad mode auto, pairs or split'
    );
    const { triangles } = checkMesh(mesh);
    requireValue(triangles <= 32768, 'Quad conversion supports up to 32768 input triangles');
    const t = topology(mesh);
    const { match, sharp, normals } = matchFaces(t, mesh, featureAngle, maxAngle, mode === 'split');
    const { cells, marked, pairs, firstUnmatched, linear } = patches(t, mesh, match);
    let points = t.points.length,
        boundary = t.boundary.length;
    for (let i = 0; i < marked.length; i++)
        if (marked[i] && t.twin[i] < i) {
            points++;
            if (t.twin[i] === -1) boundary++;
        }
    let splitPairs = 0,
        quads = 0;
    for (const [index, sides] of cells.entries()) {
        const cuts = sides.reduce((n, i) => n + marked[i], 0);
        if (cuts && sides.length === 4) splitPairs++;
        if (cuts === 2 && linear[index] < 0) {
            points += 2;
            quads += 4;
        } else {
            if (cuts === sides.length) points++;
            quads += cuts || 1;
        }
    }
    const creases = sharp.reduce((n, i) => n + 1 + marked[i], 0);
    const stats = {
        triangles,
        pairs,
        unmatched: triangles - 2 * pairs,
        ...(firstUnmatched === undefined ? {} : { firstUnmatched }),
        splitPairs,
        points,
        quads,
        creases,
    };
    return { t, cells, marked, linear, sharp, normals, stats, levels, mode, maxQuads, boundary };
}

/** Count the control topology before committing. In pairs mode show the
 * automatic fallback so the caller can decide whether to accept its cuts. */
export function inspectQuadPlan(mesh: Mesh, options: QuadOptions = {}) {
    return quadPlan(mesh, options).stats;
}
