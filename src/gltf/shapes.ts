import { check } from '../checks.ts';
import type { CompiledProject } from '../compile.ts';
import { bounds } from '../geometry/math.ts';
import { type Binary, VERTEX } from './binary.ts';

export type ShapeNode = { node: number; count: number };

// The compiler has checked triangle order and seam correspondence. Subtract
// the actual float32 endpoints so the deltas agree with the stored base.
function delta(base: number[], target: ArrayLike<number>) {
    check(target.length === base.length, 'glTF shape attribute size');
    return base.map((v, i) => Math.fround(Math.fround(target[i]) - Math.fround(v)));
}

export function shapeAttributes(
    base: CompiledProject['meshes'][string],
    pose: { positions: ArrayLike<number>; normals: ArrayLike<number>; tangents?: Float32Array },
    bin: Binary,
    tangentStride: 3 | 4 = 4
) {
    const positions = delta(base.positions, pose.positions);
    // glTF only animates XYZ. The frame keeps the base handedness.
    const tangent =
        base.tangents && pose.tangents
            ? Float32Array.from(
                  base.tangents.filter((_, k) => k % 4 !== 3),
                  (x, i) => pose.tangents![(i % 3) + tangentStride * Math.floor(i / 3)] - x
              )
            : undefined;
    const { min, max } = bounds(positions);
    return {
        POSITION: bin.accessor(positions, 'VEC3', VERTEX, { min, max }),
        NORMAL: bin.accessor(delta(base.normals, pose.normals), 'VEC3', VERTEX),
        ...(tangent && { TANGENT: bin.accessor(tangent, 'VEC3', VERTEX) }),
    };
}

/** Reuse local displacements across target orders, materials and skin bindings. */
export function shapeTargets(meshes: CompiledProject['meshes'], bin: Binary) {
    const cache = new Map<string, { POSITION: number; NORMAL: number }>();
    return (base: string, name: string) => {
        const key = base + '/' + name;
        const found = cache.get(key);
        if (found) return found;
        const target = shapeAttributes(meshes[base], meshes[name], bin);
        cache.set(key, target);
        return target;
    };
}
