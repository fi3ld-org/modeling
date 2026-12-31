import { check } from '../checks.ts';
import type { CompiledMesh } from '../compile.ts';
import { SurfaceIndex } from '../geometry/proximity.ts';
import type { LinkedSkin, SkinDefinition } from '../skin.ts';
import { localOverrides, skinDonor } from './linked.ts';
import { MAX_TRANSFER_WORK, resolveTransfer } from './resolve.ts';
import { MAX_SURFACE_WORK } from './surface.ts';

type Recipient = { id: string; key: string; link: LinkedSkin };
export type SkinLinkCache = Map<
    string,
    {
        key: string;
        source: CompiledMesh;
        target: CompiledMesh;
        value: CompiledMesh;
        work: number;
        surfaceCost: number;
    }
>;

/** Both meshes are ready, including direct bindings, before the one
 * dependency pass. Cache by immutable rest-mesh and donor identities, plus
 * the complete recipient recipe. No BVH or generated paint is retained. */
export function compileSkinLinks(
    skins: Record<string, SkinDefinition> | undefined,
    meshes: Record<string, CompiledMesh>,
    previous?: SkinLinkCache,
    signal?: AbortSignal
): SkinLinkCache | undefined {
    if (!skins) return;
    const next: SkinLinkCache = new Map();
    const groups = new Map<string, Recipient[]>();
    let budget = MAX_TRANSFER_WORK;
    let surfaceBudget = MAX_SURFACE_WORK;
    for (const [id, link] of Object.entries(skins)) {
        if (!('from' in link)) continue;
        const key = JSON.stringify(link);
        const cached = previous?.get(id);
        if (
            cached?.key === key &&
            cached.source === meshes[link.from] &&
            cached.target === meshes[id]
        ) {
            // Charge cached hits as well. A file must fit on a cold replay.
            budget -= cached.work;
            surfaceBudget -= cached.surfaceCost;
            check(budget >= 0, 'linked skin projection budget');
            check(surfaceBudget >= 0, 'linked skin surface budget');
            meshes[id] = cached.value;
            next.set(id, cached);
            continue;
        }
        let group = groups.get(link.from);
        if (!group) groups.set(link.from, (group = []));
        group.push({ id, key, link });
    }
    for (const [from, group] of groups) {
        signal?.throwIfAborted();
        const source = meshes[from];
        const donor = skinDonor(skins, from);
        check(source.skin, 'unbound skin donor');
        const index = new SurfaceIndex(source, { maxWork: Math.max(1, budget) });
        for (const { id, key, link } of group) {
            signal?.throwIfAborted();
            const target = meshes[id];
            const { skin, report, surfaceCost } = resolveTransfer(
                source.indices,
                source.skin,
                index,
                donor,
                target,
                link.options,
                localOverrides(link, donor),
                surfaceBudget
            );
            budget -= report.work;
            surfaceBudget -= surfaceCost;
            check(budget >= 0, 'linked skin projection budget');
            const value = { ...target, skin, transfer: report };
            next.set(id, { key, source, target, value, work: report.work, surfaceCost });
            meshes[id] = value;
        }
    }
    return next.size ? next : undefined;
}
