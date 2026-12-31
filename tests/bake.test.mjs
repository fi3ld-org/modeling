import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { bakeSurface, validateBakeOptions } from '../src/pbr/bake/index.ts';
import { encodeRaster, decodeRaster } from '../src/pbr/raster/index.ts';
import { compileProject } from '../src/compile.ts';
import { emptyProject, readProject } from '../src/project.ts';
import { exportGlb } from '../src/gltf.ts';
import { buildMesh } from '../src/geometry/index.ts';

const opts = { size: 64, maxDistance: 1 };
const flat = [128, 128, 255];
const unit = (vector) => vector.map((n) => n / Math.hypot(...vector));
const texel = (rgb, x, y) => Array.from(rgb.subarray(3 * (y * 64 + x), 3 * (y * 64 + x + 1)));

function plane(z = 0, dx = 0, dy = 0) {
    const n = unit([-dx, -dy, 1]);
    return {
        positions: [0, 0, z, 1, 0, z + dx, 1, 1, z + dx + dy, 0, 1, z + dy],
        indices: [0, 1, 2, 0, 2, 3],
        normals: [...n, ...n, ...n, ...n],
        uvs: [0, 0, 1, 0, 1, 1, 0, 1],
    };
}

function join(...meshes) {
    const out = { positions: [], indices: [], normals: [], uvs: [] };
    for (const mesh of meshes) {
        const offset = out.positions.length / 3;
        out.indices.push(...mesh.indices.map((i) => i + offset));
        for (const key of ['positions', 'normals', 'uvs']) out[key].push(...mesh[key]);
    }
    return out;
}

test('flat round trip has exact neutral normals and no overlap on the shared diagonal', async () => {
    const low = plane();
    const { maps, diagnostics: d } = await bakeSurface(low, low, {
        ...opts,
        ao: { samples: 8, radius: 1 },
        color: '#a55226',
    });
    assert.deepEqual(decodeRaster(encodeRaster(maps)), maps);
    assert.equal(d.occupied, 4096);
    assert.equal(d.hits, 4096);
    assert.equal(d.coverage, 1);
    assert.equal(d.occupancy, 1);
    for (const key of [
        'overlaps',
        'flipped',
        'missed',
        'dilated',
        'degenerateUV',
        'meanAngle',
        'maxDistance',
    ])
        assert.equal(d[key], 0);
    assert.deepEqual(d.example.pixel, [0, 0]);
    assert.deepEqual(d.example.normal, flat);
    assert.equal(d.example.distance, 0);
    assert.ok(maps.normal.every((x, i) => x === flat[i % 3]));
    assert.ok(maps.orm.every((x, i) => i % 3 || x === 255));
    assert.deepEqual(texel(maps.base, 43, 17), [165, 82, 38]);
    assert.deepEqual(low, plane());
});

test('two-sided projection picks the nearest compatible surface, reporting holes and reversed faces separately', async () => {
    const low = plane(),
        behind = plane(-0.15, 0.1);
    const reversed = plane(0.01);
    reversed.indices.reverse();
    const first = await bakeSurface(low, join(reversed, behind), opts);
    const second = await bakeSurface(low, join(plane(0.4), behind), opts);
    assert.equal(first.diagnostics.hits, 4096);
    assert.deepEqual(first.maps, second.maps);
    assert.equal(first.diagnostics.flipped, 0);
    assert.ok(Math.abs(first.diagnostics.meanDistance - 0.1) < 1e-6);
    assert.ok(first.diagnostics.meanAngle > 5 && first.diagnostics.maxAngle < 6);
    assert.ok(texel(first.maps.normal, 32, 32)[0] < 128);

    const inside = await bakeSurface(low, reversed, opts);
    assert.equal(inside.diagnostics.flipped, 4096);
    assert.equal(inside.diagnostics.missed, 0);
    assert.equal(inside.diagnostics.example, undefined);
    const none = await bakeSurface(low, plane(1.5), opts);
    assert.equal(none.diagnostics.missed, 4096);
    assert.equal(none.diagnostics.coverage, 0);
    assert.deepEqual(texel(none.maps.normal, 0, 0), flat);
});

