import { cornerPatch, type Cap } from './bevelPatch.ts';
import { cross, dot, normalize, offset } from './math.ts';
import { next, previous } from './topology.ts';
import { requireValue } from './validation.ts';
import type { IndexedTopology } from './selection.ts';
import type { Point3 } from './types.ts';

export type Sector = {
    edge: number;
    axis: Point3;
    normal: Point3;
    corners: number[];
    selected: boolean;
    continuous: boolean;
};
export type CornerPlan = {
    // Point identity denotes a smooth shading group. Copies of the same
    // coordinates remain welded but can preserve an unselected sharp edge.
    source: Map<number, Point3[]>;
    ends: Map<number, Point3[]>;
    caps: Cap[];
};

const scaled = (v: Point3, s: number): Point3 => [v[0] * s, v[1] * s, v[2] * s];

/** Exact circular cross section in the plane normal to the selected edge.
 * Parameter 0 lies in its left plane, 1 in its right plane. The signed
 * radius reverses for an inside corner. Offset from the first tangent to
 * avoid subtracting two distant centers on shallow creases. */
function circle(left: Sector, right: Sector, width: number) {
    const a = left.normal,
        b = right.normal;
    const start = scaled(cross(a, left.axis), width);
    const end = scaled(cross(left.axis, b), width);
    const cosine = dot(a, b);
    requireValue(Math.abs(cosine) < 1 - 1e-8, 'Bevel requires two distinct incident planes');
    const radius = -dot(end, a) / (1 - cosine);
    const sweep = Math.acos(cosine);
    const tangent = normalize(offset(b, a, -cosine));
    function at(t: number) {
        if (t === 0) return start;
        if (t === 1) return end;
        const angle = sweep * t;
        return offset(
            offset(start, a, -2 * radius * Math.sin(angle / 2) ** 2),
            tangent,
            radius * Math.sin(angle)
        );
    }
    return { at, radius };
}

function replace(plan: CornerPlan, sector: Sector, p: Point3) {
    for (const i of sector.corners) plan.source.set(i, [p]);
}

/** One edge stops in the third plane. Intersect each rail with that plane,
 * then distribute its arc across the old cap fan. A diagonal ending between
 * two samples snaps to one of them, so the new edge has no T junction. */
function terminate(
    plan: CornerPlan,
    t: IndexedTopology,
    v: Point3,
    [a, cap, b]: Sector[],
    width: number,
    s: number
) {
    const { at } = circle(a, b, width);
    const slope = dot(a.axis, cap.normal);
    requireValue(Math.abs(slope) > 1e-5, 'Bevel end plane is parallel to its edge');
    const curve = Array.from({ length: s + 1 }, (_, i) => {
        const p = at(i / s);
        return offset(offset(v, p), a.axis, -dot(p, cap.normal) / slope);
    });
    requireValue(
        dot(cap.axis, offset(curve[0], v, -1)) > 0 && dot(b.axis, offset(curve[s], v, -1)) > 0,
        'Bevel cannot stop inside a reflex side face. Select both adjoining edges'
    );
    plan.ends.set(a.edge, curve);
    replace(plan, a, curve[0]);
    replace(plan, b, curve[s]);
    const samples = curve.map((p): Point3 => [...p]);
    const turns = cap.corners.map((i) => {
        const u = offset(t.points[t.corners[next(i)]], v, -1),
            w = offset(t.points[t.corners[previous(i)]], v, -1);
        return Math.atan2(Math.hypot(...cross(u, w)), dot(u, w));
    });
    const angle = turns.reduce((x, y) => x + y, 0);
    let sum = 0,
        start = 0;
    for (const [k, i] of cap.corners.entries()) {
        sum += turns[k];
        const end = Math.round((s * sum) / angle);
        plan.source.set(i, samples.slice(start, end + 1).reverse());
        start = end;
    }
}

/** Trim adjoining rolls at their common miter. Matching setbacks and
 * angles are required to keep both profiles circular through the join. */
