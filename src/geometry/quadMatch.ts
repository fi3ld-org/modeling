import { cross, dot, normalize, offset } from './math.ts';
import { triangleNormal } from './shell.ts';
import { next, previous } from './topology.ts';
import type { Topology } from './topology.ts';
import type { Mesh, Point2, Point3 } from './types.ts';

export const faceOf = (corner: number) => Math.floor(corner / 3);

/** Boundary in original winding. The diagonal from corner 0 to corner 2
 * recreates exactly the two source triangles in a level-zero cage. */
export function quadSides(t: Topology, i: number) {
    const j = t.twin[i];
    return [next(j), previous(j), next(i), previous(i)];
}

export function uvAt(mesh: Mesh, i: number): Point2 {
    const k = 2 * mesh.indices[i];
    return [mesh.uvs[k], mesh.uvs[k + 1]];
}

export function uvSign(a: Point2, b: Point2, c: Point2) {
    const f = Math.fround,
        x = f(a[0]),
        y = f(a[1]);
    return Math.sign((f(b[0]) - x) * (f(c[1]) - y) - (f(b[1]) - y) * (f(c[0]) - x));
}

function sameUV(mesh: Mesh, i: number, j: number) {
    const a = mesh.indices[i] * 2,
        b = mesh.indices[j] * 2;
    return mesh.uvs[a] === mesh.uvs[b] && mesh.uvs[a + 1] === mesh.uvs[b + 1];
}

function sameNormal(mesh: Mesh, i: number, j: number) {
    const a = mesh.indices[i] * 3,
        b = mesh.indices[j] * 3;
    for (let k = 0; k < 3; k++) {
        if (Math.fround(mesh.normals[a + k]) !== Math.fround(mesh.normals[b + k])) return false;
    }
    return true;
}

/** Reward right-angled corners even on long, narrow grid cells. Check every
 * turn in the area-normal projection, including the two new UV corners that
 * would be needed if the user later subdivides the patch. */
export function quadQuality(p: Point3[], uv: Point2[]) {
    const area = cross(offset(p[2], p[0], -1), offset(p[3], p[1], -1));
    const area2 = dot(area, area);
    const lines = p.map((q, k) => offset(p[(k + 1) % 4], q, -1));
    const sign = uvSign(uv[0], uv[1], uv[2]);
    let quality = 1;
    for (let k = 0; k < 4; k++) {
        const a = lines[k],
            b = lines[(k + 1) % 4],
            turn = dot(cross(a, b), area);
        // A pole can have three collinear UVs on one latitude. Retain the
        // actual two triangle orientations, allowing a flat unused diagonal.
        const chart = uvSign(uv[k], uv[(k + 1) % 4], uv[(k + 2) % 4]);
        if (turn <= 0 || (chart !== sign && (k % 2 === 0 || chart !== 0))) return 0;
        quality = Math.min(quality, (turn * turn) / (dot(a, a) * dot(b, b) * area2));
    }
    return quality;
}

/** Prefer grid-aligned pairs, then seek short alternating paths to recover
 * isolated faces. A diagonal removal costs both endpoints one incident face.
 * The entire path must preserve a closed fan of at least three faces. */
function pairTriangles(t: Topology, ranked: { i: number; quality: number }[]) {
    const { corners, twin } = t,
        n = corners.length / 3;
    const match = new Int32Array(n).fill(-1);
    const remaining = Int32Array.from(
        t.adjacent,
        (ring, i) => ring.length - (t.border[i].length ? 1 : 3)
    );
    const choices: number[][] = Array.from({ length: n }, () => []);
    function choose(i: number) {
        match[faceOf(i)] = i;
        match[faceOf(twin[i])] = twin[i];
    }
    function allowed(i: number) {
        return remaining[corners[i]] > 0 && remaining[corners[next(i)]] > 0;
    }
    function reserve(i: number, amount: number) {
        remaining[corners[i]] -= amount;
        remaining[corners[next(i)]] -= amount;
    }
    ranked.sort((a, b) => b.quality - a.quality || a.i - b.i);
    for (const { i } of ranked) {
        const a = faceOf(i),
            b = faceOf(twin[i]);
        choices[a].push(i);
        choices[b].push(twin[i]);
        if (match[a] === -1 && match[b] === -1 && allowed(i)) {
            choose(i);
            reserve(i, 1);
        }
    }
    const seen = new Uint32Array(n),
        incoming = new Int32Array(n);
    function augment(root: number, last: number) {
        const add = [last],
            remove: number[] = [];
        let current = faceOf(last);
        while (current !== root) {
            remove.push(match[current]);
            add.push(incoming[current]);
            current = faceOf(incoming[current]);
        }
        for (const i of remove) reserve(i, -1);
        let ok = true;
        for (const i of add) {
            if (!allowed(i)) ok = false;
            reserve(i, 1);
        }
        if (ok) for (const i of add) choose(i);
        else {
            for (const i of add) reserve(i, -1);
            for (const i of remove) reserve(i, 1);
        }
        return ok;
    }
    // At most 128 enqueued pairs per root, enough to connect the two sides
    // of a 256-segment fan. Count path work across all isolated faces too.
    const queue = new Uint32Array(128);
    let remainingSearch = 4_194_304;
    roots: for (let root = 0; root < n; root++) {
        if (match[root] !== -1 || !choices[root].length) continue;
        const stamp = root + 1;
        seen[root] = stamp;
        queue[0] = root;
        let count = 1;
        for (let head = 0; head < count; head++) {
            const current = queue[head];
            for (const i of choices[current]) {
                if (--remainingSearch < 0) break roots;
                const other = faceOf(twin[i]);
                if (seen[other] === stamp) continue;
                if (match[other] === -1) {
                    remainingSearch -= count;
                    if (augment(root, i)) continue roots;
                } else if (count < queue.length) {
                    const target = faceOf(twin[match[other]]);
                    if (seen[target] === stamp) continue;
                    seen[other] = seen[target] = stamp;
                    incoming[target] = i;
                    queue[count++] = target;
                }
            }
        }
    }
    return match;
}

export function matchFaces(
    t: Topology,
    mesh: Mesh,
    featureAngle: number,
    maxAngle: number,
    split: boolean
) {
    const n = t.corners.length / 3;
    const normals = Array.from({ length: n }, (_, f) =>
        normalize(triangleNormal(t.points, t.corners, 3 * f))
    );
    const crease = Math.cos(featureAngle),
        limit = Math.cos(maxAngle);
    const sharp: number[] = [],
        ranked: { i: number; quality: number }[] = [];
    for (let i = 0; i < t.twin.length; i++) {
        const j = t.twin[i];
        if (j < i) continue;
        const cosine = dot(normals[faceOf(i)], normals[faceOf(j)]);
        if (
            featureAngle === 0 ||
            cosine <= crease ||
            !sameNormal(mesh, i, next(j)) ||
            !sameNormal(mesh, next(i), j)
        ) {
            sharp.push(i);
            continue;
        }
        if (
            split ||
            cosine + 1e-12 < limit ||
            !sameUV(mesh, i, next(j)) ||
            !sameUV(mesh, next(i), j)
        )
            continue;
        const sides = quadSides(t, i);
        const quality =
            quadQuality(
                sides.map((k) => t.points[t.corners[k]]),
                sides.map((k) => uvAt(mesh, k))
            ) *
            (0.75 + 0.25 * cosine);
        // Avoid effectively collinear corners (within roughly 0.06 degrees).
        if (quality > 1e-6) ranked.push({ i, quality });
    }
    const match = split ? new Int32Array(n).fill(-1) : pairTriangles(t, ranked);
    return { match, sharp, normals };
}
