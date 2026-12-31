import { scalar, vector } from './materials.mjs';
import { MeshoptTangents } from 'meshoptimizer/tangents';
import { cornerTangents } from '../../src/tangents.ts';

await MeshoptTangents.ready;

function numbers(values) {
    const list = new Array(values.length);
    for (let i = 0; i < list.length; i++) list[i] = scalar(values[i]);
    return list.join(' ');
}

// Format shared attributes once per used vertex. An unindexed (posed)
// tangent frame is already in corner order, including both sides of seams.
function attribute(count, ids, channels, pick) {
    const list = new Array(ids ? ids.length : count);
    const cache = list.length > count ? new Array(count) : null;
    for (let i = 0; i < list.length; i++) {
        const id = ids ? ids[i] : i;
        list[i] = cache ? (cache[id] ??= pick(id * channels)) : pick(id * channels);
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
        numbers(positions) +
        '" N="' +
        numbers(normals) +
        '" verts="' +
        numbers(indices) +
        '" nverts="' +
        '3 '.repeat(indices.length / 3).trim() +
        '"';
    if (texture) {
        body +=
            ' UV="' +
            attribute(
                n,
                indices,
                2,
                (i) => scalar(uvs[i] * scale) + ' ' + scalar(1 - uvs[i + 1] * scale)
            ) +
            '"';
        if (texture.normal) {
            if (!tangents || tangents.length !== 4 * n) throw new Error('Missing tangent frame');
            // Posed vertices no longer share the original rest basis. Keep
            // each corner separate here, as on a mirrored UV seam.
            const frames = pose.positions
                ? cornerTangents(MeshoptTangents, { positions, normals, uvs, indices })
                : tangents;
            const slots = pose.positions ? null : indices;
            const count = pose.positions ? indices.length : n;
            body +=
                ' tangent="' +
                attribute(
                    count,
                    slots,
                    4,
                    (i) =>
                        scalar(frames[i]) +
                        ' ' +
                        scalar(frames[i + 1]) +
                        ' ' +
                        scalar(frames[i + 2])
                ) +
                '"';
            body +=
                ' tangent_sign="' + attribute(count, slots, 4, (i) => scalar(-frames[i + 3])) + '"';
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
