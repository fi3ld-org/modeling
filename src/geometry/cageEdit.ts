import { cutLoop } from './cageCut.ts';
import { begin, commit } from './cageDraft.ts';
import { extendQuads } from './cageExtend.ts';
import { fields, requireValue } from './validation.ts';
import type { Cage, CageTopologyEdit } from './types.ts';

// Derived face, edge and vertex IDs address the evaluated surface. Changing
// the net may keep an ID in range while moving it to a different element.
export function requireIndependentModifiers(cage: Cage) {
    for (const modifier of cage.modifiers ?? []) {
        switch (modifier.kind) {
            case 'multires':
                if (!modifier.layers?.length) break;
                throw new Error('Remove sculpt layers before changing cage topology.');
            case 'projectUV':
                if (!modifier.faces) break;
                throw new Error(
                    'Clear face-specific UV projections before changing cage topology.'
                );
            case 'packUV':
                if (!modifier.seams) break;
                throw new Error('Clear indexed UV seams before changing cage topology.');
            case 'transformSelection':
            case 'splitEdges':
            case 'extrudeFaces':
            case 'extrudeRegion':
            case 'deleteFaces':
            case 'fillBoundary':
            case 'bridgeBoundaries':
            case 'bevel':
                if (modifier.kind === 'bevel' && modifier.edges === 'sharp') break;
                throw new Error(
                    'Remove modifiers targeting surface elements before changing cage topology.'
                );
        }
    }
}

/** Edit the authored cage without changing the source. Keep all existing point and quad IDs.
 * Validate the new topology and subdivision budget before returning a fresh recipe. */
export function applyCageTopologyEdit(cage: Cage, edit: CageTopologyEdit): Cage {
    requireValue(
        edit &&
            typeof edit === 'object' &&
            typeof edit.id === 'string' &&
            /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(edit.id) &&
            !(edit.id in Object.prototype),
        'Expected a cage mesh ID'
    );
    requireValue(edit.op === 'cutLoop' || edit.op === 'extendQuads', 'Unknown cage topology edit');
    fields(
        edit,
        edit.op === 'cutLoop' ? 'op id edge fractions' : 'op id quads distance inset sharp'
    );
    const draft = begin(cage);
    requireIndependentModifiers(cage);
    if (edit.op === 'cutLoop') cutLoop(draft, edit.edge, edit.fractions);
    else extendQuads(draft, edit);
    return commit(draft);
}
