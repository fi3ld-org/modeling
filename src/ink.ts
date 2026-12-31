import { check, color, numbers, only, vector } from './checks.ts';

type UV = [number, number];
export type Stroke = {
    points: UV[];
    radius: number;
    color?: string;
    erase?: boolean;
    softness?: number;
    opacity?: number;
    wrap?: boolean;
};

/** Upper bound on texel visits across a document, including compositing. */
export const INK_BUDGET = 4_000_000;

export function checkTextureSize(size: number) {
    check([32, 64, 128, 256, 512, 1024].includes(size), 'texture size');
}

export function rgb(hex: string) {
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

// Work in texel centers. A wrapped segment takes the shortest path on each
// axis, preserving direction on an exact half-turn. Rasterize from top to bottom.
function segment(a: UV, b: UV, size: number, wrap: boolean) {
    const delta = (d: number) => size * (wrap && Math.abs(d) > 0.5 ? d - Math.sign(d) : d);
    const x = a[0] * size - 0.5,
        y = a[1] * size - 0.5;
    const dx = delta(b[0] - a[0]),
        dy = delta(b[1] - a[1]);
    return dy < 0 ? { x: x + dx, y: y + dy, dx: -dx, dy: -dy } : { x, y, dx, dy };
}

type Segment = ReturnType<typeof segment>;
type Layer = {
    lines: Segment[];
    pigment?: number[];
    radius: number;
    softness: number;
    opacity: number;
    wrap: boolean;
};

// For each scan line, only centers within one padded radius vertically can
// contribute. Their X range plus a radius on each end bounds the inner loop.
function visits({ dx, dy }: Segment, diameter: number) {
    const rows = Math.ceil(dy + diameter) + 1;
    const span = Math.abs(dx) * (dy > diameter ? diameter / dy : 1);
    const columns = Math.ceil(span + diameter) + 1;
    return 2 * rows * columns; // At most one blend per tested texel.
}

/** Resolve and bound all strokes before allocating any pixel buffers. */
export function prepareInk(strokes: Stroke[], size: number) {
    checkTextureSize(size);
    check(Array.isArray(strokes) && strokes.length <= 128, 'stroke count');
    const layers: Layer[] = [];
    let segments = 0,
        work = 0;
    for (const stroke of strokes) {
        only(stroke, 'points radius color erase softness opacity wrap', 'stroke');
        const { points, erase = false, softness = 0, opacity = 1, wrap = false } = stroke;
        check(typeof erase === 'boolean' && typeof wrap === 'boolean', 'stroke mode');
        if (erase) check(!('color' in stroke), 'erase color');
        else color(stroke.color);
        numbers(stroke.radius, 0, 0.5, 'stroke radius');
        check(stroke.radius > 0, 'stroke radius');
        numbers(softness, 0, 1, 'stroke softness');
        numbers(opacity, 0, 1, 'stroke opacity');
        check(Array.isArray(points) && points.length > 0 && points.length <= 256, 'stroke points');
        const count = Math.max(1, points.length - 1);
        segments += count;
        check(segments <= 2048, 'stroke segment budget');
        for (const point of points) vector(point, 2, 0, 1);
        const radius = stroke.radius * size;
        const lines: Segment[] = [];
        for (let i = 0; i < count; i++) {
            const line = segment(points[i], points[i + 1] ?? points[i], size, wrap);
            work += visits(line, 2 * radius + 1);
            check(work <= INK_BUDGET, 'texture stroke budget');
            lines.push(line);
        }
        layers.push({
            lines,
            radius,
            softness,
            opacity,
            wrap,
            pigment: stroke.color ? rgb(stroke.color) : undefined,
        });
    }
    return { work, paint: (base: Uint8Array) => paint(base, size, layers) };
}

export function validateInk(strokes: Stroke[], size: number): number {
    return prepareInk(strokes, size).work;
}

function clamp(t: number) {
    return Math.max(0, Math.min(1, t));
}

function paint(base: Uint8Array, size: number, layers: Layer[]) {
    if (!layers.length) return base;
    const data = base.slice();
    const coverage = new Float32Array(size * size);
    const touched = new Uint32Array(coverage.length);
    const mask = size - 1;
    for (const { lines, radius, softness, opacity, wrap, pigment } of layers) {
        if (!opacity) continue;
        let count = 0;
        const outer = radius + 0.5,
            edge = Math.max(1, radius * softness + 0.5);
        for (const { x, y, dx, dy } of lines) {
            const length2 = dx * dx + dy * dy;
            const end = Math.floor(y + dy + outer);
            for (let row = Math.ceil(y - outer); row <= end; row++) {
                if (!wrap && (row < 0 || row >= size)) continue;
                const v = row - y;
                const a = x + (dy ? clamp((v - outer) / dy) * dx : 0);
                const b = x + (dy ? clamp((v + outer) / dy) * dx : dx);
                let first = Math.ceil(Math.min(a, b) - outer);
                let last = Math.floor(Math.max(a, b) + outer);
                if (!wrap) {
                    first = Math.max(0, first);
                    last = Math.min(size - 1, last);
                }
                const start = (row & mask) * size;
                for (let col = first; col <= last; col++) {
                    const u = col - x;
                    const t = length2 ? clamp((u * dx + v * dy) / length2) : 0;
                    const sx = u - dx * t,
                        sy = v - dy * t;
                    const d2 = sx * sx + sy * sy;
                    if (d2 >= outer * outer) continue;
                    const alpha = Math.fround(
                        Math.min(1, 2 * radius, (outer - Math.sqrt(d2)) / edge)
                    );
                    const index = start + (col & mask);
                    if (alpha <= coverage[index]) continue;
                    if (!coverage[index]) touched[count++] = index;
                    coverage[index] = alpha;
                }
            }
        }
        // Union the capsules before blending so caps, crossings and tiled
        // copies of a translucent stroke never accumulate extra opacity.
        for (let i = 0; i < count; i++) {
            const index = touched[i];
            const alpha = coverage[index] * opacity;
            coverage[index] = 0;
            for (let c = 0; c < 3; c++) {
                const k = 3 * index + c;
                data[k] = Math.round(
                    data[k] + ((pigment ? pigment[c] : base[k]) - data[k]) * alpha
                );
            }
        }
    }
    return data;
}
