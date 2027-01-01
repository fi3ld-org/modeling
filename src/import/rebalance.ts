import type { Primitive } from './primitives.ts';
import type { Reduction } from './triangles.ts';
import type { Warn } from './types.ts';

type Plan = { task: Primitive; reduction: Reduction };

/** Bound the extra work independently of the ordinary GLB budgets. Count
 * all retained float and index arrays (including the original indices),
 * plus one full attribute matrix per possible retry, before staging.
 * A larger request keeps the single-pass streaming path. */
function canShare(tasks: Primitive[]) {
    let words = 0,
        candidates = 0;
    for (const t of tasks) {
        const skin = t.draws[0].visit.source.skin !== undefined;
        // XYZ, normal, UV, optional joint and weight channels. Each
        // source, result or replacement index array has three words per face.
        words += t.vertices * (skin ? 16 : 8) + t.faces * 9;
        if (t.quota < t.faces && !t.targets.length) {
            words += t.vertices * (skin ? 32 : 5);
            candidates++;
        }
    }
    return candidates >= 2 && 4 * words <= 12 * 1024 * 1024;
}

function rebalance(batch: Plan[], limit: number, warn: Warn) {
    let over = batch.reduce((n, p) => n + p.reduction.indices.length / 3, 0) - limit;
    if (over <= 0) return;
    const donors = [];
    let room = 0;
    for (const { task, reduction } of batch) {
        const count = reduction.indices.length / 3;
        // Excess over quota indicates a locked border or active error
        // limit. Preserve it. Ask only the other primitives to contribute.
        if (!reduction.retry || count > task.quota) continue;
        const available = count - task.minimum;
        if (available > 0) {
            donors.push({ reduction, retry: reduction.retry, count, available });
            room += available;
        }
    }
    if (room < over) return;
    // Leave the largest share until last, so it can also absorb any
    // shortfall from the earlier, smaller primitives. Ties use source order.
    donors.sort((a, b) => a.available - b.available);
    for (const { reduction, retry, count, available } of donors) {
        if (over <= 0 || over > room) break;
        const give = Math.ceil((over * available) / room);
        retry(count - give);
        over -= count - reduction.indices.length / 3;
        room -= available;
    }
    if (over <= 0)
        warn(
            'Triangle quotas were redistributed across primitives to preserve constrained borders and the requested error limit.'
        );
}

/** Finalize in source order only after all quotas settle. No extra reads,
 * image decoding, skin binding, morph creation, mesh writes or pose bounds. */
export async function* scheduledGeometry<T extends Plan>(
    tasks: Primitive[],
    limit: number | undefined,
    prepare: (task: Primitive) => Promise<T>,
    warn: Warn
) {
    if (limit === undefined || !canShare(tasks)) {
        for (const t of tasks) yield await prepare(t);
        return;
    }
    const batch: T[] = [];
    for (const t of tasks) batch.push(await prepare(t));
    rebalance(batch, limit, warn);
    batch.reverse();
    while (batch.length) yield batch.pop()!;
}
