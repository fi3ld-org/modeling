import { bridgeBoundaries, fillBoundary } from './boundary.ts';
import { estimateAtlas, packUV } from './atlas.ts';
import { bevel } from './bevel.ts';
import { deleteFaces, splitEdges, transformSelection } from './edit.ts';
import { estimateEdit } from './editPlan.ts';
import { bounds } from './math.ts';
import { multires } from './multires.ts';
import { estimateMultires } from './multiresPlan.ts';
import { estimateRefinement, subdivide } from './refine.ts';
import { estimateRemesh, remesh } from './remesh.ts';
import { estimateRegion, extrudeRegion } from './region.ts';
import { brushWork, MAX_BRUSH_WORK, sculpt } from './sculpt.ts';
import { solidify } from './shell.ts';
import { normals, weldForShading } from './surface.ts';
import { projectUV } from './uv.ts';
import type { Surface } from './surface.ts';
import type { Axis, Geometry, MeshEstimate, Modifier } from './types.ts';
import {
    checkPositions,
    count,
    fields,
    finite,
    list,
    measure,
    positive,
    requireValue,
} from './validation.ts';

export function axisIndex(axis: Axis): number {
    requireValue(axis === 'x' || axis === 'y' || axis === 'z', 'Invalid modifier axis');
    return 'xyz'.indexOf(axis);
}

function bendAxis(axis: number, towards?: Axis): number {
    const target = towards === undefined ? (axis === 0 ? 1 : 0) : axisIndex(towards);
    requireValue(target !== axis, 'Bend direction must be transverse to its axis');
    return target;
}

/** On an orientable manifold every boundary vertex has a single outgoing boundary edge. */
function boundaryLimit(recipe: Geometry, size: MeshEstimate) {
    switch (recipe.kind) {
        case 'plane': {
            const columns = recipe.segments ?? 1;
            return 2 * (columns + (recipe.rings ?? columns));
        }
        case 'tube':
            return recipe.closed || recipe.capped !== false ? 0 : 2 * (recipe.segments ?? 32);
        case 'loft':
        case 'lathe': {
            if (recipe.capped !== false) return 0;
            const profile = recipe.kind === 'loft' ? recipe.sections : recipe.profile;
            const radius = recipe.kind === 'loft' ? 1 : 0;
            const ends =
                Number(profile[0][radius] !== 0) +
                Number(profile[profile.length - 1][radius] !== 0);
            return (recipe.segments ?? 32) * ends;
        }
        case 'buffer':
        case 'mesh':
            return Math.min(size.vertices, 3 * size.triangles);
        default:
            return 0;
    }
}

