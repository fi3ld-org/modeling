import { check, color, numbers, only } from '../../checks.ts';
import { dot } from '../../geometry/math.ts';
import { SurfaceIndex } from '../../geometry/proximity.ts';
import type { Mesh, Point2, Point3 } from '../../geometry/types.ts';
import { rgb } from '../../ink.ts';
import { cornerTangents } from '../../tangents.ts';
import { checkCredit, type RasterMaps } from '../raster/index.ts';
import { dilate, rasterize } from './coverage.ts';
import { ambient, encodeNormal, frameAt, project } from './projection.ts';

export type BakeOptions = {
    size?: 64 | 128 | 256;
    maxDistance: number;
    color?: string;
    credit?: string;
    ao?: { samples: number; radius: number };
    dilation?: number;
};

export type BakeDiagnostics = {
    occupied: number;
    hits: number;
    missed: number;
    flipped: number;
    overlaps: number;
    dilated: number;
    degenerateUV: number;
    /** Fraction of occupied texels with an unambiguous, front-facing hit. */
    coverage: number;
    /** Fraction of the entire texture claimed by at least one face. */
    occupancy: number;
    meanDistance: number;
    maxDistance: number;
    /** Angle between the interpolated source and target normals, in degrees. */
    meanAngle: number;
    maxAngle: number;
    rays: number;
    work: number;
    example?: {
        pixel: Point2;
        triangle: number;
        sourceTriangle: number;
        distance: number;
        normal: Point3;
    };
};

export function validateBakeOptions(value: unknown): asserts value is BakeOptions {
    only(value, 'size maxDistance color credit ao dilation', 'bake options');
    const options = value as BakeOptions;
    if ('size' in options) check([64, 128, 256].includes(options.size!), 'bake size');
    numbers(options.maxDistance, 1e-5, 10000, 'bake distance');
    if ('color' in options) color(options.color);
    if ('credit' in options) checkCredit(options.credit!);
    if ('dilation' in options) {
        numbers(options.dilation, 0, 16, 'bake dilation');
        check(Number.isInteger(options.dilation), 'bake dilation');
    }
    if ('ao' in options) {
        only(options.ao, 'samples radius', 'bake AO');
        const ao = options.ao!;
        numbers(ao.samples, 1, 16, 'bake AO samples');
        check(Number.isInteger(ao.samples), 'bake AO samples');
        numbers(ao.radius, 1e-5, 10000, 'bake AO radius');
    }
}

type Underlay = Pick<RasterMaps, 'size' | 'base' | 'orm'>;

/** Project high onto low in the same local space. The target needs a
 * non-repeating atlas. The optional underlay already uses this atlas. */
export async function bakeSurface(
    low: Mesh,
    high: Mesh,
    options: BakeOptions,
    underlay?: Underlay,
    signal?: AbortSignal
): Promise<{ maps: RasterMaps; diagnostics: BakeDiagnostics }> {
    signal?.throwIfAborted();
    const { MeshoptTangents } = await import('meshoptimizer/tangents');
    check(MeshoptTangents.supported, 'normal mapping requires WebAssembly');
    await MeshoptTangents.ready;
    signal?.throwIfAborted();

    validateBakeOptions(options);
    const {
        size = 128,
        maxDistance,
        color = '#ffffff',
        credit = 'Surface bake',
        ao,
        dilation = 2,
    } = options;
    const pixels = size * size;
    if (underlay !== undefined) {
        check(underlay && underlay.size === size, 'bake underlay size');
        check(!options.color, 'bake requires either a color or an underlay');
        for (const plane of [underlay.base, underlay.orm])
            check(
                plane instanceof Uint8Array && plane.byteLength === 3 * pixels,
                'bake underlay bytes'
            );
    }
    const { owner, weights, positions, occupied, overlaps, degenerateUV } = rasterize(low, size);
    check(
        (occupied - overlaps) * (2 + (ao?.samples ?? 0)) <= 262144,
        'bake ray budget, reduce AO samples or texture size'
    );
    const index = new SurfaceIndex(high, { maxWork: 2 ** 25 });
    const tangents = cornerTangents(MeshoptTangents, low);
    const base = underlay ? new Uint8Array(underlay.base) : new Uint8Array(3 * pixels);
    const orm = underlay ? new Uint8Array(underlay.orm) : new Uint8Array(3 * pixels);
    const normal = new Uint8Array(3 * pixels),
        visibility = new Uint8Array(pixels).fill(255);
    const fill = rgb(color);
    let hits = 0,
        flipped = 0,
        rays = 0;
    let totalDistance = 0,
        farthest = 0,
        totalAngle = 0,
        steepest = 0;
    let example: BakeDiagnostics['example'];
    for (let p = 0; p < pixels; p++) {
        if (!underlay) {
            base.set(fill, p * 3);
            orm.set([255, 160, 0], p * 3);
        }
        normal.set([128, 128, 255], p * 3);
        if (owner[p] <= 0) continue;
        const triangle = owner[p] - 1;
        const frame = frameAt(positions, low.normals, low.indices, tangents, triangle, weights, p);
        const result = project(index, frame, maxDistance);
        rays += result.rays;
        const { hit } = result;
        if (!hit) {
            owner[p] = -1;
            if (result.flipped) flipped++;
            continue;
        }
        const encoded = encodeNormal(frame, hit.normal);
        normal.set(encoded, p * 3);
        if (ao) {
            visibility[p] = ambient(index, hit, ao.samples, ao.radius);
            rays += ao.samples;
        }
        const angle = (Math.acos(Math.min(1, dot(frame.n, hit.normal))) * 180) / Math.PI;
        hits++;
        totalDistance += hit.distance;
        farthest = Math.max(farthest, hit.distance);
        totalAngle += angle;
        steepest = Math.max(steepest, angle);
        example ??= {
            pixel: [p % size, Math.floor(p / size)],
            triangle,
            sourceTriangle: hit.triangle,
            distance: hit.distance,
            normal: encoded,
        };
    }
    const dilated = dilate(size, owner, normal, visibility, dilation);
    if (ao)
        for (let p = 0; p < pixels; p++)
            orm[3 * p] = Math.round((orm[3 * p] * visibility[p]) / 255);
    return {
        maps: { size, credit, base, orm, normal },
        diagnostics: {
            occupied,
            hits,
            missed: occupied - hits - flipped - overlaps,
            flipped,
            overlaps,
            dilated,
            degenerateUV,
            coverage: hits / occupied,
            occupancy: occupied / pixels,
            meanDistance: hits ? totalDistance / hits : 0,
            maxDistance: farthest,
            meanAngle: hits ? totalAngle / hits : 0,
            maxAngle: steepest,
            rays,
            work: index.work,
            ...(example && { example }),
        },
    };
}
