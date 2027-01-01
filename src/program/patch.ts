import { check } from '../checks.ts';
import { bounds, position } from '../geometry/math.ts';
import { finish, surface, vertex } from '../geometry/surface.ts';
import type { Geometry, Point3 } from '../geometry/types.ts';
import type { Patch } from './parse.ts';

// The grid may converge to a single point at a wrapped end. Keep one
// independently mapped UV per triangle there, sharing a single normal.
function collapsed(row: Point3[]) {
    return row.every((point) => point.every((x, k) => Math.abs(x - row[0][k]) <= 1e-10));
}

export function geometry(p: Patch, copy: number) {
    // Rotate a V-only wrap into the same row traversal as a U wrap, then
    // restore both the UV order and handedness when writing the geometry.
    const swap = p.wrapV && !p.wrapU;
    const columns = swap ? p.rows : p.columns,
        rows = swap ? p.columns : p.rows;
    const wrap = p.wrapU || p.wrapV,
        torus = p.wrapU && p.wrapV;
    const out = surface();
    let poles = 0;
    function triangle(a: number, b: number, c: number) {
        if (p.flip !== swap) out.indices.push(a, c, b);
        else out.indices.push(a, b, c);
    }
    let previous: number[] = [];
    let first: number[] = [];
    for (let j = 0; j <= rows; j++) {
        const row: Point3[] = [];
        const t = j / rows;
        if (!torus || j !== rows) {
            for (let k = 0; k < (wrap ? columns : columns + 1); k++) {
                const s = k / columns;
                const point = p.point(swap ? t : s, swap ? s : t, copy, p.repeat ?? 1);
                if (!point.every((x) => Math.abs(x) <= 100000))
                    throw new RangeError('coordinate out of range at grid ' + k + ',' + j);
                row.push(point);
            }
        }
        const pole = wrap && !torus && (j === 0 || j === rows) && collapsed(row);
        if (pole) poles++;
        const current: number[] = [];
        for (let k = 0; k <= (pole ? columns - 1 : columns); k++) {
            const start = wrap && k === columns ? 0 : k;
            const seam =
                torus && j === rows
                    ? first[start]
                    : (pole && k > 0) || start !== k
                      ? current[0]
                      : undefined;
            const xyz = seam === undefined ? row[k] : position(out.positions, seam);
            const s = (k + (pole ? 0.5 : 0)) / columns;
            const index = vertex(out, xyz, swap ? t : s, swap ? s : t);
            if (seam !== undefined) out.seams.set(index, seam);
            current.push(index);
        }
        if (j === 0) first = current;
        else {
            check(!pole || previous.length > columns, 'adjacent poles need another interval');
            for (let k = 0; k < columns; k++) {
                const a = previous[k],
                    d = current[k];
                if (previous.length > columns)
                    triangle(a, previous[k + 1], pole ? d : current[k + 1]);
                if (!pole) triangle(a, current[k + 1], d);
            }
        }
        previous = current;
    }
    // Run the same float32 and angle-weighted normal checks used at draw
    // time. A bad expression must fail the edit before it can be committed.
    const { positions, indices, uvs } = finish(out);
    // Keep exact comparisons stable after realization and JSON reload.
    for (let k = 0; k < positions.length; k++) if (Object.is(positions[k], -0)) positions[k] = 0;
    const mesh: Geometry = {
        kind: 'mesh',
        positions,
        indices,
        uvs,
        ...(out.seams.size && { smoothSeams: [...out.seams] }),
    };
    return {
        mesh,
        report: {
            vertices: positions.length / 3,
            triangles: indices.length / 3,
            poles,
            bounds: bounds(positions),
        },
    };
}
