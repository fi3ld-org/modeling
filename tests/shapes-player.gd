extends SceneTree

const Stage=preload("res://stage.gd")
const Observation=preload("res://observation.gd")
const Framing=preload("res://framing.gd")
const Geometry=preload("res://mesh.gd")
const A:=Vector3(-0.6,-0.4,0)
const C:=Vector3(0.6,0.4,0)
const D:=Vector3(-0.6,0.4,0)
const ORIGINAL:=0.2*A+0.3*C+0.5*D
var stage:=Stage.new()
var failed:=false

func _initialize()->void:
    root.add_child(stage)

func expect(ok:bool,reason:String)->void:
    if not ok and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func close(actual:Vector3,wanted:Vector3,reason:String)->void:
    expect(actual.distance_to(wanted)<0.00007,reason+": "+str(actual)+" vs "+str(wanted))

func find(point:Vector3)->Dictionary:
    var pixel:=stage.camera.unproject_position(point)/stage.camera.get_viewport().get_visible_rect().size
    return Observation.pick(stage,[pixel.x,pixel.y])

# Compare picking to Godot's own morph bake and to the skin's actual upload
# channels, not a second invocation of the runtime's CPU interpolation.
func check_geometry(key:String,expected:Array)->Vector3:
    var part=stage.skins.instances[key]
    var draw:MeshInstance3D=part.visual
    var source:Array=stage.meshes.panel.surface_get_arrays(0)
    var arrays:=draw.mesh.surface_get_arrays(0)
    var targets:=draw.mesh.surface_get_blend_shape_arrays(0)
    expect(draw.mesh.blend_shape_mode==Mesh.BLEND_SHAPE_MODE_NORMALIZED,"normalized range")
    expect(targets.size()==expected.size(),"shape count")
    expect(arrays[Mesh.ARRAY_TEX_UV]==source[Mesh.ARRAY_TEX_UV],"lost UVs")
    expect(arrays[Mesh.ARRAY_INDEX]==source[Mesh.ARRAY_INDEX],"triangle order")
    var info:=Observation.info(stage,key)
    expect(info.morphed and info.weights==expected,"weights "+key+" "+str(info.weights))
    var normal:Vector3=source[Mesh.ARRAY_NORMAL][0]
    for i in expected.size():
        expect(draw.get_blend_shape_value(i)==expected[i],"visual weight")
        expect(draw.mesh.get_blend_shape_name(i)==stage.spec[key].morph.targets[i],"target order")
        normal+=(targets[i][Mesh.ARRAY_NORMAL][0]-source[Mesh.ARRAY_NORMAL][0])*expected[i]
    var bake:=draw.bake_mesh_from_current_blend_shape_mix().surface_get_arrays(0)
    close(bake[Mesh.ARRAY_NORMAL][0],normal.normalized(),"blended normals "+key)
    var vertices:PackedVector3Array=bake[Mesh.ARRAY_VERTEX]
    if part.skeleton:
        expect(info.skinned and info.jointCount==2,"skin info")
        expect(arrays[Mesh.ARRAY_WEIGHTS]==part.surface.weights and arrays[Mesh.ARRAY_BONES]==part.surface.bones,"skin channels")
        for i in vertices.size():
            var point:=Vector3.ZERO
            for j in range(4*i,4*i+4):
                var bone:int=arrays[Mesh.ARRAY_BONES][j]
                var transform:Transform3D=part.skeleton.get_bone_global_pose(bone)*draw.skin.get_bind_pose(bone)
                point+=(transform*vertices[i])*arrays[Mesh.ARRAY_WEIGHTS][j]
            vertices[i]=point
    else:
        expect(not info.has("skinned") and arrays[Mesh.ARRAY_BONES]==null,"unexpected skin")
    var transform:=stage.transform_for(key)
    var bounds:=AABB(transform*vertices[0],Vector3.ZERO)
    for i in vertices.size():
        close(part.vertices[i],vertices[i],"render vertex "+key)
        bounds=bounds.expand(transform*vertices[i])
    close(Geometry.vec(info.aabb.min),bounds.position,"posed minimum")
    close(Geometry.vec(info.aabb.max),bounds.end,"posed maximum")
    expect(draw.custom_aabb.encloses(part.bounds()),"skin or blend culled")
    var posed:=0.2*vertices[0]+0.3*vertices[2]+0.5*vertices[3]
    var point:=transform*posed
    var hit:=find(point)
    expect(hit.get("node")==key,"missed "+key+" at "+str(point)+" "+str(hit))
    if failed:return point
    expect(hit.get("skinned",false)==(part.skeleton!=null) and hit.morphed and hit.weights==expected,"hit metadata")
    expect(hit.triangle==1,"source triangle")
    close(Geometry.vec(hit.point),point,"world hit")
    close(Geometry.vec(hit.localPosedPoint),posed,"posed hit")
    close(Geometry.vec(hit.localPoint),ORIGINAL,"base hit")
    close(Geometry.vec(hit.barycentric),Vector3(0.2,0.3,0.5),"CCW source barycentric")
    return point

