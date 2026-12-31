import type { Contour, CurvePoint, OutlineIsland } from '../types.ts';

// One design unit is 1/100 of cap height. Width includes the side bearings of
// narrow forms. The run adds spacing between letters, never to its ends.
export type Glyph = { width: number; islands: OutlineIsland[] };

export function glyph(width: number, outer: Contour, ...holes: Contour[]): Glyph {
    return { width, islands: [holes.length ? { outer, holes } : { outer }] };
}

export function pieces(width: number, ...contours: Contour[]): Glyph {
    return { width, islands: contours.map((outer) => ({ outer })) };
}

export function polygon(...xy: number[]): Contour {
    const points: Contour = [];
    for (let i = 0; i < xy.length; i += 2) points.push([xy[i], xy[i + 1]]);
    return points;
}

export function oval(x: number, y: number, rx: number, ry: number): Contour {
    const dx = rx * 0.552285,
        dy = ry * 0.552285;
    return [
        [x, y - ry],
        [x + dx, y - ry, x + rx, y - dy, x + rx, y],
        [x + rx, y + dy, x + dx, y + ry, x, y + ry],
        [x - dx, y + ry, x - rx, y + dy, x - rx, y],
        [x - rx, y - dy, x - dx, y - ry, x, y - ry],
    ];
}

export function diamond(x: number, y: number, r: number) {
    return polygon(x - r, y, x, y + r, x + r, y, x, y - r);
}

// Keep shared master glyphs private. Layout transforms every control point
// as well as each endpoint into a fresh outline.
export function transform(
    islands: OutlineIsland[],
    xx: number,
    xy: number,
    yy: number,
    dx: number,
    dy: number
) {
    const map = (contour: Contour) =>
        contour.map((point) => {
            const output: number[] = [];
            for (let i = 0; i < point.length; i += 2)
                output.push(xx * point[i] + xy * point[i + 1] + dx, yy * point[i + 1] + dy);
            return output as CurvePoint;
        });
    return islands.map(
        ({ outer, holes }): OutlineIsland =>
            holes ? { outer: map(outer), holes: holes.map(map) } : { outer: map(outer) }
    );
}

export function reflect(g: Glyph, horizontal: boolean, vertical: boolean): Glyph {
    return {
        width: g.width,
        islands: transform(
            g.islands,
            horizontal ? -1 : 1,
            0,
            vertical ? -1 : 1,
            horizontal ? g.width : 0,
            vertical ? 100 : 0
        ),
    };
}
