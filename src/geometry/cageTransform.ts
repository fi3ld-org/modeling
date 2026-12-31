import { planCage } from './cage.ts';
import { nextCorner } from './cageNet.ts';
import { dot, offset } from './math.ts';
import { estimateModifiers } from './modifiers.ts';
import { checkIds } from './selection.ts';
import { fields, finite, list, positive, requireValue, tuple } from './validation.ts';
import type { ControlNet, QuadGraph } from './cageNet.ts';
import type { Cage, Point3 } from './types.ts';

export type CageTransformEdit = {
    op: 'shapeCage';
    id: string;
    points: number[];
    move?: Point3;
    rotation?: Point3;
    scale?: Point3;
    pivot?: Point3;
    radius?: number;
    falloff?: 'smooth' | 'linear' | 'constant';
};

function validate(edit: CageTransformEdit) {
    fields(edit, 'op id points move rotation scale pivot radius falloff');
    requireValue(edit.op === 'shapeCage', 'Expected a cage transform');
    requireValue(
        typeof edit.id === 'string' &&
            /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(edit.id) &&
            !(edit.id in Object.prototype),
        'Expected a cage mesh ID'
    );
    list(edit.points, 1, 256);
    requireValue(
        edit.move !== undefined || edit.rotation !== undefined || edit.scale !== undefined,
        'Cage transform is missing'
    );
    if (edit.move !== undefined) tuple(edit.move, 3);
    if (edit.rotation !== undefined) {
        list(edit.rotation, 3, 3);
        for (const a of edit.rotation) finite(a, -16 * Math.PI, 16 * Math.PI);
    }
    if (edit.scale !== undefined) {
        list(edit.scale, 3, 3);
        for (const s of edit.scale) finite(s, 0.0001, 1000);
    }
    if (edit.pivot !== undefined) {
        list(edit.pivot, 3, 3);
        for (const p of edit.pivot) finite(p, -100_000, 100_000);
    }
    if (edit.radius !== undefined) positive(edit.radius);
    if (edit.falloff !== undefined) {
        requireValue(edit.radius !== undefined, 'Cage falloff needs a radius');
        requireValue(
            ['smooth', 'linear', 'constant'].includes(edit.falloff),
            'Unknown cage falloff'
        );
    }
}

/** Multi-source Dijkstra over original control edges. A decrease-key heap keeps at most
 * one entry per control, independent of how many paths or selected points reach it. */
function distances(net: ControlNet, graph: QuadGraph, seeds: number[], radius: number) {
    const { points, corners } = net;
    const neighbors = points.map((): number[] => []);
    for (const { first } of graph.edges) {
        const a = corners[first],
            b = corners[nextCorner(first)];
        neighbors[a].push(b);
        neighbors[b].push(a);
    }
    const distance = new Float64Array(points.length).fill(radius);
    const heap: number[] = [];
    const slot = new Int32Array(points.length).fill(-1);
    function place(i: number, id: number) {
        heap[i] = id;
        slot[id] = i;
    }
    function offer(id: number, value: number) {
        if (value >= distance[id]) return;
        distance[id] = value;
        let i = slot[id] < 0 ? heap.length : slot[id];
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (distance[heap[parent]] <= value) break;
            place(i, heap[parent]);
            i = parent;
        }
        place(i, id);
    }
    for (const id of seeds) offer(id, 0);
    while (heap.length) {
        const id = heap[0];
        const last = heap.pop()!;
        slot[id] = -1;
        if (heap.length) {
            let i = 0;
            while (2 * i + 1 < heap.length) {
                let child = 2 * i + 1;
                if (child + 1 < heap.length && distance[heap[child + 1]] < distance[heap[child]])
                    child++;
                if (distance[last] <= distance[heap[child]]) break;
                place(i, heap[child]);
                i = child;
            }
            place(i, last);
        }
        for (const next of neighbors[id]) {
            if (distance[next] <= distance[id]) continue;
            const a = points[id],
                b = points[next];
            offer(next, distance[id] + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]));
        }
    }
    return distance;
}

function influence(net: ControlNet, graph: QuadGraph, edit: CageTransformEdit) {
    const { points, radius, falloff = 'smooth' } = edit;
    if (radius === undefined) {
        const weights = new Float64Array(net.points.length);
        for (const id of points) weights[id] = 1;
        return weights;
    }
    const weights = distances(net, graph, points, radius);
    for (let i = 0; i < weights.length; i++) {
        const t = 1 - weights[i] / radius;
        weights[i] =
            falloff === 'constant' ? Number(t > 0) : falloff === 'linear' ? t : t * t * (3 - 2 * t);
    }
    return weights;
}

