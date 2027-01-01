import { check } from '../checks.ts';
import { pointKey } from '../geometry/math.ts';
import { MAX_PAINTED } from '../skin/paint.ts';
import { array, at, index } from './reader.ts';
import { posePositions, restPlans } from './rest.ts';
import { identity, local, product } from './transforms.ts';
import type { SkinBinding } from '../skin.ts';
import type { Vec3 } from '../types.ts';
import type { Mesh } from '../geometry/types.ts';
import type { Streams } from './accessors.ts';
import type { Primitive } from './primitives.ts';
import type { Warn } from './types.ts';
import type { Glb } from './reader.ts';
import type { Graph, Visit } from './transforms.ts';

function ancestors(node: Visit) {
    const chain: Visit[] = [];
    for (let n: Visit | undefined = node; n; n = n.parent) chain.push(n);
    return chain;
}

function anchor(m: number[]): Vec3 {
    // All supported joints are conformal (rotation with uniform scale).
    // Project the negated translation onto each column of the inverse bind.
    const start: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        const a = m[i * 4],
            b = m[i * 4 + 1],
            c = m[i * 4 + 2];
        start[i] = -(a * m[12] + b * m[13] + c * m[14]) / (a * a + b * b + c * c);
    }
    return start;
}

export type Influences = { joints: Float32Array; weights: Float32Array; count: number };

type Stroke = NonNullable<SkinBinding['paint']>[number];

/** Bake exact palette weights to editable strokes on welded vertex IDs.
 * Never average conflicting influences just because two slots coincide. */
function strokes(
    source: Influences,
    mesh: Mesh,
    slots: number[],
    palette: number[],
    charge: (n: number) => void
) {
    const { joints, weights } = source;
    const unique = new Map<string, string>(),
        active = new Map<string, Stroke>();
    const paint: Stroke[] = [];
    for (let i = 0; i < slots.length; i++) {
        const point = pointKey(mesh.positions, i);
        const row: Stroke['weights'] = [];
        for (let k = 4 * slots[i]; k < 4 * slots[i] + 4; k++) {
            const joint = palette[joints[k]],
                w = weights[k];
            if (!w) continue;
            row.push([joint, w]);
        }
        row.sort(([a], [b]) => a - b);
        const signature = JSON.stringify(row);
        const previous = unique.get(point);
        if (previous !== undefined) {
            check(previous === signature, 'GLB conflicting skin weights at a welded seam');
            continue;
        }
        const id = unique.size;
        check(
            id < MAX_PAINTED,
            'GLB skin exceeds 4096 welded points. Reduce maxTriangles or split the skinned mesh'
        );
        unique.set(point, signature);
        let stroke = active.get(signature);
        if (!stroke || stroke.vertices.length === 256) {
            charge(3 + row.length * 3);
            stroke = { vertices: [], weights: row };
            active.set(signature, stroke);
            paint.push(stroke);
        }
        charge(1);
        stroke.vertices.push(id);
    }
    return paint;
}

/** glTF ignores the transform of a skinned draw. Recover its bind frame
 * relative to the skeleton's parent, keeping the node and its children
 * separate. Multiplying in this local frame avoids distant-origin error. */
