import assert from 'node:assert/strict';
import test from 'node:test';
import { compileProject, emptyProject, encodePanorama } from '../src/index.ts';
import { poseProject, stillPose } from '../scripts/pose.mjs';
import { describePose, renderStill } from '../scripts/still.mjs';
import { readFrame } from '../scripts/cycles/exr.mjs';

const n = 64;
const frame = { width: n, height: n };
const cpu = { skip: !process.env.CYCLES };

// A continuous signal with a known integral and known signs on all three
// axes. In linear RGB each sample stores 1 + direction / 2, above SDR white.
function fixture() {
    const p = emptyProject();
    const width = 128,
        height = 64;
    const rgbe = new Uint8Array(4 * width * height);
    for (let y = 0; y < height; y++) {
        const pitch = (Math.PI * (y + 0.5)) / height;
        const r = 64 * Math.sin(pitch);
        for (let x = 0; x < width; x++) {
            const yaw = (2 * Math.PI * (x + 0.5)) / width;
            rgbe.set(
                [
                    Math.round(128 + r * Math.sin(yaw)),
                    Math.round(128 + 64 * Math.cos(pitch)),
                    Math.round(128 - r * Math.cos(yaw)),
                    129,
                ],
                4 * (y * width + x)
            );
        }
    }
    p.panoramas = {
        aurora: encodePanorama({ width, height, rgbe, credit: 'Synthetic "profile" <sample>' }),
    };
    p.scenes.main.camera = { position: [0, 0, 3], target: [0, 0, 0], fov: 90 };
    p.scenes.main.environment = { panorama: 'aurora', energy: 0, exposure: 1, fill: 1 };
    return p;
}

test('the private world image is selected by ID without exporting identifiers or credits to Cycles', async () => {
    const p = fixture();
    const width = 1024,
        height = 512;
    const rgbe = new Uint8Array(4 * width * height);
    rgbe.set([2, 2, 4, 0, 128, 64, 32, 129, 255, 1, 0, 255, 0, 1, 2, 145]);
    p.panoramas.cold = encodePanorama({ width, height, rgbe, credit: 'Synthetic <probe>' });
    p.scenes.main.environment.panorama = 'cold';
    const project = await compileProject(p);
    const { pose } = stillPose(project, frame);
    const files = new Map();
    const { xml } = describePose(project, pose, frame, (name, bytes) => files.set(name, bytes));
    assert.deepEqual([...files.keys()], ['sky.hdr']);
    assert.match(xml, /environment_texture .*filename="sky\.hdr"/);
    assert.doesNotMatch(xml, /cold|aurora|Synthetic|<probe>|include|osl_shader/);
    const bytes = files.get('sky.hdr');
    const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 512 +X 1024\n';
    assert.equal(bytes.subarray(0, header.length).toString(), header);
    const block = 4 + 4 * 8 * 129;
    assert.equal(bytes.length, header.length + height * block);
    for (const y of [0, height - 1]) {
        const i = header.length + y * block;
        assert.equal(bytes.readUInt32BE(i), 0x02020400);
        for (let j = 0; j < 4 * 8; j++) assert.equal(bytes[i + 4 + j * 129], 128);
    }
    const pixel = (x) => [0, 1, 2, 3].map((c) => bytes[header.length + 5 + 8 * 129 * c + x]);
    assert.deepEqual(pixel(1), [128, 64, 32, 129]);
    assert.deepEqual(pixel(2), [255, 255, 0, 144]);
    assert.deepEqual(pixel(3), [0, 2, 4, 144]);
    assert.deepEqual(project.panoramas.cold, p.panoramas.cold);
});

test('reject invalid probes or controls before emitting any assets', async () => {
    const project = await compileProject(fixture());
    const { pose } = stillPose(project, frame);
    const env = project.scenes.main.environment;
    let writes = 0;
    for (const bad of [
        { panorama: 'missing' },
        { panorama: '__proto__' },
        { panorama: '../probe.hdr' },
        { skyRotation: '0" filename="x' },
        { skyEnergy: Infinity },
        { skyEnergy: 33 },
        { skyFill: -1 },
    ]) {
        project.scenes.main.environment = { ...env, ...bad };
        assert.throws(() => describePose(project, pose, frame, () => writes++), /ID|panorama|sky/);
    }
    project.scenes.main.environment = env;
    project.panoramas.aurora.data.pop();
    assert.throws(() => describePose(project, pose, frame, () => writes++), /chunk/);
    assert.equal(writes, 0);
});