func passes(key:String,point:Vector3)->void:
    var part=stage.skins.instances[key]
    var draw:MeshInstance3D=part.visual
    var mesh:=draw.mesh
    for kind in ["mask","clay","normals","depth"]:
        var overrides:=Observation.begin_pass(stage,kind,20,key)
        expect(draw.material_override is ShaderMaterial and draw.mesh==mesh,"pass changed geometry")
        expect(draw.get_blend_shape_value(0)==1.0 and find(point).get("node")==key,"pass changed pose")
        if kind=="mask":
            expect(draw.material_override.get_shader_parameter("selected")==1.0,"mask missed morph")
            expect(stage.skins.instances.left.visual.material_override.get_shader_parameter("selected")==0.0,"mask leaked")
        Observation.end_pass(overrides)
        expect(draw.material_override==stage.styles.gold,"stale material")
    var fit:=Framing.new()
    expect(fit.apply(stage,{"node":key,"from":[0,0,1]},1),"fit")
    for v in part.vertices:expect(stage.camera.is_position_in_frustum(stage.transform_for(key)*v),"fit clipped vertex")
    fit.restore(stage)
    stage.parts[key].visible=false
    expect(not Observation.info(stage,key).visible and find(point).is_empty(),"hidden pick")
    stage.parts[key].visible=true

func main()->void:
    stage.enter("main",false)
    expect(stage.skins.instances.size()==4 and stage.batched_parts==2,"affected ordinary draws")
    var instances:Dictionary=stage.skins.instances
    var rest:Mesh=instances.left.visual.mesh
    expect(rest==instances.middle.visual.mesh and rest!=instances.right.visual.mesh,"shape mesh sharing")
    expect(stage.meshes.panel!=rest and not stage.shapes.sources.has("rigid"),"unused shape storage")
    check_geometry("left",[0.25,0.5])
    check_geometry("zero",[0.0,0.0])
    var start:=check_geometry("middle",[0.0,0.0])
    check_geometry("right",[0.0,0.0])
    expect(find(ORIGINAL+Vector3.UP*3.8).get("node")=="fixed","rigid copy")
    stage.set_clock(0.25)
    expect(instances.middle.vertices.is_empty() and not instances.middle.picker,"eager pose or stale picker")
    check_geometry("middle",[0.25,0.0])
    check_geometry("right",[0.15625,0.0])
    stage.set_clock(1)
    expect(find(start).is_empty(),"rest geometry still intercepts rays")
    var middle:=check_geometry("middle",[1.0,0.0])
    var right:=check_geometry("right",[1.0,0.0])
    expect(right.x<2.5,"shape was not rotated by skin")
    passes("middle",middle)
    passes("right",right)
    var picker:TriangleMesh=instances.middle.picker
    stage.set_clock(1)
    expect(instances.middle.picker==picker,"unchanged shape discarded its picker")
    stage.set_clock(1.5)
    check_geometry("middle",[0.5,0.5])
    check_geometry("right",[0.5,0.5])
    stage.set_clock(2.5)
    check_geometry("middle",[0.0,1.0])
    stage.set_clock(0)
    check_geometry("left",[0.25,0.5])
    close(check_geometry("middle",[0.0,0.0]),start,"seek drift")

func repeat_and_loop()->void:
    var shared:Mesh=stage.skins.instances.middle.visual.mesh
    stage.enter("poles",false)
    var left:="poles@0/flag"
    var right:="poles@1/flag"
    expect(stage.skins.instances[left].visual.mesh==shared,"cross-scene reuse")
    stage.started[right]=0.5
    stage.set_clock(0.5)
    check_geometry(left,[0.0,1.0])
    check_geometry(right,[0.0,0.0])
    stage.set_clock(1)
    check_geometry(left,[0.0,0.0])
    check_geometry(right,[0.0,1.0])
    stage.enter("wide",false)
    check_geometry("sail",[0.0,0.0,0.0,0.0,0.0,0.0,0.0,1.0])

func reload()->void:
    var panel=stage.meshes.panel
    var changed:Dictionary=JSON.parse_string(FileAccess.get_file_as_string("res://edit.json"))
    var stale:=changed.duplicate(true)
    stale.meshes.erase("up")
    expect(not stage.load_data(stale),"missing target")
    stale=changed.duplicate(true)
    stale.meshes.up.indices=Marshalls.raw_to_base64(PackedInt32Array([0,2,1,1,3,2]).to_byte_array())
    expect(not stage.load_data(stale),"target indices changed")
    check_geometry("sail",[0.0,0.0,0.0,0.0,0.0,0.0,0.0,1.0])
    expect(stage.load_data(changed),"geometry delta")
    stage.enter("main",false)
    stage.set_clock(1)
    expect(stage.meshes.panel==panel,"unchanged mesh lost on edit")
    var point:=check_geometry("middle",[1.0,0.0])
    expect(absf(point.y-ORIGINAL.y-2.5)<0.0001,"old target after geometry delta")
    var shared:Mesh=stage.skins.instances.middle.visual.mesh
    var weighted:Mesh=stage.skins.instances.right.visual.mesh
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://targets.json"))),"new binding")
    stage.enter("main",false)
    expect(stage.skins.instances.left.visual.mesh==shared and stage.skins.instances.right.visual.mesh==weighted,"unaffected bindings lost")
    expect(stage.skins.instances.middle.visual.mesh!=shared,"changed binding reused stale mesh")
    stage.set_clock(2)
    point=check_geometry("middle",[0.0,1.0])
    expect(absf(point.y-ORIGINAL.y-1)<0.0001,"previously rigid target")

func _physics_process(_dt:float)->bool:
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))),"fixture")
    main()
    if not failed:repeat_and_loop()
    if not failed:reload()
    if not failed:print("shape player checks passed")
    quit(1 if failed else 0)
    return false