test('overlapping UV claims are counted once, ambiguous and missed texels never receive dilation', async () => {
    const half = plane();
    half.uvs = half.uvs.map((v, i) => (i % 2 ? v : v / 2));
    const degenerate = plane();
    degenerate.uvs.fill(0);
    const result = await bakeSurface(join(plane(), half, half, degenerate), plane(0.1, 0.2), opts);
    const d = result.diagnostics;
    assert.equal(d.degenerateUV, 2);
    assert.equal(d.overlaps, 2048);
    assert.equal(d.hits, 2048);
    assert.equal(d.occupied, 4096);
    assert.equal(d.dilated, 0);
    assert.equal(d.coverage, 0.5);
    assert.deepEqual(texel(result.maps.normal, 31, 10), flat);
    assert.notDeepEqual(texel(result.maps.normal, 32, 10), flat);

    const inset = plane(),
        partial = plane(0.1, 0.2);
    inset.uvs = inset.uvs.map((v) => v / 2 + 0.25);
    partial.positions = partial.positions.map((v, i) => (i % 3 === 0 ? v / 2 : v));
    partial.normals = plane(0.1, 0.4).normals;
    const { maps, diagnostics: pad } = await bakeSurface(inset, partial, opts);
    assert.equal(pad.occupancy, 0.25);
    assert.equal(pad.missed, 512);
    assert.equal(pad.hits, 512);
    // The full two-pixel perimeter grows around both corners but stops
    // at the 2 x 32 strip of occupied, missed texels along the right.
    assert.equal(pad.dilated, 20 * 36 - 16 * 32 - 2 * 32);
    assert.deepEqual(texel(maps.normal, 14, 14), texel(maps.normal, 16, 16));
    assert.notDeepEqual(texel(maps.normal, 14, 14), flat);
    assert.deepEqual(texel(maps.normal, 13, 16), flat);
    assert.deepEqual(texel(maps.normal, 32, 16), flat);
    const off = await bakeSurface(inset, partial, { ...opts, dilation: 0 });
    assert.equal(off.diagnostics.dilated, 0);
});

test('AO respects radius and multiplies only ambient visibility without modifying the underlay', async () => {
    const underlay = {
        size: 64,
        base: Buffer.alloc(4096 * 3, 98),
        orm: Buffer.alloc(4096 * 3, 203),
    };
    const low = plane(),
        high = join(low, plane(0.05));
    const run = (radius) =>
        bakeSurface(low, high, { ...opts, ao: { samples: 12, radius } }, underlay);
    const open = await run(0.01),
        shadow = await run(0.25);
    assert.deepEqual(shadow, await run(0.25));
    assert.deepEqual(texel(open.maps.orm, 32, 32), [203, 203, 203]);
    assert.deepEqual(texel(shadow.maps.orm, 32, 32), [0, 203, 203]);
    assert.deepEqual(texel(shadow.maps.base, 32, 32), [98, 98, 98]);
    assert.ok(shadow.diagnostics.rays <= 262144 && shadow.diagnostics.work <= 2 ** 25);
    shadow.maps.base.fill(0);
    assert.ok(underlay.base.every((x) => x === 98));
    assert.ok(underlay.orm.every((x) => x === 203));
});

function exportedFrame(glb) {
    const data = Buffer.from(glb);
    const end = 20 + data.readUInt32LE(12);
    const doc = JSON.parse(data.subarray(20, end).toString());
    const view = (i) => {
        const v = doc.bufferViews[i],
            start = end + 8 + v.byteOffset;
        return data.subarray(start, start + v.byteLength);
    };
    const attr = doc.meshes[0].primitives[0].attributes;
    const t = view(doc.accessors[attr.TANGENT].bufferView);
    const texture = doc.textures[doc.materials[0].normalTexture.index];
    const png = view(doc.images[texture.source].bufferView);
    assert.equal(png.subarray(37, 41).toString(), 'IDAT');
    const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    return {
        tangent: [0, 4, 8, 12].map((offset) => t.readFloatLE(offset)),
        normal: Array.from(rows.subarray(1, 4)),
    };
}

test('the exported GLB tangent sign and embedded normal PNG recover the high plane across mirrored UV charts', async () => {
    const high = plane(0.1, 0.24, -0.32);
    for (const [u, v] of [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
    ]) {
        const low = plane();
        low.uvs = low.uvs.map((x, i) => ((i % 2 ? v : u) > 0 ? x : 1 - x));
        const { maps, diagnostics } = await bakeSurface(low, high, opts);
        assert.equal(diagnostics.hits, 4096);
        const p = emptyProject();
        const { positions, indices, uvs } = low;
        p.meshes.low = { kind: 'mesh', positions, indices, uvs };
        p.textures.relief = { kind: 'raster', ...encodeRaster(maps) };
        p.materials.coat = { color: '#ffffff', texture: 'relief' };
        p.scenes.main.nodes.panel = { mesh: 'low', material: 'coat' };
        const project = await compileProject(readProject(JSON.stringify(p)));
        const {
            tangent: [tx, ty, tz, w],
            normal,
        } = exportedFrame(exportGlb(project));
        assert.equal(tz, 0);
        assert.equal(w, u * v);
        assert.deepEqual(normal, diagnostics.example.normal);
        const [x, y, z] = normal.map((k) => k / 127.5 - 1);
        const world = unit([tx * x - ty * w * y, ty * x + tx * w * y, z]);
        for (let i = 0; i < 3; i++) assert.ok(Math.abs(world[i] - high.normals[i]) < 0.005);
    }
});

