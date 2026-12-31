import { addPoint, crease, reserve, writeQuad } from './cageDraft.ts';
import { nextCorner } from './cageNet.ts';
import { opposite, selectPatch } from './cagePatch.ts';
import { insetRegion } from './inset.ts';
import { cross, edgeKey, offset } from './math.ts';
import { finite, flag, positive, requireValue } from './validation.ts';
import type { Draft } from './cageDraft.ts';
import type { Patch } from './cagePatch.ts';
import type { CageTopologyEdit, Point3 } from './types.ts';

type Ring = { ids: Map<number, number>; points: Point3[]; v: number };

function ring(d: Draft, patch: Patch, points: Point3[], v: number): Ring {
    const ids = new Map<number, number>();
    for (const loop of patch.loops) for (const id of loop) ids.set(id, addPoint(d, points[id]));
    return { ids, points, v };
}

/** Run U once along each source contour. The rim and the wall share a V chart proportional
 * to the requested inset and travel, independently of any UV cuts on the original cap. */
function band(d: Draft, patch: Patch, from: Ring, to: Ring, sharp: boolean) {
    for (const loop of patch.loops) {
        const lengths = [0];
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i],
                b = loop[(i + 1) % loop.length];
            const delta = offset(d.net.points[b], d.net.points[a], -1);
            lengths.push(lengths[i] + Math.hypot(...delta));
        }
        const total = lengths[loop.length];
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i],
                b = loop[(i + 1) % loop.length];
            const a0 = from.ids.get(a) ?? a,
                b0 = from.ids.get(b) ?? b;
            const a1 = to.ids.get(a)!,
                b1 = to.ids.get(b)!;
            const left = lengths[i] / total,
                right = lengths[i + 1] / total;
            const normal = cross(
                offset(from.points[b], from.points[a], -1),
                offset(to.points[a], from.points[a], -1)
            );
            writeQuad(
                d,
                [
                    { point: a0, uv: [left, from.v] },
                    { point: b0, uv: [right, from.v] },
                    { point: b1, uv: [right, to.v] },
                    { point: a1, uv: [left, to.v] },
                ],
                normal
            );
            if (sharp || d.net.creases.has(edgeKey(a, b))) {
                crease(d, a0, b0);
                crease(d, a1, b1);
            }
            if (sharp) crease(d, a0, a1);
        }
    }
}

/** Only boundary controls need copies. Strictly interior points belong solely to the cap.
 * Move them in their original slots so no IDs disappear and no unused points remain. */
function moveCap(d: Draft, patch: Patch, cap: Ring) {
    for (const id of patch.region) {
        if (cap.ids.has(id)) continue;
        for (let k = 0; k < 3; k++) d.cage.positions[3 * id + k] = cap.points[id][k];
    }
    const { corners } = d.net;
    for (const f of patch.selected) {
        d.orientation.set(f, d.net.normals[f]);
        for (let i = 4 * f; i < 4 * f + 4; i++) {
            const a = corners[i],
                p = cap.ids.get(a) ?? a;
            d.cage.quads[i] = p;
            // Shift an internal crease to the cap exactly once. Perimeter creases instead
            // remain on the base as well as being propagated by the band construction.
            const other = opposite(d, i);
            if (other <= i || !patch.selected.has(Math.floor(other / 4))) continue;
            const b = corners[nextCorner(i)];
            if (d.creases.delete(edgeKey(a, b))) crease(d, p, cap.ids.get(b) ?? b);
        }
    }
}

export function extendQuads(d: Draft, edit: Extract<CageTopologyEdit, { op: 'extendQuads' }>) {
    const { quads, distance, inset = 0, sharp = false } = edit;
    finite(distance);
    if (distance !== 0) positive(Math.abs(distance));
    if (inset !== 0) positive(inset);
    flag(sharp);
    requireValue(
        inset > 0 || distance !== 0,
        'Provide an inset or a nonzero cage extrusion distance'
    );
    const patch = selectPatch(d, quads, distance, inset);
    const added = patch.size * (inset && distance ? 2 : 1);
    reserve(d, added, added);
    let base: Ring = { ids: new Map(), points: d.net.points, v: 0 };
    if (inset) {
        const points = insetRegion(d.net.points, patch.region, patch.loops, patch.normal, inset);
        const insetRing = ring(d, patch, points, inset / (inset + Math.abs(distance)));
        band(d, patch, base, insetRing, sharp);
        base = insetRing;
    }
    if (distance) {
        const points = base.points.slice();
        for (const id of patch.region) points[id] = offset(points[id], patch.normal, distance);
        const top = ring(d, patch, points, 1);
        band(d, patch, base, top, sharp);
        base = top;
    }
    moveCap(d, patch, base);
}
