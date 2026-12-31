import { check, numbers, only } from '../checks.ts';
import { SurfaceIndex } from '../geometry/proximity.ts';
import { topology } from '../geometry/topology.ts';
import { checkMesh, MAX_VERTICES } from '../geometry/validation.ts';
import { bindSkin, validateSkin } from '../skin.ts';
import { appendPaint, error, projectSkin, transferField } from './transferField.ts';
import type { Mesh } from '../geometry/types.ts';
import type { SkinBinding } from '../skin.ts';

const MAX_PAINT = 4096;

export type TransferSkinOptions = {
    /** Optional welded target point selection. Existing strokes are protected. */
    vertices?: number[];
    maxDistance?: number;
    /** Minimum normal cosine, default positive. -1 allows either side. */
    minAlignment?: number;
    /** Maximum per-bone error for leaving an automatic distribution in place. */
    tolerance?: number;
    /** Strict by default. Allow automatic weights on misses and excess points explicitly. */
    fallback?: 'error' | 'anchors' | 'surface';
};

/** Counts are welded. Distance and error summaries cover matched points
 * only. Error compares the final binding to the normalized top four. */
export type TransferSkinReport = {
    vertices: number;
    selected: number;
    protected: number;
    matched: number;
    missed: number;
    realigned: number;
    added: number;
    painted: number;
    fallback: number;
    uncovered: number;
    meanDistance: number;
    maxDistance: number;
    meanError: number;
    maxError: number;
    truncated: number;
    maxDiscarded: number;
    work: number;
};

export function validateTransferSkinOptions(value: unknown): asserts value is TransferSkinOptions {
    only(value, 'vertices maxDistance minAlignment tolerance fallback', 'skin transfer options');
    const {
        vertices,
        maxDistance,
        minAlignment = 0,
        tolerance = 0.000001,
        fallback = 'error',
    } = value as TransferSkinOptions;
    if (maxDistance !== undefined) numbers(maxDistance, 0, 1_000_000, 'skin transfer distance');
    numbers(minAlignment, -1, 1, 'skin transfer alignment');
    numbers(tolerance, 0, 1, 'skin transfer tolerance');
    check(['error', 'anchors', 'surface'].includes(fallback), 'skin transfer fallback');
    if (vertices !== undefined) {
        check(
            Array.isArray(vertices) && vertices.length > 0 && vertices.length <= MAX_PAINT,
            'skin transfer selection'
        );
        for (const id of vertices)
            check(Number.isInteger(id) && id >= 0 && id < MAX_VERTICES, 'skin transfer vertex');
        check(new Set(vertices).size === vertices.length, 'duplicate skin transfer vertex');
    }
}

function baseline(
    donor: SkinBinding,
    current: SkinBinding | undefined,
    fallback: TransferSkinOptions['fallback']
) {
    if (current !== undefined) {
        validateSkin(current);
        const same =
            current.bones.length === donor.bones.length &&
            current.bones.every((a, i) => {
                const b = donor.bones[i];
                return (
                    a.radius === b.radius &&
                    a.start.every((v, k) => v === b.start[k]) &&
                    (a.end ?? a.start).every((v, k) => v === (b.end ?? b.start)[k])
                );
            });
        check(same, 'skin transfer requires matching target anchors in the same bone order');
        check(
            fallback === 'error' || fallback === (current.surface ? 'surface' : 'anchors'),
            'skin transfer fallback conflicts with the existing target profile'
        );
        return structuredClone(current);
    }
    // Seed and paint IDs belong to the donor topology. A new surface
    // profile keeps the smoothing setting and seeds itself on the garment.
    const binding: SkinBinding = { bones: structuredClone(donor.bones) };
    if (fallback === 'surface') binding.surface = { smooth: donor.surface?.smooth ?? 4 };
    return binding;
}

/** Transfer in shared, mesh-local rest coordinates. Rebind the donor so
 * painted values, surface paths and the final topology all participate,
 * regardless of any cached skin streams on the input. */
