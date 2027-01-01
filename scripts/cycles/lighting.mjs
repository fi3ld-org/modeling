import { scalar, vector, lightColor } from './materials.mjs';
import { world } from './sky.mjs';

const radians = Math.PI / 180;
function cross([x, y, z], [a, b, c]) {
    return [y * c - z * b, z * a - x * c, x * b - y * a];
}
function unit(v) {
    const length = Math.hypot(...v);
    return v.map((t) => t / length);
}
function facing(direction, center = [0, 0, 0], roll = 0) {
    const z = unit(direction);
    const x = unit(cross(Math.abs(z[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0], z));
    const y = cross(z, x);
    const c = Math.cos(roll * radians),
        s = Math.sin(roll * radians);
    const right = x.map((v, i) => c * v + s * y[i]),
        up = cross(z, right);
    return [...right, 0, ...up, 0, ...z, 0, ...center, 1];
}

export function camera({ matrix, fov, size }, width, height, aperture = 0, focus) {
    if (matrix.length !== 16) throw new Error('Invalid camera transform');
    if (
        !Number.isFinite(aperture) ||
        aperture < 0 ||
        aperture > 1000 ||
        ((aperture !== 0 || focus !== undefined) &&
            (!Number.isFinite(focus) || focus <= 0 || focus > 100000 || aperture === 0))
    )
        throw new Error('Use aperture radius with a positive focus distance');
    const lens =
        aperture > 0
            ? ' aperturesize="' + scalar(aperture) + '" focaldistance="' + scalar(focus) + '"'
            : '';
    const basis = matrix.slice();
    // Godot points down -Z. Cycles uses +Z and expresses its field of
    // view across the smaller image dimension.
    const short = Math.min(1, width / height);
    for (let i = 8; i < 11; i++) basis[i] *= -1;
    const angle = 2 * Math.atan(Math.tan((fov * radians) / 2) * short);
    if (size !== undefined) for (let j = 0; j < 8; j++) basis[j] *= 0.5 * size * short;
    const settings =
        size !== undefined
            ? 'camera_type="orthograph"'
            : 'camera_type="perspective" fov="' + scalar(angle) + '"';
    return (
        '<transform matrix="' +
        vector(basis) +
        '"><camera width="' +
        scalar(width) +
        '" height="' +
        scalar(height) +
        '" ' +
        settings +
        lens +
        '/></transform>'
    );
}

function lamp(matrix, kind, color, energy, options = '') {
    return (
        '<state shader="lum"><transform matrix="' +
        vector(matrix) +
        '"><light light_type="' +
        kind +
        '" strength="' +
        lightColor(color, energy) +
        '" ' +
        options +
        ' use_mis="true"/></transform></state>'
    );
}
export function pointLamp(node, light) {
    const c = node.matrix.slice(12, 15);
    const r = Math.min(light.range * 0.025, 0.2);
    if (light.spot !== undefined)
        return lamp(
            facing(node.matrix.slice(8, 11), c),
            'spot',
            light.color,
            light.energy * 4 * Math.PI,
            'radius="' +
                scalar(r) +
                '" spot_angle="' +
                scalar(2 * light.spot * radians) +
                '" spot_smooth="' +
                scalar(Math.min(1, 0.25 * (light.edge ?? 1))) +
                '"'
        );
    return lamp(
        facing([0, 0, 1], c),
        'point',
        light.color,
        light.energy * 4 * Math.PI,
        'radius="' + scalar(r) + '"'
    );
}

export function lights(env, center, span, panoramas, asset) {
    let body = world(env, panoramas, asset);
    body +=
        '<shader name="lum"><emission name="e" color="1 1 1" strength="1"/><connect from="e emission" to="output surface"/></shader>';
    body += '<light light_type="background" strength="1 1 1" use_mis="true"/>';
    const direction = (env.direction ?? [-0.5, -0.75, -0.48]).map((t) => -t);
    if (env.energy !== 0)
        body += lamp(
            facing(direction),
            'sun',
            env.sun ?? '#ffe7c0',
            env.energy ?? 1.5,
            'angle="0.07" cast_shadow="' + (env.shadows !== false) + '"'
        );
    // Keep apparent sizes stable as a subject or camera changes scale.
    for (const light of env.softboxes ?? []) {
        const z = unit(light.direction);
        const d = span * 3;
        const origin = center.map((v, i) => v + d * z[i]);
        const [u, v] = light.size.map((a) => 2 * d * Math.tan((Math.min(a, 158) * radians) / 2));
        body += lamp(
            facing(z, origin, light.roll),
            'area',
            light.color,
            Math.PI * u * v * light.energy,
            'sizeu="' + scalar(u) + '" sizev="' + scalar(v) + '"'
        );
    }
    return body;
}
