import { check } from '../checks.ts';
import type { BuiltPart, CompiledMesh } from '../compile.ts';
import { dot, offset } from '../geometry/math.ts';
import type { Transform, Vec3 } from '../types.ts';
import { quaternion } from './animation.ts';
import { type Binary, VERTEX } from './binary.ts';

/** Export local palette indices once per mesh, independent of the scene's node IDs. */
export function skinAttributes(mesh: CompiledMesh, count: number, bin: Binary) {
    const skin = mesh.skin;
    check(skin && count > 0 && count <= 256, 'glTF skin palette');
    const { bones, weights } = skin;
    check(
        bones.length === weights.length && bones.length === (mesh.positions.length / 3) * 4,
        'glTF skin size'
    );
    const slots = new Uint8Array(bones.length);
    for (let i = 0; i < slots.length; i += 4) {
        let total = 0;
        for (let j = i; j < i + 4; j++) {
            check(bones[j] < count && weights[j] >= 0, 'glTF skin influence');
            if (!weights[j]) continue;
            for (let k = i; k < j; k++)
                check(!weights[k] || bones[k] !== bones[j], 'duplicate glTF skin influence');
            slots[j] = bones[j];
            total += weights[j];
        }
        check(Math.abs(total - 1) < 1e-6, 'glTF skin weights');
    }
    return {
        JOINTS_0: bin.accessor(slots, 'VEC4', VERTEX),
        WEIGHTS_0: bin.accessor(weights, 'VEC4', VERTEX),
    };
}

// The columns of a local TRS matrix. With reciprocal scales the axes are
// the rows of its inverse linear part, even when rotated.
type Frame = [Vec3, Vec3, Vec3, Vec3];
function frame(t: Transform, reciprocal = false): Frame {
    const [x, y, z, w] = quaternion(t.rotation ?? [0, 0, 0]);
    const [a, b, c] = (t.scale ?? [1, 1, 1]).map((s) => (reciprocal ? 1 / s : s));
    return [
        [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + w * z) * a, 2 * (x * z - w * y) * a],
        [2 * (x * y - w * z) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + w * x) * b],
        [2 * (x * z + w * y) * c, 2 * (y * z - w * x) * c, (1 - 2 * (x * x + y * y)) * c],
        t.position ?? [0, 0, 0],
    ];
}

function intoJoint(parent: Frame, joint: Transform): Frame {
    const [x, y, z, origin] = frame(joint, true);
    const apply = (p: Vec3): Vec3 => [dot(x, p), dot(y, p), dot(z, p)];
    return [
        apply(parent[0]),
        apply(parent[1]),
        apply(parent[2]),
        apply(offset(parent[3], origin, -1)),
    ];
}

/** A skin references instance-specific scene nodes. Its inverse bind matrices
 * map mesh coordinates to joint space in the authored pose, before any keys.
 * Cancel the common transforms before any arithmetic, so repeated models
 * share identical matrices even far from the origin. */
export function skinBindings(parts: BuiltPart[], ids: Map<string, number>, bin: Binary) {
    const byId = new Map(parts.map((part) => [part.id, part]));
    const matrices = new Map<string, number>();
    return (piece: BuiltPart, names: string[]) => {
        const root = byId.get(names[0]);
        check(
            root && root !== piece && (root.parent === piece.id || root.parent === piece.parent),
            'glTF skin root'
        );
        check(new Set(names).size === names.length, 'duplicate glTF joint');
        const base = frame(root.parent === piece.id ? {} : piece);
        const inverse = new Map<string, Frame>();
        function bind(node: BuiltPart): Frame {
            const cached = inverse.get(node.id);
            if (cached) return cached;
            let parent = base;
            if (node !== root) {
                const prev = node.parent && byId.get(node.parent);
                check(prev && ids.get(prev.id)! < ids.get(node.id)!, 'glTF joint hierarchy');
                parent = bind(prev);
            }
            const result = intoJoint(parent, node);
            inverse.set(node.id, result);
            return result;
        }
        const values = new Float32Array(16 * names.length);
        const joints = names.map((name, i) => {
            const id = ids.get(name);
            check(id !== undefined, 'missing glTF joint');
            const columns = bind(byId.get(name)!);
            for (let j = 0; j < 4; j++) {
                const k = 16 * i + 4 * j;
                values.set(columns[j], k);
                if (j === 3) values[k + 3] = 1;
                else check(values[k] || values[k + 1] || values[k + 2], 'glTF bind scale');
            }
            return id;
        });
        check(values.every(Number.isFinite), 'glTF inverse bind matrix');
        const key = values.join(',');
        let accessor = matrices.get(key);
        if (accessor === undefined) {
            accessor = bin.accessor(values, 'MAT4');
            matrices.set(key, accessor);
        }
        return { joints, skeleton: joints[0], inverseBindMatrices: accessor };
    };
}
