import type { SkinBinding } from '../skin.ts';

export function capsule({ start, end = start, radius }: SkinBinding['bones'][number]) {
    // Canonical endpoint order makes reversing a segment give the same floating-point result.
    for (let i = 0; i < 3; i++) {
        if (start[i] === end[i]) continue;
        if (start[i] > end[i]) [start, end] = [end, start];
        break;
    }
    const dx = end[0] - start[0],
        dy = end[1] - start[1],
        dz = end[2] - start[2];
    return { start, dx, dy, dz, length2: dx * dx + dy * dy + dz * dz, radius2: radius * radius };
}

export type Capsule = ReturnType<typeof capsule>;

export function distance2(b: Capsule, x: number, y: number, z: number) {
    x -= b.start[0];
    y -= b.start[1];
    z -= b.start[2];
    if (b.length2 > 0) {
        const t = Math.max(0, Math.min(1, (x * b.dx + y * b.dy + z * b.dz) / b.length2));
        x -= t * b.dx;
        y -= t * b.dy;
        z -= t * b.dz;
    }
    return (x * x + y * y + z * z) / b.radius2;
}
