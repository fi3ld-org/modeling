import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compileProject, emptyProject, packProject, readProject } from '../src/index.ts';
import { validateLighting } from '../src/lighting.ts';

const spot = { color: '#ffc080', energy: 16, range: 8, spot: 35, shadows: true };
const scene = {
    nodes: {
        lamp: { light: spot },
        bulb: { light: { color: '#ffcb91', energy: 5, range: 2 }, parent: 'lamp' },
        array: { light: spot, repeat: { count: 2 } },
        booth: { model: 'stall' },
        rows: { model: 'stall', repeat: { count: 2 } },
    },
};
const project = {
    models: { stall: { nodes: { inside: { light: spot } } } },
    materials: {
        print: { color: '#eee8d2', texture: 'ink', opacity: 0.6, unlit: true },
        dial: { color: '#62513c', emission: '#ffc080', energy: 3 },
        brass: { color: '#cda958' },
        sea: { color: '#234567', water: {} },
        glass: { color: '#ffffff', transmission: 0.8 },
    },
};
const night = {
    sun: '#102040',
    direction: [0, -2, 0],
    sky: '#231841',
    horizon: '#f48e71',
    ground: '#513c57',
    fog: 0.08,
    energy: 0,
    ambient: '#090c28',
    fill: 0.1,
    skyFill: 0,
    exposure: 0.5,
    lights: {
        lamp: { energy: 0, color: '#ccdfff' },
        bulb: { energy: 0 },
        'booth/inside': { energy: 8 },
    },
    materials: {
        print: { color: '#304060' },
        brass: { emission: '#432112' },
        dial: { emission: '#000000', color: '#35120b' },
    },
};
const lit = { exposure: 1.5, lights: { bulb: { color: '#ffffff', energy: 10 } } };

test('a lighting preset accepts authored colors and the existing scene bounds', () => {
    for (const look of [
        {},
        night,
        lit,
        { energy: 0, fill: 0, skyFill: 0, exposure: 0.02 },
        { energy: 16, fill: 8, skyFill: 1, exposure: 16, lights: { lamp: { energy: 32 } } },
    ])
        validateLighting(Object.freeze(look), scene, project);
});

test('invalid overrides, ambiguous or repeated lights and optical materials are rejected', () => {
    for (const look of [
        null,
        [],
        { sky: '#11223' },
        { horizon: '#ff00ff00' },
        { ground: 'blue' },
        { direction: [1, 2] },
        { direction: [0, 0, 0] },
        { direction: [0.01, 0, 0] },
        { direction: [1, NaN, 0] },
        { direction: [10001, 0, 0] },
        { sun: '#fff' },
        { ambient: '#11223380' },
        { skyFill: true },
        { exposure: 0 },
        { lights: null },
        { lights: { lamp: { range: 9 } } },
        { lights: { lamp: { energy: 32.01 } } },
        { lights: { lamp: { color: 'yellow' } } },
        { lights: { lamp: null } },
        { materials: [] },
        { materials: { dial: { opacity: 0 } } },
        { materials: { print: { emission: '#abc' } } },
        { materials: { brass: { color: null } } },
        ...[
            'inside',
            'booth',
            'booth/unknown',
            'booth/toString',
            'booth//inside',
            'lamp/inside',
            'rows/inside',
            'array',
            'toString',
        ].map((key) => ({
            lights: { [key]: { energy: 0 } },
        })),
        ...['sea', 'glass', 'ghost', 'constructor'].map((key) => ({
            materials: { [key]: { color: '#ffffff' } },
        })),
    ])
        assert.throws(() => validateLighting(look, scene, project), /Invalid simulation/);
    for (const [field, max] of Object.entries({
        energy: 16,
        fill: 8,
        skyFill: 1,
        exposure: 16,
        fog: 1,
    }))
        for (const value of [-0.01, max + 0.01, Infinity, NaN, '0', null])
            assert.throws(() => validateLighting({ [field]: value }, scene, project));
});

test('direction and fog work with every sky while gradient colors require a procedural sky', () => {
    for (const environment of [
        { panorama: 'courtyard' },
        { softboxes: [{ direction: [0, -1, 0], size: [8, 8], color: '#ffffff', energy: 1 }] },
    ]) {
        const studio = { ...scene, environment };
        validateLighting({ direction: [1, -0.05, 0], fog: 0 }, studio, project);
        for (const key of ['sky', 'horizon', 'ground']) {
            assert.throws(
                () => validateLighting({ [key]: '#112233' }, studio, project),
                /procedural sky/
            );
        }
    }
});

