import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject, emptyProject } from '../src/index.ts';
import { camera } from '../scripts/cycles/lighting.mjs';
import { describePose, renderStill } from '../scripts/still.mjs';
import { triangles } from '../scripts/cycles/geometry.mjs';
import { surface } from '../scripts/cycles/materials.mjs';

const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const options = { width: 160, height: 100 };
const observed = {
    scene: 'main',
    time: 0,
    camera: { matrix: [...matrix.slice(0, 14), 4, 1], fov: 48 },
    nodes: [
        { id: 'one', matrix },
        { id: 'two', matrix: [...matrix.slice(0, 12), 2, 0, 0, 1] },
    ],
};
async function panel() {
    const p = emptyProject();
    p.meshes.panel = { kind: 'box', size: [1, 1, 0.1] };
    p.materials.gold = { color: '#f29934', coat: 0.31, texture: 'brass' };
    p.textures.brass = {
        kind: 'finish',
        size: 64,
        colors: ['#912734', '#ffc456'],
        finish: { kind: 'brushed' },
    };
    p.scenes.main.nodes = {
        one: { mesh: 'panel', material: 'gold' },
        two: { mesh: 'panel', material: 'gold', position: [2, 0, 0] },
    };
    p.scenes.main.camera = { position: [1, 0.8, 4], target: [1, 0, 0] };
    return compileProject(p);
}

test('standalone scene uses angular camera projection, shared assets and corner frames for PBR', async () => {
    const project = await panel(),
        assets = new Map();
    const d = describePose(project, observed, options, (name, payload) =>
        assets.set(name, payload)
    );
    assert.deepEqual([...assets.keys()], ['t0base.png', 't0orm.png', 't0norm.png', 'g0.xml']);
    assert.equal(d.triangles, 24);
    assert.equal(d.instances, 2);
    assert.equal(d.materials, 1);
    assert.equal(d.xml.match(/g0.xml/g).length, 2);
    assert.ok(d.xml.includes('t0norm.png'));
    const number = (doc, key) =>
        doc
            .match(new RegExp(' ' + key + '="([^"]*)"'))[1]
            .split(' ')
            .map(Number);
    const geometry = assets.get('g0.xml');
    for (const [attr, length] of Object.entries({
        verts: 36,
        UV: 72,
        tangent: 108,
        tangent_sign: 36,
    })) {
        const values = number(geometry, attr);
        assert.equal(values.length, length);
        assert.ok(values.every(Number.isFinite));
    }
    const wide = camera(observed.camera, 160, 100);
    assert.ok(Math.abs(number(wide, 'fov')[0] - (48 * Math.PI) / 180) < 1e-8);
    assert.deepEqual(number(wide, 'matrix'), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 4, 1]);
    const tall = camera({ ...observed.camera, size: 8 }, 80, 160);
    assert.ok(tall.includes('camera_type="orthograph"'));
    assert.equal(number(tall, 'matrix')[0], 2);
    assert.equal(number(tall, 'matrix')[5], 2);
    const bad = structuredClone(project);
    bad.meshes.panel.draw.indices[1] = 1000000;
    assert.throws(() => describePose(bad, observed, options, () => {}), /triangle buffers/);
    const nonNumeric = structuredClone(observed);
    nonNumeric.nodes[1].matrix[13] = '"><include';
    assert.throws(() => describePose(project, nonNumeric, options, () => {}), /finite/);
    assert.throws(() => renderStill(project, { threads: 0 }), /threads/);
    assert.throws(() => renderStill(project, { device: '--device METAL' }), /device/);
    assert.throws(() => renderStill(project, { prefilter: 'fast' }), /prefilter/);
    assert.throws(
        () =>
            describePose(
                project,
                observed,
                { ...options, denoise: true, prefilter: 'fast" ' },
                () => {}
            ),
        /prefilter/
    );
    const quick = describePose(
        project,
        observed,
        { ...options, denoise: true, prefilter: 'fast' },
        () => {}
    ).xml;
    assert.match(quick, /denoiser_prefilter="fast"/);
    assert.throws(() => renderStill(project, { width: 8192, height: 8192 }), /megapixels/);
    assert.throws(() => renderStill(project, { exrOnly: 'false' }), /exrOnly/);
});
test('a posed UV tangent follows the turned surface, and transparent unlit materials stay transparent', () => {
    const mesh = {
        indices: [0, 1, 2],
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
        uvs: [0, 0, 1, 0, 0, 1],
        tangents: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
    };
    const payload = triangles(
        mesh,
        { positions: [0, 0, 0, 0, 1, 0, -1, 0, 0] },
        { normal: true },
        1
    );
    assert.match(payload, /tangent="0 1 0 0 1 0 0 1 0"/);
    assert.match(
        surface(1, { color: '#ffffff', unlit: true, opacity: 0.125 }),
        /mix_closure name="fade" fac="0.125"/
    );
});
test(
    'native pose to standalone CPU render',
    { skip: !process.env.CYCLES || !process.env.GODOT },
    async () => {
        const { png, report } = renderStill(await panel(), { ...options, samples: 2, threads: 2 });
        assert.equal(png.readUInt32BE(16), options.width);
        assert.equal(png.readUInt32BE(20), options.height);
        assert.ok(png.length > 1400);
        assert.equal(report.triangles, 24);
        assert.equal(report.instances, 2);
        assert.equal(report.scene, 'main');
        const linear = renderStill(await panel(), {
            ...options,
            samples: 2,
            threads: 2,
            exrOnly: true,
        });
        assert.equal(linear.png, null);
        assert.equal(linear.exr.readUInt32LE(0), 20000630);
        assert.equal(linear.report.outputBytes, linear.exr.length);
        const veil = await panel();
        veil.materials.gold = { color: '#fb3c05', opacity: 0.36, unlit: true };
        const glass = renderStill(veil, { ...options, samples: 1, threads: 2 });
        assert.ok(glass.png.length > 200);
        assert.notDeepEqual(glass.png, png);
    }
);