function miter(plan: CornerPlan, v: Point3, [a, b, c]: Sector[], width: number, s: number) {
    const first = circle(a, c, width),
        second = circle(b, a, width);
    const determinant = dot(cross(a.axis, b.axis), a.normal);
    requireValue(Math.abs(determinant) > 1e-5, 'Bevel miter needs two distinct directions');
    const arc = Array.from({ length: s + 1 }, (_, i) => {
        const p = first.at(i / s),
            q = second.at((s - i) / s);
        const separation = offset(q, p, -1);
        requireValue(
            Math.abs(dot(separation, a.normal)) < width * 1e-5,
            'Bevel profiles meet at unequal angles. Include the third edge'
        );
        const x = dot(cross(separation, b.axis), a.normal) / determinant;
        return offset(offset(v, p), a.axis, x);
    });
    const end = offset(arc[s], v, -1);
    requireValue(
        Math.hypot(...cross(end, c.axis)) < width * 1e-4 && dot(end, c.axis) > 0,
        'Bevel cannot trim this miter. Include the third edge'
    );
    // At a smooth lathed side the roll remains continuous through the
    // miter. On a hard side the unselected crease continues into the roll.
    const other = arc.map((p, i): Point3 => (i && !c.continuous ? [...p] : p)).reverse();
    plan.ends.set(a.edge, arc);
    plan.ends.set(b.edge, other);
    replace(plan, a, arc[0]);
    replace(plan, b, other[0]);
    replace(plan, c, arc[s]);
}

/** Intersect two lines offset inward by the requested width. At an
 * ordinary right angle the resulting anchor lies at (width,width). */
function anchor(v: Point3, a: Sector, b: Sector, w: number) {
    const den = 1 - dot(a.axis, b.axis);
    requireValue(den > 1e-7, 'Bevel corner angle is too narrow');
    const sum = offset(cross(a.normal, a.axis), cross(b.axis, a.normal));
    return offset(v, sum, w / den);
}

function junction(plan: CornerPlan, v: Point3, sectors: Sector[], width: number, s: number) {
    const count = sectors.length;
    const anchors = sectors.map((a, i) => anchor(v, a, sectors[(i + 1) % count], width));
    const arcs = sectors.map((left, i) => {
        const j = (i + count - 1) % count;
        const profile = circle(left, sectors[j], width);
        const p = anchors[i],
            q = anchors[j];
        const begin = dot(offset(p, v, -1), left.axis),
            end = dot(offset(q, v, -1), left.axis);
        function at(t: number) {
            if (t === 0) return p;
            if (t === 1) return q;
            return offset(offset(v, profile.at(t)), left.axis, begin + (end - begin) * t);
        }
        const samples = Array.from({ length: s + 1 }, (_, k) => at(k / s));
        plan.ends.set(left.edge, samples);
        replace(plan, left, p);
        return { samples, at, radius: profile.radius, normal: left.normal };
    });
    plan.caps.push(cornerPatch(arcs, s, width));
}

export function corner(
    plan: CornerPlan,
    t: IndexedTopology,
    id: number,
    sectors: Sector[],
    width: number,
    s: number
) {
    const v = t.points[id];
    const n = sectors.length,
        selected = sectors.filter((e) => e.selected).length;
    if (n === 2) {
        const [a, b] = sectors;
        requireValue(
            selected === 2 && dot(a.axis, b.axis) < -1 + 1e-8,
            'Bevel vertex ' + id + ' is on a straight run. Select both edge segments'
        );
        const { at } = circle(a, b, width);
        const row = Array.from({ length: s + 1 }, (_, i) => offset(v, at(i / s)));
        plan.ends.set(a.edge, row);
        plan.ends.set(b.edge, [...row].reverse());
        replace(plan, a, row[0]);
        replace(plan, b, row[s]);
    } else if (n >= 3 && selected === n) {
        junction(plan, v, sectors, width, s);
    } else if (n === 3 && selected === 1) {
        terminate(plan, t, v, sectors, width, s);
    } else if (n === 3 && selected === 2) {
        // Put both selected sides first, with their common plane in sector 0.
        const [a, b, c] = sectors;
        miter(plan, v, b.selected ? sectors : [c, a, b], width, s);
    } else throw new RangeError('Bevel vertex ' + id + ' needs all incident creases selected');
}
