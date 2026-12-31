import { cross, dot, offset } from './math.ts';
import { requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { Point3 } from './types.ts';

type Closed = Pick<Topology, 'points' | 'corners' | 'twin'>;
type Shell = { faces: number[]; min: Point3; max: Point3; sample: Point3; edited: boolean };

function shells({ points, corners, twin }: Closed, changed: Uint8Array) {
    const seen = new Uint8Array(corners.length / 3);
    const list: Shell[] = [];
    for (let seed = 0; seed < seen.length; seed++) {
        if (seen[seed]) continue;
        seen[seed] = 1;
        const faces = [seed],
            sample = points[corners[3 * seed]];
        const min: Point3 = [...sample],
            max: Point3 = [...sample];
        let edited = false;
        for (const id of faces) {
            if (changed[id]) edited = true;
            for (let i = 3 * id; i < 3 * id + 3; i++) {
                const other = Math.floor(twin[i] / 3);
                if (!seen[other]) {
                    seen[other] = 1;
                    faces.push(other);
                }
                const p = points[corners[i]];
                for (let k = 0; k < 3; k++) {
                    min[k] = Math.min(min[k], p[k]);
                    max[k] = Math.max(max[k], p[k]);
                }
            }
        }
        list.push({ faces, min, max, sample, edited });
    }
    return list;
}

/** For disjoint closed surfaces, one sample determines whether an entire
 * component lies inside another. A signed solid angle sum handles cavities
 * and avoids arbitrary ray directions through vertices. */
function contains(t: Closed, shell: Shell, p: Point3, charge: (n: number) => void) {
    for (let k = 0; k < 3; k++) if (p[k] < shell.min[k] || p[k] > shell.max[k]) return false;
    charge(shell.faces.length);
    let sum = 0;
    for (const f of shell.faces) {
        const a = offset(t.points[t.corners[3 * f]], p, -1);
        const b = offset(t.points[t.corners[3 * f + 1]], p, -1);
        const c = offset(t.points[t.corners[3 * f + 2]], p, -1);
        const x = Math.hypot(...a),
            y = Math.hypot(...b),
            z = Math.hypot(...c);
        sum += Math.atan2(
            dot(a, cross(b, c)),
            x * y * z + dot(a, b) * z + dot(b, c) * x + dot(c, a) * y
        );
    }
    const turns = Math.abs(sum) / (2 * Math.PI);
    requireValue(
        turns < 1e-5 || Math.abs(turns - 1) < 1e-5,
        'Ambiguous shell containment before bevel'
    );
    return turns > 0.5;
}

/** A bevel can pass completely across a small internal void and leave no
 * final contact. Compare component containment in both directions. The first
 * triangle ID of each component survives all local retriangulation. */
export function checkNesting(before: Closed, after: Closed, changed: number[]) {
    const flags = new Uint8Array(after.corners.length / 3);
    for (const face of changed) flags[face] = 1;
    const source = shells(before, flags);
    if (source.length < 2) return;
    const result = shells(after, flags);
    requireValue(result.length === source.length, 'Bevel changed the number of shells');
    let budget = 2_097_152;
    function charge(work: number) {
        budget -= work;
        requireValue(
            budget >= 0,
            'Bevel shell contact budget exceeded. Reduce the number of separate pieces'
        );
    }
    function check(i: number, j: number) {
        charge(1);
        requireValue(
            contains(before, source[i], source[j].sample, charge) ===
                contains(after, result[i], result[j].sample, charge),
            'Bevel crossed an enclosed shell. Reduce width'
        );
    }
    for (let i = 0; i < source.length; i++) {
        if (!source[i].edited) continue;
        for (let j = 0; j < source.length; j++) {
            if (i === j || (source[j].edited && j < i)) continue;
            check(i, j);
            check(j, i);
        }
    }
}
