import { check, id, only, vector } from './checks.ts';
import { nurbsLayout, sampleNurbs } from './geometry/nurbs.ts';
import type { Nurbs, Point2, Point3 } from './geometry/types.ts';

export type SurfacePull = {
    op: 'pullSurface';
    id: string;
    uv: Point2;
    move: Point3;
    pinBoundary?: boolean;
};

export type NurbsQuery = { ids?: number[]; uv?: Point2; offset?: number; limit?: number };

// A 32 × 32 lattice, with at most (5 + 1)² nonzero basis functions per sample.
const MAX_POLES = 32 * 32;
const MAX_ITEMS = 36;
// Without pins the norm gain is at most sqrt(36) = 6. Near a pinned
// edge it can grow without bound. Reject amplification above 36×.
const MAX_NORM_GAIN = 36;

function integer(value: unknown, min: number, max: number, field: string) {
    check(
        typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max,
        field
    );
}

export function validateNurbsQuery(value: unknown): asserts value is NurbsQuery {
    only(value, 'ids uv offset limit', 'NURBS query');
    const arg = value as Record<string, unknown>;
    if ('uv' in arg || 'ids' in arg) {
        check(!('offset' in arg || 'limit' in arg), 'use NURBS selection or page');
        if ('uv' in arg) {
            check(!('ids' in arg), 'use NURBS ids or UV');
            vector(arg.uv, 2, 0, 1);
        } else {
            const ids = arg.ids;
            check(Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_ITEMS, 'NURBS ids');
            for (const i of ids) integer(i, 0, MAX_POLES - 1, 'NURBS id');
            check(new Set(ids).size === ids.length, 'repeated NURBS id');
        }
        return;
    }
    if ('offset' in arg) integer(arg.offset, 0, MAX_POLES, 'NURBS offset');
    if ('limit' in arg) integer(arg.limit, 1, MAX_ITEMS, 'NURBS page size');
}

/** Source poles are row-major. A UV request uses the analytic base surface,
 * independent of its display tessellation and downstream modifiers. */
export function inspectNurbs(mesh: Nurbs, query: NurbsQuery = {}) {
    validateNurbsQuery(query);
    const layout = nurbsLayout(mesh);
    const { columns, rows } = mesh;
    const total = columns * rows;
    const offset = query.offset ?? 0;
    check(offset <= total, 'NURBS offset');
    const sample = query.uv && sampleNurbs(mesh, ...query.uv);
    const ids =
        sample?.controls.map(([index]) => index) ??
        query.ids ??
        Array.from({ length: Math.min(query.limit ?? 16, total - offset) }, (_, i) => offset + i);
    const items = ids.map((index, i) => {
        check(index < total, 'NURBS id');
        return {
            id: index,
            position: mesh.positions.slice(index * 3, index * 3 + 3) as Point3,
            weight: mesh.weights?.[index] ?? 1,
            ...(sample && { coefficient: sample.controls[i][1] }),
        };
    });
    const next = offset + items.length;
    return {
        columns,
        rows,
        ...layout,
        total,
        items,
        ...(sample && { sample }),
        ...(!sample && !query.ids && { offset, ...(next < total && { nextOffset: next }) }),
    };
}

/** For fixed rational weights the sampled displacement is a·d, where a
 * contains the free poles' coefficients. The minimum-norm solution in
 * each local axis is d = a * move / (a·a). Keep the original coefficients
 * when excluding the boundary so the requested point still moves exactly. */
export function pullSurface(mesh: Nurbs, edit: SurfacePull): Nurbs {
    only(edit, 'op id uv move pinBoundary', 'surface pull');
    check(edit.op === 'pullSurface', 'surface pull');
    id(edit.id);
    vector(edit.uv, 2, 0, 1);
    vector(edit.move);
    if ('pinBoundary' in edit) check(typeof edit.pinBoundary === 'boolean', 'pinBoundary');
    const { controls } = sampleNurbs(mesh, ...edit.uv);
    const movable = edit.pinBoundary
        ? controls.filter(([index]) => {
              const column = index % mesh.columns;
              const row = Math.floor(index / mesh.columns);
              return column > 0 && column < mesh.columns - 1 && row > 0 && row < mesh.rows - 1;
          })
        : controls;
    check(movable.length > 0, 'no free poles at this UV');
    const squared = movable.reduce((sum, [, a]) => sum + a * a, 0);
    check(squared >= 1 / MAX_NORM_GAIN ** 2, 'insufficient free support with pinned boundary');
    const next = structuredClone(mesh);
    let changed = false;
    for (const [index, a] of movable) {
        const gain = a / squared;
        for (let k = 0; k < 3; k++) {
            if (edit.move[k] === 0) continue;
            const i = index * 3 + k;
            next.positions[i] += edit.move[k] * gain;
            if (Math.fround(next.positions[i]) !== Math.fround(mesh.positions[i])) changed = true;
        }
    }
    check(changed, 'surface pull had no effect at render precision');
    // Recheck pole limits and ensure the edited sample still has a normal.
    sampleNurbs(next, ...edit.uv);
    return next;
}
