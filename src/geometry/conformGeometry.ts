import { cross, dot, normalize, offset, pointKey, position } from './math.ts';
import { triangleNormal } from './shell.ts';
import { normals } from './surface.ts';
import { previous, verifyTopology } from './topology.ts';
import { list, requireValue } from './validation.ts';
import type { Topology } from './topology.ts';
import type { Mesh, Point3, UVAtlas } from './types.ts';

/** Project the moving triangle's oriented area onto its previous normal.
 * The ratio is a quadratic in time. Two edges can reverse together, with
 * a collapse halfway through even though both endpoints face forward. */
export function guardFaces(t: Topology, from: Point3[], to: Point3[]) {
    const { corners } = t;
    for (let i = 0; i < corners.length; i += 3) {
        const a = corners[i],
            b = corners[i + 1],
            c = corners[i + 2];
        if (from[a] === to[a] && from[b] === to[b] && from[c] === to[c]) continue;
        const before = triangleNormal(from, corners, i),
            after = triangleNormal(to, corners, i);
        const area = dot(before, before);
        const original = from === t.points ? before : triangleNormal(t.points, corners, i);
        const end = dot(before, after) / area;
        const change = offset(to[a], from[a], -1);
        const da = offset(offset(to[b], from[b], -1), change, -1);
        const db = offset(offset(to[c], from[c], -1), change, -1);
        const curve = dot(before, cross(da, db)) / area;
        const slope = end - 1 - curve;
        const minimum =
            curve > 0 && slope < 0 && -slope < 2 * curve
                ? 1 - (slope * slope) / (4 * curve)
                : Math.min(1, end);
        requireValue(
            minimum > 1e-8 && dot(original, after) > 1e-8 * dot(original, original),
            'Conform would fold or collapse face ' +
                i / 3 +
                '. Reduce strength or pin nearby vertices'
        );
        // A tight pleat can pass through itself without either face turning
        // over. When the signed hinge changes side, reject the shorter turn
        // through a closed fold (old + new unsigned dihedral exceeds pi).
        for (let j = i; j < i + 3; j++) {
            const other = t.twin[j];
            if (other < 0) continue;
            const d = corners[previous(other)];
            const startSide = dot(before, offset(from[d], from[a], -1));
            const endSide = dot(after, offset(to[d], to[a], -1));
            if (startSide * endSide > 0 || (startSide === 0 && endSide === 0)) continue;
            const first = other - (other % 3);
            const startNormal = triangleNormal(from, corners, first),
                endNormal = triangleNormal(to, corners, first);
            const startCos =
                dot(before, startNormal) / (Math.hypot(...before) * Math.hypot(...startNormal));
            const endCos =
                dot(after, endNormal) / (Math.hypot(...after) * Math.hypot(...endNormal));
            requireValue(
                startCos + endCos >= -1e-8,
                'Conform would cross a folded edge at face ' + i / 3
            );
        }
    }
}

function copyAtlas(a: UVAtlas, triangles: number): UVAtlas {
    const { islandByFace, source, scale, padding, coverage } = a;
    requireValue(
        islandByFace instanceof Uint16Array && islandByFace.length === triangles,
        'Invalid UV chart map'
    );
    list(a.islands, 1, 512);
    const islands: UVAtlas['islands'] = a.islands.map(
        ({ min, max, origin, rotated, firstTriangle, triangles, fallback }) => {
            list(min, 2, 2);
            list(max, 2, 2);
            list(origin, 2, 2);
            return {
                min: [...min],
                max: [...max],
                origin: [...origin],
                rotated,
                ...(fallback && { fallback }),
                firstTriangle,
                triangles,
            };
        }
    );
    return { islandByFace: islandByFace.slice(), islands, source, scale, padding, coverage };
}

/** Keep authored hard edges separate while giving UV copies of the same
 * smooth point a single transported normal. */
export function groups(source: Mesh) {
    const first = new Map<string, number>(),
        seams = new Map<number, number>();
    for (let i = 0; i < source.positions.length / 3; i++) {
        const key = pointKey(source.positions, i) + '/' + pointKey(source.normals, i);
        const id = first.get(key);
        if (id === undefined) first.set(key, i);
        else seams.set(i, id);
    }
    return seams;
}

/** Minimal rotation from the old angle-weighted fan to the new one.
 * This retains analytic shading detail even on a coarse garment. */
function transport(n: Point3, from: Point3, to: Point3): Point3 {
    const cosine = dot(from, to);
    if (cosine < -0.999999 || dot(n, from) <= 1e-12) return to;
    if (from.every((v, k) => v === to[k])) return n;
    const axis = cross(from, to),
        change = cross(axis, n);
    return normalize(offset(offset(n, change), cross(axis, change), 1 / (1 + cosine)));
}

export function writeConformed(source: Mesh, t: Topology, points: Point3[]): Mesh {
    const { positions, indices, uvs } = source;
    const mesh: Mesh = {
        positions: positions.slice(),
        indices: indices.slice(),
        uvs: uvs.slice(),
        normals: source.normals.slice(),
        ...(source.atlas && { atlas: copyAtlas(source.atlas, indices.length / 3) }),
    };
    let changed = false;
    for (let i = 0; i < t.ids.length; i++) {
        const id = t.ids[i];
        if (points[id] === t.points[id]) continue;
        changed = true;
        for (let k = 0; k < 3; k++) mesh.positions[3 * i + k] = points[id][k];
    }
    if (!changed) return mesh;
    const seams = t.ids.length === t.points.length ? new Map<number, number>() : groups(source);
    const out = { positions: mesh.positions, indices, uvs, seams };
    verifyTopology(out, t.points.length, t.boundary.length);
    const before = normals({ positions, indices, uvs, seams }),
        after = normals(out);
    for (let i = 0; i < t.ids.length; i++) {
        const first = seams.get(i);
        const n =
            first === undefined
                ? transport(position(source.normals, i), position(before, i), position(after, i))
                : position(mesh.normals, first);
        for (let k = 0; k < 3; k++) mesh.normals[3 * i + k] = n[k];
    }
    return mesh;
}
