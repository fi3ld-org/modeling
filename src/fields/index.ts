import { check, id } from '../checks.ts';
import type { Part, Vec3 } from '../types.ts';
import { elevation, sample, sites } from './sample.ts';
import { validateField } from './validate.ts';
import type { Field, FieldDiagnostics } from './types.ts';

export { validateField };
export type {
    Field,
    FieldSource,
    FieldPrototype,
    FieldDiagnostics,
    FieldHeight,
    FieldMask,
} from './types.ts';

function selected(field: Field, seed: number, index: number, [x, , z]: Vec3) {
    let channel = 6;
    for (const mask of field.select ?? []) {
        let inside: boolean;
        if (mask.kind === 'tile') {
            const width = field.source.kind === 'grid' ? field.source.count[0] : 1;
            const row = mask.rows[Math.floor(index / width) % mask.rows.length];
            inside = row[(index % width) % row.length] === '#';
        } else if (mask.kind === 'box') {
            inside = x >= mask.min[0] && z >= mask.min[1] && x <= mask.max[0] && z <= mask.max[1];
        } else if (mask.kind === 'disk') {
            const dx = x - mask.center[0],
                dz = z - mask.center[1];
            inside = dx * dx + dz * dz <= mask.radius * mask.radius;
        } else {
            inside = sample(seed, index, channel++) < mask.density;
        }
        if (inside === (mask.exclude ?? false)) return false;
    }
    return true;
}

export function generateField(field: Field, prefix = 'p') {
    id(prefix);
    check(prefix.length <= 59, 'field prefix length');
    validateField(field);
    const { source, prototypes, variation, seed = 1 } = field;
    const key = (seed >>> 0) ^ Math.imul(Math.floor(seed / 4294967296), 0x27d4eb2d);
    const nodes: Record<string, Part> = {};
    let total = 0;
    const cumulative = prototypes.map((item) => (total += item.weight ?? 1));
    // Divide thresholds rather than scaling the draw. The last threshold is
    // exactly one even if the only positive weight is subnormal.
    for (let i = 0; i < cumulative.length; i++) cumulative[i] /= total;
    const diagnostics: FieldDiagnostics = {
        candidates: 0,
        selected: 0,
        omitted: 0,
        counts: prototypes.map(() => 0),
    };
    for (const { position, pitch = 0, yaw = 0 } of sites(source)) {
        const index = diagnostics.candidates++;
        if (variation?.jitter) {
            for (let axis = 0; axis < 3; axis++)
                position[axis] += (2 * sample(key, index, axis) - 1) * variation.jitter[axis];
        }
        if (!selected(field, key, index, position)) {
            diagnostics.omitted++;
            continue;
        }
        if (field.elevation)
            position[1] += elevation(field.elevation, key, position[0], position[2]);
        const draw = sample(key, index, 3);
        let choice = 0;
        while (cumulative[choice] <= draw) choice++;
        const item = prototypes[choice];
        const part: Part =
            'model' in item
                ? { position, model: item.model }
                : { position, mesh: item.mesh, material: item.material };
        const turn =
            yaw + (item.yaw ?? 0) + (variation?.yaw ?? 0) * (2 * sample(key, index, 4) - 1);
        if (turn || pitch) part.rotation = [pitch, turn, 0];
        if (item.scale || variation?.scale) {
            const [low, high] = variation?.scale ?? [1, 1];
            const factor = low + (high - low) * sample(key, index, 5);
            const [x, y, z] = item.scale ?? [1, 1, 1];
            part.scale = [x * factor, y * factor, z * factor];
        }
        nodes[prefix + index] = part;
        diagnostics.counts[choice]++;
        diagnostics.selected++;
    }
    return { nodes, diagnostics };
}
