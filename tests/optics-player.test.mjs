import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectCompiler, compileProject } from '../src/compile.ts';
import { packProject } from '../src/pack.ts';
import { example } from '../examples/index.ts';
import { renderMovie } from '../scripts/movie.mjs';

test('only simple dielectric parts request an optical profile, including through a warm material-only edit', async () => {
    const p = example('optics');
    const before = JSON.stringify(p);
    const renderer = new ProjectCompiler();
    const active = await renderer.compile(p);
    assert.equal(JSON.stringify(p), before);
    assert.deepEqual(Object.keys(active.optics.profiles).sort(), ['flat', 'negative', 'positive']);
    assert.deepEqual(active.optics.materials, ['glass']);
    const c = p.materials.glass;
    for (const variation of [
        { transmission: 0 },
        { coat: 0.24 },
        { metallic: 1 },
        { opacity: 0.2 },
        { emission: '#ffffee' },
        { doubleSided: true },
    ]) {
        p.materials.glass = { ...c, ...variation };
        const separate = await renderer.compile(p);
        assert.equal('optics' in separate, false);
        const patch = packProject(separate, active);
        assert.equal('optics' in patch, false);
        assert.equal(patch.meshes.positive, null);
    }
    p.materials.glass = c;
    const replay = await renderer.compile(p);
    assert.deepEqual(packProject(replay, active).optics, active.optics);
    const wide = p.meshes.positive;
    p.meshes.positive = { ...wide, angle: Math.PI };
    const changed = await renderer.compile(p);
    assert.ok(changed.optics.profiles.negative);
    assert.equal(changed.optics.profiles.positive, undefined);
    assert.ok(packProject(changed, replay).meshes.positive);
});

// Keep the test independent of a host PNG library. Read only the PNGs we
// just authored, using the same installed image codec in headless mode.
function stripeWidths(dir, count) {
    writeFileSync(join(dir, 'project.godot'), 'config_version=5\n');
    writeFileSync(
        join(dir, 'scan.gd'),
        `extends SceneTree
func _initialize():
    var widths=[]
    for i in ${count}:
        var image=Image.load_from_file("res://%d/frame-000000.png" % i)
        var x=image.get_width()/2
        var y=image.get_height()/2
        var w=0
        while x<image.get_width() and image.get_pixel(x,y).g>0.5:
            w+=2
            x+=1
        widths.append(w)
    var output=FileAccess.open("res://widths.json",FileAccess.WRITE)
    output.store_string(JSON.stringify(widths))
    output.close()
    quit()
`
    );
    const r = spawnSync(
        process.env.GODOT,
        [
            '--headless',
            '--path',
            dir,
            '--script',
            'res://scan.gd',
            '--quit-after',
            '2',
            '--log-file',
            join(dir, 'scan.log'),
        ],
        { timeout: 30000, encoding: 'utf8' }
    );
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(readFileSync(join(dir, 'widths.json'), 'utf8'));
}

// Paraxial ray transfer. A parallel ray starts at height x. Each interface
// deflects it by its distance from the optical axis times (n-1)/R. The
// height of the stripe at the card is the inverse of the magnification.
function expected(sag, h, index = 1.55, axialScale = 1) {
    const r = (1.09 ** 2 + sag ** 2) / (2 * sag * axialScale);
    const t = (0.068 + 2 * Math.max(sag, 0)) * axialScale;
    const a = 1 - (t * (index - 1)) / (index * r);
    const power = ((index - 1) * (1 + a)) / r;
    return 1 / (a - power * (h - t / 2));
}

test(
    'the graphical player bends in opposite directions and follows the lens position, scale and index',
    { skip: !process.env.GODOT || process.env.GODOT_MOVIE !== '1' },
    async (ctx) => {
        const root = mkdtempSync(join(tmpdir(), 'fi3ld-optics-'));
        ctx.after(() => rmSync(root, { recursive: true, force: true }));
        const p = example('optics');
        const width = 800,
            height = 620;
        const wanted = [];
        async function frame(scene, ratio) {
            const out = join(root, String(wanted.length));
            renderMovie(await compileProject(p), out, {
                scene,
                width,
                height,
                length: 1 / 30,
                fps: 30,
            });
            wanted.push(ratio);
        }
        await frame('reference', 1);
        await frame('converging', expected(0.136, 1.24));
        await frame('diverging', expected(-0.136, 1.24));
        await frame('plate', 1);
        const a = p.scenes.converging.nodes.lens;
        for (const [axis, rotation] of [
            ['z', [-Math.PI / 2, 0, 0]],
            ['x', [0, 0, Math.PI / 2]],
        ]) {
            p.meshes.positive.axis = axis;
            a.rotation = rotation;
            await frame('converging', expected(0.136, 1.24));
        }
        // A ray from a finite pupil starts with nonzero slope. Set the field
        // so the bare card still covers 3.1 units in the vertical direction.
        const D = 6,
            r = (1.09 ** 2 + 0.136 ** 2) / (0.136 * 2),
            n = 1.55,
            h = 1.24,
            t = 0.34;
        const first = D - h - t / 2,
            slope = 1 - ((n - 1) * first) / r;
        const second = first + (t * slope) / n;
        const card = second + (h - t / 2) * (slope - ((n - 1) * second) / r);
        const reset = p.scenes.converging.camera;
        p.scenes.converging.camera = {
            position: reset.position,
            target: reset.target,
            fov: (360 / Math.PI) * Math.atan(3.1 / (2 * D)),
        };
        await frame('converging', D / card);
        p.scenes.converging.camera = reset;
        delete p.meshes.positive.axis;
        delete a.rotation;
        p.scenes.converging.nodes.lens.position[1] = 0.55;
        await frame('converging', expected(0.136, 0.55));
        p.scenes.converging.nodes.lens.scale = [1, 0.75, 1];
        await frame('converging', expected(0.136, 0.55, 1.55, 0.75));
        p.materials.glass.ior = 1;
        await frame('converging', 1);
        const widths = stripeWidths(root, wanted.length);
        ctx.diagnostic(JSON.stringify({ widths, wanted }));
        assert.equal(widths.length, wanted.length);
        for (const [i, ratio] of wanted.entries()) {
            const theoretical = ((height * 0.27) / 3.1) * ratio;
            assert.ok(
                Math.abs(widths[i] - theoretical) < 2.5,
                'width ' + widths[i] + ' at ' + i + ' vs ' + theoretical
            );
        }
    }
);
