import { check, numbers, only, reference } from './checks.ts';
import { pointKey } from './geometry/math.ts';
import { checkMesh } from './geometry/validation.ts';
import type { Mesh } from './geometry/types.ts';
import type { Part, Project, WeightTrack } from './types.ts';

const MAX_TARGETS = 8;

function targetCount(targets: string[]) {
    check(
        Array.isArray(targets) && targets.length >= 1 && targets.length <= MAX_TARGETS,
        'morph target count'
    );
}

/** The remaining weight belongs to the base. Never normalize or change authored values. */
function weights(values: number[], width: number, start = 0) {
    check(Array.isArray(values) && values.length === width + start, 'shape weight count');
    let sum = 0;
    for (let i = start; i < values.length; i++) {
        numbers(values[i], 0, 1, 'shape weight');
        sum += values[i];
    }
    check(sum <= 1 + 1e-8, 'shape weight sum above one');
}

/** Validate a local binding before any mesh allocation. A missing weight vector means rest. */
export function validateMorph(n: Part, p: Project): void {
    const { mesh, morph } = n;
    if (morph === undefined) return;
    only(morph, 'targets weights', 'morph');
    check(
        mesh !== undefined &&
            n.model === undefined &&
            n.repeat === undefined &&
            n.body === undefined,
        'morph needs a single mesh without a body'
    );
    reference(mesh, p.meshes, 'morph base');
    check(!p.levels?.[mesh], 'remove detail levels before using a morph');
    if (n.material !== undefined) {
        check(
            !reference(n.material, p.materials, 'morph material').water,
            'water cannot use a morph'
        );
    }
    const { targets } = morph;
    targetCount(targets);
    const seen = new Set([mesh]);
    for (const name of targets) {
        reference(name, p.meshes, 'morph target');
        check(!seen.has(name), 'repeated morph target or base ' + name);
        seen.add(name);
    }
    if (morph.weights !== undefined) weights(morph.weights, targets.length);
}

/** Common clip checks handle key order and duration. Step, linear and smooth interpolation
 * keep a convex combination of neighboring keys. Cubic splines could overshoot. */
export function validateWeightTrack(t: WeightTrack): void {
    check(
        t.interpolation === undefined || ['step', 'linear', 'smooth'].includes(t.interpolation),
        'shape weight interpolation'
    );
    check(
        Array.isArray(t.keys) &&
            t.keys.length > 0 &&
            t.keys.length <= 2048 &&
            Array.isArray(t.keys[0]),
        'shape weight keys'
    );
    const width = t.keys[0].length - 1;
    check(width >= 1 && width <= MAX_TARGETS, 'shape weight width');
    for (const key of t.keys) {
        weights(key, width, 1);
        check(Number.isFinite(key[0]), 'shape key time');
    }
}

type Group = { indices: number[]; welds: Uint32Array; size: number; parent?: Group };

function groupRoot(g: Group): Group {
    if (!g.parent) return g;
    g.parent = groupRoot(g.parent);
    return g.parent;
}

/** Canonicalize seam copies by the first occurrence of their position at render precision.
 * A target may replace every position and UV, but must keep exactly this partition of slots. */
function topology(mesh: Mesh): Group {
    const { vertices } = checkMesh(mesh);
    const first = new Map<string, number>();
    const welds = new Uint32Array(vertices);
    for (let i = 0; i < vertices; i++) {
        const key = pointKey(mesh.positions, i);
        const copy = first.get(key);
        if (copy === undefined) first.set(key, i);
        welds[i] = copy ?? i;
    }
    return { indices: mesh.indices, welds, size: 1 };
}

function equivalent(a: Group, b: Group, base: string, target: string) {
    if (a === b) return;
    const pair = ' for morph ' + base + ' and ' + target;
    check(a.welds.length === b.welds.length, 'vertex count' + pair);
    check(
        a.indices.length === b.indices.length && a.indices.every((v, i) => v === b.indices[i]),
        'triangle indices or order' + pair
    );
    check(
        a.welds.every((v, i) => v === b.welds[i]),
        'vertex seams' + pair
    );
    if (a.size < b.size) [a, b] = [b, a];
    b.parent = a;
    a.size += b.size;
}

export type ShapePairs = WeakMap<Mesh, WeakSet<Mesh>>;

/** Check every authored part, including unused models. Topology equality is transitive.
 * Merge equal groups so even dense cross-references need only one successful comparison
 * per merge. Only the compiler may supply pairs of unchanged, immutable resources.
 * Retain no derived seam or index arrays between compilations. */
export function validateShapeTopology(
    p: Project,
    meshes: Record<string, Mesh>,
    previous?: ShapePairs
): ShapePairs | undefined {
    let groups: Map<string, Group> | undefined;
    let pairs: ShapePairs | undefined;
    let vertices = 0,
        triangles = 0;
    function group(name: string) {
        const known = groups?.get(name);
        if (known) return groupRoot(known);
        check(!groups || groups.size < 256, 'shape mesh count');
        const mesh = reference(name, meshes, 'compiled morph mesh');
        check(
            mesh && Array.isArray(mesh.positions) && Array.isArray(mesh.indices),
            'compiled morph buffers'
        );
        vertices += mesh.positions.length / 3;
        triangles += mesh.indices.length / 3;
        check(vertices <= 350_000 && triangles <= 600_000, 'shape topology budget');
        const info = topology(mesh);
        (groups ??= new Map()).set(name, info);
        return info;
    }
    for (const owners of [p.models, p.scenes]) {
        for (const owner of Object.values(owners)) {
            for (const { mesh, morph } of Object.values(owner.nodes)) {
                if (morph === undefined) continue;
                check(mesh && morph, 'morph base');
                targetCount(morph.targets);
                const source = meshes[mesh];
                for (const target of morph.targets) {
                    const dest = meshes[target];
                    if (pairs?.get(source)?.has(dest)) continue;
                    if (!previous?.get(source)?.has(dest))
                        equivalent(group(mesh), group(target), mesh, target);
                    pairs ??= new WeakMap();
                    let known = pairs.get(source);
                    if (!known) pairs.set(source, (known = new WeakSet()));
                    known.add(dest);
                }
            }
        }
    }
    return pairs;
}