export function estimateModifiers(
    size: MeshEstimate,
    recipe: Geometry,
    modifiers: Modifier[],
    topology?: { boundary?: number; renderEdges?: number }
): MeshEstimate {
    list(modifiers, 0, 8);
    let boundary = topology?.boundary ?? boundaryLimit(recipe, size);
    // Every rectangular chart satisfies V-E+F=1. The box has six independent charts.
    const charts =
        recipe.kind === 'box' ? 6 : recipe.kind === 'torus' || recipe.kind === 'plane' ? 1 : 0;
    let renderEdges =
        topology?.renderEdges ?? (charts ? size.vertices + size.triangles - charts : undefined);
    let layered = false;
    let work = 0,
        remeshWork = 0;
    for (const [index, modifier] of modifiers.entries()) {
        requireValue(modifier && typeof modifier === 'object', 'Expected a modifier');
        switch (modifier.kind) {
            case 'multires': {
                requireValue(!layered, 'Only one multires modifier is allowed per mesh');
                layered = true;
                const plan = estimateMultires(size, renderEdges, modifier);
                work += plan.work;
                requireValue(work <= MAX_BRUSH_WORK, 'Sculpt work budget exceeded');
                size = plan.size;
                renderEdges = plan.renderEdges;
                boundary *= 2 ** plan.preview;
                break;
            }
            case 'remesh': {
                const plan = estimateRemesh(size, boundary, modifier);
                remeshWork += plan.work;
                requireValue(
                    remeshWork <= 262144,
                    'Remesh work budget exceeded. Reduce iterations or maxSplits'
                );
                size = plan.size;
                boundary = plan.boundary;
                renderEdges = undefined;
                break;
            }
            case 'packUV':
                requireValue(
                    index === modifiers.length - 1,
                    'Place packUV last so later edits cannot invalidate the atlas'
                );
                return estimateAtlas(size, modifier, recipe);
            case 'loop':
            case 'subdivide':
                fields(modifier, 'kind levels');
                count(modifier.levels, 1, 4);
                for (let i = 0; i < modifier.levels; i++) {
                    ({ size, renderEdges } = estimateRefinement(size, renderEdges));
                    boundary *= 2;
                }
                break;
            case 'solidify': {
                fields(modifier, 'kind thickness offset');
                positive(modifier.thickness);
                if (modifier.offset !== undefined) finite(modifier.offset, -1, 1);
                requireValue(boundary > 0, 'Solidify requires an open boundary');
                size = measure(2 * size.vertices + 4 * boundary, 2 * size.triangles + 2 * boundary);
                boundary = 0;
                renderEdges = undefined;
                break;
            }
            case 'extrudeRegion':
                fields(modifier, 'kind triangle distance inset');
                size = estimateRegion(size, modifier.triangle, modifier.distance, modifier.inset);
                renderEdges = undefined;
                break;
            case 'sculpt':
                fields(modifier, 'kind strokes symmetry');
                if (modifier.symmetry !== undefined) axisIndex(modifier.symmetry);
                work += brushWork(modifier.strokes, size, modifier.symmetry !== undefined);
                requireValue(work <= MAX_BRUSH_WORK, 'Sculpt work budget exceeded');
                break;
            case 'mirror':
                fields(modifier, 'kind axis');
                axisIndex(modifier.axis);
                break;
            case 'taper':
            case 'twist':
            case 'bend': {
                const { axis = 'y' } = modifier;
                const k = axisIndex(axis);
                if (modifier.kind === 'taper') {
                    fields(modifier, 'kind factor axis');
                    finite(modifier.factor, 0.001, 100);
                } else if (modifier.kind === 'twist') {
                    fields(modifier, 'kind angle axis');
                    finite(modifier.angle, -16 * Math.PI, 16 * Math.PI);
                } else {
                    fields(modifier, 'kind angle axis towards');
                    bendAxis(k, modifier.towards);
                    finite(modifier.angle, -2 * Math.PI, 2 * Math.PI);
                }
                break;
            }
            case 'displace':
                fields(modifier, 'kind amplitude frequency seed');
                finite(modifier.amplitude);
                finite(modifier.frequency, 0.00001, 1000);
                if (modifier.seed !== undefined)
                    count(modifier.seed, -2_147_483_648, 2_147_483_647);
                break;
            default:
                ({ size, boundary } = estimateEdit(size, boundary, modifier));
                if (modifier.kind !== 'transformSelection') renderEdges = undefined;
        }
    }
    return size;
}

function fade(t: number): number {
    return t * t * (3 - 2 * t);
}

/** Deterministic trilinear value noise sampled in object space. */
function noise(x: number, y: number, z: number, seed: number): number {
    const a = Math.floor(x),
        b = Math.floor(y),
        c = Math.floor(z);
    const u = fade(x - a),
        v = fade(y - b),
        w = fade(z - c);
    let sum = 0;
    for (let k = 0; k < 8; k++) {
        const i = k & 1,
            j = (k >> 1) & 1,
            l = k >> 2;
        let h =
            seed ^
            Math.imul(a + i, 73856093) ^
            Math.imul(b + j, 19349663) ^
            Math.imul(c + l, 83492791);
        h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
        h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
        const s = (h ^ (h >>> 16)) / 0x80000000;
        sum += s * (i ? u : 1 - u) * (j ? v : 1 - v) * (l ? w : 1 - w);
    }
    return sum;
}

