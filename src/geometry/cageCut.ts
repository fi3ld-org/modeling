import { addPoint, crease, reserve, writeQuad } from './cageDraft.ts';
import { nextCorner } from './cageNet.ts';
import { edgeKey, position } from './math.ts';
import { count, finite, list, requireValue } from './validation.ts';
import type { Corner, Draft } from './cageDraft.ts';
import type { Point2, Point3 } from './types.ts';

type Crossing = { from: number; ids: number[] };
type Cuts = Map<number, Crossing>;

function mix(a: number, b: number, t: number) {
    return a + (b - a) * t;
}
function location(a: Point3, b: Point3, t: number): Point3 {
    return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}
function uv(a: Point2, b: Point2, t: number): Point2 {
    return [mix(a[0], b[0], t), mix(a[1], b[1], t)];
}

/** Propagate the directed origin across the opposite side of each quad. An interior
 * seed launches both halves of an open ring. A closed ring visits each edge once. */
function trace(d: Draft, [a, b]: Point2) {
    const { corners } = d.net;
    const { edges, edgeAt } = d.graph;
    const key = edgeKey(a, b);
    const seed = edges.findIndex(
        ({ first: i }) => edgeKey(corners[i], corners[nextCorner(i)]) === key
    );
    requireValue(seed !== -1, 'Loop cut needs an existing control edge');
    const cuts: Cuts = new Map([[seed, { from: a, ids: [] }]]);
    const faces = new Uint8Array(corners.length / 4);
    for (const [e, { from }] of cuts) {
        const { first, second } = edges[e];
        for (const i of [first, second]) {
            if (i === -1) continue;
            faces[Math.floor(i / 4)] |= 1 << (i & 1);
            const opposite = nextCorner(nextCorner(i));
            const origin = corners[i] === from ? corners[nextCorner(opposite)] : corners[opposite];
            const other = edgeAt[opposite],
                prior = cuts.get(other);
            if (prior)
                requireValue(prior.from === origin, 'Loop returns with reversed orientation');
            else cuts.set(other, { from: origin, ids: [] });
        }
    }
    return { cuts, faces };
}

function splitEdges(d: Draft, cuts: Cuts, fractions: number[]) {
    const { points, corners } = d.net;
    for (const [edge, cut] of cuts) {
        const { first: i, second } = d.graph.edges[edge];
        const from = cut.from,
            to = corners[i] === from ? corners[nextCorner(i)] : corners[i];
        if (second === -1) d.boundary += fractions.length;
        const sharp = d.creases.delete(edgeKey(from, to));
        let last = from;
        for (const fraction of fractions) {
            const id = addPoint(d, location(points[from], points[to], fraction));
            cut.ids.push(id);
            if (sharp) crease(d, last, id);
            last = id;
        }
        if (sharp) crease(d, last, to);
    }
}

function corner(d: Draft, i: number): Corner {
    const uv = d.cage.cornerUVs;
    return { point: d.net.corners[i], uv: [uv[2 * i], uv[2 * i + 1]] };
}

/** Compute both UVs in the propagated direction, then order samples in the local chart.
 * A continuous edge gets identical arithmetic on both sides, a seam keeps both charts. */
function side(d: Draft, cuts: Cuts, fractions: number[], i: number, reverse = false) {
    const a = corner(d, reverse ? nextCorner(i) : i),
        b = corner(d, reverse ? i : nextCorner(i));
    const cut = cuts.get(d.graph.edgeAt[i]);
    const samples = [a],
        t = [0];
    if (cut) {
        const forward = cut.from === a.point;
        const [start, end] = forward ? [a, b] : [b, a];
        for (let j = 0; j < fractions.length; j++) {
            const k = forward ? j : fractions.length - 1 - j;
            const f = fractions[k];
            samples.push({ point: cut.ids[k], uv: uv(start.uv, end.uv, f) });
            t.push(forward ? f : 1 - f);
        }
    }
    samples.push(b);
    t.push(1);
    return { samples, t };
}

/** A strip can pass through a quad in both directions. Split that panel into a bilinear
 * grid using the same edge samples, without a doubled edge or a T-junction. */
function splitQuad(d: Draft, cuts: Cuts, fractions: number[], face: number) {
    const i = 4 * face;
    const bottom = side(d, cuts, fractions, i);
    const right = side(d, cuts, fractions, i + 1);
    const top = side(d, cuts, fractions, i + 2, true);
    const left = side(d, cuts, fractions, i + 3, true);
    const cols = bottom.samples.length - 1,
        rows = left.samples.length - 1;
    const { normals } = d.net;
    let previous = bottom.samples;
    for (let y = 1; y <= rows; y++) {
        const row = y === rows ? top.samples : [left.samples[y]];
        if (y !== rows) {
            const a = left.samples[y],
                b = right.samples[y];
            for (let x = 1; x < cols; x++) {
                const t = bottom.t[x];
                const point = addPoint(
                    d,
                    location(
                        position(d.cage.positions, a.point),
                        position(d.cage.positions, b.point),
                        t
                    )
                );
                row.push({ point, uv: uv(a.uv, b.uv, t) });
            }
            row.push(b);
        }
        for (let x = 1; x <= cols; x++) {
            const id = y === 1 && x === 1 ? face : undefined;
            writeQuad(d, [previous[x - 1], previous[x], row[x], row[x - 1]], normals[face], id);
        }
        previous = row;
    }
}

export function cutLoop(d: Draft, edge: Point2, fractions: number[] = [0.5]) {
    list(edge, 2, 2);
    for (const p of edge) count(p, 0, d.net.points.length - 1);
    requireValue(edge[0] !== edge[1], 'Loop cut needs two different points');
    const n = list(fractions, 1, 16);
    let last = 0;
    for (const f of fractions) {
        finite(f, 0, 1);
        requireValue(
            f > last && f < 1,
            'Loop fractions must increase strictly between zero and one'
        );
        last = f;
    }
    const { cuts, faces } = trace(d, edge);
    let points = cuts.size * n,
        quads = 0;
    for (const mask of faces) {
        if (mask === 3) {
            points += n * n;
            quads += n * (n + 2);
        } else if (mask) quads += n;
    }
    reserve(d, points, quads);
    splitEdges(d, cuts, fractions);
    for (let face = 0; face < faces.length; face++)
        if (faces[face]) splitQuad(d, cuts, fractions, face);
}
