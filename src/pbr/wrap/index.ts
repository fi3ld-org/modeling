import { check, numbers, only, vector } from '../../checks.ts';
import { verifyAtlasCharts } from '../../geometry/atlasCharts.ts';
import { renderedNormal } from '../../geometry/math.ts';
import type { Mesh, Point3 } from '../../geometry/types.ts';
import { checkTextureSize } from '../../ink.ts';
import { cornerTangents } from '../../tangents.ts';
import type { PixelMaps } from '../../texture.ts';
import { rasterize } from '../bake/coverage.ts';
import { frameAt } from '../bake/projection.ts';
import { continuation, fillMargin } from './gutter.ts';
import { painter } from './projection.ts';
import { prepareTile } from './tile.ts';

export type WrapOptions = {
    /** Repeats per unit of object space. */
    scale?: number;
    /** Offset on the object axes in tile units, before projecting. */
    offset?: Point3;
    /** Power of each absolute normal component used for projection weights. */
    sharpness?: number;
    /** Extra margin in atlas texels. */
    dilation?: number;
};

export type WrapReport = {
    occupied: number;
    dilated: number;
    overlaps: number;
    degenerateUV: number;
    occupancy: number;
};

export function validateWrapOptions(value: unknown): asserts value is WrapOptions {
    only(value, 'scale offset sharpness dilation', 'wrap options');
    const options = value as WrapOptions;
    if ('scale' in options) numbers(options.scale, 0.0001, 10000, 'wrap scale');
    if ('offset' in options) vector(options.offset);
    if ('sharpness' in options) numbers(options.sharpness, 1, 16, 'wrap sharpness');
    if ('dilation' in options) {
        numbers(options.dilation, 0, 16, 'wrap dilation');
        check(Number.isInteger(options.dilation), 'wrap dilation');
    }
}

function validateSource(source: PixelMaps) {
    only(source, 'size data orm normal height', 'wrap source');
    checkTextureSize(source.size);
    for (const key of ['data', 'orm', 'normal', 'height'] as const) {
        if (key !== 'data' && !(key in source)) continue;
        const plane = source[key];
        const bytes = source.size ** 2 * (key === 'height' ? 1 : 3);
        check(plane instanceof Uint8Array && plane.byteLength === bytes, 'wrap ' + key + ' bytes');
    }
}

function density(mesh: Mesh, size: number) {
    const { indices, uvs, positions } = mesh;
    let surface = 0,
        area = 0;
    const packed = Array<number>(indices.length * 2);
    for (let i = 0; i < indices.length; i++) {
        const vertex = indices[i] * 2;
        packed[2 * i] = Math.fround(uvs[vertex]);
        packed[2 * i + 1] = Math.fround(uvs[vertex + 1]);
    }
    // Validate as a single set, including sub-texel collisions between
    // different islands. This also covers externally supplied UVs.
    const faces = Array.from({ length: indices.length / 3 }, (_, i) => i);
    verifyAtlasCharts(packed, [{ faces }]);
    for (const face of faces) {
        const i = 6 * face;
        const u = packed[i],
            v = packed[i + 1];
        area += Math.abs(
            (packed[i + 2] - u) * (packed[i + 5] - v) - (packed[i + 4] - u) * (packed[i + 3] - v)
        );
        surface += Math.hypot(...renderedNormal(positions, indices, 3 * face));
    }
    return { packed, resolution: size * Math.sqrt(area / surface) };
}

/**
 * Bake the periodic tile onto a non-overlapping atlas. All projections
 * share an object-space origin. Tangent-space normals use the renderer's
 * exact corner frames. No source map or mesh buffer is modified.
 */
export async function wrapTexture(
    mesh: Mesh,
    source: PixelMaps,
    size: number,
    options: WrapOptions = {},
    signal?: AbortSignal
): Promise<{ pixels: PixelMaps; report: WrapReport }> {
    signal?.throwIfAborted();
    const { MeshoptTangents } = await import('meshoptimizer/tangents');
    check(MeshoptTangents.supported, 'texture wrapping requires WebAssembly');
    await MeshoptTangents.ready;
    signal?.throwIfAborted();
    checkTextureSize(size);
    validateWrapOptions(options);
    validateSource(source);
    check(mesh?.indices?.length <= 3 * 32768, 'texture wrapping supports up to 32768 triangles');
    const { scale = 1, sharpness = 4, dilation = 4 } = options;
    const offset: Point3 = options.offset ? [...options.offset] : [0, 0, 0];
    const { owner, weights, positions, occupied, overlaps, degenerateUV } = rasterize(mesh, size);
    check(
        !overlaps && !degenerateUV,
        'wrap requires packed UVs without overlaps or collapsed triangles'
    );
    const { resolution, packed } = density(mesh, size);
    signal?.throwIfAborted();
    const tangents = cornerTangents(MeshoptTangents, mesh);
    check(tangents.every(Number.isFinite), 'invalid wrap tangent frame');
    const tile = prepareTile(source, (source.size * scale) / resolution);
    const count = size * size;
    const pixels: PixelMaps = {
        size,
        data: new Uint8Array(3 * count),
        ...(source.orm && { orm: new Uint8Array(3 * count) }),
        ...(source.normal && { normal: new Uint8Array(3 * count) }),
        ...(source.height && { height: new Uint8Array(count) }),
    };
    if (pixels.normal)
        for (let i = 0; i < 3 * count; i += 3) {
            pixels.normal[i] = pixels.normal[i + 1] = 128;
            pixels.normal[i + 2] = 255;
        }
    const paint = painter(tile, pixels, scale, sharpness, offset);
    // All buffers below are private across cooperative cancellation points.
    const indices = mesh.indices.slice(),
        normals = mesh.normals.slice();
    const shade = (p: number, face: number) =>
        paint(p, frameAt(positions, normals, indices, tangents, face, weights, p));
    for (let p = 0; p < count; p++) {
        if (signal && p % 65536 === 0) {
            if (p) await new Promise<void>((resolve) => setTimeout(resolve, 0));
            signal.throwIfAborted();
        }
        if (owner[p] > 0) shade(p, owner[p] - 1);
    }
    signal?.throwIfAborted();
    const extend = continuation(size, packed, indices, normals, tangents, weights, shade);
    const dilated = fillMargin(pixels, owner, dilation, extend);
    signal?.throwIfAborted();
    return {
        pixels,
        report: { occupied, dilated, overlaps, degenerateUV, occupancy: occupied / count },
    };
}