test('a rotated rippled surface transfers signed detail from 32768 triangles onto two', async (context) => {
    const side = 128;
    const high = { positions: [], indices: [], normals: [], uvs: [] };
    const low = plane();
    const rotate = (x, y, z) => [0.6 * x + 0.8 * z, y, -0.8 * x + 0.6 * z];
    low.positions = [];
    low.normals = [];
    for (let i = 0; i < low.uvs.length; i += 2) {
        low.positions.push(...rotate(low.uvs[i], low.uvs[i + 1], 0));
        low.normals.push(...rotate(0, 0, 1));
    }
    const a = 4 * Math.PI,
        b = 6 * Math.PI,
        amp = 0.03;
    const slope = (x, y) =>
        unit([
            amp * a * Math.sin(a * x) * Math.sin(b * y),
            -amp * b * Math.cos(a * x) * Math.cos(b * y),
            1,
        ]);
    for (let j = 0; j <= side; j++)
        for (let i = 0; i <= side; i++) {
            const x = i / side,
                y = j / side;
            high.positions.push(...rotate(x, y, amp * Math.cos(a * x) * Math.sin(b * y)));
            high.normals.push(...rotate(...slope(x, y)));
            high.uvs.push(x, y);
            const k = j * (side + 1) + i;
            if (j < side && i < side)
                high.indices.push(k, k + 1, k + side + 2, k, k + side + 2, k + side + 1);
        }
    const { diagnostics: d, maps } = await bakeSurface(low, high, { ...opts, maxDistance: 0.04 });
    assert.equal(d.coverage, 1);
    assert.ok(d.maxAngle > 25 && d.maxDistance <= 0.031);
    let total = 0,
        max = 0;
    for (let j = 0; j < 64; j++)
        for (let i = 0; i < 64; i++) {
            const want = slope((i + 0.5) / 64, (j + 0.5) / 64);
            const got = unit(texel(maps.normal, i, j).map((x) => x / 127.5 - 1));
            const cos = want.reduce((sum, n, k) => sum + n * got[k], 0);
            const degrees = (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
            max = Math.max(max, degrees);
            total += degrees;
        }
    context.diagnostic(
        JSON.stringify({
            hits: d.hits,
            rays: d.rays,
            work: d.work,
            meanError: total / d.hits,
            maxError: max,
        })
    );
    assert.ok(total / d.hits < 0.2 && max < 0.4);
});

test('packed sphere charts keep a neutral frame through seams and poles on a denser sphere', async () => {
    const sphere = { kind: 'sphere', radius: 1 };
    const low = buildMesh({
        ...sphere,
        segments: 24,
        modifiers: [{ kind: 'packUV', source: 'box', padding: 0.02 }],
    });
    const high = buildMesh({ ...sphere, segments: 96 });
    const { maps, diagnostics: d } = await bakeSurface(low, high, { maxDistance: 0.05 });
    assert.equal(maps.size, 128);
    assert.equal(d.coverage, 1);
    assert.ok(d.occupancy > 0.3 && d.occupancy < 1);
    assert.ok(d.dilated > 0);
    assert.ok(d.maxDistance > 0 && d.maxDistance < 0.02);
    assert.ok(maps.normal.every((x, i) => x === flat[i % 3]));
});

test('bounds inputs and rejects unsafe credits, broken charts, oversized work, and cancellation', async () => {
    const mesh = plane();
    for (const extra of [
        { size: 32 },
        { size: 512 },
        { maxDistance: 0 },
        { maxDistance: NaN },
        { dilation: 1.5 },
        { dilation: 17 },
        { credit: 'https://reject.invalid' },
        { color: 'blue' },
        { random: 1 },
        { ao: null },
        { ao: { samples: 1, radius: Infinity } },
        { ao: { samples: 17, radius: 1 } },
        { ao: { samples: 2, radius: 1, foo: 1 } },
    ])
        assert.throws(() => validateBakeOptions({ ...opts, ...extra }));
    for (const uv of [1.01, -0.01, Infinity, NaN]) {
        const bad = plane();
        bad.uvs[1] = uv;
        await assert.rejects(bakeSurface(bad, mesh, opts));
    }
    const bad = plane();
    bad.uvs.fill(0);
    await assert.rejects(bakeSurface(bad, mesh, opts), /texel/);
    const collapsed = plane();
    collapsed.positions.fill(1);
    await assert.rejects(bakeSurface(collapsed, mesh, opts), /degenerate/);
    await assert.rejects(bakeSurface(mesh, collapsed, opts), /egenerate/);
    const overlap = { ...mesh, indices: Array(40).fill(mesh.indices).flat() };
    await assert.rejects(bakeSurface(overlap, mesh, { ...opts, size: 256 }), /UV work budget/);
    await assert.rejects(
        bakeSurface(mesh, mesh, { ...opts, size: 256, ao: { samples: 3, radius: 1 } }),
        /ray budget/
    );
    await assert.rejects(
        bakeSurface(mesh, mesh, opts, { size: 64, base: new Uint8Array(100) }),
        /underlay bytes/
    );
    await assert.rejects(bakeSurface(mesh, mesh, opts, undefined, AbortSignal.abort()), {
        name: 'AbortError',
    });
});