test('story lighting preserves the authored day and evening values through compilation', async () => {
    const p = emptyProject();
    const main = p.scenes.main;
    main.environment = { direction: [1, -1, 0], fog: 0, sky: '#4090dd' };
    const evening = {
        direction: [-1, -0.2, 0],
        sky: night.sky,
        horizon: night.horizon,
        ground: night.ground,
        fog: 0.003,
    };
    main.story = {
        start: 'dusk',
        lighting: { evening },
        pages: {
            dusk: { layout: 'end', text: 'Good evening', lighting: 'evening', transition: 2 },
        },
    };
    const compiled = packProject(await compileProject(readProject(JSON.stringify(p)))).scenes.main;
    assert.deepEqual(compiled.environment, main.environment);
    assert.deepEqual(compiled.story, main.story);
});

const script = `
extends SceneTree

const Materials=preload("res://materials.gd")
const Geometry=preload("res://mesh.gd")
const Lighting=preload("res://lighting.gd")
var failed:=false

func expect(ok:bool,detail:String)->void:
    if not ok:
        printerr("CHECK FAILED: "+detail)
        failed=true

func _process(_delta:float)->bool:
    var data:Dictionary=JSON.parse_string(FileAccess.get_file_as_string("res://fixture.json"))
    var container:=Node3D.new()
    root.add_child(container)
    Materials.light_scene(container,{"energy":2.0,"fill":1.0,"skyFill":0.8,"exposure":1.0},[])
    var sun:=container.get_child(0) as DirectionalLight3D
    var env:Environment=container.get_child(1).environment
    var sky:=env.sky.sky_material as ProceduralSkyMaterial
    var daylight:=sun.basis
    var blue:=sky.sky_top_color
    var horizon:=sky.sky_horizon_color
    var ground:=sky.ground_bottom_color
    var sun_color:=sun.light_color
    var ambient:=env.ambient_light_color
    var parts:={}
    for id in ["lamp","bulb"]:
        var spec:Dictionary=data.nodes[id]
        spec.id=id
        parts[id]=Geometry.create(spec,BoxMesh.new(),null,9.8)
        parts.get(spec.get("parent",""),container).add_child(parts[id])
    var lamp:=parts.lamp.get_child(1) as SpotLight3D
    var bulb:=parts.bulb.get_child(1) as OmniLight3D
    var interior:SpotLight3D=lamp.duplicate()
    var room:=Node3D.new()
    container.add_child(room)
    room.add_child(interior)
    parts["booth/inside"]=room
    var lamp_color:=lamp.light_color
    var ink:=GradientTexture1D.new()
    var styles:={}
    for key in ["print","brass","dial"]:
        styles[key]=Materials.build(data.materials[key],{"ink":ink})
    var artwork:StandardMaterial3D=styles.print
    var source:=artwork.albedo_color
    var brass:StandardMaterial3D=styles.brass
    var dial:StandardMaterial3D=styles.dial
    brass.emission=Color("2a1e10")
    var latent:=brass.emission
    var lighting:=Lighting.new()
    lighting.bind(container,parts,styles,data.presets)
    expect(not lighting.select("night",2.0),"immediate exposure change")
    expect(not lighting.step(0) and not lighting.step(-1),"invalid timestep")
    expect(lighting.step(1),"no exposure change")
    expect(is_equal_approx(env.tonemap_exposure,0.75),"exposure midpoint")
    var direction:=sun.basis
    expect(direction.is_finite() and is_equal_approx(direction.determinant(),1.0),"invalid sun basis")
    expect(not direction.is_equal_approx(daylight) and not direction.z.is_equal_approx(Vector3.UP),"sun did not move smoothly")
    expect(env.fog_enabled and is_equal_approx(env.fog_density,0.04),"fog midpoint")
    var sunset:=blue.srgb_to_linear().lerp(Color("231841").srgb_to_linear(),0.5).linear_to_srgb()
    expect(sky.sky_top_color.is_equal_approx(sunset),"sky midpoint")
    expect(is_equal_approx(env.ambient_light_energy,0.55*0.57),"ambient midpoint")
    expect(is_equal_approx(sun.light_energy,0.27),"sun midpoint")
    expect(lamp.light_energy==8 and bulb.light_energy==2.5,"local light midpoint")
    expect(interior.light_energy==12,"instance light midpoint")
    var midpoint:=lamp_color.srgb_to_linear().lerp(Color("ccdfff").srgb_to_linear(),0.5).linear_to_srgb()
    expect(lamp.light_color.is_equal_approx(midpoint),"color is not linear light")
    expect(brass.emission_enabled,"fade in emission")
    var current:=artwork.albedo_color
    expect(not lighting.select("lit",1.0) and artwork.albedo_color==current,"snap on interrupt")
    expect(sun.basis==direction,"interrupted sun snapped")
    expect(not lighting.select("missing",0),"unknown preset")
    expect(lighting.step(0.5),"interrupted fade")
    expect(is_equal_approx(env.tonemap_exposure,1.125),"fade starts from current value")
    expect(lamp.light_energy==12 and bulb.light_energy==6.25,"interrupted local lights")
    expect(lighting.step(1.0) and not lighting.step(1),"stop at endpoint")
    expect(artwork.albedo_color==source and lamp.light_color==lamp_color,"omitted values reset")
    expect(sun.basis.is_equal_approx(daylight) and not env.fog_enabled,"omitted sun and fog reset")
    expect(not brass.emission_enabled and brass.emission==latent,"latent emission retained")
    expect(lighting.select("night",0.0),"instant exposure")
    expect(env.ambient_light_source==Environment.AMBIENT_SOURCE_COLOR,"sky off")
    expect(sun.basis.z.is_equal_approx(Vector3.UP) and sun.shadow_enabled,"vertical sun with shadows")
    expect(sky.sky_horizon_color==Color("f48e71") and sky.ground_horizon_color==env.fog_light_color and env.fog_light_color==sky.sky_horizon_color,"horizon mismatch")
    expect(sky.ground_bottom_color==Color("513c57"),"ground tint")
    expect(env.ambient_light_color==Color("090c28") and sun.light_color==Color("102040"),"tint")
    expect(lamp.light_energy==0 and lamp.shadow_enabled and lamp.spot_angle==35,"spot settings")
    expect(artwork.albedo_color==Color("304060",source.a),"print alpha retained")
    expect(artwork.albedo_texture==ink and artwork.shading_mode==BaseMaterial3D.SHADING_MODE_UNSHADED,"print map retained")
    expect(brass.emission==Color("432112") and brass.emission_enabled,"new emission")
    expect(dial.emission==Color.BLACK and dial.emission_energy_multiplier==3,"emission strength")
    lighting.select("",1.0)
    for tick in 60:lighting.step(1.0/60)
    expect(not lighting.step(1.0/60),"unexpected extra step")
    expect(interior.light_energy==16,"instance light restore")
    expect(sun.light_color==sun_color and env.ambient_light_color==ambient,"outdoor restore")
    expect(env.ambient_light_source==Environment.AMBIENT_SOURCE_SKY,"sky on")
    expect(sun.basis.is_equal_approx(daylight) and not env.fog_enabled and env.fog_density==0.0,"sun and fog restore")
    expect(sky.sky_top_color==blue and sky.ground_bottom_color==ground and sky.sky_horizon_color==horizon and env.fog_light_color==horizon,"gradient restore")
    expect(is_equal_approx(env.ambient_light_sky_contribution,0.8),"sky contribution")
    expect(dial.emission==Color("ffc080") and dial.emission_enabled,"authored emission")
    lighting.select("night",0)
    expect(lighting.restore() and not lighting.restore(),"idempotent restore")
    expect(not lighting.select("night",0) and artwork.albedo_color==source,"forgotten presets")
    lighting.bind(container,parts,styles,data.presets)
    lighting.select("night",1.0)
    lighting.step(0.25)
    expect(is_equal_approx(lamp.light_energy,13.5),"smoothstep timing")
    lighting.bind(container,parts,styles,{})
    expect(not lighting.step(0.25) and artwork.albedo_color==source,"clean scene switch")
    lighting.bind(container,parts,styles,{"dim":{"exposure":0.83},"tint":{"materials":{"print":{"color":"#b9bfe5"}}}})
    expect(lighting.select("dim") and not lighting.select("dim"),"repeated exposure")
    expect(lighting.select("tint") and not lighting.select(""),"tint alone did not change exposure")
    lighting.select("tint")
    container.free()
    lighting.restore()
    expect(artwork.albedo_color==source,"resource restored after container freed")
    var ref:WeakRef=weakref(artwork)
    styles.clear()
    artwork=null
    expect(ref.get_ref()==null,"retained shared material")
    if not failed:print("LIGHTING VERIFIED")
    return true
`;

