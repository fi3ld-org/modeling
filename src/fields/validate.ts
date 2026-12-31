import { check, id, numbers, only, record, reference, vector } from '../checks.ts';
import type { Project, Vec3 } from '../types.ts';
import type { Field, FieldHeight, FieldMask, FieldPrototype, FieldSource } from './types.ts';

type Library = Pick<Project, 'models' | 'meshes' | 'materials'>;
const MAX_SITES = 2048;

function list(data: unknown, min: number, max: number, label: string) {
    check(Array.isArray(data) && data.length >= min && data.length <= max, label);
}

function flag(value: unknown) {
    check(value === undefined || typeof value === 'boolean', 'field flag');
}

function heightRange(height?: FieldHeight): [number, number] {
    if (height === undefined) return [0, 0];
    record(height, 'field elevation');
    if (height.kind === 'noise') {
        only(height, 'kind frequency amplitude octaves', 'field noise');
        numbers(height.frequency, 0.0001, 1000, 'field frequency');
        numbers(height.amplitude, 0, 10000, 'field amplitude');
        if (height.octaves !== undefined) {
            numbers(height.octaves, 1, 8, 'field octaves');
            check(Number.isInteger(height.octaves), 'field octaves');
        }
        return [-height.amplitude, height.amplitude];
    }
    check(height.kind === 'map', 'field elevation');
    only(height, 'kind origin size rows', 'height map');
    vector(height.origin, 2);
    vector(height.size, 2, 0.0001, 20000);
    list(height.rows, 2, 64, 'height map rows');
    list(height.rows[0], 2, 64, 'height map columns');
    let low = Infinity,
        high = -Infinity;
    for (const row of height.rows) {
        vector(row, height.rows[0].length);
        low = Math.min(low, ...row);
        high = Math.max(high, ...row);
    }
    return [low, high];
}

function checkSource(source: FieldSource, jitter: Vec3, [low, high]: [number, number]) {
    // Validate the entire envelope, including excluded candidates, without
    // generating a grid or iterating a height field on every validation.
    function point(position: Vec3) {
        vector(position);
        for (let i = 0; i < 3; i++) {
            const min = position[i] - jitter[i] + (i === 1 ? low : 0);
            const max = position[i] + jitter[i] + (i === 1 ? high : 0);
            check(min >= -10000 && max <= 10000, 'field position range');
        }
    }
    record(source, 'field source');
    if (source.kind === 'grid') {
        only(source, 'kind count origin spacing', 'field grid');
        vector(source.count, 2, 1, MAX_SITES);
        const [nx, nz] = source.count;
        check(
            Number.isInteger(nx) && Number.isInteger(nz) && nx * nz <= MAX_SITES,
            'field grid count'
        );
        vector(source.spacing, 2, 0.0001, 20000);
        const origin: Vec3 = source.origin === undefined ? [0, 0, 0] : source.origin;
        point(origin);
        point([
            origin[0] + (nx - 1) * source.spacing[0],
            origin[1],
            origin[2] + (nz - 1) * source.spacing[1],
        ]);
        return;
    }
    if (source.kind === 'points') {
        only(source, 'kind points', 'field points');
        list(source.points, 1, MAX_SITES, 'field point count');
        for (const v of source.points) point(v);
        return;
    }
    check(source.kind === 'path', 'field source');
    only(source, 'kind points count closed align', 'field path');
    flag(source.closed);
    flag(source.align);
    numbers(source.count, 1, MAX_SITES, 'field path count');
    check(Number.isInteger(source.count), 'field path count');
    const points = source.points;
    list(points, source.closed ? 3 : 2, MAX_SITES, 'field path points');
    for (const v of points) point(v);
    for (let i = source.closed ? 0 : 1; i < points.length; i++) {
        const a = points[i],
            b = points[i === 0 ? points.length - 1 : i - 1];
        check(
            Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) >= 1e-6,
            'field path has a zero-length edge'
        );
    }
}

function mask(value: FieldMask, grid: boolean) {
    record(value, 'field mask');
    flag(value.exclude);
    if (value.kind === 'tile') {
        only(value, 'kind rows exclude', 'field tile');
        check(grid, 'field tile requires a grid');
        list(value.rows, 1, 64, 'field tile rows');
        for (const row of value.rows) {
            check(
                typeof row === 'string' &&
                    row.length === value.rows[0].length &&
                    /^[.#]{1,64}$/.test(row),
                'field tile row'
            );
        }
    } else if (value.kind === 'box') {
        only(value, 'kind min max exclude', 'field box');
        vector(value.min, 2);
        vector(value.max, 2);
        check(value.min[0] <= value.max[0] && value.min[1] <= value.max[1], 'field box bounds');
    } else if (value.kind === 'disk') {
        only(value, 'kind center radius exclude', 'field disk');
        vector(value.center, 2);
        numbers(value.radius, 0, 30000, 'field radius');
    } else {
        check(value.kind === 'chance', 'field mask');
        only(value, 'kind density exclude', 'field chance');
        numbers(value.density, 0, 1, 'field density');
    }
}

function prototype(value: FieldPrototype, [low, high]: [number, number], project?: Library) {
    only(value, 'model mesh material weight yaw scale', 'field prototype');
    if ('model' in value) {
        check(
            !('mesh' in value) && !('material' in value),
            'field prototype must choose a model or a mesh with material'
        );
        if (project) reference(value.model, project.models, 'model');
        else id(value.model);
    } else if (project) {
        reference(value.mesh, project.meshes, 'mesh');
        reference(value.material, project.materials, 'material');
    } else {
        id(value.mesh);
        id(value.material);
    }
    if (value.weight !== undefined) numbers(value.weight, 0, 10000, 'field weight');
    if (value.yaw !== undefined) numbers(value.yaw, -100, 100, 'field yaw');
    if (value.scale !== undefined) {
        vector(value.scale, 3, 0.0001, 1000);
        for (const n of value.scale)
            check(n * low >= 0.0001 && n * high <= 1000, 'combined field scale');
    }
}

export function validateField(value: unknown, project?: Library): asserts value is Field {
    only(value, 'source prototypes seed select elevation variation', 'field');
    const field = value as Field;
    if (field.seed !== undefined) check(Number.isSafeInteger(field.seed), 'field seed');
    if (field.variation !== undefined) {
        const motion = field.variation;
        only(motion, 'yaw scale jitter', 'field variation');
        if (motion.yaw !== undefined) numbers(motion.yaw, 0, Math.PI * 2, 'field yaw spread');
        if (motion.scale !== undefined) {
            vector(motion.scale, 2, 0.0001, 1000);
            check(motion.scale[0] <= motion.scale[1], 'field scale range');
        }
        if (motion.jitter !== undefined) vector(motion.jitter, 3, 0, 10000);
    }
    checkSource(field.source, field.variation?.jitter ?? [0, 0, 0], heightRange(field.elevation));
    if (field.select !== undefined) {
        list(field.select, 0, 16, 'field mask count');
        for (const item of field.select) mask(item, field.source.kind === 'grid');
    }
    list(field.prototypes, 1, 32, 'field prototype count');
    let total = 0;
    for (const entry of field.prototypes) {
        prototype(entry, field.variation?.scale ?? [1, 1], project);
        total += entry.weight ?? 1;
    }
    check(total > 0, 'field needs a positive prototype weight');
}
