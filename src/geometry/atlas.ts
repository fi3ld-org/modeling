import { atlasCharts, verifyAtlasCharts, type Charts } from './atlasCharts.ts';
import { conformalCharts, seamMask } from './atlasConformal.ts';
import { checkIds } from './selection.ts';
import { atlasLayout } from './atlasLayout.ts';
import { next, topology } from './topology.ts';
import { estimateUVCuts, uvWriter } from './uv.ts';
import { count, fields, finite, flag, requireValue } from './validation.ts';
import type { Surface } from './surface.ts';
import type { Geometry, Mesh, MeshEstimate, Point2, TopologyModifier, UVAtlas } from './types.ts';

type Pack = Extract<TopologyModifier, { kind: 'packUV' }>;

// grid() emits one monotone rectangular UV chart for these unmodified
// recipes. Only a plane also has that property under local box projection.
function rectangular(recipe: Geometry, source: Pack['source']) {
    return (
        recipe.modifiers?.length === 1 &&
        (recipe.kind === 'plane' ||
            (source === 'uv' && (recipe.kind === 'nurbs' || recipe.kind === 'torus')))
    );
}

export function estimateAtlas(size: MeshEstimate, m: Pack, recipe: Geometry) {
    fields(m, 'kind source padding rotate seams');
    requireValue(
        m.source === undefined ||
            m.source === 'box' ||
            m.source === 'uv' ||
            m.source === 'conformal',
        'Invalid atlas source'
    );
    if (m.padding !== undefined) finite(m.padding, 1 / 16384, 0.125);
    if (m.rotate !== undefined) flag(m.rotate);
    if (m.seams !== undefined) {
        requireValue(m.source === 'conformal', 'Explicit seams require conformal projection');
        checkIds(m.seams, 3 * size.triangles);
    }
    if (!m.seams && rectangular(recipe, m.source)) return size;
    requireValue(size.triangles <= 32768, 'UV atlas supports up to 32768 input triangles');
    return estimateUVCuts(size);
}

function area2(uv: number[], i: number) {
    return (
        (uv[i + 2] - uv[i]) * (uv[i + 5] - uv[i + 1]) -
        (uv[i + 4] - uv[i]) * (uv[i + 3] - uv[i + 1])
    );
}

type Rect = { lo: Point2; hi: Point2 };
function separate(a: Rect, b: Rect, gap: number) {
    for (let i = 0; i < 2; i++) {
        if (a.lo[i] - b.hi[i] >= gap || b.lo[i] - a.hi[i] >= gap) return true;
    }
    return false;
}

/** Check the coordinates sent to the renderer. Tiny islands can collapse when quantized. */
function verifyLayout(
    uv: number[],
    packed: number[],
    atlas: UVAtlas,
    charts: { faces: number[] }[]
) {
    const { padding } = atlas;
    const rects: Rect[] = [];
    for (const { faces } of charts) {
        const lo: Point2 = [1, 1],
            hi: Point2 = [0, 0];
        for (const face of faces) {
            const i = 6 * face;
            const area = area2(packed, i);
            requireValue(
                area * area2(uv, i) > 0 && (atlas.source !== 'conformal' || area > 0),
                'Collapsed or inverted UV island at render precision'
            );
            atlas.coverage += Math.abs(area) / 2;
            for (let k = 0; k < 6; k++) {
                const v = finite(packed[i + k], padding, 1 - padding);
                lo[k % 2] = Math.min(lo[k % 2], v);
                hi[k % 2] = Math.max(hi[k % 2], v);
            }
        }
        const rect = { lo, hi };
        for (const prev of rects)
            requireValue(
                separate(rect, prev, 2 * padding),
                'UV atlas padding lost at render precision'
            );
        rects.push(rect);
    }
    verifyAtlasCharts(packed, charts);
}

