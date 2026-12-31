// In a scene with no active drivers the pose is the authored transform tree.
// Work at the same precision as the single-precision player. Keep native
// Godot as the reference for differential tests and every other scene.
const f = Math.fround;
const origin = [0, 0, 0];
const one = [1, 1, 1];
const stageFields = new Set(['nodes', 'channels', 'camera', 'environment']);
const partFields = new Set([
    'id',
    'parent',
    'mesh',
    'material',
    'position',
    'rotation',
    'scale',
    'hidden',
    'phaseIndex',
    'light',
]);
const cameraFields = new Set(['position', 'target', 'fov', 'orthographic']);

function known(value, fields) {
    return Object.keys(value).every((key) => fields.has(key));
}

// A compiled Euler rotation uses the same YXZ order as the GLB exporter.
// Expand directly into a column-major matrix, scaling each local axis.
function products(a, b, c, d) {
    return f(f(a * b) - f(c * d));
}
function local({ position = origin, rotation = origin, scale = one }) {
    const [x, y, z] = rotation.map(f);
    const sx = f(Math.sin(x)),
        sy = f(Math.sin(y)),
        sz = f(Math.sin(z));
    const cx = f(Math.cos(x)),
        cy = f(Math.cos(y)),
        cz = f(Math.cos(z));
    const a = f(sx * sy),
        b = f(sx * cy);
    const m = [
        products(cy, cz, -a, sz),
        f(cx * sz),
        products(b, sz, sy, cz),
        0,
        products(a, cz, cy, sz),
        f(cx * cz),
        products(b, cz, -sy, sz),
        0,
        f(cx * sy),
        -sx,
        f(cx * cy),
        0,
        ...position.map(f),
        1,
    ];
    for (let i = 0; i < 12; i++) m[i] = f(m[i] * f(scale[i >> 2]));
    return m;
}

function sum(a, x, b, y, c, z) {
    return f(f(f(a * x) + f(b * y)) + f(c * z));
}
function compose(parent, m) {
    for (let j = 0; j <= 12; j += 4) {
        const x = m[j],
            y = m[j + 1],
            z = m[j + 2];
        for (let i = 0; i < 3; i++) {
            const v = sum(parent[i], x, parent[4 + i], y, parent[8 + i], z);
            m[j + i] = j === 12 ? f(v + parent[12 + i]) : v;
        }
    }
}

function dot(a, b) {
    return sum(a[0], b[0], a[1], b[1], a[2], b[2]);
}
function unit(v) {
    const length = f(Math.sqrt(dot(v, v)));
    return v.map((x) => f(x / length));
}
function cross([x, y, z], [u, v, w]) {
    return [products(y, w, z, v), products(z, u, x, w), products(x, v, y, u)];
}
function subtract(v, axis, distance) {
    return v.map((x, i) => f(x - f(axis[i] * distance)));
}

function orthonormal(x, y, z) {
    const right = unit(x);
    const up = unit(subtract(y, right, dot(right, y)));
    const back = unit(subtract(subtract(z, right, dot(right, z)), up, dot(up, z)));
    return [right, up, back];
}

// A look-at camera restores its scale through a YXZ decomposition. Camera3D
// then removes scale from the global basis. Retain both rounding steps so a
// static still and the reference player project onto the same pixels.
// https://github.com/godotengine/godot/blob/4.7.2-stable/scene/3d/node_3d.cpp
function view(camera) {
    const p = camera.position.map(f),
        d = p.map((v, i) => f(v - f(camera.target[i])));
    if (dot(d, d) < 0.00001 || d.every((v, i) => Math.abs(v) <= 1e-5 * Math.max(1, Math.abs(p[i]))))
        return;
    const z = unit(d);
    // Hand polar views to the player before the up-axis change or gimbal lock.
    if (Math.abs(z[1]) >= 0.999) return;
    const x = unit(cross([0, 1, 0], z));
    const [r, u, b] = orthonormal(x, cross(z, x), z);
    const rotation = [Math.asin(-b[1]), Math.atan2(b[0], b[2]), Math.atan2(r[1], u[1])];
    const m = local({ rotation });
    const [right, up, back] = orthonormal(m.slice(0, 3), m.slice(4, 7), m.slice(8, 11));
    return {
        matrix: [...right, 0, ...up, 0, ...back, 0, ...p, 1],
        fov: camera.orthographic ? 75 : f(camera.fov ?? 55),
        ...(camera.orthographic && { size: f(camera.orthographic) }),
    };
}

/** For validated compiled data only. Any unknown command, driver or channel
 * routes the entire pose to the player, including descendants and camera. */
export function staticPose(project, config) {
    if (config.take !== undefined) return;
    const { scene, time } = config;
    const stage = project.scenes[scene];
    if (!known(stage, stageFields) || stage.channels.length || !known(stage.camera, cameraFields))
        return;
    if (
        stage.nodes.some(
            (n) => !known(n, partFields) || (n.material && project.materials[n.material].water)
        )
    )
        return;
    const camera = view(stage.camera);
    if (!camera) return;
    const nodes = [],
        transforms = new Map();
    for (const n of stage.nodes) {
        if (n.hidden) continue;
        // Parents always precede descendants. Hidden branches stay absent.
        const parent = transforms.get(n.parent);
        if (n.parent && !parent) continue;
        const matrix = local(n);
        if (parent) compose(parent, matrix);
        if (!matrix.every(Number.isFinite)) return;
        transforms.set(n.id, matrix);
        nodes.push({ id: n.id, matrix });
    }
    return { scene, time, camera, nodes };
}
