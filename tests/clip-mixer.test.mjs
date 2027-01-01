import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function run(script, fixture) {
    const dir = mkdtempSync(join(tmpdir(), 'modeling-clip-mixer-'));
    try {
        for (const name of [
            'clip_mixer',
            'motion',
            'mesh',
            'light_budget',
            'skin_surface',
            'skin',
            'shapes',
        ])
            copyFileSync(
                new URL('../godot/' + name + '.gd', import.meta.url),
                join(dir, name + '.gd')
            );
        writeFileSync(join(dir, 'project.godot'), 'config_version=5\n');
        writeFileSync(join(dir, 'check.gd'), script);
        if (fixture) writeFileSync(join(dir, 'fixture.json'), JSON.stringify(fixture));
        const r = spawnSync(
            process.env.GODOT,
            [
                '--path',
                dir,
                '--headless',
                '--log-file',
                join(dir, 'test.log'),
                '--script',
                'res://check.gd',
            ],
            { timeout: 15000, encoding: 'utf8' }
        );
        const log = r.stdout + '\n' + r.stderr;
        assert.equal(r.status, 0, log);
        assert.doesNotMatch(log, /SCRIPT ERROR|ERROR:|failed to load/i);
        assert.match(log, /mixer passed/, log);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const check = String.raw`extends SceneTree
const Mixer=preload("res://clip_mixer.gd")
const head="actor@10/head"
const eyes="actor@10/eyes"

class Morph:
    var mix:=PackedFloat32Array([0.2,0.3])
    func set_weights(value:PackedFloat32Array)->void:
        mix=value

func track(id:String,key:String,values:Array,duration:=8.0,loop:=false)->Dictionary:
    return {"node":id,"property":key,"keys":values,"duration":duration,"loop":loop}

func _initialize():
    var target:=Node3D.new()
    var face:=Node3D.new()
    var other:=Node3D.new()
    var body:=RigidBody3D.new()
    target.position=Vector3(1,2,3)
    target.rotation=Vector3(0,-0.25,0)
    target.scale=Vector3(2,3,4)
    var morph:=Morph.new()
    var parts:={head:target,eyes:face,"actor@1/head":other,"body":body}
    var instances:={eyes:morph}
    var mixer:=Mixer.new()
    var a:=[
        track(head,"position",[[0,0,0,0],[8,8,0,0]]),
        track(head,"rotation",[[0,0,deg_to_rad(170),0]]),
        track(eyes,"weights",[[0,0.8,0]])
    ]
    var b:=[
        track(head,"rotation",[[0,0,deg_to_rad(-170),0]]),
        track(head,"scale",[[0,1,1,1],[4,5,5,5]],4.0,true)
    ]
    assert(mixer.bind([a,b,[]],parts,instances))
    mixer.pose(2.0)
    assert(target.position.is_equal_approx(Vector3(2,0,0)))
    assert(mixer.select(0,0,2))
    mixer.pose(3.0)
    assert(target.position.is_equal_approx(Vector3(3,0,0)))
    assert(mixer.select(1,2,3))
    mixer.pose(4.0)
    # Live outgoing sample at 4 and incoming at 1, each on its own clock.
    assert(target.position.is_equal_approx(Vector3(2.5,1,1.5)))
    assert(target.scale.is_equal_approx(Vector3(2,2.5,3)))
    assert(target.quaternion.angle_to(Quaternion(Vector3.UP,PI))<0.001)
    assert(is_equal_approx(morph.mix[0],0.5) and is_equal_approx(morph.mix[1],0.15))
    # Additive motion and IK from last frame may not leak into a new pose.
    target.position=Vector3(300,-100,-50)
    mixer.pose(4.0)
    assert(target.position.is_equal_approx(Vector3(2.5,1,1.5)))
    assert(mixer.select(1,10,4))
    mixer.pose(5.0)
    assert(target.position.is_equal_approx(Vector3(1,2,3)))
    assert(target.scale.is_equal_approx(Vector3.ONE*3))
    assert(is_equal_approx(morph.mix[0],0.2) and is_equal_approx(morph.mix[1],0.3))
    mixer.pose(7.0)
    assert(target.scale.is_equal_approx(Vector3.ONE))
    # Interrupt the transition without rendering the prior two seconds.
    assert(mixer.select(0,0,8))
    assert(mixer.select(1,2,10))
    assert(mixer.select(2,2,11))
    mixer.pose(11.0)
    assert(target.position.is_equal_approx(Vector3(2,1,1.5)))
    mixer.pose(12.0)
    assert(target.position.is_equal_approx(Vector3(1.5,1.5,2.25)))
    assert(is_equal_approx(morph.mix[0],0.35) and is_equal_approx(morph.mix[1],0.225))
    mixer.pose(13.0)
    assert(target.position.is_equal_approx(Vector3(1,2,3)))
    assert(target.rotation.is_equal_approx(Vector3(0,-0.25,0)))
    assert(target.scale.is_equal_approx(Vector3(2,3,4)))
    mixer.pose(12.0)
    assert(target.position.is_equal_approx(Vector3(1.5,1.5,2.25)))
    for i in 800:
        var time:=14+i*0.01
        assert(mixer.select(i%3,0.41,time))
        mixer.pose(time+0.005)
        assert(target.transform.is_finite())
        assert(morph.mix[0]+morph.mix[1]<=1.0)
    assert(other.transform==Transform3D.IDENTITY)
    assert(mixer.slots.size()==4)
    for slot in mixer.slots:assert(slot.tracks.size()==3)
    assert(not mixer.select(-1,0,24))
    assert(not mixer.select(3,0,24))
    assert(not mixer.select(1,-1,24))
    assert(not mixer.select(1,INF,24))
    assert(not mixer.select(1,0,NAN))
    var huge:=[]
    huge.resize(14)
    huge.fill([])
    assert(not mixer.bind(huge,parts,instances))
    huge.resize(4097)
    assert(not mixer.bind([huge],parts,instances))
    var rows:=[]
    for i in 2048:rows.append([i,0,0,0])
    var aliased:=[]
    for i in 33:
        var id:="joint"+str(i)
        parts[id]=target
        aliased.append(track(id,"position",rows,2048.0))
    assert(not mixer.bind([aliased],parts,instances))
    assert(not mixer.bind([[a[0],a[0]]],parts,instances))
    assert(not mixer.bind([a],parts,{}))
    assert(not mixer.bind([[track(eyes,"weights",[[0,0]])]],parts,instances))
    assert(not mixer.bind([[track("body","position",[[0,0,0,0]])]],parts,instances))
    assert(not mixer.bind([[track(head,"target",[[0,0,0,0]])]],parts,instances))
    assert(mixer.bind([],parts,instances))
    assert(mixer.slots.is_empty())
    mixer.pose(0.0)
    for n in [target,face,other,body]:n.free()
    print("mixer passed")
    quit()
`;

test(
    'alternate clips crossfade local transforms and shape weights with bounded interruptions',
    { skip: !process.env.GODOT },
    () => run(check)
);

const rigScript = String.raw`extends SceneTree
const Mixer=preload("res://clip_mixer.gd")
const Motion=preload("res://motion.gd")
const Geometry=preload("res://mesh.gd")
const SkinDriver=preload("res://skin.gd")
const Shapes=preload("res://shapes.gd")
var mixer:=Mixer.new()
var driver:=SkinDriver.new()
var skin

func vertices(time:float)->PackedVector3Array:
    mixer.pose(time)
    driver.solve()
    var box:AABB=skin.bounds()
    assert(box.is_finite() and box.size.length()>0)
    return skin.vertices.duplicate()

func distance(a:PackedVector3Array,b:PackedVector3Array)->float:
    var d:=0.0
    assert(a.size()==b.size() and not a.is_empty())
    for i in a.size():d=maxf(d,a[i].distance_to(b[i]))
    return d

func _initialize():
    var fixture:Dictionary=JSON.parse_string(FileAccess.get_file_as_string("res://fixture.json"))
    var meshes:={}
    for id in fixture.meshes:meshes[id]=Geometry.build(fixture.meshes[id])
    var parts:={}
    var holder:=Node3D.new()
    for spec in fixture.nodes:
        var item:=Geometry.create(spec,meshes.get(spec.get("mesh")),null,9.8)
        parts.get(spec.get("parent"),holder).add_child(item)
        parts[spec.id]=item
    var bound:=driver.bind(fixture.nodes,parts,meshes,Shapes.new())
    assert(bound and driver.instances.size()==1)
    skin=driver.instances.values()[0]
    var skeleton:Skeleton3D=skin.skeleton
    var library:Array=fixture.library
    var valid:=mixer.bind(library,parts,driver.instances)
    assert(valid)
    var a:=vertices(0.25)
    var switched:=mixer.select(1,0.5,0.25)
    assert(switched and distance(a,vertices(0.25))<0.000001)
    var mid:=vertices(0.5)
    var b:=vertices(0.75)
    assert(distance(a,mid)>0.00001 and distance(b,mid)>0.00001 and distance(a,b)>0.00001)
    assert(skin.skeleton==skeleton)
    for channel in library[1]:
        var value=Motion.sample(channel,0.5)
        var node:Node3D=parts[channel.node]
        if channel.property=="rotation":
            assert(absf(node.quaternion.dot(Quaternion.from_euler(value)))>0.99999)
        else:assert(node.get(channel.property).is_equal_approx(value))
    print("mixer passed ",skeleton.get_bone_count()," bones, ",a.size()," vertices, delta ",distance(a,b))
    holder.free()
    quit()`;

test(
    'one packed skinned draw participates in a live alternate take and keeps its skeleton',
    { skip: !process.env.GODOT },
    async () => {
        const { Binary, VERTEX } = await import('../src/gltf/binary.ts');
        const { importGlb } = await import('../src/import/index.ts');
        const { editProject, emptyProject } = await import('../src/project.ts');
        const { compileProject } = await import('../src/compile.ts');
        const { packProject } = await import('../src/pack.ts');
        const bin = new Binary();
        const attributes = {
            POSITION: bin.accessor([0, 0, 0, 1, 0, 0, 0, 1, 0], 'VEC3', VERTEX),
            JOINTS_0: bin.accessor(new Uint8Array(12), 'VEC4', VERTEX),
            WEIGHTS_0: bin.accessor([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 'VEC4', VERTEX),
        };
        const input = bin.accessor([0, 1], 'SCALAR');
        const bytes = bin.glb({
            meshes: [{ primitives: [{ attributes }] }],
            nodes: [{ name: 'flag', mesh: 0, skin: 0 }, { name: 'joint' }],
            skins: [{ joints: [1] }],
            animations: [0.1, 1.2].map((distance) => ({
                samplers: [{ input, output: bin.accessor([0, 0, 0, 0, distance, 0], 'VEC3') }],
                channels: [{ sampler: 0, target: { node: 1, path: 'translation' } }],
            })),
        });
        const r = await importGlb(bytes, { id: 'flag', extraAnimations: [1] });
        const p = editProject(emptyProject(), [
            ...r.edits,
            { op: 'node', id: 'actor', scene: 'main', value: { model: r.model } },
        ]);
        p.scenes.main.story = {
            start: 'idle',
            pages: { idle: { layout: 'play' } },
            variables: { action: { max: 1 } },
            bindings: [
                {
                    node: 'actor',
                    variable: 'action',
                    clips: [r.report.clip, ...r.report.extraClips],
                },
            ],
        };
        const pack = packProject(await compileProject(p));
        const stage = pack.scenes.main;
        assert.equal(stage.channels.length, 0);
        run(rigScript, { meshes: pack.meshes, nodes: stage.nodes, library: stage.mixers.actor });
    }
);
