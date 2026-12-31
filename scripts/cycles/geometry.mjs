import { scalar, vector } from './materials.mjs';
import { MeshoptTangents } from 'meshoptimizer/tangents';
import { cornerTangents } from '../../src/tangents.ts';

await MeshoptTangents.ready;

function attribute(values, ids, channels, pick) {
    const list = [];
    for (let i = 0; i < ids.length; i++) {
        const start = ids[i] * channels;
        pick(list, values, start);
    }
    return list.join(' ');
}

// Cycles' native reader consumes normals per position and UV frames per
// face corner. Validate lengths before handing any arrays to native code.
export function triangles(mesh, pose, texture, scale) {
    const { indices, uvs, tangents } = mesh;
    const positions = pose.positions ?? mesh.positions;
    const normals = pose.normals ?? mesh.normals;
    const n = positions.length / 3;
    if (
        !Number.isInteger(n) ||
        positions.length !== mesh.positions.length ||
        normals.length !== positions.length ||
        uvs.length !== 2 * n ||
        !indices.length ||
        indices.length % 3 ||
        indices.some((i) => !Number.isInteger(i) || i < 0 || i >= n)
    )
        throw new Error('Invalid triangle buffers for still');
    let body =
        '<mesh P="' +
        vector(positions) +
        '" N="' +
        vector(normals) +
        '" verts="' +
        vector(indices) +
        '" nverts="' +
        '3 '.repeat(indices.length / 3).trim() +
        '"';
    if (texture) {
        body +=
            ' UV="' +
            attribute(uvs, indices, 2, (out, uv, i) =>
                out.push(scalar(uv[i] * scale), scalar(1 - uv[i + 1] * scale))
            ) +
            '"';
        if (texture.normal) {
            if (!tangents || tangents.length !== 4 * n) throw new Error('Missing tangent frame');
            // Posed vertices no longer share the original rest basis. Keep
            // each corner separate here, as on a mirrored UV seam.
            const frames = pose.positions
                ? cornerTangents(MeshoptTangents, { positions, normals, uvs, indices })
                : tangents;
            const slots = pose.positions ? Uint32Array.from(indices, (_, i) => i) : indices;
            body +=
                ' tangent="' +
                attribute(frames, slots, 4, (out, t, i) =>
                    out.push(scalar(t[i]), scalar(t[i + 1]), scalar(t[i + 2]))
                ) +
                '"';
            body +=
                ' tangent_sign="' +
                attribute(frames, slots, 4, (out, t, i) => out.push(scalar(-t[i + 3]))) +
                '"';
        }
    }
    return body + '/>';
}

export function instanceWriter(asset) {
    const files = new Map();
    let count = 0;
    return function instance(key, mesh, pose, material, texture, id) {
        if (pose.matrix.length !== 16) throw new Error('Invalid still transform');
        const scale = material.uvScale ?? 1;
        // Repeated objects share a geometry description on disk. A posed mesh
        // belongs only to its particular instance.
        const token = JSON.stringify([key, !!texture, !!texture?.normal, scale]);
        let name = pose.positions ? undefined : files.get(token);
        if (!name) {
            name = 'g' + count++ + '.xml';
            const payload = '<cycles>' + triangles(mesh, pose, texture, scale) + '</cycles>';
            asset(name, payload);
            if (!pose.positions) files.set(token, name);
        }
        return (
            '<state interpolation="smooth" shader="m' +
            scalar(id) +
            '"><transform matrix="' +
            vector(pose.matrix) +
            '"><include src="' +
            name +
            '"/></transform></state>'
        );
    };
}
