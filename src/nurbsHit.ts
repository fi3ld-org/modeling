import { check, vector } from './checks.ts';
import { nurbsLayout, sampleNurbs } from './geometry/nurbs.ts';
import type { Point2, Point3 } from './geometry/types.ts';
import type { Project } from './types.ts';

// These modifiers retain the source triangles in order and preserve their
// corner order. Other operations can add or reorder faces. Never guess a
// parameter from the color UVs, which may have seams and a different scale.
const ordered = new Set(['bend', 'twist', 'taper', 'displace', 'sculpt', 'projectUV', 'packUV']);

function unit(x: number) {
    return Math.max(0, Math.min(1, x));
}

/** Rest patch under a hit on its regular grid, even after UV reprojection. */
export function nurbsAtHit(mesh: Project['meshes'][string], triangle: number, barycentric: Point3) {
    if (mesh.kind !== 'nurbs' || mesh.modifiers?.some((m) => !ordered.has(m.kind))) return;
    const {
        segments: [u, v],
    } = nurbsLayout(mesh);
    check(
        Number.isSafeInteger(triangle) && triangle >= 0 && triangle < 2 * u * v,
        'surface triangle'
    );
    vector(barycentric, 3, -0.003, 1.003);
    const [a, b, c] = barycentric;
    const sum = a + b + c;
    check(Math.abs(sum - 1) < 0.003, 'hit weights');
    // Grid faces use (bottom left, bottom right, top right) and
    // (bottom left, top right, top left), in increasing V.
    const cell = Math.floor(triangle / 2);
    const x = (triangle % 2 ? b : b + c) / sum;
    const y = (triangle % 2 ? b + c : c) / sum;
    const uv: Point2 = [((cell % u) + unit(x)) / u, (Math.floor(cell / u) + unit(y)) / v];
    const sample = sampleNurbs(mesh, uv[0], uv[1]);
    return {
        uv,
        basePosition: sample.position,
        baseNormal: sample.normal,
        strongest: sample.controls[0],
        count: sample.controls.length,
    };
}
