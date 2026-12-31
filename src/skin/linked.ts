import { check, only, record, reference } from '../checks.ts';
import { validateSkin, type LinkedSkin, type SkinBinding, type SkinDefinition } from '../skin.ts';
import { validateTransferSkinOptions } from './transfer.ts';

export const MAX_LINKS = 8;
type Skins = Record<string, SkinDefinition>;

/** Only an independent binding can donate. Do not traverse or expand a
 * chain. This also rejects cycles before any spatial work is attempted. */
export function skinDonor(skins: Skins, from: string): SkinBinding {
    const donor = reference(from, skins, 'skin donor');
    record(donor, 'skin donor');
    check(!('from' in donor) && Array.isArray(donor.bones), 'linked skin needs a direct donor');
    return donor;
}

/** Never carry donor paint or seed IDs onto the recipient. A linked
 * garment may itself have a local profile and pinned manual strokes. */
export function localOverrides(link: LinkedSkin, donor: SkinBinding): SkinBinding | undefined {
    if (!link.surface && !link.paint) return;
    const surface =
        link.surface ??
        (link.options?.fallback === 'surface' ? { smooth: donor.surface?.smooth ?? 4 } : undefined);
    return {
        bones: donor.bones,
        ...(link.paint && { paint: link.paint }),
        ...(surface && { surface }),
    };
}

export function validateSkinDefinition(skins: Skins, name: string) {
    const definition = skins[name];
    record(definition, 'skin');
    if (!('from' in definition)) {
        validateSkin(definition);
        return;
    }
    only(definition, 'from options surface paint', 'linked skin');
    check(name !== definition.from, 'skin link cannot target itself');
    const donor = skinDonor(skins, definition.from);
    if ('options' in definition) validateTransferSkinOptions(definition.options);
    if ('surface' in definition || 'paint' in definition) {
        validateSkin({
            bones: donor.bones,
            ...('paint' in definition && { paint: definition.paint }),
            ...('surface' in definition && { surface: definition.surface }),
        });
        check(
            !definition.surface || definition.options?.fallback !== 'anchors',
            'skin transfer fallback conflicts with the existing target profile'
        );
    }
}
