import { decodeChunks, encodeChunks, validateChunks } from './pbr/raster/chunks.ts';
import { estimateModifiers } from './geometry/modifiers.ts';
import { position } from './geometry/math.ts';
import { checkMesh, fields, measure, requireValue } from './geometry/validation.ts';
import type { Mesh, Modifier } from './geometry/types.ts';
import type { Surface } from './geometry/surface.ts';

/**
 * Canonical little-endian records, one per vertex (float32 xyz, normal xyz, UV),
 * then consecutive triangle indices. Like glTF, reserve the maximum u16 value
 * by switching to u32 when a mesh contains 65,536 vertices.
 */
export type BufferMesh = {
    kind: 'buffer';
    vertices: number;
    triangles: number;
    data: string[];
    /** Keep coincident render slots independent when later edits recompute normals. */
    independent?: true;
    modifiers?: Modifier[];
};

const stride = 32;
function layout(vertices: number, triangles: number) {
    const estimate = measure(vertices, triangles);
    const width = vertices <= 65535 ? 2 : 4;
    const start = vertices * stride;
    return { start, width, estimate, bytes: start + triangles * 3 * width };
}
type Layout = ReturnType<typeof layout>;
function indexReader(view: DataView, l: Layout) {
    return l.width === 2
        ? (i: number) => view.getUint16(l.start + i * 2, true)
        : (i: number) => view.getUint32(l.start + i * 4, true);
}

/** Check the exact precision used by the renderer before creating JS arrays. */
function verify(view: DataView, l: Layout) {
    const { vertices, triangles } = l.estimate;
    const read = (i: number) => view.getFloat32(i, true);
    for (let i = 0; i < l.start; i += stride) {
        requireValue(
            Math.abs(read(i)) <= 100000 &&
                Math.abs(read(i + 4)) <= 100000 &&
                Math.abs(read(i + 8)) <= 100000,
            'Invalid buffer mesh position'
        );
        requireValue(
            Math.abs(Math.hypot(read(i + 12), read(i + 16), read(i + 20)) - 1) < 0.0002,
            'Expected a unit buffer mesh normal'
        );
        requireValue(
            Math.abs(read(i + 24)) <= 10000 && Math.abs(read(i + 28)) <= 10000,
            'Invalid buffer mesh UV'
        );
    }
    const used = new Uint8Array(vertices);
    const index = indexReader(view, l);
    for (let i = 0; i < triangles * 3; i += 3) {
        const a = index(i),
            b = index(i + 1),
            c = index(i + 2);
        requireValue(a < vertices && b < vertices && c < vertices, 'Invalid buffer mesh index');
        used[a] = used[b] = used[c] = 1;
        const x = read(stride * a),
            y = read(stride * a + 4),
            z = read(stride * a + 8);
        const bx = read(stride * b) - x,
            by = read(stride * b + 4) - y,
            bz = read(stride * b + 8) - z;
        const cx = read(stride * c) - x,
            cy = read(stride * c + 4) - y,
            cz = read(stride * c + 8) - z;
        requireValue(
            by * cz !== bz * cy || bz * cx !== bx * cz || bx * cy !== by * cx,
            'Degenerate buffer mesh triangle'
        );
    }
    requireValue(!used.includes(0), 'Unused buffer mesh vertex');
}

/** Quantizes once. Derived inspection data such as atlas labels are not channels. */
export function encodeBufferMesh(mesh: Mesh): BufferMesh {
    const { vertices, triangles } = checkMesh(mesh);
    const l = layout(vertices, triangles);
    const bytes = new Uint8Array(l.bytes);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < vertices; i++) {
        for (let j = 0; j < 3; j++) {
            view.setFloat32(i * stride + 4 * j, mesh.positions[i * 3 + j], true);
            view.setFloat32(i * stride + 12 + 4 * j, mesh.normals[i * 3 + j], true);
        }
        for (let j = 0; j < 2; j++)
            view.setFloat32(i * stride + 24 + 4 * j, mesh.uvs[i * 2 + j], true);
    }
    for (let i = 0; i < mesh.indices.length; i++) {
        if (l.width === 2) view.setUint16(l.start + i * 2, mesh.indices[i], true);
        else view.setUint32(l.start + i * 4, mesh.indices[i], true);
    }
    verify(view, l);
    return { kind: 'buffer', vertices, triangles, data: encodeChunks(bytes) };
}

function read(input: unknown) {
    const recipe = input as BufferMesh;
    fields(recipe, 'kind vertices triangles data independent modifiers');
    requireValue(recipe.kind === 'buffer', 'Expected a buffer mesh');
    requireValue(
        !Object.hasOwn(recipe, 'independent') || recipe.independent === true,
        'Invalid independent buffer flag'
    );
    const l = layout(recipe.vertices, recipe.triangles);
    try {
        validateChunks(recipe.data, l.bytes);
    } catch {
        throw new RangeError('Invalid buffer mesh encoding');
    }
    const view = new DataView(decodeChunks(recipe.data, l.bytes).buffer);
    verify(view, l);
    return { l, view, recipe };
}

export function validateBufferMesh(input: unknown): asserts input is BufferMesh {
    const { recipe, l } = read(input);
    estimateModifiers(l.estimate, recipe, recipe.modifiers === undefined ? [] : recipe.modifiers);
}

function unpack({ l, view }: ReturnType<typeof read>): Mesh {
    const { vertices, triangles } = l.estimate;
    const positions = new Array<number>(vertices * 3),
        normals = new Array<number>(vertices * 3),
        uvs = new Array<number>(vertices * 2);
    for (let i = 0; i < vertices; i++) {
        for (let j = 0; j < 3; j++) {
            positions[i * 3 + j] = view.getFloat32(i * stride + j * 4, true);
            normals[i * 3 + j] = view.getFloat32(i * stride + 12 + j * 4, true);
        }
        for (let j = 0; j < 2; j++) uvs[i * 2 + j] = view.getFloat32(i * stride + 24 + j * 4, true);
    }
    const index = indexReader(view, l),
        indices = new Array<number>(triangles * 3);
    for (let i = 0; i < indices.length; i++) indices[i] = index(i);
    return { positions, normals, uvs, indices };
}

/** Read the unmodified base. buildMesh evaluates the modifier stack instead. */
export function decodeBufferMesh(recipe: BufferMesh): Mesh {
    const data = read(recipe);
    estimateModifiers(
        data.l.estimate,
        recipe,
        recipe.modifiers === undefined ? [] : recipe.modifiers
    );
    return unpack(data);
}

/** Match copies only if both their position and authored normal coincide.
 * UV edits keep authored normals; geometry edits recompute them per group. */
export function planBufferMesh(recipe: BufferMesh) {
    const data = read(recipe);
    function create(): Surface {
        const { positions, normals, uvs, indices } = unpack(data);
        const first = new Map<string, number>(),
            seams = new Map<number, number>();
        if (!recipe.independent)
            for (let i = 0; i < positions.length; i += 3) {
                const key =
                    positions[i] +
                    ',' +
                    positions[i + 1] +
                    ',' +
                    positions[i + 2] +
                    ',' +
                    normals[i] +
                    ',' +
                    normals[i + 1] +
                    ',' +
                    normals[i + 2];
                const anchor = first.get(key);
                if (anchor === undefined) first.set(key, i / 3);
                else seams.set(i / 3, anchor);
            }
        return { positions, indices, uvs, seams, analytic: (_, index) => position(normals, index) };
    }
    return { estimate: data.l.estimate, create };
}
