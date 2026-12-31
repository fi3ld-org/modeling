import { contours } from './outline/contours.ts';
import { triangulate } from './outline/triangles.ts';
import { surface, vertex } from './surface.ts';
import { verifyTopology } from './topology.ts';
import { measure, requireValue } from './validation.ts';
import type { Loop } from './outline/contours.ts';
import type { Outline, Point2, Point3 } from './types.ts';

/** Use the same physical UV scale on all islands, both caps and walls.
 * Mirror the back so all charts have positive area. Lay out an uninterrupted
 * arclength strip for each wall on shelves above the two caps. */
function charts(loops: Loop[], depth: number) {
    let x0 = Infinity,
        x1 = -Infinity,
        y0 = Infinity,
        y1 = -Infinity;
    let longest = 0,
        total = 0;
    for (const loop of loops) {
        longest = Math.max(longest, loop.perimeter);
        total += loop.perimeter;
        for (const {
            a: [x, y],
        } of loop.spans) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
        }
    }
    const w = x1 - x0,
        h = y1 - y0;
    const gap = Math.max(w, h, longest, depth) * 0.001;
    const backX = w < h ? w + gap : 0,
        backY = w < h ? 0 : h + gap;
    const width = Math.max(w + backX, longest, Math.sqrt(total * depth));
    let x = 0,
        y = h + backY + gap;
    const wall = new Map<Loop, Point2>();
    for (const loop of loops) {
        if (x && x + loop.perimeter > width) {
            x = 0;
            y += depth + gap;
        }
        wall.set(loop, [x, y]);
        x += loop.perimeter + gap;
    }
    const size = Math.max(width, y + depth);
    return {
        wall,
        size,
        cap([a, b]: Point2, back: boolean): Point2 {
            return back ? [backX + x1 - a, backY + b - y0] : [a - x0, b - y0];
        },
    };
}

function extrude(pieces: Loop[][], half: number, points: number) {
    const out = surface(),
        directions: Point3[] = [];
    const layout = charts(pieces.flat(), 2 * half);
    function add(p: Point3, normal: Point3, u: number, v: number) {
        directions.push(normal);
        return vertex(out, p, Math.fround(u / layout.size), Math.fround(v / layout.size));
    }
    function rail(p: Point2, n: Point2, u: number, v: number) {
        const a = add([...p, -half], [...n, 0], u, v);
        add([...p, half], [...n, 0], u, v + 2 * half);
        return a;
    }
    for (const piece of pieces) {
        const cap = triangulate(piece);
        const first = directions.length,
            second = first + cap.points.length;
        for (const sign of [-1, 1]) {
            for (const p of cap.points)
                add([...p, sign * half], [0, 0, sign], ...layout.cap(p, sign < 0));
        }
        for (let i = 0; i < cap.faces.length; i += 3) {
            const a = cap.faces[i],
                b = cap.faces[i + 1],
                c = cap.faces[i + 2];
            out.indices.push(first + c, first + b, first + a, second + a, second + b, second + c);
        }
        for (const loop of piece) {
            const [u, v] = layout.wall.get(loop)!;
            const start = directions.length;
            let prior = -1,
                distance = 0;
            for (const edge of loop.spans) {
                const a =
                    prior >= 0 && edge.smooth ? prior : rail(edge.a, edge.start, u + distance, v);
                distance += edge.length;
                const b = rail(edge.b, edge.end, u + distance, v);
                out.indices.push(a, b, b + 1, a, b + 1, a + 1);
                prior = b;
            }
            if (loop.spans[0].smooth) {
                out.seams.set(prior, start);
                out.seams.set(prior + 1, start + 1);
            }
        }
    }
    const { indices, uvs } = out;
    for (let i = 0; i < indices.length; i += 3) {
        const a = 2 * indices[i],
            b = 2 * indices[i + 1],
            c = 2 * indices[i + 2];
        const area =
            (uvs[b] - uvs[a]) * (uvs[c + 1] - uvs[a + 1]) -
            (uvs[b + 1] - uvs[a + 1]) * (uvs[c] - uvs[a]);
        requireValue(
            area > 0,
            'Outline UV collapsed at render precision. Enlarge fine details or split the artwork'
        );
    }
    verifyTopology(out, points * 2, 0);
    out.analytic = (_, slot) => directions[slot];
    return out;
}

export function planOutline(recipe: Outline) {
    const { pieces, points, holes } = contours(recipe),
        half = Math.fround(recipe.depth / 2);
    // Each cap has N + 2H - 2I triangles. A wall needs one pair of
    // vertices (rail) per sample, plus the UV seam and any hard turns.
    const extra = holes - pieces.length;
    let rails = points;
    for (const piece of pieces)
        for (const { spans } of piece) {
            rails++;
            for (let i = 1; i < spans.length; i++) if (!spans[i].smooth) rails++;
        }
    return {
        estimate: measure(2 * (points + rails), 4 * (points + extra)),
        renderEdges: 7 * points + 6 * extra + rails,
        boundary: 0,
        create: () => extrude(pieces, half, points),
    };
}
