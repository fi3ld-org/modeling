import { check, only, reference, vector } from './checks.ts';
import type { Geometry, Point2, Point3 } from './geometry/types.ts';
import { requireIndependentModifiers } from './geometry/cageEdit.ts';
import type { Project } from './types.ts';

export type ControlCage = Extract<Geometry, { kind: 'cage' }>;
export type CageEdit = {
    op: 'cage';
    id: string;
    levels?: ControlCage['levels'];
    points?: [id: number, x: number, y: number, z: number][];
    crease?: Point2[];
    smooth?: Point2[];
    uv?: [quad: number, corner: number, u: number, v: number][];
};

export type CageSelector = {
    kind?: 'point' | 'quad';
    ids?: number[];
    offset?: number;
    limit?: number;
};
const square = [0, 0, 1, 0, 1, 1, 0, 1];

function element(value: unknown, count: number, field: string): asserts value is number {
    check(
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < count,
        field
    );
}
function bounded(array: unknown, max = 256) {
    check(Array.isArray(array) && array.length > 0 && array.length <= max, 'cage selection');
}
function edge(a: number, b: number) {
    return a < b ? a + ':' + b : b + ':' + a;
}

export function checkCagePaint(project: Project, id: string) {
    const binding = project.skins?.[id];
    check(
        !binding || !('from' in binding) || !binding.options?.vertices?.length,
        'reset linked skin selection before changing cage topology'
    );
    check(!binding?.paint?.length, 'reset painted weights before changing cage topology');
    check(!binding?.surface?.seeds?.length, 'reset surface seeds before changing cage topology');
}

// Called inside editProject after cloning the batch. Keep control IDs stable,
// even if splitting normals changes the number of GPU vertices.
export function applyCageEdit(project: Project, edit: CageEdit) {
    only(edit, 'op id levels points crease smooth uv', 'cage edit');
    check(Object.keys(edit).length > 2, 'empty cage edit');
    const cage = reference(edit.id, project.meshes, 'mesh');
    check(
        cage.kind === 'cage' && Array.isArray(cage.positions) && Array.isArray(cage.quads),
        'control cage'
    );
    const count = cage.positions.length / 3,
        faces = cage.quads.length / 4;
    check(Number.isInteger(count) && Number.isInteger(faces), 'cage buffers');
    if (edit.levels !== undefined) {
        element(edit.levels, 5, 'subdivision level');
        if (edit.levels !== cage.levels) {
            checkCagePaint(project, edit.id);
            requireIndependentModifiers(cage);
        }
        cage.levels = edit.levels;
    }
    if (edit.points !== undefined) {
        bounded(edit.points);
        const changed = new Set<number>();
        for (const entry of edit.points) {
            vector(entry, 4, -100000, 100000);
            const [id, x, y, z] = entry;
            element(id, count, 'control point');
            check(!changed.has(id), 'repeated control point');
            changed.add(id);
            cage.positions[id * 3] = x;
            cage.positions[id * 3 + 1] = y;
            cage.positions[id * 3 + 2] = z;
        }
    }
    if (edit.uv !== undefined) {
        bounded(edit.uv);
        const changed = new Set<number>();
        if (!cage.cornerUVs)
            cage.cornerUVs = Array.from({ length: faces * 8 }, (_, i) => square[i % 8]);
        for (const entry of edit.uv) {
            vector(entry, 4, -100000, 100000);
            const [quad, corner, u, v] = entry;
            element(quad, faces, 'quad');
            element(corner, 4, 'corner');
            const i = quad * 8 + corner * 2;
            check(!changed.has(i), 'repeated UV corner');
            changed.add(i);
            cage.cornerUVs[i] = u;
            cage.cornerUVs[i + 1] = v;
        }
    }
    if (edit.crease !== undefined || edit.smooth !== undefined) {
        const updated = new Set<string>();
        const pending = new Map(
            (cage.creases ?? []).map(([a, b]) => [edge(a, b), [a, b] as Point2])
        );
        for (const op of ['crease', 'smooth'] as const) {
            const pairs = edit[op];
            if (pairs === undefined) continue;
            bounded(pairs);
            for (const pair of pairs) {
                vector(pair, 2, 0, count);
                const [a, b] = pair;
                element(a, count, 'edge start');
                element(b, count, 'edge end');
                const key = edge(a, b);
                check(a !== b && !updated.has(key), 'repeated or invalid crease');
                updated.add(key);
                if (op === 'smooth') check(pending.delete(key), 'missing crease');
                else if (!pending.has(key)) pending.set(key, pair);
            }
        }
        if (pending.size) cage.creases = [...pending.values()];
        else delete cage.creases;
    }
}

