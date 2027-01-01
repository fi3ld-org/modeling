import { check } from '../checks.ts';
import { array, at, index, integer, optional, vector } from './reader.ts';
import type { Data, Glb } from './reader.ts';
import type { Part, Vec3 } from '../types.ts';
import type { ImportGlbOptions, Warn } from './types.ts';

export const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function product(a: number[], b: number[]) {
    const out = Array<number>(16);
    for (let i = 0; i < 16; i++) {
        const row = i % 4,
            col = i - row;
        out[i] =
            a[row] * b[col] +
            a[row + 4] * b[col + 1] +
            a[row + 8] * b[col + 2] +
            a[row + 12] * b[col + 3];
    }
    return out;
}
export function quaternion(values: number[]) {
    const length = Math.hypot(...values);
    check(values.length === 4 && Math.abs(1 - length) < 0.001, 'GLB unit rotation quaternion');
    return values.map((v) => v / length);
}
export function rotation([x, y, z, w]: number[]) {
    return [
        1 - 2 * (y * y + z * z),
        2 * (x * y + w * z),
        2 * (x * z - w * y),
        0,
        2 * (x * y - w * z),
        1 - 2 * (x * x + z * z),
        2 * (y * z + w * x),
        0,
        2 * (x * z + w * y),
        2 * (y * z - w * x),
        1 - 2 * (x * x + y * y),
        0,
        0,
        0,
        0,
        1,
    ];
}

/** Local YXZ, matching Godot. At a pole only one combination of yaw
 * and roll is identifiable, so take roll zero. */
export function euler(m: number[]): Vec3 {
    const c = Math.hypot(m[8], m[10]);
    const pitch = Math.atan2(-m[9], c);
    return c > 1e-8
        ? [pitch, Math.atan2(m[8], m[10]), Math.atan2(m[1], m[5])]
        : [pitch, Math.atan2(-m[2], m[0]), 0];
}

function matrix(node: Data) {
    if (node.matrix !== undefined) {
        check(
            node.translation === undefined &&
                node.rotation === undefined &&
                node.scale === undefined,
            'GLB mixed matrix and TRS'
        );
        const m = vector(node.matrix, 16, 'matrix').slice();
        check(m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1, 'GLB projective transform');
        return m;
    }
    const m =
        node.rotation === undefined
            ? identity.slice()
            : rotation(quaternion(vector(node.rotation, 4, 'rotation')));
    if (node.scale !== undefined) {
        const s = vector(node.scale, 3, 'scale');
        for (let i = 0; i < 3; i++) for (let row = 0; row < 3; row++) m[4 * i + row] *= s[i];
    }
    if (node.translation !== undefined)
        m.splice(12, 3, ...vector(node.translation, 3, 'translation'));
    return m;
}

/** Part scales are positive. Factor reflections to the right as a local X
 * mirror, propagate to child transforms and reflect the affected geometry.
 * This keeps user-editable transforms even with a mirrored parent. */
export function local(node: Data, parentMirror: boolean) {
    const m = matrix(node);
    if (parentMirror) for (let i = 0; i < 16; i += 4) m[i] = -m[i];
    const r = m.slice();
    const scale: Vec3 = [1, 1, 1];
    for (let i = 0; i < 3; i++) {
        const k = i * 4,
            s = Math.hypot(r[k], r[k + 1], r[k + 2]);
        check(s >= 0.0001 - 1e-12 && s <= 1000 + 1e-8, 'GLB local scale outside 0.0001..1000');
        scale[i] = Math.min(1000, Math.max(0.0001, s));
        if (Math.abs(s - 1) < 1e-12) scale[i] = 1;
        if (node.scale !== undefined) scale[i] = Math.abs((node.scale as number[])[i]);
        for (let j = k; j < k + 3; j++) r[j] /= s;
    }
    for (const [a, b] of [
        [0, 4],
        [0, 8],
        [4, 8],
    ]) {
        const dot = r[a] * r[b] + r[a + 1] * r[b + 1] + r[a + 2] * r[b + 2];
        check(
            Math.abs(dot) < 1e-6,
            'GLB sheared local matrix. Apply the shear to the mesh before exporting'
        );
    }
    const mirror =
        r[0] * (r[5] * r[10] - r[6] * r[9]) -
            r[4] * (r[1] * r[10] - r[2] * r[9]) +
            r[8] * (r[1] * r[6] - r[2] * r[5]) <
        0;
    if (mirror)
        for (let i = 0; i < 3; i++) {
            r[i] = -r[i];
            m[i] = -m[i];
        }
    // Exporters can quantize three identical scales several float32 ULPs
    // apart. Keep a uniform rig uniform without accepting real shear.
    if (Math.max(...scale) - Math.min(...scale) < 1e-6 * Math.max(...scale)) {
        const average = (scale[0] + scale[1] + scale[2]) / 3;
        const common = Math.abs(average - 1) < 1e-6 ? 1 : average;
        scale.fill(common);
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++) m[i * 4 + j] = r[i * 4 + j] * common;
    }
    const part: Part = {};
    const position: Vec3 = [m[12], m[13], m[14]];
    check(
        position.every((x) => Math.abs(x) <= 10000),
        'GLB local position outside ±10000'
    );
    if (position.some(Boolean)) part.position = position;
    const angles = euler(r);
    if (angles.some(Boolean)) part.rotation = angles;
    if (scale.some((v) => v !== 1)) part.scale = scale;
    return { matrix: m, mirror, part };
}

