import { check, numbers, only } from './checks.ts';
import type { Mesh } from './geometry/types.ts';
import { checkMesh } from './geometry/validation.ts';

/** Requested triangle fraction and maximum relative error, both against the full mesh. */
export type LevelRequest = { ratio: number; error: number };
/** Indices address the untouched vertex streams. Threshold is in mesh-local units. */
export type MeshLevel = {
    indices: Uint32Array;
    triangles: number;
    ratio: number;
    error: number;
    threshold: number;
};
export type SkippedLevel = LevelRequest & { reason: string };

export function validateLevels(value: unknown): asserts value is LevelRequest[] {
    check(Array.isArray(value) && value.length > 0 && value.length <= 4, 'detail levels');
    let ratio = 1;
    let error = 0;
    for (const request of value) {
        only(request, 'ratio error', 'detail level');
        numbers(request.ratio, 0.01, 0.99, 'detail ratio');
        numbers(request.error, 0, 0.1, 'detail error');
        check(request.ratio < ratio && request.error >= error, 'detail level order');
        ratio = request.ratio;
        error = request.error;
    }
}

async function loadSimplifier() {
    const { MeshoptSimplifier } = await import('meshoptimizer/simplifier');
    check(MeshoptSimplifier.supported, 'detail levels require WebAssembly');
    await MeshoptSimplifier.ready;
    return MeshoptSimplifier;
}

let loading: ReturnType<typeof loadSimplifier> | undefined;

// Each material has its own mesh. Keep its open borders fixed and never weld
// two different vertex IDs, even when they share the same position.
function attributes(mesh: Mesh, vertices: number) {
    const data = new Float32Array(5 * vertices);
    for (let i = 0; i < vertices; i++) {
        const k = 5 * i;
        data[k] = mesh.normals[3 * i];
        data[k + 1] = mesh.normals[3 * i + 1];
        data[k + 2] = mesh.normals[3 * i + 2];
        check(data[k] || data[k + 1] || data[k + 2], 'detail normal');
        data[k + 3] = mesh.uvs[2 * i];
        data[k + 4] = mesh.uvs[2 * i + 1];
    }
    return data;
}

// At renderer precision, compare each face with its authored normals and
// remember which UV orientations each original vertex actually participates in.
// A mirrored chart is valid. Introducing a new fold or a collapsed UV is not.
function validFaces(
    indices: Uint32Array,
    p: Float32Array,
    attributes: Float32Array,
    charts: Uint8Array,
    original: boolean
) {
    for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i],
            b = indices[i + 1],
            c = indices[i + 2];
        const x = 3 * a,
            y = 3 * b,
            z = 3 * c;
        const u = 5 * a,
            v = 5 * b,
            w = 5 * c;
        const abx = p[y] - p[x],
            aby = p[y + 1] - p[x + 1],
            abz = p[y + 2] - p[x + 2];
        const acx = p[z] - p[x],
            acy = p[z + 1] - p[x + 1],
            acz = p[z + 2] - p[x + 2];
        const facing =
            (aby * acz - abz * acy) * (attributes[u] + attributes[v] + attributes[w]) +
            (abz * acx - abx * acz) * (attributes[u + 1] + attributes[v + 1] + attributes[w + 1]) +
            (abx * acy - aby * acx) * (attributes[u + 2] + attributes[v + 2] + attributes[w + 2]);
        if (!(facing > 0)) return false;
        const uv =
            (attributes[v + 3] - attributes[u + 3]) * (attributes[w + 4] - attributes[u + 4]) -
            (attributes[v + 4] - attributes[u + 4]) * (attributes[w + 3] - attributes[u + 3]);
        const sign = uv > 0 ? 1 : uv < 0 ? 2 : 4;
        if (original) {
            charts[a] |= sign;
            charts[b] |= sign;
            charts[c] |= sign;
        } else if (!(charts[a] & charts[b] & charts[c] & sign)) return false;
    }
    return true;
}

