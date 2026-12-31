import { takeSummaries } from '../src/take.ts';

const hz = 60;
const maxSeconds = 240;

function fields(value, names, name) {
    if (
        !value ||
        typeof value !== 'object' ||
        Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).some((k) => !names.includes(k))
    )
        throw new Error('Invalid movie ' + name);
}

function point(v) {
    return (
        Array.isArray(v) &&
        v.length === 3 &&
        [0, 1, 2].every((i) => Number.isFinite(v[i]) && Math.abs(v[i]) <= 10000)
    );
}

// Bound the distance for the whole linear segment, including between frames.
// Opposite view directions with the same pivot must use an intermediate key.
function view(keys) {
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > 128)
        throw new Error('Choose 1 to 128 movie camera keys');
    let last = -1;
    let previous;
    for (const key of keys) {
        fields(key, ['time', 'position', 'target', 'fov'], 'camera key');
        const { time, position, target, fov } = key;
        if (
            !Number.isFinite(time) ||
            time < 0 ||
            time <= last ||
            time > maxSeconds ||
            !point(position) ||
            !point(target) ||
            (fov === undefined) !== (keys[0].fov === undefined) ||
            (fov !== undefined && (!Number.isFinite(fov) || fov < 5 || fov > 145))
        )
            throw new Error('Use increasing camera times, bounded points and consistent FOV keys');
        const arm = position.map((n, i) => n - target[i]);
        const a = previous ?? arm;
        const delta = arm.map((n, i) => n - a[i]);
        const dot = (v, w) => v.reduce((sum, n, i) => sum + n * w[i], 0);
        const t = Math.max(0, Math.min(1, -dot(a, delta) / (dot(delta, delta) || 1)));
        if (Math.hypot(...a.map((n, i) => n + t * delta[i])) < 0.0032)
            throw new Error('Movie camera and target must stay apart');
        previous = arm;
        last = time;
    }
    return keys;
}

/** Output instants occupy [start, start + length). Sample the closest physics
 * tick independently for every frame, so e.g. 24 fps never accrues drift. */
export function moviePlan(project, options = {}) {
    fields(
        options,
        ['scene', 'take', 'start', 'length', 'fps', 'width', 'height', 'camera'],
        'options'
    );
    const { take, start = 0, fps = 24, width = 1280, height = 720, camera } = options;
    if (!Number.isInteger(fps) || fps < 1 || fps > hz)
        throw new Error('Use 1 to 60 whole frames per second');
    if (
        [width, height].some((n) => !Number.isInteger(n) || n < 16 || n > 4096) ||
        width * height > 4096 * 2160
    )
        throw new Error('Use 16 to 4096 pixels per side, up to 4096 × 2160 pixels total');
    let scene = options.scene ?? project.entry;
    let steps = hz * maxSeconds;
    if (take !== undefined) {
        if (options.scene !== undefined) throw new Error('A saved take sets the movie scene');
        const target = takeSummaries(project.takes ?? {}).find((item) => item.id === take);
        if (!target) throw new Error('Choose a saved movie take');
        scene = target.scene;
        steps = target.steps;
    } else if (
        options.scene === null ||
        typeof scene !== 'string' ||
        !Object.hasOwn(project.scenes, scene)
    )
        throw new Error('Unknown movie scene');
    if (!Number.isFinite(start) || start < 0 || start >= steps / hz)
        throw new Error('Movie start must be inside the timeline');
    const available = steps / hz - start;
    const length =
        options.length === undefined ? (take ? available : Math.min(3, available)) : options.length;
    if (!Number.isFinite(length) || length <= 0 || length > available + 1e-10)
        throw new Error('Movie length exceeds the scene or take duration');
    const count = Math.max(1, Math.ceil(length * fps - 1e-10));
    if (count > 14400 || width * height * count > 1_200_000_000)
        throw new Error('Movie pixel budget exceeded. Reduce length, fps or dimensions');
    const ticks = Array.from({ length: count }, (_, i) =>
        Math.min(steps, Math.floor(start * hz + (i * hz) / fps + 0.5 + 1e-10))
    );
    return {
        scene,
        ...(take && { take }),
        width,
        height,
        hz,
        fps,
        start,
        length,
        ticks,
        ...(camera !== undefined && { camera: view(camera) }),
    };
}
