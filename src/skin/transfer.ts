import { check, numbers, only } from '../checks.ts';
import { SurfaceIndex } from '../geometry/proximity.ts';
import { checkMesh, MAX_VERTICES } from '../geometry/validation.ts';
import { bindSkin, validateSkin } from '../skin.ts';
import { MAX_TRANSFER_WORK, resolveTransfer } from './resolve.ts';
import { MAX_PAINTED } from './paint.ts';
import type { Mesh } from '../geometry/types.ts';
import type { SkinBinding } from '../skin.ts';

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
            Array.isArray(vertices) && vertices.length > 0 && vertices.length <= MAX_PAINTED,
            'skin transfer selection'
        );
        for (const id of vertices)
            check(Number.isInteger(id) && id >= 0 && id < MAX_VERTICES, 'skin transfer vertex');
        check(new Set(vertices).size === vertices.length, 'duplicate skin transfer vertex');
    }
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
    const size = checkMesh(source).vertices + checkMesh(target).vertices;
    check(size * donor.bones.length <= 8_000_000, 'skin transfer pair budget');
    const skin = bindSkin(source, donor);
    const index = new SurfaceIndex(source, { maxWork: MAX_TRANSFER_WORK });
    const { binding, report } = resolveTransfer(
        source.indices,
        skin,
        index,
        donor,
        target,
        options,
        current
    );
    return { binding, report };
}