// Compare the exact directed edges on each material border and UV cut.
// Rank the unordered pair in the lower triangle of a 65536 x 65536 grid.
// This leaves one bit for direction, even at the maximum vertex count.
function boundary(indices: Uint32Array) {
    const edges = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
        const a = indices[i],
            b = indices[i % 3 === 2 ? i - 2 : i + 1];
        const high = Math.max(a, b),
            low = Math.min(a, b);
        edges[i] = high * (high - 1) + low * 2 + Number(a > b);
    }
    edges.sort();
    let size = 0;
    for (let i = 0; i < edges.length; ) {
        const edge = edges[i++];
        if (i < edges.length && edges[i] >>> 1 === edge >>> 1) {
            if (edges[i++] === edge || (i < edges.length && edges[i] >>> 1 === edge >>> 1))
                return null;
        } else edges[size++] = edge;
    }
    return edges.subarray(0, size);
}

/** Generate independent levels from the full source, so errors never accumulate. */
export async function generateLevels(
    mesh: Mesh,
    options: readonly LevelRequest[]
): Promise<{ levels: MeshLevel[]; skipped: SkippedLevel[] }> {
    validateLevels(options);
    const { vertices, triangles } = checkMesh(mesh);
    // Snapshot the options and all streams before the first asynchronous import.
    const requests = options.map(({ ratio, error }) => ({ ratio, error }));
    const positions = Float32Array.from(mesh.positions, (v) => Math.fround(v) || 0);
    const full = new Uint32Array(mesh.indices);
    const data = attributes(mesh, vertices);
    const charts = new Uint8Array(vertices);
    check(validFaces(full, positions, data, charts, true), 'detail face winding or area');
    check(!charts.includes(0), 'unused detail vertex');
    const borders = boundary(full);
    check(borders, 'detail edge winding or topology');
    const engine = await (loading ??= loadSimplifier());
    const scale = engine.getScale(positions, 3);
    check(Number.isFinite(scale) && scale > 0, 'detail scale');
    const remap = engine.generatePositionRemap(positions, 3);
    const locks = new Uint8Array(vertices);
    for (let i = 0; i < vertices; i++) {
        if (remap[i] !== i) locks[i] = locks[remap[i]] = 1;
        if ((charts[i] & (charts[i] - 1)) !== 0) locks[i] = 1;
    }

    const levels: MeshLevel[] = [];
    const skipped: SkippedLevel[] = [];
    for (const request of requests) {
        const previous = levels.at(-1);
        const previousCount = previous?.triangles ?? triangles;
        let target = Math.max(1, Math.floor(triangles * request.ratio));
        let reason = 'Less than 5% triangle reduction';
        // A collapse can flip a very thin triangle at a seam. Retry with
        // progressively more detail, never a larger error or looser locks.
        for (let attempt = 0; attempt < 3 && target < previousCount; attempt++) {
            const [indices, error] = engine.simplifyWithAttributes(
                full,
                positions,
                3,
                data,
                5,
                [1, 1, 1, 1, 1],
                locks,
                3 * target,
                request.error,
                ['LockBorder', 'PreserveFolds', 'RegularizeLight']
            );
            const count = indices.length / 3;
            if (!count || count > previousCount * 0.95) break;
            if (!(error >= 0 && error <= request.error)) {
                reason = 'Relative error limit exceeded';
                break;
            }
            const edges = validFaces(indices, positions, data, charts, false) && boundary(indices);
            if (
                !edges ||
                edges.length !== borders.length ||
                edges.some((v, i) => borders[i] !== v)
            ) {
                reason = 'Border, face or UV orientation changed';
                target = Math.ceil((Math.max(target, count) + previousCount) / 2);
                continue;
            }
            // Planar levels can have zero or equal errors. Space those
            // thresholds apart even after conversion to Godot's float keys.
            const threshold = Math.fround(
                Math.max(1e-20, scale * Math.max(error, 0.0001), (previous?.threshold ?? 0) * 1.25)
            );
            levels.push({ indices, triangles: count, ratio: count / triangles, error, threshold });
            break;
        }
        if (levels.at(-1) === previous) skipped.push({ ...request, reason });
    }
    return { levels, skipped };
}