export function skins(doc: Glb, graph: Graph, streams: Streams, warn: Warn) {
    const nodes = doc.list('nodes', 4096),
        skins = doc.list('skins', 256);
    const rest = restPlans(warn);
    let remaining = 300000;
    function charge(n: number) {
        check((remaining -= n) >= 0, 'GLB skin paint structure budget');
    }
    function node(ref: unknown) {
        const result = graph.visits.get(index(nodes, ref, 'joint'));
        check(result, 'GLB skeleton must belong to the selected scene');
        return result;
    }
    // Validate every source slot before simplification, including discarded
    // corners. The original weights remain available for the surviving slots.
    function read(task: Primitive): Influences | undefined {
        const { visit } = task.draws[0];
        const ref = visit.source.skin;
        if (ref === undefined) {
            check(
                task.attributes.JOINTS_0 === undefined && task.attributes.WEIGHTS_0 === undefined,
                'GLB joint attributes need a skin'
            );
            return;
        }
        check(!task.mirror, 'GLB mirrored skin transforms must be applied before import');
        const skin = at(skins, ref, 'skin');
        const count = array(skin.joints, 64, 'skin joints').length;
        check(count > 0, 'GLB empty skin');
        const attrs = task.attributes;
        const joints = streams.values(attrs.JOINTS_0, 'VEC4', 'joint', task.vertices);
        const weights = streams.values(attrs.WEIGHTS_0, 'VEC4', 'weight', task.vertices);
        let drift = 0;
        for (let i = 0; i < weights.length; i += 4) {
            let sum = 0;
            for (let k = i; k < i + 4; k++) {
                const w = weights[k];
                check(joints[k] < count && w >= 0 && w <= 1, 'GLB skin joint or weight range');
                if (!w) continue;
                for (let j = i; j < k; j++)
                    check(!weights[j] || joints[k] !== joints[j], 'GLB repeated joint on a vertex');
                sum += w;
            }
            drift = Math.max(drift, Math.abs(sum - 1));
        }
        check(drift <= 0.0002, 'GLB skin weights must sum to one');
        if (drift > 0.00001) warn('Skin weights within 0.0002 of unit sum were normalized.');
        return { count, joints, weights };
    }
    function bind(task: Primitive, mesh: Mesh, slots: number[], source: Influences) {
        const skin = at(skins, task.draws[0].visit.source.skin, 'skin');
        const original = array(skin.joints, 64, 'skin joints').map(node);
        check(
            original.length > 0 && new Set(original).size === original.length,
            'GLB empty or duplicate skin joints'
        );
        const chains = original.map(ancestors);
        check(
            chains.every((chain) => chain.every((v) => !v.mirror)),
            'GLB mirrored joints must be applied before import'
        );
        const root =
            skin.skeleton === undefined
                ? chains[0].find((v) => chains.every((chain) => chain.includes(v)))
                : node(skin.skeleton);
        check(
            root && chains.every((chain) => chain.includes(root)),
            'GLB joints need a common skeleton root'
        );
        const order = [root, ...original.filter((joint) => joint !== root)];
        check(order.length <= 64, 'GLB skin palette including root exceeds 64 joints');
        const matrices =
            skin.inverseBindMatrices === undefined
                ? undefined
                : streams.values(skin.inverseBindMatrices, 'MAT4', 'float', original.length);
        const bones: SkinBinding['bones'] = [];
        const frames: number[][] = [];
        const inverse = new Map<Visit, number[]>();
        for (let i = 0; i < original.length; i++) {
            const bind = matrices ? Array.from(matrices.subarray(16 * i, 16 * i + 16)) : identity;
            check(
                bind[3] === 0 && bind[7] === 0 && bind[11] === 0 && bind[15] === 1,
                'GLB affine inverse bind matrices'
            );
            inverse.set(original[i], bind);
            let current = bind;
            for (const joint of chains[i]) {
                current = product(joint.local, current);
                if (joint === root) break;
            }
            frames.push(current);
        }
        // Compare in mesh units. Exporters routinely express the armature
        // in centimeters while storing positions in meters.
        const frame = frames[Math.max(0, original.indexOf(root))];
        const unit = Math.hypot(frame[0], frame[1], frame[2]);
        let drift = 0;
        for (const candidate of frames)
            for (let k = 0; k < 16; k++) drift = Math.max(drift, Math.abs(candidate[k] - frame[k]));
        const pose = local({ matrix: frame }, false);
        check(!pose.mirror, 'GLB reflected bind frame');
        const posed = drift > 0.00002 * unit;
        if (posed) {
            check(
                matrices,
                'GLB skeleton outside its bind pose needs explicit inverse bind matrices'
            );
            rest.recover(root, inverse, frame, unit);
        } else {
            for (const chain of chains)
                for (const joint of chain) {
                    rest.register(joint);
                    if (joint === root) break;
                }
            if (drift > 0.000001 * unit)
                warn('Minor inverse-bind rounding differences were unified in the rest pose.');
        }
        for (const joint of order) {
            const bind = inverse.get(joint);
            const start = bind ? anchor(bind) : rootAnchor(frame, root.local);
            bones.push({ start, radius: 1 });
        }
        const palette = original.map((j) => order.indexOf(j));
        const paint = strokes(source, mesh, slots, palette, charge);
        for (const { part } of task.draws) {
            Object.assign(part, pose.part);
            part.parent = root.parent?.name ?? 'root';
            part.joints = order.map((j) => j.name);
        }
        const value: SkinBinding = { bones, paint };
        const parent = root.parent?.world ?? identity;
        return {
            value,
            world: posed ? parent : product(parent, frame),
            deform: posed ? posePositions(frames, source, slots) : undefined,
        };
    }
    return { read, bind, apply: rest.apply };
}

/** A structural skeleton root may not itself be in the source palette. */
function rootAnchor(frame: number[], root: number[]): Vec3 {
    const rel = frame.slice();
    for (let j = 12; j < 15; j++) rel[j] -= root[j];
    return anchor(rel);
}
