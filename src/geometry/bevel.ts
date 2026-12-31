import { corner, type CornerPlan, type Sector } from './bevelCorner.ts';
import { buildBevel } from './bevelSurface.ts';
import { checkContacts } from './bevelCheck.ts';
import { checkNesting } from './bevelNesting.ts';
import { capRings } from './bevelPatch.ts';
import { dot, normalize, offset } from './math.ts';
import { indexed, checkIds, bendDegrees, type IndexedTopology } from './selection.ts';
import { triangleNormal } from './shell.ts';
import { next, previous, verifyTopology } from './topology.ts';
import {
    count,
    fields,
    flag,
    measure,
    positive,
    requireValue,
    MAX_TRIANGLES,
    MAX_VERTICES,
} from './validation.ts';
import type { Surface } from './surface.ts';
import type { MeshEstimate, Point3, TopologyModifier } from './types.ts';

type Bevel = Extract<TopologyModifier, { kind: 'bevel' }>;
const MAX_EDGES = 256;
const MIN_BEND = 0.1;
const FLAT = Math.cos((MIN_BEND * Math.PI) / 180);

/** Each selected edge contributes a strip and two ends. An end either
 * terminates in an existing plane (+s faces), continues into another strip
 * or shares a cap (s² faces per three ends, or radial rings for larger fans).
 * Flat shading can require three render slots per corner triangle. */
export function estimateBevel(size: MeshEstimate, m: Bevel) {
    fields(m, 'kind edges width segments smooth');
    positive(m.width);
    const s = m.segments === undefined ? 1 : count(m.segments, 1, 12);
    const smooth = m.smooth === undefined ? s > 1 : flag(m.smooth);
    if (m.edges !== 'sharp') checkIds(m.edges, 3 * size.triangles);
    const n =
        m.edges === 'sharp'
            ? Math.min(MAX_EDGES, Math.floor(1.5 * size.triangles))
            : m.edges.length;
    const rings = capRings(s);
    const plates = 2 * n * Math.max(s * (2 * rings - 1), (s * s) / 3);
    const strips = n * (smooth ? 2 * (s + 1) : 4 * s);
    const corners = smooth ? 2 * n * Math.max(s * rings + 1, ((s + 1) * (s + 2)) / 6) : 3 * plates;
    const vertices = size.vertices + strips + Math.ceil(corners) + sourceCopies(n, s);
    const triangles = size.triangles + 2 * n * s + Math.ceil(plates);
    requireValue(
        vertices <= MAX_VERTICES && triangles <= MAX_TRIANGLES,
        'Bevel mesh budget exceeded. Reduce segments or select fewer edges by ID'
    );
    return measure(vertices, triangles);
}

function sourceCopies(edges: number, s: number) {
    // A dense arbitrary fan may have many interleaved UV seams. Bound
    // extra copies explicitly at reassembly instead of multiplying by valence.
    return 2 * edges * (s + 4);
}

function select(t: IndexedTopology, normals: Point3[], edges: Bevel['edges']) {
    const chosen: number[] = [];
    const fold = new Uint8Array(t.corners.length);
    if (edges !== 'sharp') checkIds(edges, t.edges.length);
    const selection = edges === 'sharp' ? undefined : new Set(edges);
    for (const [id, i] of t.edges.entries()) {
        const j = t.twin[i];
        const angle = bendDegrees(t, i, normals)!;
        if (angle >= MIN_BEND) fold[i] = fold[j] = 1;
        if (selection ? !selection.has(id) : angle < 30) continue;
        requireValue(
            angle >= MIN_BEND,
            'Bevel edge ' + id + ' is flat (below 0.1 degrees). Select a physical crease'
        );
        requireValue(angle < 180 - MIN_BEND, 'Bevel edge ' + id + ' is folded back on itself');
        requireValue(
            chosen.length < MAX_EDGES,
            'Bevel exceeds 256 sharp edges. Select fewer edges by ID'
        );
        chosen.push(i);
        fold[i] = fold[j] = 2;
    }
    requireValue(chosen.length, 'No bevel edges at or above 30 degrees. Select edges by ID');
    return { chosen, fold };
}

/** Walk the welded fan, treating triangulation diagonals as part of the
 * same planar sector. Each corner belongs to exactly one sector. */
function sectors(
    mesh: Surface,
    t: IndexedTopology,
    normals: Point3[],
    fold: Uint8Array,
    start: number
) {
    const origin = t.points[t.corners[start]];
    const group = (i: number) => mesh.seams.get(mesh.indices[i]) ?? mesh.indices[i];
    const result: Sector[] = [];
    let i = start;
    do {
        const edge = i;
        const normal = normals[Math.floor(i / 3)];
        const axis = normalize(offset(t.points[t.corners[next(i)]], origin, -1));
        const corners: number[] = [];
        do {
            requireValue(
                dot(normal, normals[Math.floor(i / 3)]) >= FLAT,
                'Bevel needs planar sides at vertex ' + t.corners[i]
            );
            corners.push(i);
            i = t.twin[previous(i)];
        } while (!fold[i]);
        const twin = t.twin[edge];
        const continuous = group(edge) === group(next(twin)) && group(next(edge)) === group(twin);
        result.push({ edge, axis, normal, corners, selected: fold[edge] === 2, continuous });
    } while (i !== start);
    return result;
}

export function bevel(mesh: Surface, { edges, width, segments = 1, smooth = segments > 1 }: Bevel) {
    const t = indexed(mesh);
    requireValue(
        !t.boundary.length,
        'Bevel requires a closed mesh. Fill or solidify open boundaries first'
    );
    const normals = Array.from({ length: mesh.indices.length / 3 }, (_, f) =>
        normalize(triangleNormal(t.points, t.corners, 3 * f))
    );
    const { chosen, fold } = select(t, normals, edges);
    const draft: CornerPlan = { source: new Map(), ends: new Map(), caps: [] };
    for (const edge of chosen) {
        for (const start of [edge, t.twin[edge]]) {
            if (draft.ends.has(start)) continue;
            const id = t.corners[start];
            corner(draft, t, id, sectors(mesh, t, normals, fold, start), width, segments);
        }
    }
    const { out, changed } = buildBevel(
        mesh,
        t,
        draft,
        chosen,
        normals,
        smooth,
        sourceCopies(chosen.length, segments)
    );
    // A closed triangulated surface has F=2(V-χ). A bevel adds no
    // components, holes or handles, even if a chart needs extra UV slots.
    const expected = t.points.length + (out.indices.length - mesh.indices.length) / 6;
    const built = verifyTopology(out, expected, 0);
    checkContacts(built, changed);
    checkNesting(t, built, changed);
    Object.assign(mesh, out);
}