export function validateCageSelector(value: unknown): asserts value is CageSelector {
    only(value, 'kind ids offset limit', 'cage query');
    const q = value as CageSelector;
    if (q.kind !== undefined) check(q.kind === 'point' || q.kind === 'quad', 'cage query kind');
    if (q.ids !== undefined) {
        bounded(q.ids, 32);
        check(
            new Set(q.ids).size === q.ids.length && q.offset === undefined && q.limit === undefined,
            'explicit cage ids or page'
        );
        for (const id of q.ids) element(id, 100000, 'cage id');
    }
    if (q.offset !== undefined) element(q.offset, 100000, 'cage offset');
    if (q.limit !== undefined) {
        element(q.limit, 33, 'cage page size');
        check(q.limit >= 1, 'cage page size');
    }
}

function point(cage: ControlCage, id: number) {
    return { id, position: cage.positions.slice(id * 3, id * 3 + 3) as Point3 };
}

function quad(cage: ControlCage, id: number, sharp: Set<string>) {
    const ids = cage.quads.slice(id * 4, id * 4 + 4);
    return {
        id,
        points: ids.map((i) => point(cage, i)),
        uv: cage.cornerUVs?.slice(id * 8, id * 8 + 8) ?? [...square],
        creases: ids.flatMap((a, i) => {
            const b = ids[(i + 1) % 4];
            return sharp.has(edge(a, b)) ? [[a, b]] : [];
        }),
    };
}

/** Page authored points or panels. The argument must be a validated project cage. */
export function inspectCage(cage: ControlCage, selector: CageSelector = {}) {
    validateCageSelector(selector);
    const kind = selector.kind ?? 'quad';
    const total = kind === 'point' ? cage.positions.length / 3 : cage.quads.length / 4;
    const offset = selector.offset ?? 0;
    check(offset <= total, 'cage page offset');
    const ids =
        selector.ids ??
        Array.from(
            { length: Math.min(selector.limit ?? 16, total - offset) },
            (_, i) => i + offset
        );
    const sharp = new Set(cage.creases?.map(([a, b]) => edge(a, b)));
    const items = ids.map((id) => {
        element(id, total, 'cage id');
        return kind === 'point' ? point(cage, id) : quad(cage, id, sharp);
    });
    const next = offset + items.length;
    return {
        kind,
        total,
        levels: cage.levels,
        items,
        ...(!selector.ids && { offset, ...(next < total && { nextOffset: next }) }),
    };
}

/** Children are contiguous per quad. Never guess after a face reorder or remesh. */
export function cageAtTriangle(mesh: Project['meshes'][string], triangle: number) {
    if (
        mesh.kind !== 'cage' ||
        mesh.modifiers?.some(
            ({ kind }) =>
                ![
                    'bend',
                    'twist',
                    'taper',
                    'mirror',
                    'displace',
                    'sculpt',
                    'transformSelection',
                    'projectUV',
                    'packUV',
                ].includes(kind)
        )
    )
        return;
    const id = Math.floor(triangle / (2 * 4 ** mesh.levels));
    element(triangle, (mesh.quads.length / 4) * 2 * 4 ** mesh.levels, 'cage triangle');
    return quad(mesh, id, new Set(mesh.creases?.map(([a, b]) => edge(a, b))));
}