test(
    'Godot interrupts and restores a look without losing materials',
    { skip: !process.env.GODOT },
    (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-lighting-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        for (const file of [
            'project.godot',
            'lighting.gd',
            'mesh.gd',
            'light_budget.gd',
            'skin_surface.gd',
            'materials.gd',
            'water.gd',
        ])
            copyFileSync(new URL('../godot/' + file, import.meta.url), join(dir, file));
        const data = { nodes: scene.nodes, materials: project.materials, presets: { night, lit } };
        writeFileSync(join(dir, 'fixture.json'), JSON.stringify(data));
        writeFileSync(join(dir, 'check.gd'), script);
        const result = spawnSync(
            process.env.GODOT,
            [
                '--headless',
                '--audio-driver',
                'Dummy',
                '--path',
                dir,
                '--script',
                'res://check.gd',
                '--log-file',
                join(dir, 'test.log'),
                '--quit-after',
                '10',
            ],
            { encoding: 'utf8', timeout: 30000 }
        );
        if (result.error) throw result.error;
        const out = result.stdout + '\n' + result.stderr;
        assert.equal(result.status, 0, out);
        assert.doesNotMatch(out, /SCRIPT ERROR|ERROR:|failed to load|CHECK FAILED|leaked/i);
        assert.match(out, /LIGHTING VERIFIED/);
    }
);