function displace(out: Surface, amplitude: number, frequency: number, seed = 0) {
    // All copies of a hard edge move together, even though its final shading stays sharp.
    const n = normals(out, weldForShading(out));
    const p = out.positions;
    for (let i = 0; i < p.length; i += 3) {
        const d =
            amplitude * noise(p[i] * frequency, p[i + 1] * frequency, p[i + 2] * frequency, seed);
        for (let k = 0; k < 3; k++) p[i + k] += d * n[i + k];
    }
}

export function applyModifier(out: Surface, modifier: Modifier, recipe: Geometry): void {
    if (out.normalHints && modifier.kind !== 'projectUV' && modifier.kind !== 'packUV')
        delete out.normalHints;
    switch (modifier.kind) {
        case 'multires':
            multires(out, modifier);
            return;
        case 'remesh':
            return remesh(out, modifier);
        case 'transformSelection':
            return transformSelection(out, modifier);
        case 'deleteFaces':
            return deleteFaces(out, modifier.faces);
        case 'extrudeFaces':
            return extrudeRegion(
                out,
                modifier.faces[0],
                modifier.distance,
                modifier.inset,
                modifier.faces
            );
        case 'fillBoundary':
            return fillBoundary(out, modifier.boundary);
        case 'bridgeBoundaries':
            return bridgeBoundaries(out, modifier.boundaries, modifier.offset);
        case 'splitEdges':
            return splitEdges(out, modifier.edges, modifier.ratio);
        case 'bevel':
            return bevel(out, modifier);
        case 'projectUV':
            return projectUV(out, modifier);
        case 'packUV':
            return packUV(out, modifier, recipe);
    }
    const { positions: p, indices } = out;
    if (modifier.kind === 'subdivide' || modifier.kind === 'loop') {
        for (let i = 0; i < modifier.levels; i++) subdivide(out, modifier.kind === 'loop');
        return;
    }
    if (modifier.kind === 'solidify') return solidify(out, modifier.thickness, modifier.offset);
    if (modifier.kind === 'extrudeRegion')
        return extrudeRegion(out, modifier.triangle, modifier.distance, modifier.inset);
    if (modifier.kind === 'sculpt')
        return sculpt(
            out,
            modifier.strokes,
            modifier.symmetry === undefined ? undefined : axisIndex(modifier.symmetry)
        );
    if (modifier.kind === 'displace') {
        displace(out, modifier.amplitude, modifier.frequency, modifier.seed);
        return;
    }
    const a = axisIndex(modifier.axis ?? 'y');
    if (modifier.kind === 'mirror') {
        for (let i = a; i < p.length; i += 3) p[i] *= -1;
        for (let i = 0; i < indices.length; i += 3) {
            [indices[i], indices[i + 1]] = [indices[i + 1], indices[i]];
        }
        return;
    }
    const b = modifier.kind === 'bend' ? bendAxis(a, modifier.towards) : (a + 1) % 3;
    const c = 3 - a - b;
    const { size, center } = bounds(p);
    requireValue(size[a] > 0, 'Modifier requires a nonzero axis extent');
    if (modifier.kind === 'bend') {
        requireValue(
            Math.abs(modifier.angle) * size[b] < 2 * size[a],
            'Bend would collapse the inner radius'
        );
    }
    for (let i = 0; i < p.length; i += 3) {
        const s = (p[i + a] - center[a]) / size[a];
        const x = p[i + b] - center[b],
            y = p[i + c] - center[c];
        if (modifier.kind === 'taper') {
            const scale = 1 + (modifier.factor - 1) * (s + 0.5);
            p[i + b] = center[b] + x * scale;
            p[i + c] = center[c] + y * scale;
        } else if (modifier.kind === 'twist') {
            const angle = s * modifier.angle;
            p[i + b] = center[b] + x * Math.cos(angle) - y * Math.sin(angle);
            p[i + c] = center[c] + x * Math.sin(angle) + y * Math.cos(angle);
        } else if (Math.abs(modifier.angle) > 1e-12) {
            const angle = s * modifier.angle;
            const radius = size[a] / modifier.angle - x;
            p[i + a] = center[a] + radius * Math.sin(angle);
            p[i + b] += radius * 2 * Math.sin(angle / 2) ** 2;
        }
    }
    checkPositions(p);
}
