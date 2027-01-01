import type { Influences } from './skin.ts';
import { check } from '../checks.ts';
import { normalize, renderedNormal } from '../geometry/math.ts';
import { MAX_TRIANGLES, MAX_VERTICES } from '../geometry/validation.ts';
import { optional, vector } from './reader.ts';
import { triangles } from './triangles.ts';
import type { Mesh } from '../geometry/types.ts';
import type { Streams } from './accessors.ts';
import type { Style } from './materials.ts';
import type { Primitive } from './primitives.ts';
import type { ImportGlbOptions, Warn } from './types.ts';

function coordinates(task: Primitive, style: Style, streams: Streams) {
    const ref = task.attributes['TEXCOORD_' + (style.uv?.channel ?? 0)];
    if (ref === undefined) {
        check(!style.uv, 'GLB texture references a missing UV channel');
        return;
    }
    const uv = streams.values(ref, 'VEC2', 'uv', task.vertices);
    if (style.uv) {
        const { x, y, sx, sy, angle } = style.uv;
        const c = Math.cos(angle),
            s = Math.sin(angle);
        for (let i = 0; i < uv.length; i += 2) {
            const u = uv[i] * sx,
                v = uv[i + 1] * sy;
            uv[i] = x + c * u - s * v;
            uv[i + 1] = y + s * u + c * v;
        }
    }
    check(
        uv.every((x) => Math.abs(x) <= 10000),
        'GLB UV bounds'
    );
    return uv;
}

function normals(p: Float32Array) {
    for (let i = 0; i < p.length; i += 3) {
        const length = Math.hypot(p[i], p[i + 1], p[i + 2]);
        check(Math.abs(length - 1) < 0.02, 'GLB expected unit normals');
        if (Math.abs(length - 1) > 0.0001) for (let k = 0; k < 3; k++) p[i + k] /= length;
    }
}

function flat(mesh: Mesh) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
        const normal = normalize(renderedNormal(mesh.positions, mesh.indices, i));
        for (let k = 0; k < 3; k++) mesh.normals.push(...normal);
    }
}

function compact(input: Uint32Array, count: number, split: boolean) {
    const hint = '. Reduce maxTriangles explicitly or split the source mesh';
    check(input.length / 3 <= MAX_TRIANGLES, 'GLB primitive triangle limit' + hint);
    if (split) {
        check(input.length <= MAX_VERTICES, 'GLB flat primitive vertex limit' + hint);
        return { slots: Array.from(input), indices: Array.from(input, (_, i) => i) };
    }
    const remap = new Int32Array(count).fill(-1);
    for (const i of input) remap[i] = 0;
    const slots: number[] = [];
    for (let i = 0; i < count; i++)
        if (remap[i] === 0) {
            check(slots.length < MAX_VERTICES, 'GLB primitive vertex limit' + hint);
            remap[i] = slots.length;
            slots.push(i);
        }
    return { slots, indices: Array.from(input, (i) => remap[i]) };
}

function extract(arr: Float32Array, slots: number[], width: number) {
    const out = new Array<number>(slots.length * width);
    for (let i = 0; i < slots.length; i++)
        for (let j = 0; j < width; j++) out[i * width + j] = arr[slots[i] * width + j];
    return out;
}

function mirror(p: Float32Array) {
    for (let i = 0; i < p.length; i += 3) p[i] = -p[i];
}

/** Generate absolute endpoint meshes. Their topology and render slots are
 * copied from the base, even for flat faces or seams. */
function morphs(
    task: Primitive,
    streams: Streams,
    slots: number[],
    base: Mesh,
    hasNormals: boolean,
    warn: Warn
) {
    return task.targets.map((target) => {
        check(
            target.POSITION !== undefined || target.NORMAL !== undefined,
            'GLB morph requires position or normal displacements'
        );
        check(target.NORMAL === undefined || hasNormals, 'GLB morph normals need base normals');
        for (const name of Object.keys(target))
            check(
                ['POSITION', 'NORMAL', 'TANGENT'].includes(name),
                'GLB unsupported morph attribute'
            );
        if (target.TANGENT !== undefined) {
            streams.values(target.TANGENT, 'VEC3', 'direction', task.vertices);
            warn('Tangent frames are regenerated from positions, normals and UVs.');
        }
        const offset = (data: number[], ref: unknown, normal: boolean) => {
            if (ref === undefined) return data.slice();
            const p = streams.values(ref, 'VEC3', normal ? 'direction' : 'position', task.vertices);
            if (task.mirror) mirror(p);
            const result = extract(p, slots, 3);
            for (let i = 0; i < result.length; i++) result[i] = Math.fround(result[i] + data[i]);
            if (normal)
                for (let i = 0; i < result.length; i += 3) {
                    const n = normalize([result[i], result[i + 1], result[i + 2]]);
                    for (let j = 0; j < 3; j++) result[i + j] = Math.fround(n[j]);
                }
            return result;
        };
        const mesh = {
            ...base,
            positions: offset(base.positions, target.POSITION, false),
            normals: hasNormals ? offset(base.normals, target.NORMAL, true) : [],
        };
        if (!hasNormals) flat(mesh);
        return mesh;
    });
}

/** Compaction and binding require the final indices after quota sharing. */
export async function prepareGeometry(
    task: Primitive,
    style: Style,
    streams: Streams,
    options: ImportGlbOptions,
    warn: Warn,
    reserve: (vertices: number, triangles: number) => void,
    influences?: Influences
) {
    const a = task.attributes;
    check(
        a.COLOR_0 === undefined,
        'GLB vertex colors cannot be represented. Bake them into the base color texture'
    );
    check(
        a.JOINTS_1 === undefined && a.WEIGHTS_1 === undefined,
        'GLB supports four joint influences per vertex'
    );
    if (a.TANGENT !== undefined) {
        streams.values(a.TANGENT, 'VEC4', 'direction', task.vertices);
        warn('Tangent frames are regenerated from positions, normals and UVs.');
    }
    const p = streams.values(a.POSITION, 'VEC3', 'position', task.vertices);
    check(
        p.every((x) => Math.abs(x) <= 100000),
        'GLB local position bounds'
    );
    const n =
        a.NORMAL === undefined
            ? undefined
            : streams.values(a.NORMAL, 'VEC3', 'direction', task.vertices);
    if (n) normals(n);
    if (task.mirror) {
        mirror(p);
        if (n) mirror(n);
    }
    const uv = coordinates(task, style, streams);
    const reduction = await triangles(task, p, n, uv, streams, options, warn, influences);
    function finish() {
        const { slots, indices } = compact(reduction.indices, task.vertices, !n);
        reserve(
            slots.length * (task.targets.length + 1),
            (indices.length / 3) * (task.targets.length + 1)
        );
        const mesh: Mesh = {
            indices,
            positions: extract(p, slots, 3),
            normals: n ? extract(n, slots, 3) : [],
            uvs: uv ? extract(uv, slots, 2) : Array(2 * slots.length).fill(0),
        };
        if (!n) flat(mesh);
        const shapes = morphs(task, streams, slots, mesh, Boolean(n), warn);
        const targets = shapes.map((_, i) => task.id + '_s' + i);
        for (const { visit, part } of task.draws) {
            part.material = style.material;
            const weights = optional(visit.source.weights, task.mesh.weights);
            if (shapes.length) {
                part.morph = { targets };
                if (weights !== undefined)
                    part.morph.weights = vector(weights, targets.length, 'shape weights');
            } else check(weights === undefined, 'GLB morph weights without shapes');
        }
        return { mesh, slots, shapes, targets };
    }
    return { task, reduction, influences, finish };
}
