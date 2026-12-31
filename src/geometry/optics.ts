import { angleAt } from './math.ts';
import { sphere } from './primitives.ts';
import { planRevolve } from './revolve.ts';
import { finish, stitch, surface, vertex } from './surface.ts';
import type { Surface } from './surface.ts';
import type { Axis, Geometry, Point2 } from './types.ts';

type Pair = [number, number, number, number];
export type OpticalProfile = { axis: Axis; edges: Pair[]; normals: Pair[] };

const LIMIT = 64;

/** Rotationally symmetric analytic normals do not depend on the tessellation.
 * Take one meridian from a four-sector proxy to share the original renderer's
 * winding, crease IDs, seams and poles. Work stays bounded even on dense meshes.
 * The generator starts on +X and sweeps towards -Z. Its first wedge traverses
 * the meridian backwards, while the last wedge sees the same edge forwards. */
function meridian(axis: Axis, proxy: Surface): OpticalProfile {
    const { indices, positions: p, normals: n } = finish(proxy);
    const edges: Pair[] = [],
        normals: Pair[] = [];
    for (let i = 0; i < indices.length; i += 3) {
        for (let k = 0; k < 3; k++) {
            const b = 3 * indices[i + k];
            const a = 3 * indices[i + ((k + 1) % 3)];
            const c = 3 * indices[i + ((k + 2) % 3)];
            if (p[a] < 0 || p[b] < 0 || p[a + 2] !== 0 || p[b + 2] !== 0 || p[c + 2] >= 0) continue;
            edges.push([p[a], p[a + 1], p[b], p[b + 1]]);
            normals.push([n[a], n[a + 1], n[b], n[b + 1]]);
            break;
        }
    }
    return { axis, edges, normals };
}

/** A lathe uses angle-weighted normals. Only two actual angular sectors touch
 * the +X seam. Stitch those sectors at the original angular step and accumulate
 * the same triangle normals and corner weights as the full mesh. A pole needs
 * the whole fan, whose non-axial components cancel by symmetry. */
function lathed(profile: Point2[], segments: number, capped: boolean): OpticalProfile | undefined {
    const last = profile.length - 1;
    const bottom = profile[0][0] !== 0,
        top = profile[last][0] !== 0;
    if ((!capped && (bottom || top)) || last + Number(bottom) + Number(top) > LIMIT) return;
    const out = surface(),
        slots: number[] = [];
    const angles = [angleAt(segments - 1, segments), 0, angleAt(1, segments)];
    let prior: number[] = [];
    for (const [i, [r, y]] of profile.entries()) {
        if (r < 0 || (r === 0 && i > 0 && i !== last)) return;
        if (i > 0 && Math.fround(y) <= Math.fround(profile[i - 1][1])) return;
        const row =
            r === 0
                ? Array<number>(3).fill(vertex(out, [0, y, 0], 0, 0))
                : angles.map((t) => vertex(out, [r * Math.cos(t), y, -r * Math.sin(t)], 0, 0));
        if (i) stitch(out, prior, row);
        slots.push(3 * row[1]);
        prior = row;
    }
    const { positions: p, normals: n } = finish(out);
    const edges: Pair[] = [],
        normals: Pair[] = [];
    const direction = (i: number): Point2 => {
        const a = slots[i];
        if (p[a] === 0) return [0, i === 0 ? -1 : 1];
        const len = Math.hypot(n[a], n[a + 1]);
        return [n[a] / len, n[a + 1] / len];
    };
    if (bottom) {
        const a = slots[0];
        edges.push([0, p[a + 1], p[a], p[a + 1]]);
        normals.push([0, -1, 0, -1]);
    }
    for (let i = 0; i < last; i++) {
        const a = slots[i],
            b = slots[i + 1];
        edges.push([p[a], p[a + 1], p[b], p[b + 1]]);
        normals.push([...direction(i), ...direction(i + 1)]);
    }
    if (top) {
        const a = slots[last];
        edges.push([p[a], p[a + 1], 0, p[a + 1]]);
        normals.push([0, 1, 0, 1]);
    }
    return { axis: 'y', edges, normals };
}

function extract(recipe: Geometry) {
    if (recipe.modifiers?.length) return;
    switch (recipe.kind) {
        case 'revolve':
            if ((recipe.angle ?? 2 * Math.PI) !== 2 * Math.PI || recipe.profile.length > LIMIT + 1)
                return;
            return meridian(
                recipe.axis ?? 'y',
                planRevolve({ ...recipe, axis: 'y', segments: 4, start: 0 }).create()
            );
        case 'sphere': {
            const rings = recipe.rings ?? Math.ceil((recipe.segments ?? 32) / 2);
            if (!Number.isInteger(rings) || rings < 2 || rings > LIMIT) return;
            return meridian('y', sphere(recipe.radius, 4, rings));
        }
        case 'lathe':
            if (recipe.profile.length < 2 || recipe.profile.length > LIMIT + 1) return;
            return lathed(recipe.profile, recipe.segments ?? 32, recipe.capped ?? true);
        case 'cylinder': {
            const h = recipe.height / 2;
            return lathed(
                [
                    [recipe.radius, -h],
                    [recipe.topRadius ?? recipe.radius, h],
                ],
                recipe.segments ?? 32,
                true
            );
        }
    }
}

/** Input is a validated mesh recipe, never a transformed scene instance.
 * Coordinates are [radius, axial position], CCW with geometric outward normal
 * (deltaHeight, -deltaRadius). Endpoints on the axis close without a surface.
 * Unsupported or ill-conditioned profiles fall back to ordinary mesh shading. */
export function opticalProfile(recipe: Geometry | { kind: 'solid' }): OpticalProfile | undefined {
    if (recipe.kind === 'solid' || 'morph' in recipe || 'skin' in recipe) return;
    try {
        const profile = extract(recipe);
        if (!profile || !profile.edges.length || profile.edges.length > LIMIT) return;
        for (const [i, [r, y, s, z]] of profile.edges.entries()) {
            const [a, b, c, d] = profile.normals[i];
            if (!((z - y) * a + (r - s) * b > 0 && (z - y) * c + (r - s) * d > 0)) return;
        }
        return profile;
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
    }
}
