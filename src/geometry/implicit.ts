import { polygonize } from './implicitCells.ts';
import { axes, offset } from './math.ts';
import {
    count,
    fields,
    finite,
    list,
    MAX_TRIANGLES,
    MAX_VERTICES,
    measure,
    positive,
    requireValue,
    tuple,
} from './validation.ts';
import type { ImplicitPart, ImplicitShape, Point3 } from './types.ts';

type Field = {
    min: Point3;
    max: Point3;
    distance: (x: number, y: number, z: number) => number;
};

/** Counts include the halo used for normal estimation. No lattice is allocated here. */
export type ImplicitLayout = {
    origin: Point3;
    dimensions: Point3;
    step: number;
    samples: number;
    evaluations: number;
    maxVertices: number;
    maxTriangles: number;
};

function capsule(part: Extract<ImplicitPart, { kind: 'capsule' }>): Field {
    fields(part, 'kind start end radius operation blend');
    const { start, end, radius } = part;
    tuple(start, 3);
    tuple(end, 3);
    if (Array.isArray(radius)) tuple(radius, 2);
    const [a, b] = Array.isArray(radius) ? radius : [radius, radius];
    if (a !== 0) positive(a);
    if (b !== 0) positive(b);
    requireValue(a > 0 || b > 0, 'A capsule needs a positive radius');
    const delta = offset(end, start, -1);
    const length = Math.hypot(...delta);
    requireValue(
        start.some((v, k) => Math.fround(v) !== Math.fround(end[k])),
        'Capsule endpoints must be distinct at float32 precision'
    );
    const [dx, dy, dz] = delta.map((v) => v / length);
    const slope = (b - a) / length;
    // Minimize distance to the ball at axial offset s, minus its interpolated
    // radius. With |slope| >= 1 the bigger ball contains the entire sweep.
    const bias = Math.abs(slope) < 1 ? slope / Math.sqrt(1 - slope * slope) : 0;
    const min: Point3 = [0, 0, 0],
        max: Point3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
        min[i] = Math.min(start[i] - a, end[i] - b);
        max[i] = Math.max(start[i] + a, end[i] + b);
    }
    return {
        min,
        max,
        distance(x, y, z) {
            x -= start[0];
            y -= start[1];
            z -= start[2];
            const axial = x * dx + y * dy + z * dz;
            const radial2 = (x - axial * dx) ** 2 + (y - axial * dy) ** 2 + (z - axial * dz) ** 2;
            const s =
                slope >= 1
                    ? length
                    : slope <= -1
                      ? 0
                      : Math.min(length, Math.max(0, axial + bias * Math.sqrt(radial2)));
            return Math.sqrt(radial2 + (axial - s) ** 2) - a - s * slope;
        },
    };
}

function ellipsoid(part: Extract<ImplicitPart, { kind: 'ellipsoid' }>): Field {
    fields(part, 'kind center radii rotation operation blend');
    const { center, radii, rotation = [0, 0, 0] } = part;
    tuple(center, 3);
    tuple(radii, 3);
    radii.forEach(positive);
    tuple(rotation, 3);
    for (const angle of rotation) finite(angle, -16 * Math.PI, 16 * Math.PI);
    const basis = axes.map((v) => v.slice());
    // Rotate the basis once. The inverse at each sample is its transpose.
    for (const axis of [2, 0, 1]) {
        const a = (axis + 1) % 3,
            b = (axis + 2) % 3;
        const s = Math.sin(rotation[axis]),
            c = Math.cos(rotation[axis]);
        for (const row of basis)
            [row[a], row[b]] = [c * row[a] - s * row[b], s * row[a] + c * row[b]];
    }
    const [u, v, w] = basis;
    const [a, b, c] = radii;
    const extent: Point3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) extent[i] = Math.hypot(a * u[i], b * v[i], c * w[i]);
    return {
        min: offset(center, extent, -1),
        max: offset(center, extent),
        distance(x, y, z) {
            x -= center[0];
            y -= center[1];
            z -= center[2];
            const i = (u[0] * x + u[1] * y + u[2] * z) / a;
            const j = (v[0] * x + v[1] * y + v[2] * z) / b;
            const k = (w[0] * x + w[1] * y + w[2] * z) / c;
            const r = Math.sqrt(i * i + j * j + k * k);
            // Distance to the tangent plane at the radial intersection gives
            // unit slope at the zero set. Axis supports bound its far field
            // and keep the result continuous at the center.
            const d = r
                ? (r * (r - 1)) / Math.sqrt((i / a) ** 2 + (j / b) ** 2 + (k / c) ** 2)
                : -Infinity;
            return Math.max(
                d,
                Math.abs(x) - extent[0],
                Math.abs(y) - extent[1],
                Math.abs(z) - extent[2],
                a * (Math.abs(i) - 1),
                b * (Math.abs(j) - 1),
                c * (Math.abs(k) - 1)
            );
        },
    };
}

