import { groups, guardFaces, writeConformed } from './conformGeometry.ts';
import { dot, offset } from './math.ts';
import { SurfaceIndex } from './proximity.ts';
import { rendered } from './remeshProjection.ts';
import { topology } from './topology.ts';
import {
    checkMesh,
    count,
    fields,
    finite,
    list,
    MAX_VERTICES,
    requireValue,
} from './validation.ts';
import type { SurfaceHit } from './proximity.ts';
import type { Topology } from './topology.ts';
import type { Geometry, Mesh, Point3 } from './types.ts';

/** Snapshot an editable indexed recipe. Store just the duplicate slots
 * that share smooth shading across a seam, never the full normal buffer. */
export function conformRecipe(mesh: Mesh): Extract<Geometry, { kind: 'mesh' }> {
    checkMesh(mesh);
    const seams = groups(mesh);
    return {
        kind: 'mesh',
        positions: mesh.positions.map(Math.fround),
        indices: mesh.indices.slice(),
        uvs: mesh.uvs.slice(),
        ...(seams.size && { smoothSeams: [...seams] }),
    };
}

export type ConformOptions = {
    mode?: 'fit' | 'push';
    gap?: number;
    strength?: number;
    smooth?: number;
    iterations?: number;
    maxDistance?: number;
    vertices?: number[];
    pinned?: number[];
};

/** Counts use welded IDs. Errors and signed gaps refer to matched points
 * only, not a continuous clearance guarantee for whole triangles. */
export type ConformReport = {
    vertices: number;
    selected: number;
    pinned: number;
    matched: number;
    missed: number;
    moved: number;
    maxMove: number;
    meanErrorBefore: number;
    meanErrorAfter: number;
    maxErrorAfter: number;
    minGap: number;
    belowGap: number;
    work: number;
};

export function validateConformOptions(value: unknown): asserts value is ConformOptions {
    requireValue(value && typeof value === 'object', 'Expected conform options');
    fields(value, 'mode gap strength smooth iterations maxDistance vertices pinned');
    const {
        mode = 'fit',
        gap = 0,
        strength = 1,
        smooth = 0,
        iterations = 1,
        maxDistance,
        vertices,
        pinned,
    } = value as ConformOptions;
    requireValue(mode === 'fit' || mode === 'push', 'Unknown conform mode');
    finite(gap);
    finite(strength, 0, 1);
    finite(smooth, 0, 1);
    count(iterations, 1, 8);
    if (maxDistance !== undefined) finite(maxDistance, 0, 1_000_000);
    for (const ids of [vertices, pinned]) {
        if (ids === undefined) continue;
        list(ids, ids === vertices ? 1 : 0, 4096);
        for (const v of ids) count(v, 0, MAX_VERTICES - 1);
        requireValue(ids.length === new Set(ids).size, 'Duplicate conform vertex');
    }
}

function selection(total: number, { vertices, pinned = [] }: ConformOptions) {
    const chosen = new Uint8Array(total);
    if (!vertices) chosen.fill(1);
    else for (const i of vertices) chosen[count(i, 0, total - 1)] = 1;
    for (const i of pinned) chosen[count(i, 0, total - 1)] = 0;
    const ids: number[] = [];
    for (let i = 0; i < total; i++) if (chosen[i]) ids.push(i);
    requireValue(ids.length > 0, 'All selected conform points are pinned');
    return ids;
}

function correction(p: Point3, hit: SurfaceHit, gap: number, push: boolean) {
    // Keep positive gaps on the front side even if imported normals face inward.
    const n = dot(hit.normal, hit.faceNormal) > 1e-4 ? hit.normal : hit.faceNormal;
    const shift = offset(p, hit.point, -1);
    const signed = dot(shift, n);
    const delta = push
        ? offset([0, 0, 0], n, Math.max(0, gap - signed))
        : offset(offset(hit.point, n, gap), p, -1);
    return { signed, delta, error: Math.hypot(...delta) };
}

/** Jacobi relaxation of displacements, not positions. A uniform translation
 * stays uniform. Unselected neighbors apply zero displacement and softly anchor
 * the edge of a moving region. A push never moves an already clear point. */