// The known grid has no extra cuts. An increasing U within each row and
// increasing V between rows prove separation without a triangle search.
function packGrid(mesh: Surface, source: UVAtlas['source'], padding: number) {
    const { positions: p, uvs, indices } = mesh;
    const min: Point2 = source === 'uv' ? [0, 0] : [Math.fround(p[0]), -Math.fround(p[2])];
    const max: Point2 =
        source === 'uv' ? [1, 1] : [Math.fround(p[p.length - 3]), -Math.fround(p[p.length - 1])];
    const { scale, placements } = atlasLayout([{ min, max }], padding, false);
    const { origin } = placements[0];
    for (let i = 0, j = 0; i < uvs.length; i += 2, j += 3) {
        const x = source === 'uv' ? uvs[i] : Math.fround(p[j]);
        const y = source === 'uv' ? uvs[i + 1] : -Math.fround(p[j + 2]);
        const u = Math.fround(origin[0] + (x - min[0]) * scale);
        const v = Math.fround(origin[1] + (y - min[1]) * scale);
        if (i > 0)
            requireValue(
                (v === uvs[i - 1] && u > uvs[i - 2]) || (v > uvs[i - 1] && u === origin[0]),
                'UV grid collapsed at render precision'
            );
        uvs[i] = finite(u, padding, 1 - padding);
        uvs[i + 1] = finite(v, padding, 1 - padding);
    }
    const triangles = indices.length / 3;
    const coverage = (uvs[uvs.length - 2] - uvs[0]) * (uvs[uvs.length - 1] - uvs[1]);
    mesh.atlas = {
        source,
        padding,
        scale,
        coverage,
        islandByFace: new Uint16Array(triangles),
        islands: [{ firstTriangle: 0, triangles, min, max, origin, rotated: false }],
    };
}

function arrange(
    { uv, charts }: Charts,
    source: UVAtlas['source'],
    padding: number,
    rotate: boolean
) {
    const { scale, placements } = atlasLayout(charts, padding, rotate);
    const packed = Array<number>(uv.length);
    const islandByFace = new Uint16Array(uv.length / 6);
    const islands = charts.map(({ faces, min, max, fallback }, id) => {
        const { origin, rotated } = placements[id];
        for (const face of faces) {
            islandByFace[face] = id;
            for (let i = face * 6; i < face * 6 + 6; i += 2) {
                const x = uv[i] - min[0],
                    y = uv[i + 1] - min[1];
                packed[i] = Math.fround(origin[0] + scale * (rotated ? max[1] - uv[i + 1] : x));
                packed[i + 1] = Math.fround(origin[1] + scale * (rotated ? x : y));
            }
        }
        return {
            firstTriangle: faces[0],
            triangles: faces.length,
            min,
            max,
            origin,
            rotated,
            ...(fallback && { fallback }),
        };
    });
    const atlas = { source, padding, scale, islandByFace, islands, coverage: 0 };
    verifyLayout(uv, packed, atlas, charts);
    return { atlas, packed };
}

export function packUV(
    mesh: Surface,
    { source = 'box', padding = 1 / 256, rotate = true, seams }: Pack,
    recipe: Geometry
) {
    if (!seams && rectangular(recipe, source)) return packGrid(mesh, source, padding);
    const t = topology(mesh);
    function choose() {
        if (source !== 'conformal')
            return arrange(atlasCharts(mesh, t, source), source, padding, rotate);
        const cuts = seamMask(t, seams);
        const { candidate, fallback } = conformalCharts(mesh, t, cuts);
        try {
            const result = arrange(candidate, source, padding, rotate);
            if (cuts) {
                const { packed } = result;
                function same(i: number, j: number) {
                    return (
                        packed[2 * i] === packed[2 * j] && packed[2 * i + 1] === packed[2 * j + 1]
                    );
                }
                for (let i = 0; i < cuts.length; i++) {
                    const j = t.twin[i];
                    if (cuts[i] && j > i)
                        requireValue(
                            !same(i, next(j)) || !same(next(i), j),
                            'Collapsed conformal seam'
                        );
                }
            }
            return result;
        } catch (error) {
            // A valid double-precision solve can still collapse after
            // packing into Float32. Retry once with the proven projections.
            if (!(error instanceof RangeError) || candidate === fallback) throw error;
            return arrange(fallback, source, padding, rotate);
        }
    }
    const { atlas, packed } = choose();
    const write = uvWriter(mesh);
    for (let i = 0; i < mesh.indices.length; i++) write(i, packed[2 * i], packed[2 * i + 1]);
    mesh.atlas = atlas;
}

/** Map a point in the source chart with the two rows of the affine transformation.
 * For existing UVs this lets a brush path follow one island into the new image. */
export function islandAtTriangle(mesh: Pick<Mesh, 'atlas'>, triangle: number) {
    const a = mesh.atlas;
    if (!a) return;
    const id = a.islandByFace[count(triangle, 0, a.islandByFace.length - 1)];
    const { origin, rotated, min, max, firstTriangle, triangles, fallback } = a.islands[id];
    const s = a.scale;
    const matrix = rotated
        ? [
              [0, -s, origin[0] + s * max[1]],
              [s, 0, origin[1] - s * min[0]],
          ]
        : [
              [s, 0, origin[0] - s * min[0]],
              [0, s, origin[1] - s * min[1]],
          ];
    return {
        id,
        firstTriangle,
        triangles,
        source: a.source,
        scale: s,
        matrix,
        ...(fallback && { fallback }),
    };
}