export function transferSkin(
    source: Mesh,
    target: Mesh,
    donor: SkinBinding,
    options: TransferSkinOptions = {},
    current?: SkinBinding
): { binding: SkinBinding; report: TransferSkinReport } {
    validateTransferSkinOptions(options);
    validateSkin(donor);
    const {
        maxDistance = Infinity,
        minAlignment = 0,
        tolerance = 0.000001,
        fallback = 'error',
    } = options;
    const size = checkMesh(source).vertices + checkMesh(target).vertices;
    check(size * donor.bones.length <= 8_000_000, 'skin transfer pair budget');
    const binding = baseline(donor, current, fallback);
    const graph = topology(target);
    const vertices = graph.points.length;
    const first = new Uint32Array(vertices);
    for (let i = graph.ids.length - 1; i >= 0; i--) first[graph.ids[i]] = i;
    const selected =
        options.vertices?.slice().sort((a, b) => a - b) ??
        Array.from({ length: vertices }, (_, i) => i);
    check(selected[selected.length - 1] < vertices, 'skin transfer ID outside final welded mesh');
    const locked = new Set(binding.paint?.flatMap((s) => s.vertices));
    const strict = fallback === 'error';
    const sourceSkin = bindSkin(source, donor);
    const initial = bindSkin(target, binding);
    const { field, sample } = transferField(
        first,
        source.indices,
        sourceSkin,
        initial,
        donor.bones.length
    );
    const index = new SurfaceIndex(source, { maxWork: 2 ** 25 });
    const matched: number[] = [];
    let protectedCount = 0,
        missed = 0,
        realigned = 0,
        sum = 0,
        farthest = 0,
        truncated = 0,
        maxDiscarded = 0;
    for (const id of selected) {
        if (locked.has(id)) {
            protectedCount++;
            continue;
        }
        const samplePoint = projectSkin(index, graph, id, maxDistance, minAlignment);
        if (!samplePoint) {
            missed++;
            continue;
        }
        const { hit } = samplePoint;
        if (samplePoint.realigned) realigned++;
        const discarded = sample(id, hit);
        if (discarded > 0) truncated++;
        maxDiscarded = Math.max(maxDiscarded, discarded);
        farthest = Math.max(farthest, hit.distance);
        sum += hit.distance;
        matched.push(id);
    }
    check(
        !strict || !missed,
        'skin transfer missed ' +
            missed +
            ' points. Check winding, distance or choose an explicit fallback'
    );

    // Spend sparse paint on the largest deviations, with a stable tie on
    // welded ID. The ordinary binder validates every resulting paint stroke.
    let final = initial;
    const diff = (id: number) => error(field, id, final, first[id]);
    const diffusion = binding.surface !== undefined && (binding.surface.smooth ?? 4) > 0;
    for (let pass = 0; pass < (diffusion ? 2 : 1); pass++) {
        const pending = matched.filter((id) => !locked.has(id));
        const rows = pending
            .map((id) => ({ id, amount: diff(id) }))
            .filter((r) => r.amount > tolerance);
        if (!rows.length) break;
        const capacity = MAX_PAINT - locked.size;
        check(
            !strict || rows.length <= capacity,
            'skin transfer requires ' +
                rows.length +
                ' overrides with ' +
                capacity +
                ' remaining. Increase tolerance, use a mask or choose an explicit fallback'
        );
        if (!capacity) break;
        rows.sort((a, b) => b.amount - a.amount || a.id - b.id);
        // A new painted boundary can also perturb previously matching
        // neighbors in a diffused field. Stabilize a strict fit once.
        const ids =
            pass && strict && pending.length <= capacity
                ? pending
                : rows.slice(0, capacity).map((r) => r.id);
        appendPaint(binding, field, ids);
        for (const id of ids) locked.add(id);
        final = bindSkin(target, binding);
    }

    if (current && options.vertices && diffusion && final !== initial) {
        const mask = new Set(selected);
        for (let i = 0; i < vertices; i++) {
            if (mask.has(i)) continue;
            check(
                error(initial, first[i], final, first[i]) === 0,
                'skin transfer surface smoothing would change unselected weights. Expand the mask'
            );
        }
    }
    let totalError = 0,
        maxError = 0,
        excess = 0;
    for (const id of matched) {
        const amount = diff(id);
        totalError += amount;
        maxError = Math.max(maxError, amount);
        if (amount > tolerance) excess++;
    }
    check(!strict || !excess, 'skin transfer weight tolerance exceeded after binding');
    return {
        binding,
        report: {
            vertices,
            selected: selected.length,
            protected: protectedCount,
            matched: matched.length,
            missed,
            realigned,
            added: final.painted - initial.painted,
            painted: final.painted,
            fallback: missed + excess,
            uncovered: final.uncovered,
            meanDistance: matched.length ? sum / matched.length : 0,
            maxDistance: farthest,
            meanError: matched.length ? totalError / matched.length : 0,
            maxError,
            truncated,
            maxDiscarded,
            work: index.work,
        },
    };
}
