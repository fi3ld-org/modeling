import { nextCorner } from './cageNet.ts';
import { intersects } from './extrude.ts';
import { X, Y, cross, dot, normalize, offset } from './math.ts';
import { checkIds } from './selection.ts';
import { requireValue } from './validation.ts';
import type { Draft } from './cageDraft.ts';
import type { Point2, Point3 } from './types.ts';

export function opposite(d: Draft, i: number) {
    const edge = d.graph.edges[d.graph.edgeAt[i]];
    return edge.first === i ? edge.second : edge.first;
}

/** Find the oriented boundary of the selected quads. Each perimeter point must have
 * exactly one successor, including on an inner contour. */
function contours(d: Draft, selected: Set<number>) {
    const region = new Set<number>(),
        next = new Map<number, number>();
    const { corners } = d.net;
    for (const face of selected) {
        for (let i = 4 * face; i < 4 * face + 4; i++) {
            const a = corners[i];
            region.add(a);
            const other = opposite(d, i);
            if (other !== -1 && selected.has(Math.floor(other / 4))) continue;
            requireValue(!next.has(a), 'Selected cage boundary branches at point ' + a);
            next.set(a, corners[nextCorner(i)]);
        }
    }
    const size = next.size;
    requireValue(size >= 3, 'Select a cage region with a perimeter');
    const loops: number[][] = [];
    for (const start of next.keys()) {
        const loop: number[] = [];
        let at = start;
        do {
            loop.push(at);
            const to = next.get(at);
            requireValue(to !== undefined, 'Broken cage boundary');
            next.delete(at);
            at = to;
        } while (at !== start);
        requireValue(loop.length >= 3, 'Degenerate cage boundary');
        loops.push(loop);
    }
    return { region, loops, size };
}

/** Translate a curved patch along its area-weighted normal. Each quad must project with
 * consistent winding, so the extrusion has an unambiguous inside and outside. */
function direction(d: Draft, selected: Set<number>) {
    const { points, corners } = d.net;
    let sum: Point3 = [0, 0, 0];
    for (const f of selected) {
        const i = 4 * f;
        const u = offset(points[corners[i + 2]], points[corners[i]], -1);
        const v = offset(points[corners[i + 3]], points[corners[i + 1]], -1);
        sum = offset(sum, cross(u, v));
    }
    requireValue(Math.hypot(...sum) > 0, 'Selected quads have no common extrusion direction');
    const normal = normalize(sum);
    for (const f of selected)
        for (let i = 4 * f; i < 4 * f + 4; i++) {
            const a = points[corners[i]],
                b = points[corners[nextCorner(i)]],
                c = points[corners[nextCorner(nextCorner(i))]];
            requireValue(
                dot(cross(offset(b, a, -1), offset(c, b, -1)), normal) > 0,
                'Selected quad ' + f + ' folds away from the extrusion direction'
            );
        }
    return normal;
}

function checkProjection(points: Point3[], loops: number[][], normal: Point3) {
    const u = normalize(cross(Math.abs(normal[1]) < 0.9 ? Y : X, normal));
    const v = cross(normal, u);
    const origin = points[loops[0][0]];
    const xy = new Map<number, Point2>();
    const edges: Point2[] = [];
    for (const loop of loops)
        for (let i = 0; i < loop.length; i++) {
            const id = loop[i],
                p = offset(points[id], origin, -1);
            xy.set(id, [dot(p, u), dot(p, v)]);
            edges.push([id, loop[(i + 1) % loop.length]]);
        }
    // A connected patch of at most 256 quads has at most 514 exposed edges.
    for (let i = 0; i < edges.length; i++) {
        const [a, b] = edges[i];
        for (let j = i + 1; j < edges.length; j++) {
            const [c, e] = edges[j];
            if (b === c || a === e) continue;
            requireValue(
                !intersects(xy.get(a)!, xy.get(b)!, xy.get(c)!, xy.get(e)!),
                'Selected cage perimeter overlaps in projection'
            );
        }
    }
}

/** A disconnected piece elsewhere in the mesh must not extend the allowed depth of a recess. */
function checkDepth(d: Draft, seed: number, normal: Point3, lowest: number, distance: number) {
    const component = new Set([seed]);
    let minimum = Infinity;
    for (const f of component) {
        for (let i = 4 * f; i < 4 * f + 4; i++) {
            const other = opposite(d, i);
            if (other === -1) return;
            component.add(Math.floor(other / 4));
            minimum = Math.min(minimum, dot(d.net.points[d.net.corners[i]], normal));
        }
    }
    requireValue(lowest + distance > minimum, 'Cage recess would cross the opposite side');
}

export function selectPatch(d: Draft, ids: number[], distance: number, inset: number) {
    checkIds(ids, d.net.corners.length / 4);
    const selected = new Set([...ids].sort((a, b) => a - b));
    const connected = new Set([ids[0]]);
    for (const f of connected)
        for (let i = 4 * f; i < 4 * f + 4; i++) {
            const neighbor = Math.floor(opposite(d, i) / 4);
            if (selected.has(neighbor)) connected.add(neighbor);
        }
    requireValue(connected.size === selected.size, 'Select edge-connected cage quads');
    const { region, loops, size } = contours(d, selected);
    const normal = direction(d, selected);
    const { points } = d.net;
    checkProjection(points, loops, normal);
    let extent = 0,
        low = Infinity,
        high = -Infinity;
    const origin = points[loops[0][0]];
    for (const p of region) {
        const height = dot(points[p], normal);
        low = Math.min(low, height);
        high = Math.max(high, height);
        extent = Math.max(extent, Math.hypot(...offset(points[p], origin, -1)));
    }
    if (inset) requireValue(high - low <= 1e-6 * extent, 'Cage inset requires coplanar quads');
    if (distance < 0) checkDepth(d, ids[0], normal, low, distance);
    return { selected, region, loops, size, normal };
}

export type Patch = ReturnType<typeof selectPatch>;
