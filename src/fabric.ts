import { check, numbers, only, reference, vector } from './checks.ts';
import { estimateMesh } from './geometry/index.ts';
import type { Point3 } from './geometry/types.ts';
import type { Part, Project } from './types.ts';

/** Pins index the rendered grid in row-major order. Wind is a world-space
 * air velocity. Spheres are solid obstacles attached to the local frame. */
export type Fabric = {
    pins: number[];
    wind?: Point3;
    gust?: number;
    damping?: number;
    bend?: number;
    spheres?: { center: Point3; radius: number }[];
};

/** Total live particles, including pins, after expanding repeated models. */
export const MAX_FABRIC_VERTICES = 2048;

/** Validate the binding and report its precise particle count before allocation. */
export function validateFabric(part: Part, project: Project): number {
    const { fabric, mesh } = part;
    if (fabric === undefined) return 0;
    only(fabric, 'pins wind gust damping bend spheres', 'fabric');
    check(
        mesh !== undefined &&
            part.model === undefined &&
            part.repeat === undefined &&
            part.body === undefined &&
            part.joints === undefined &&
            part.morph === undefined,
        'fabric needs a single grid without a body, joints or morph'
    );
    const grid = reference(mesh, project.meshes, 'fabric grid');
    check(
        (grid.kind === 'plane' || grid.kind === 'nurbs') && !grid.modifiers?.length,
        'fabric needs an unmodified plane or NURBS patch'
    );
    check(!project.levels?.[mesh], 'remove detail levels before using fabric');
    if (part.material !== undefined) {
        check(
            !reference(part.material, project.materials, 'fabric material').water,
            'water cannot use fabric'
        );
    }
    const { vertices } = estimateMesh(grid);
    check(vertices <= 1024, 'fabric grid exceeds 1024 vertices');
    const { pins, spheres } = fabric;
    check(
        Array.isArray(pins) && pins.length > 0 && pins.length < vertices,
        'fabric needs both pinned and free vertices'
    );
    for (const i of pins) {
        check(Number.isInteger(i) && i >= 0 && i < vertices, 'fabric pin index');
    }
    check(new Set(pins).size === pins.length, 'duplicate fabric pin');
    if ('wind' in fabric) vector(fabric.wind, 3, -100, 100);
    for (const key of ['gust', 'damping', 'bend'] as const) {
        if (key in fabric) numbers(fabric[key], 0, 1, 'fabric ' + key);
    }
    if ('spheres' in fabric) {
        check(Array.isArray(spheres) && spheres.length <= 8, 'fabric sphere count');
        for (const sphere of spheres) {
            only(sphere, 'center radius', 'fabric sphere');
            vector(sphere.center);
            numbers(sphere.radius, 0.0001, 1000, 'fabric sphere radius');
        }
    }
    return vertices;
}
