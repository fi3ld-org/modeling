import { cross, dot, normalize, offset } from './math.ts';
import { availableOffsets } from './multiresPlan.ts';
import { subdivide } from './refine.ts';
import { sculptPoints } from './sculpt.ts';
import { triangleNormal } from './shell.ts';
import { setPoints, topology, vertexNormal } from './topology.ts';
import { finite, requireValue } from './validation.ts';
import type { Surface } from './surface.ts';
import type { Topology } from './topology.ts';
import type { MultiresModifier, Point3, SculptLayer, SculptLayerInput } from './types.ts';

/** Positions may change. The ordered welded corners and point IDs must not.
 * Two rolling checks detect stale authoring data, independent of UV copies. */
function layout(t: Topology) {
    let a = 0x811c9dc5 ^ t.points.length,
        b = 0x9e3779b9 ^ t.corners.length;
    for (const id of t.corners) {
        a = Math.imul(a ^ id, 0x01000193);
        b = Math.imul(b + id, 0x85ebca6b);
        b ^= b >>> 13;
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** Choose a well-conditioned tangent once. Reuse that material edge after a
 * deformation, even if a different edge has since become the longest. */
function frame(t: Topology, id: number, along?: number) {
    const n = vertexNormal(t, id),
        p = t.points[id];
    let best = 0,
        anchor = -1,
        edge: Point3 | undefined;
    for (const j of t.adjacent[id]) {
        if (along !== undefined && j !== along) continue;
        const d = offset(t.points[j], p, -1);
        const tangent = offset(d, n, -dot(d, n));
        const q = dot(tangent, tangent),
            ratio = q / dot(d, d);
        if (ratio > 1e-8 && q * ratio > best) {
            edge = tangent;
            anchor = j;
            best = q * ratio;
        }
    }
    requireValue(edge, 'Sculpt point ' + id + ' has no stable tangent along the captured edge');
    const y = normalize(cross(n, edge)),
        x = normalize(cross(y, n));
    return { x, y, n, anchor };
}

function applyLayer(t: Topology, layer: SculptLayer) {
    const { strength = 1, offsets } = layer;
    const next = t.points.slice();
    for (const [id, along, u, v, w] of offsets) {
        requireValue(
            t.adjacent[id]?.includes(along),
            'Invalid sculpt tangent neighbor at point ' + id
        );
        if (!strength) continue;
        const { x, y, n } = frame(t, id, along),
            p = t.points[id];
        const result: Point3 = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
            const d = strength * (x[k] * u + y[k] * v + n[k] * w);
            result[k] = finite(Math.fround(p[k] + d), -100_000, 100_000);
        }
        next[id] = result;
    }
    if (!strength) return;
    for (let i = 0; i < t.corners.length; i += 3) {
        if (
            next[t.corners[i]] === t.points[t.corners[i]] &&
            next[t.corners[i + 1]] === t.points[t.corners[i + 1]] &&
            next[t.corners[i + 2]] === t.points[t.corners[i + 2]]
        )
            continue;
        const before = triangleNormal(t.points, t.corners, i),
            after = triangleNormal(next, t.corners, i);
        requireValue(
            dot(before, after) > 0,
            'Sculpt layer collapsed or inverted face ' + i / 3 + ' at level ' + layer.level
        );
    }
    const seen = new Set<string>();
    for (const p of next) seen.add(p.join(','));
    requireValue(seen.size === next.length, 'Sculpt layer merged points at render precision');
    t.points = next;
}

/** Evaluate in ascending level order. Only allocate the requested preview.
 * Inspect the base binding and exact welded point bounds even for hidden layers. */
export function multires(mesh: Surface, m: MultiresModifier) {
    const { levels, preview = levels, scheme = 'loop', layers = [] } = m;
    let t = topology(mesh);
    const base = layout(t);
    let count = t.points.length,
        triangles = t.corners.length / 3,
        border = t.boundary.length;
    for (let level = 0; level <= levels; level++) {
        for (const layer of layers)
            if (layer.level === level) {
                requireValue(
                    layer.topology.startsWith('v1:' + base + ':' + level + ':'),
                    'Sculpt layer base topology changed. Restore the original connectivity or remove the layer'
                );
                for (const [id, along] of layer.offsets)
                    requireValue(
                        id < count && along < count,
                        'Sculpt layer point outside level ' + level
                    );
            }
        count += (3 * triangles + border) / 2;
        border *= 2;
        triangles *= 4;
    }
    let binding = '';
    for (let level = 0; level <= preview; level++) {
        if (level > 0) t = subdivide(mesh, scheme === 'loop', t)!;
        const here = layers.filter((layer) => layer.level === level);
        if (!here.length && level !== preview) continue;
        binding = 'v1:' + base + ':' + level + ':' + (level === 0 ? base : layout(t));
        for (const layer of here) {
            requireValue(
                layer.topology === binding,
                'Sculpt layer topology changed at level ' + level
            );
            applyLayer(t, layer);
        }
        if (here.some((layer) => layer.strength !== 0)) setPoints(mesh, t.ids, t.points);
    }
    return { t, binding };
}

/** Capture one complete stroke sequence as sparse object-unit displacements.
 * No brush center is replayed after the surface moves. */
export function captureLayer(
    mesh: Surface,
    m: MultiresModifier,
    input: SculptLayerInput,
    axis?: number
) {
    const { level, strength } = input;
    const { t, binding } = multires(mesh, { ...m, preview: level });
    const next = sculptPoints(t, input.strokes, axis);
    const offsets: SculptLayer['offsets'] = [];
    const capacity = availableOffsets(m.layers ?? []);
    for (let id = 0; id < next.length; id++) {
        const p = t.points[id],
            q = next[id];
        if (q === p || q.every((x, k) => Math.fround(x) === p[k])) continue;
        requireValue(
            offsets.length < capacity,
            'Sculpt layer point budget exceeded. Reduce the brush radius or level'
        );
        const delta = offset(q, p, -1);
        const { x, y, n, anchor } = frame(t, id);
        const height = dot(delta, n);
        // A normal-only stamp is common. Avoid storing long decimal strings
        // for cancellation noise when dropping both tangents yields the exact
        // same rendered point. Keep meaningful lateral components on transfer.
        const u = dot(delta, x),
            v = dot(delta, y);
        const normalOnly =
            Math.max(Math.abs(u), Math.abs(v)) <= 1e-10 * Math.abs(height) &&
            q.every((value, k) => Math.fround(p[k] + height * n[k]) === Math.fround(value));
        offsets.push([id, anchor, normalOnly ? 0 : u, normalOnly ? 0 : v, height]);
    }
    requireValue(offsets.length, 'Sculpt layer had no effect at render precision');
    const layer: SculptLayer = {
        level,
        topology: binding,
        offsets,
        ...(strength === undefined ? {} : { strength }),
    };
    applyLayer(t, layer);
    return layer;
}
