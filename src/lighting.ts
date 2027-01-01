import { check, color, dictionary, numbers, only, record, reference, vector } from './checks.ts';
import { resolvePart } from './instances.ts';
import type { Environment, Material, Part, Project, Scene } from './types.ts';

/** A complete look relative to the authored scene. Omitted properties revert
 * to their original values, including those changed by the previous look. */
export type Lighting = Pick<
    Environment,
    | 'sun'
    | 'energy'
    | 'ambient'
    | 'fill'
    | 'skyFill'
    | 'exposure'
    | 'direction'
    | 'fog'
    | 'sky'
    | 'horizon'
    | 'ground'
> & {
    lights?: Record<string, Partial<Pick<NonNullable<Part['light']>, 'color' | 'energy'>>>;
    materials?: Record<string, Partial<Pick<Material, 'color' | 'emission'>>>;
};

export function validateLighting(
    value: unknown,
    scene: Scene,
    project: Project
): asserts value is Lighting {
    only(
        value,
        'sun energy ambient fill skyFill exposure direction fog sky horizon ground lights materials',
        'lighting'
    );
    const look = value as Lighting;
    if (look.sun !== undefined) color(look.sun);
    if (look.ambient !== undefined) color(look.ambient);
    if (look.direction !== undefined) {
        vector(look.direction);
        check(Math.hypot(...look.direction) > 0.01, 'sun direction');
    }
    if (look.fog !== undefined) numbers(look.fog, 0, 1, 'lighting.fog');
    for (const key of ['sky', 'horizon', 'ground'] as const) {
        if (look[key] === undefined) continue;
        check(
            !scene.environment?.panorama && !scene.environment?.softboxes,
            'lighting.' + key + ' needs a procedural sky'
        );
        color(look[key]);
    }
    if (look.energy !== undefined) numbers(look.energy, 0, 16, 'lighting.energy');
    if (look.fill !== undefined) numbers(look.fill, 0, 8, 'lighting.fill');
    if (look.skyFill !== undefined) numbers(look.skyFill, 0, 1, 'lighting.skyFill');
    if (look.exposure !== undefined) numbers(look.exposure, 0.02, 16, 'lighting.exposure');
    if (look.lights !== undefined) {
        record(look.lights, 'lighting.lights');
        const lights = Object.keys(look.lights);
        check(lights.length <= 32, 'lighting.lights limit');
        for (const id of lights) {
            const node = resolvePart(scene, project, id).part;
            const path = 'lighting.lights.' + id;
            check(node.light, path + ' requires a light');
            const light = look.lights[id];
            only(light, 'color energy', path);
            if (light.color !== undefined) color(light.color);
            if (light.energy !== undefined) numbers(light.energy, 0, 32, path + '.energy');
        }
    }
    if (look.materials !== undefined) {
        for (const id of dictionary(look.materials, 256, 'lighting.materials')) {
            const material = reference(id, project.materials, 'lighting material');
            const path = 'lighting.materials.' + id;
            check(
                !material.water && material.transmission === undefined,
                path + ' needs a standard material'
            );
            const tint = look.materials[id];
            only(tint, 'color emission', path);
            if (tint.color !== undefined) color(tint.color);
            if (tint.emission !== undefined) color(tint.emission);
        }
    }
}