function configure(recipe: ImplicitShape) {
    fields(recipe, 'kind parts resolution blend maxTriangles modifiers');
    requireValue(recipe.kind === 'implicit', 'Expected an implicit shape');
    const { parts, resolution = 48, blend = 0 } = recipe;
    list(parts, 1, 128);
    count(resolution, 8, 192);
    finite(blend, 0);
    const min: Point3 = [Infinity, Infinity, Infinity],
        max: Point3 = [-Infinity, -Infinity, -Infinity];
    let padding = 0,
        widest = 0;
    const sources = Array.from(parts, (part, i) => {
        requireValue(
            part && (part.kind === 'capsule' || part.kind === 'ellipsoid'),
            'Unknown implicit part'
        );
        const { operation = 'union', blend: width = blend } = part;
        requireValue(
            operation === 'union' || operation === 'subtract',
            'Unknown implicit operation'
        );
        requireValue(i > 0 || operation === 'union', 'The first implicit part must be a union');
        finite(width, 0);
        const field = part.kind === 'capsule' ? capsule(part) : ellipsoid(part);
        if (operation === 'union') {
            for (let k = 0; k < 3; k++) {
                min[k] = Math.min(min[k], field.min[k]);
                max[k] = Math.max(max[k], field.max[k]);
            }
            if (i) padding = Math.max(padding, width);
        }
        if (i) widest = Math.max(widest, width);
        return { ...field, subtract: operation === 'subtract', width: i ? width : 0 };
    });

    // If all union fields are >= D, the result stays >= D-padding, since
    // smoothMin(D-padding, D, width) = D-padding for every width <= padding.
    // Subtractions only raise the field. Reserve two extra steps on each side.
    const span = offset(max, min, -1);
    const step = Math.max(...span) / resolution;
    const dimensions: Point3 = [0, 0, 0],
        origin: Point3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
        const cells = Math.ceil((span[k] + 2 * padding) / step - 1e-10) + 4;
        dimensions[k] = cells + 1;
        origin[k] = (min[k] + max[k] - cells * step) / 2;
    }
    const [x, y, z] = dimensions;
    const samples = x * y * z;
    const projected = (x - 5) * (y - 5) + (y - 5) * (z - 5) + (z - 5) * (x - 5);
    // Reserve room for inner walls on hollow parts. These are working
    // budgets rather than geometric upper bounds, checked by classify().
    const recommended = sources.some((s) => s.subtract)
        ? Math.ceil((14 * projected) / 3)
        : 4 * projected;
    const { maxTriangles = Math.min(MAX_TRIANGLES, Math.max(2048, recommended)) } = recipe;
    count(maxTriangles, 64, MAX_TRIANGLES);
    requireValue(
        samples <= Math.min(2097152, maxTriangles * 64),
        'Implicit sample budget exceeded. Reduce resolution or blend, or allow more triangles'
    );
    const scale = Math.max(...min.map(Math.abs), ...max.map(Math.abs)) + padding + 2 * step;
    requireValue(
        step >= scale * 2 ** -17,
        'Implicit shape too small for float32 here. Model near the origin'
    );
    const guard = Math.max(1 / 4096, (scale * 2 ** -22) / step);

    // Clamp stored values outside the working band. At distance >= band+width
    // a part can have no effect, even when smoothing a prior subtraction.
    const band = widest + 2 * step;
    let evaluations = 0;
    const windows = sources.map(({ min, max, distance, subtract, width }) => {
        let cost = 1;
        for (let k = 0; k < 3; k++) {
            min[k] = Math.max(0, Math.ceil((min[k] - band - width - origin[k]) / step));
            max[k] = Math.min(
                dimensions[k] - 1,
                Math.floor((max[k] + band + width - origin[k]) / step)
            );
            cost *= Math.max(0, max[k] - min[k] + 1);
        }
        evaluations += cost;
        return { min, max, distance, subtract, width, cost };
    });
    requireValue(
        evaluations <= Math.min(16_777_216, maxTriangles * 512),
        'Implicit field budget exceeded. Reduce resolution, blend or overlapping parts'
    );
    // A closed surface generally needs F/2+2 vertices per component.
    // Enforce both hard limits independently before constructing the mesh.
    const maxVertices = Math.min(
        MAX_VERTICES,
        maxTriangles,
        Math.floor(maxTriangles / 2) + 2 * parts.length + 32
    );
    const layout: ImplicitLayout = {
        origin,
        dimensions,
        step,
        samples,
        evaluations,
        maxVertices,
        maxTriangles,
    };
    return { layout, windows, band, guard };
}

function sample(config: ReturnType<typeof configure>) {
    const { layout, windows, band } = config;
    const {
        dimensions: [nx, ny],
        origin: [ox, oy, oz],
        step,
        samples,
    } = layout;
    const grid = new Float64Array(samples).fill(band);
    for (const { min, max, distance, subtract, width, cost } of windows) {
        if (!cost) continue;
        for (let k = min[2]; k <= max[2]; k++) {
            const z = oz + k * step;
            for (let j = min[1]; j <= max[1]; j++) {
                const y = oy + j * step;
                let id = (k * ny + j) * nx + min[0];
                for (let i = min[0]; i <= max[0]; i++, id++) {
                    const a = subtract ? -grid[id] : grid[id];
                    const b = distance(ox + i * step, y, z);
                    // Smooth max(a,-b) is -smooth min(-a,b).
                    const h = width - Math.abs(a - b);
                    const value = Math.min(a, b) - (h > 0 ? (h * h) / (4 * width) : 0);
                    grid[id] = subtract ? Math.min(band, -value) : Math.max(-band, value);
                }
            }
        }
    }
    // Exact grid hits are outside. Treat round-off at the same crossing
    // consistently and keep the interpolated slope near a tangent vertex.
    const tolerance = step * 1e-10;
    for (let i = 0; i < samples; i++)
        if (Math.abs(grid[i]) < tolerance) grid[i] = step * config.guard;
    return grid;
}

export function implicitLayout(recipe: ImplicitShape): ImplicitLayout {
    return configure(recipe).layout;
}

export function planImplicit(recipe: ImplicitShape) {
    const config = configure(recipe);
    const { layout, guard } = config;
    const { maxVertices, maxTriangles } = layout;
    return {
        estimate: measure(maxVertices, maxTriangles),
        boundary: 0,
        renderEdges: Math.floor(1.5 * maxTriangles),
        create: () => polygonize(layout, sample(config), guard),
    };
}