export type Visit = {
    source: Data;
    name: string;
    parent?: Visit;
    index: number;
    world: number[];
    local: number[];
    mirror: boolean;
    part: Part;
    draws: string[];
};
export function graph(doc: Glb, options: ImportGlbOptions, warn: Warn) {
    const source = doc.list('nodes', 4096);
    const scenes = doc.list('scenes', 256);
    const scene = integer(
        optional(options.scene, optional(doc.root.scene, 0)),
        0,
        Math.max(0, scenes.length - 1),
        'scene'
    );
    const nodes: Record<string, Part> = { root: {} };
    const visits = new Map<number, Visit>();
    let count = 1;
    function add(label: unknown, part: Part) {
        check(++count <= 2048, 'GLB model exceeds 2048 nodes');
        const text =
            typeof label === 'string' ? label.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 52) : '';
        let name = /^[A-Za-z]/.test(text) ? text : 'node' + count;
        if (name === 'camera' || name in nodes) name += '_' + count;
        while (name in nodes) name += 'x';
        check(name.length <= 63, 'GLB node name conflict');
        nodes[name] = part;
        return name;
    }
    let links = 0;
    function children(node: Data) {
        const ids = array(optional(node.children, []), 4096, 'node children');
        check((links += ids.length) <= 8192, 'GLB node reference budget');
        return ids;
    }
    function visit(ref: unknown, parent?: Visit, depth = 1) {
        check(depth <= 31, 'GLB node hierarchy is too deep');
        const i = index(source, ref, 'node');
        check(!visits.has(i), 'GLB cyclic or shared child. Instance meshes rather than nodes');
        const node = at(source, i, 'node');
        const { matrix, mirror, part } = local(node, parent?.mirror ?? false);
        part.parent = parent?.name ?? 'root';
        const name = add(node.name, part);
        const world = product(parent?.world ?? identity, matrix);
        check(world.every(Number.isFinite), 'GLB transform overflow');
        const item = {
            source: node,
            name,
            parent,
            index: i,
            world,
            local: matrix,
            mirror,
            part,
            draws: [],
        };
        visits.set(i, item);
        if (node.camera !== undefined)
            warn('Camera transforms were retained without scene camera settings.');
        for (const child of children(node)) visit(child, item, depth + 1);
    }
    const roots: number[] = [];
    if (scenes.length) {
        for (const i of array(at(scenes, scene, 'scene').nodes, 4096, 'scene roots'))
            roots.push(index(source, i, 'root node'));
    } else {
        const owned = new Set<number>();
        for (let i = 0; i < source.length; i++)
            for (const child of children(at(source, i, 'node')))
                owned.add(index(source, child, 'node'));
        for (let i = 0; i < source.length; i++) if (!owned.has(i)) roots.push(i);
    }
    const selected = options.roots ? new Set(options.roots) : undefined;
    let found = 0;
    for (const i of roots)
        if (!selected || selected.has(i)) {
            visit(i);
            found++;
        }
    if (selected)
        check(found === selected.size, 'GLB roots must be top-level nodes of the selected scene');
    else if (!scenes.length) check(visits.size === source.length, 'GLB node cycle');
    return { scene, nodes, visits, add };
}
export type Graph = ReturnType<typeof graph>;

export function fitting() {
    const min: Vec3 = [Infinity, Infinity, Infinity],
        max: Vec3 = [-Infinity, -Infinity, -Infinity];
    let remaining = 7_500_000;
    function include(
        matrix: number[],
        p: number[],
        shapes: { positions: number[] }[],
        weights?: number[],
        deform?: (positions: number[]) => number[]
    ) {
        check(
            (remaining -= (p.length / 3) * (1 + (weights?.length ?? 0))) >= 0,
            'GLB expanded vertex budget'
        );
        let posed = weights ? p.slice() : p;
        if (weights)
            for (let k = 0; k < weights.length; k++) {
                if (!weights[k]) continue;
                const target = shapes[k].positions;
                for (let i = 0; i < p.length; i++) posed[i] += weights[k] * (target[i] - p[i]);
            }
        if (deform) posed = deform(posed);
        for (let i = 0; i < p.length; i += 3)
            for (let j = 0; j < 3; j++) {
                const x =
                    matrix[j] * posed[i] +
                    matrix[j + 4] * posed[i + 1] +
                    matrix[j + 8] * posed[i + 2] +
                    matrix[j + 12];
                if (x < min[j]) min[j] = x;
                if (x > max[j]) max[j] = x;
            }
    }
    function apply(root: Part, options: ImportGlbOptions) {
        const side = Math.max(...max.map((v, i) => v - min[i]));
        check(side > 0 && Number.isFinite(side), 'GLB empty or unbounded model');
        const scale = options.fit === undefined ? 1 : options.fit / side;
        check(
            scale >= 0.0001 && scale <= 1000,
            'GLB fit requires a root scale outside 0.0001..1000'
        );
        if (scale !== 1) root.scale = [scale, scale, scale];
        const move: Vec3 = [0, 0, 0];
        for (let j = 0; j < 3; j++) {
            if (options.origin === 'floor' || options.origin === 'center')
                move[j] =
                    -scale *
                    (j === 1 && options.origin === 'floor' ? min[j] : (min[j] + max[j]) / 2);
            min[j] = min[j] * scale + move[j];
            max[j] = max[j] * scale + move[j];
        }
        check(
            move.every((v) => Math.abs(v) <= 10000),
            'GLB fitted translation exceeds 10000'
        );
        if (move.some(Boolean)) root.position = move;
        return { scale, bounds: { min, max } };
    }
    return { include, apply };
}
