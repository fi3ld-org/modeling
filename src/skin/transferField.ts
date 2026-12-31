import { check } from '../checks.ts';
import { dot } from '../geometry/math.ts';
import { vertexNormal } from '../geometry/topology.ts';
import type { SurfaceHit, SurfaceIndex } from '../geometry/proximity.ts';
import type { Topology } from '../geometry/topology.ts';
import type { SkinBinding, SkinWeights } from '../skin.ts';

type Field = { bones: Uint32Array; weights: Float32Array | Float64Array };

/** When the closest surface is a back-facing neighboring layer, try the
 * first visible face along both directions of the welded normal. Never
 * search through the first hit for a more distant body part. */
export function projectSkin(
    index: SurfaceIndex,
    t: Topology,
    id: number,
    range: number,
    alignment: number
) {
    const point = t.points[id];
    const nearest = index.closest(point, range);
    if (!nearest) return null;
    if (alignment === -1) return { hit: nearest, realigned: false };
    const n = vertexNormal(t, id);
    function accepts(hit: SurfaceHit | null): hit is SurfaceHit {
        if (!hit) return false;
        const score = Math.min(dot(hit.faceNormal, n), dot(hit.normal, n));
        return alignment === 0 ? score > 1e-12 : score >= alignment - 1e-12;
    }
    if (accepts(nearest)) return { hit: nearest, realigned: false };
    const forward = index.ray(point, n, range);
    const a = accepts(forward) ? forward : null;
    const back = index.ray(point, [-n[0], -n[1], -n[2]], a?.distance ?? range);
    const hit = accepts(back) && (!a || back.distance < a.distance) ? back : a;
    return hit ? { hit, realigned: true } : null;
}

/** Accumulate by bone, since render slots are sorted independently on
 * the three vertices. A triangle can contribute up to twelve joints.
 * Resolve ties at render precision, then normalize the top four. */
export function transferField(
    first: Uint32Array,
    indices: number[],
    source: SkinWeights,
    base: SkinWeights,
    bones: number
) {
    const count = first.length;
    const field = { bones: new Uint32Array(4 * count), weights: new Float64Array(4 * count) };
    const scores = new Float64Array(bones);
    function sample(id: number, hit: SurfaceHit) {
        // A shared corner with identical render weights is already an exact
        // fit. Renormalizing four rounded floats can otherwise spend paint
        // resolving a one-ulp discrepancy on the very same vertex.
        const corner = hit.barycentric.indexOf(1);
        if (corner >= 0 && hit.barycentric.every((v, i) => i === corner || v === 0)) {
            const render = indices[3 * hit.triangle + corner];
            if (error(source, render, base, first[id]) === 0) {
                for (let k = 0; k < 4; k++) {
                    field.bones[4 * id + k] = source.bones[4 * render + k];
                    field.weights[4 * id + k] = source.weights[4 * render + k];
                }
                return 0;
            }
        }
        scores.fill(0);
        const used: number[] = [];
        let total = 0;
        for (let i = 0; i < 3; i++) {
            const blend = Math.max(0, hit.barycentric[i]);
            const start = 4 * indices[3 * hit.triangle + i];
            for (let k = start; k < start + 4; k++) {
                const w = blend * source.weights[k];
                if (!w) continue;
                const bone = source.bones[k];
                if (!scores[bone]) used.push(bone);
                scores[bone] += w;
                total += w;
            }
        }
        check(total > 0 && Number.isFinite(total), 'skin transfer empty distribution');
        used.sort((a, b) => Math.fround(scores[b]) - Math.fround(scores[a]) || a - b);
        // A product with a near-zero barycentric coefficient can disappear
        // in float32 even if the donor weight itself was representable.
        const kept = used.slice(0, 4).filter((b) => Math.fround(scores[b] / total) > 0);
        const mass = kept.reduce((sum, b) => sum + scores[b], 0);
        let sum = 0;
        const start = 4 * id;
        for (let i = 0; i < kept.length; i++) {
            field.bones[start + i] = kept[i];
            const w = Math.fround(scores[kept[i]] / mass);
            field.weights[start + i] = w;
            sum += w;
        }
        for (let i = 0; i < kept.length; i++) field.weights[start + i] /= sum;
        if (kept.length === used.length) return 0;
        return used.reduce((d, b) => (kept.includes(b) ? d : d + scores[b]), 0) / total;
    }
    return { field, sample };
}

function weight(f: Field, slot: number, bone: number) {
    for (let i = slot; i < slot + 4; i++)
        if (f.bones[i] === bone && f.weights[i]) return Math.fround(f.weights[i]);
    return 0;
}

/** Largest absolute difference for a single joint. Check in both
 * directions because the supports can differ even with four slots. */
export function error(a: Field, vertexA: number, b: Field, vertexB: number) {
    let d = 0;
    const x = 4 * vertexA,
        y = 4 * vertexB;
    for (let i = 0; i < 4; i++) {
        if (a.weights[x + i])
            d = Math.max(d, Math.abs(Math.fround(a.weights[x + i]) - weight(b, y, a.bones[x + i])));
        if (b.weights[y + i])
            d = Math.max(d, Math.abs(Math.fround(b.weights[y + i]) - weight(a, x, b.bones[y + i])));
    }
    return d;
}

/** Group equal distributions into ordinary paint strokes without
 * editing, regrouping or reordering any existing strokes. */
export function appendPaint(binding: SkinBinding, field: Field, ids: number[]) {
    type Stroke = NonNullable<SkinBinding['paint']>[number];
    const groups = new Map<string, Stroke>();
    for (const id of ids.sort((a, b) => a - b)) {
        const weights: Stroke['weights'] = [];
        for (let i = 4 * id; i < 4 * id + 4; i++) {
            if (field.weights[i]) weights.push([field.bones[i], field.weights[i]]);
        }
        const key = weights.join(';');
        let stroke = groups.get(key);
        if (!stroke || stroke.vertices.length === 256) {
            stroke = { vertices: [], weights };
            groups.set(key, stroke);
            (binding.paint ??= []).push(stroke);
        }
        stroke.vertices.push(id);
    }
}