test('headless replay omits probe references across cues but stills keep the authored sky', async () => {
    const p = fixture();
    p.scenes.second = structuredClone(p.scenes.main);
    Object.assign(p.scenes.second.environment, { gravity: 1.75, skyEnergy: 3, skyRotation: 0.125 });
    p.scenes.main.cues = { nextScene: { at: 0.1, next: 'second' } };
    p.takes = { pass: { scene: 'main', sequence: [{ steps: 12 }] } };
    const project = await compileProject(p);
    const original = structuredClone(project);
    const packed = poseProject(project, { take: 'pass' });
    assert.deepEqual(Object.keys(packed.scenes), ['main', 'second']);
    assert.equal(packed.scenes.second.environment.gravity, 1.75);
    assert.doesNotMatch(JSON.stringify(packed), /aurora|panorama|skyRotation|skyEnergy/);
    assert.deepEqual(project, original);
    const { pose } = stillPose(project, { ...frame, scene: 'second' });
    const { xml } = describePose(project, pose, frame, () => {});
    assert.match(xml, /color2="3 3 3"/);
    assert.match(xml, /sky\.hdr/);
});

function render(project) {
    const { exr, report } = renderStill(project, {
        ...frame,
        samples: 24,
        threads: 1,
        exrOnly: true,
    });
    assert.equal(report.poseSource, 'static');
    const rows = [];
    readFrame(exr, n, n, (y, row) => (rows[y] = row));
    return (x, y, w = 1, h = 1) =>
        [3, 2, 1].map((c) => {
            let sum = 0;
            for (let j = y; j < y + h; j++)
                for (let i = x; i < x + w; i++) sum += rows[j].readFloatLE(4 * (c * n + i));
            return sum / (w * h);
        });
}

function near(value, expected, tolerance) {
    for (let i = 0; i < 3; i++)
        assert.ok(Math.abs(value[i] - expected[i]) < tolerance, value + ' vs ' + expected);
}

test(
    'native Cycles maps the Godot -Z meridian, +X and +Y even with ambient fill disabled',
    cpu,
    async () => {
        const p = fixture();
        Object.assign(p.scenes.main.environment, { skyFill: 0, fill: 0 });
        const read = render(await compileProject(p));
        for (const x of [3, 31, 32, 60])
            for (const y of [4, 32, 59]) {
                const ray = [((x + 0.5) * 2) / n - 1, 1 - ((y + 0.5) * 2) / n, -1];
                const radius = Math.hypot(...ray);
                near(
                    read(x, y),
                    ray.map((v) => 1 + (0.5 * v) / radius),
                    0.012
                );
            }
    }
);

test(
    'native Cycles rotates HDR background, mirror and diffuse illumination together',
    cpu,
    async () => {
        const p = fixture();
        p.scenes.main.camera.orthographic = 2;
        p.meshes.panel = { kind: 'box', size: [0.8, 1.4, 0.05] };
        p.materials.mirror = { color: '#ffffff', metallic: 1, roughness: 0 };
        p.materials.paper = { color: '#ffffff', metallic: 0, roughness: 0 };
        p.scenes.main.nodes = {
            left: { mesh: 'panel', material: 'mirror', position: [-0.5, 0, 0] },
            right: { mesh: 'panel', material: 'paper', position: [0.5, 0, 0] },
        };
        for (const [angle, contribution] of [
            [Math.PI / 2, undefined],
            [-Math.PI / 3, 0.25],
        ]) {
            Object.assign(p.scenes.main.environment, {
                skyEnergy: 1.75,
                skyRotation: angle,
                ambient: '#00ff00',
            });
            if (contribution !== undefined) p.scenes.main.environment.skyFill = contribution;
            const read = render(await compileProject(p));
            const axis = [Math.sin(angle), 0, -Math.cos(angle)];
            const sky = (scale) => axis.map((v) => 1.75 * (1 + 0.5 * v * scale));
            const fill = contribution ?? 1;
            const lit = (scale) =>
                sky(scale).map((v, i) => 0.57 * (v * fill + (i === 1 ? 1 - fill : 0)));
            near(read(0, 0, n, 6), sky(1), 0.007);
            near(read(6, 16, 20, 32), lit(-1), 0.007);
            // The cosine-weighted mean direction for a diffuse plane is 2/3 of
            // its normal. A principled dielectric adds a small Fresnel reflection.
            near(read(38, 16, 20, 32), lit(-2 / 3), 0.02);
        }
    }
);