function relax(t: Topology, raw: (Point3 | undefined)[], i: number, smooth: number, push: boolean) {
    const d = raw[i]!;
    const squared = dot(d, d);
    if (!smooth || !squared) return d;
    const neighbors = t.adjacent[i],
        average: Point3 = [0, 0, 0];
    for (const j of neighbors) {
        const other = raw[j];
        if (other) for (let k = 0; k < 3; k++) average[k] += other[k] / neighbors.length;
    }
    let change = offset(average, d, -1);
    const along = dot(change, d) / squared;
    // A fit must not overshoot the requested offset. A push must retain
    // its full outward correction. Bound the adjustment relative to the
    // local error so a distant neighbor cannot destabilize a thin fold.
    if (push ? along < 0 : along > 0) change = offset(change, d, -along);
    const length2 = dot(change, change);
    const limit = length2 > squared * 0.25 ? 0.5 * Math.sqrt(squared / length2) : 1;
    return offset(d, change, smooth * limit);
}

/** Fit a mesh to a target in the same local frame. maxDistance gates initial
 * eligibility. Subsequent iterations and final measurements use that same set. */
export function conformMesh(
    source: Mesh,
    target: Mesh,
    options: ConformOptions = {}
): { mesh: Mesh; report: ConformReport } {
    validateConformOptions(options);
    const {
        mode = 'fit',
        gap = 0,
        strength = 1,
        smooth = 0,
        iterations = 1,
        maxDistance,
        pinned = [],
    } = options;
    const { triangles } = checkMesh(source);
    requireValue(
        triangles * iterations <= 524288,
        'Conform face budget exceeded. Reduce iterations'
    );
    const t = topology(source);
    const selected = selection(t.points.length, options);
    requireValue(
        selected.length * (iterations + 1) <= 262144,
        'Conform query budget exceeded. Reduce iterations or selection'
    );
    const index = new SurfaceIndex(target, { maxWork: 2 ** 25 });
    const push = mode === 'push';
    let points = t.points,
        active = selected,
        before = 0;
    for (let pass = 0; pass < iterations; pass++) {
        const matched: number[] = [];
        const raw = Array<Point3 | undefined>(t.points.length);
        for (const id of active) {
            const hit = index.closest(points[id], pass === 0 ? maxDistance : undefined);
            if (!hit) continue;
            const { delta, error } = correction(points[id], hit, gap, push);
            if (pass === 0) before += error;
            raw[id] = delta;
            matched.push(id);
        }
        requireValue(
            matched.length > 0,
            'Conform missed every selected point. Check maxDistance or local coordinates'
        );
        active = matched;
        const next = points.slice();
        let changed = false;
        for (const id of active) {
            const delta = relax(t, raw, id, smooth, push);
            const p = rendered(offset(points[id], delta, strength));
            if (p.every((v, k) => v === points[id][k])) continue;
            changed = true;
            next[id] = p;
        }
        if (!changed) break;
        guardFaces(t, points, next);
        points = next;
    }
    const mesh = writeConformed(source, t, points);
    let moved = 0,
        maxMove = 0,
        after = 0,
        maxErrorAfter = 0,
        minGap = Infinity,
        belowGap = 0;
    for (const id of active) {
        const p = points[id];
        const move = Math.hypot(...offset(p, t.points[id], -1));
        if (move > 0) moved++;
        maxMove = Math.max(maxMove, move);
        const { signed, error } = correction(p, index.closest(p)!, gap, push);
        minGap = Math.min(minGap, signed);
        const tolerance =
            2 ** -21 *
            Math.max(Math.abs(gap), Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]), 1e-6);
        if (signed < gap - tolerance) belowGap++;
        after += error;
        maxErrorAfter = Math.max(maxErrorAfter, error);
    }
    return {
        mesh,
        report: {
            vertices: t.points.length,
            selected: selected.length,
            pinned: pinned.length,
            matched: active.length,
            missed: selected.length - active.length,
            moved,
            maxMove,
            meanErrorBefore: before / active.length,
            meanErrorAfter: after / active.length,
            maxErrorAfter,
            minGap,
            belowGap,
            work: index.work,
        },
    };
}
