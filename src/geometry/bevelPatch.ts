import { dot, normalize, offset } from './math.ts';
import type { Point2, Point3 } from './types.ts';

type Arc = {
    // The arc at edge i runs from anchor i to the previous anchor.
    samples: Point3[];
    at: (t: number) => Point3;
    radius: number;
    normal: Point3;
};
export type Cap = {
    points: Point3[];
    uv: Point2[];
    indices: number[];
    normal: Point3;
    ball?: { center: Point3; radius: number };
};

function average(values: Point3[]) {
    const result: Point3 = [0, 0, 0];
    for (const p of values) for (let k = 0; k < 3; k++) result[k] += p[k] / values.length;
    return result;
}
export const capRings = (segments: number) => Math.ceil(segments / 4);

/** Equal-radius fillets meeting in a common center admit an exact
 * spherical patch. Compare in object units, independently of translation. */
function sphere(arcs: Arc[], width: number) {
    const { samples, radius, normal } = arcs[0];
    const center = offset(samples[0], normal, -radius);
    for (const arc of arcs) {
        const p = offset(arc.samples[0], arc.normal, -arc.radius);
        if (
            Math.abs(arc.radius - radius) > width * 1e-6 ||
            Math.hypot(...offset(p, center, -1)) > width * 1e-6
        )
            return;
    }
    return { center, radius };
}

/** Three exact boundary curves with a triangular grid inside. For mixed
 * radii blend their deviations from the straight edges. Each correction
 * vanishes on the other two sides, including concave transitions. */
export function cornerPatch(arcs: Arc[], s: number, width: number): Cap {
    const points: Point3[] = [],
        uv: Point2[] = [],
        indices: number[] = [];
    const normals = arcs.map((a) => a.normal),
        anchors = arcs.map((a) => a.samples[0]);
    const normal = normalize(average(normals));
    const ball = s > 1 ? sphere(arcs, width) : undefined;
    if (arcs.length !== 3) {
        // A few inner rings refine pointed junctions without materializing
        // a full triangle lattice for every pair of incident edges.
        const center = ball ? offset(ball.center, normal, ball.radius) : average(anchors);
        points.push(center);
        uv.push([0.5, 0.5]);
        const size = arcs.length * s;
        const rings = capRings(s);
        for (let ring = 1; ring <= rings; ring++) {
            const t = ring / rings,
                start = points.length;
            for (let i = 0; i < size; i++) {
                const arc = arcs[(Math.floor(i / s) + 1) % arcs.length];
                const angle = (2 * Math.PI * i) / size;
                let p = arc.samples[s - (i % s)];
                if (ring < rings) {
                    p = offset(center, offset(p, center, -1), t);
                    if (ball)
                        p = offset(
                            ball.center,
                            normalize(offset(p, ball.center, -1)),
                            Math.abs(ball.radius)
                        );
                }
                points.push(p);
                uv.push([0.5 + 0.5 * t * Math.cos(angle), 0.5 + 0.5 * t * Math.sin(angle)]);
                const a = start + i,
                    b = start + ((i + 1) % size);
                if (ring === 1) indices.push(0, a, b);
                else indices.push(a - size, a, b, a - size, b, b - size);
            }
        }
        return { points, uv, indices, normal, ball };
    }
    function interior(w: Point3) {
        let p: Point3 = [0, 0, 0];
        if (ball) {
            const theta = Math.acos(Math.max(-1, Math.min(1, dot(normals[0], normals[1]))));
            for (let k = 0; k < 3; k++) p = offset(p, normals[k], Math.sin(theta * w[k]));
            return offset(ball.center, normalize(p), ball.radius);
        }
        for (let k = 0; k < 3; k++) p = offset(p, anchors[k], w[k]);
        for (let k = 0; k < 3; k++) {
            const j = (k + 2) % 3;
            const sum = w[k] + w[j],
                t = w[j] / sum;
            const chord = offset(anchors[k], offset(anchors[j], anchors[k], -1), t);
            p = offset(p, offset(arcs[k].at(t), chord, -1), sum ** 1.5);
        }
        return p;
    }
    for (let j = 0; j <= s; j++) {
        for (let i = 0; i + j <= s; i++) {
            const k = s - i - j;
            const v = points.length,
                above = v + s - j + 1;
            if (k > 0) indices.push(v, v + 1, above);
            if (k > 1) indices.push(v + 1, above + 1, above);
            uv.push([i / s, j / s]);
            if (j === 0) points.push(arcs[1].samples[k]);
            else if (k === 0) points.push(arcs[2].samples[i]);
            else if (i === 0) points.push(arcs[0].samples[j]);
            else points.push(interior([k / s, i / s, j / s]));
        }
    }
    return { points, uv, indices, normal, ball };
}
