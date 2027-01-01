import type { Influences } from './skin.ts';
import { check } from '../checks.ts';
import type { ImportGlbOptions, Warn } from './types.ts';
import type { Primitive } from './primitives.ts';
import type { Streams } from './accessors.ts';

function valid(p: Float32Array, a: number, b: number, c: number) {
    const x = p[a * 3],
        y = p[a * 3 + 1],
        z = p[a * 3 + 2];
    const bx = p[b * 3] - x,
        by = p[b * 3 + 1] - y,
        bz = p[b * 3 + 2] - z;
    const cx = p[c * 3] - x,
        cy = p[c * 3 + 1] - y,
        cz = p[c * 3 + 2] - z;
    return by * cz !== bz * cy || bz * cx !== bx * cz || bx * cy !== by * cx;
}

function assemble(task: Primitive, p: Float32Array, streams: Streams, warn: Warn) {
    const { mode, faces, mirror, vertices } = task;
    const source = task.raw.indices === undefined ? undefined : streams.indices(task.raw.indices);
    if (source)
        check(
            source.every((i) => i < vertices),
            'GLB triangle index out of range'
        );
    const indices = new Uint32Array(3 * faces);
    const at = (i: number) => (source ? source[i] : i);
    let count = 0,
        discardedSkinFace = false;
    for (let i = 0; i < faces; i++) {
        const start = mode === 4 ? 3 * i : i;
        const odd = mode === 5 && i % 2 === 1;
        const a = at(mode === 6 ? 0 : odd ? start + 1 : start),
            b = at(odd ? start : start + 1),
            c = at(start + 2);
        // Strips can use degenerate triangles as separators. For triangle
        // lists too, an exactly zero-area face contributes no rendered area.
        if (!valid(p, a, b, c)) {
            check(
                a === b ||
                    b === c ||
                    a === c ||
                    (!task.targets.length &&
                        (task.draws[0].visit.source.skin === undefined || task.quota < task.faces)),
                'GLB degenerate rest triangle could reappear under deformation'
            );
            if (a !== b && b !== c && a !== c && task.draws[0].visit.source.skin !== undefined)
                discardedSkinFace = true;
            continue;
        }
        indices[count++] = a;
        indices[count++] = mirror ? c : b;
        indices[count++] = mirror ? b : c;
    }
    check(count > 0, 'GLB primitive has no non-degenerate triangles');
    if (discardedSkinFace)
        warn(
            'Zero-area rest faces were dropped for the requested skin reduction. Deformed poses can differ.'
        );
    else if (count !== indices.length)
        warn('Zero-area triangles were removed at render precision.');
    return indices.subarray(0, count);
}

// The simplifier accepts up to 32 attribute channels. Preserve all bone
// coordinates directly through 27 joints. For larger palettes use three
// disjoint eight-bucket projections of the bone-weight vector. Any pair
// of distinct bone IDs shares at most one bucket. This compact metric
// only guides collapse order, never the saved influences.
function attributes(
    vertices: number,
    n: Float32Array | undefined,
    uv: Float32Array | undefined,
    skin?: Influences
) {
    const grouped = skin !== undefined && skin.count > 27;
    const width = grouped ? 24 : (skin?.count ?? 0);
    const stride = 5 + width;
    check(
        vertices * stride <= 6_000_000,
        'GLB skin reduction work budget. Split the source into smaller primitives'
    );
    const attr = new Float32Array(stride * vertices);
    const factors = [
        0.02,
        0.02,
        0.02,
        0.01,
        0.01,
        ...Array(width).fill(grouped ? 0.1 / Math.sqrt(3) : 0.1),
    ];
    for (let i = 0; i < vertices; i++) {
        const start = i * stride;
        if (n) for (let k = 0; k < 3; k++) attr[start + k] = n[3 * i + k];
        if (uv) for (let k = 0; k < 2; k++) attr[start + 3 + k] = uv[2 * i + k];
        if (skin)
            for (let k = 4 * i; k < 4 * i + 4; k++) {
                const joint = skin.joints[k],
                    weight = skin.weights[k];
                if (!grouped) attr[start + 5 + joint] += weight;
                else {
                    const lo = joint & 7,
                        hi = joint >> 3;
                    attr[start + 5 + lo] += weight;
                    attr[start + 13 + hi] += weight;
                    attr[start + 21 + ((lo + hi) & 7)] += weight;
                }
            }
    }
    return { attr, factors, stride };
}

export type Reduction = {
    indices: Uint32Array;
    retry?: (quota: number) => void;
};

export async function triangles(
    task: Primitive,
    p: Float32Array,
    n: Float32Array | undefined,
    uv: Float32Array | undefined,
    streams: Streams,
    options: ImportGlbOptions,
    warn: Warn,
    skin?: Influences
): Promise<Reduction> {
    const input = assemble(task, p, streams, warn);
    const result: Reduction = { indices: input };
    if (input.length <= task.quota * 3) return result;
    check(options.maxTriangles !== undefined, 'GLB simplification requires maxTriangles');
    check(
        !task.targets.length,
        'GLB morphing primitives require original topology. Increase maxTriangles'
    );
    const { MeshoptSimplifier: s } = await import('meshoptimizer/simplifier');
    check(s.supported, 'GLB mesh simplification is unavailable');
    await s.ready;
    // Every attempt uses the same source and error metric. Cascading a
    // second pass over already reduced triangles would compound error.
    function simplify(quota: number) {
        const { attr, factors, stride } = attributes(task.vertices, n, uv, skin);
        // Never use permissive/sloppy collapse. Attribute seams, primitive borders
        // and fold checks take priority over an unreachable triangle target.
        const [out, error] = s.simplifyWithAttributes(
            input,
            p,
            3,
            attr,
            stride,
            factors,
            null,
            quota * 3,
            options.maxError ?? 0.02,
            ['LockBorder', 'RegularizeLight', 'PreserveFolds']
        );
        check(
            out.length > 0 && out.length % 3 === 0 && Number.isFinite(error),
            'GLB simplifier produced an invalid mesh'
        );
        if (out.length < result.indices.length) result.indices = out;
    }
    simplify(task.quota);
    result.retry = simplify;
    if (result.indices.length !== input.length)
        warn(
            'Geometry was simplified by request. Source shading was retained at the surviving vertices.'
        );
    if (skin)
        warn(
            'Skin reduction retained source influences at surviving vertices. Review the animated poses.'
        );
    return result;
}