function center(points: Point3[], selection: number[]): Point3 {
    const pivot: Point3 = [0, 0, 0];
    // Sum in ID order for deterministic arithmetic even with widely differing coordinates.
    for (const id of [...selection].sort((a, b) => a - b)) {
        for (let k = 0; k < 3; k++) pivot[k] += points[id][k];
    }
    for (let k = 0; k < 3; k++) pivot[k] /= selection.length;
    return pivot;
}

/** Blend angles to preserve radii while bending. Normals use the inverse transpose. */
function linearPart(p: Point3, edit: CageTransformEdit, weight: number, normal = false) {
    if (edit.scale) {
        for (let k = 0; k < 3; k++) {
            const s = weight === 1 ? edit.scale[k] : 1 + (edit.scale[k] - 1) * weight;
            p[k] = normal ? p[k] / s : p[k] * s;
        }
    }
    if (edit.rotation) {
        // A YXZ basis acts on a column vector in Z, X, Y order.
        for (const axis of [2, 0, 1]) {
            const angle = edit.rotation[axis] * weight;
            if (!angle) continue;
            let c = Math.cos(angle),
                s = Math.sin(angle);
            if (Number.isInteger(angle / (Math.PI / 2))) {
                c = Math.round(c);
                s = Math.round(s);
            }
            const a = (axis + 1) % 3,
                b = (axis + 2) % 3;
            const x = p[a],
                y = p[b];
            p[a] = x * c - y * s;
            p[b] = x * s + y * c;
        }
    }
    return p;
}

/** Compare each new normal to the part of the transform shared by the entire panel.
 * This permits whole-panel rotations but rejects flips at the selection boundary. */
function checkOrientation(
    before: ControlNet,
    after: ControlNet,
    edit: CageTransformEdit,
    weights: Float64Array
) {
    const { corners, normals } = before;
    for (let i = 0; i < corners.length; i += 4) {
        const common = Math.min(
            weights[corners[i]],
            weights[corners[i + 1]],
            weights[corners[i + 2]],
            weights[corners[i + 3]]
        );
        const n = normals[i / 4];
        const expected = common ? linearPart([...n], edit, common, true) : n;
        requireValue(
            dot(expected, after.normals[i / 4]) >= -1e-8 * Math.hypot(...expected),
            'Cage transform inverted quad ' + i / 4
        );
    }
}

/** Return a new cage with only the positions changed. Preserve control, chart and crease IDs. */
export function applyCageTransform(cage: Cage, edit: CageTransformEdit): Cage {
    validate(edit);
    const plan = planCage(cage);
    const { control, graph } = plan;
    checkIds(edit.points, control.points.length);
    estimateModifiers(
        plan.estimate,
        cage,
        cage.modifiers === undefined ? [] : cage.modifiers,
        plan
    );
    const weights = influence(control, graph, edit);
    const pivot = edit.pivot ?? center(control.points, edit.points);
    const positions = cage.positions.slice();
    let changed = false;
    for (let i = 0; i < weights.length; i++) {
        const w = weights[i];
        if (!w) continue;
        const p = control.points[i];
        const relative = offset(p, pivot, -1);
        const q = linearPart([...relative], edit, w);
        for (let k = 0; k < 3; k++) {
            // Do not lose precision by subtracting and adding a distant pivot on unchanged axes.
            const v = (q[k] === relative[k] ? p[k] : pivot[k] + q[k]) + (edit.move?.[k] ?? 0) * w;
            positions[3 * i + k] = v;
            if (Math.fround(v) !== Math.fround(p[k])) changed = true;
        }
    }
    requireValue(changed, 'Cage transform had no effect at render precision');
    const result: Cage = { ...cage, positions, quads: cage.quads.slice() };
    if (cage.creases) result.creases = cage.creases.map(([a, b]) => [a, b]);
    if (cage.cornerUVs) result.cornerUVs = cage.cornerUVs.slice();
    if (cage.modifiers) result.modifiers = structuredClone(cage.modifiers);
    const next = planCage(result);
    checkOrientation(control, next.control, edit, weights);
    return result;
}
