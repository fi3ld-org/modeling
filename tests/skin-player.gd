extends SceneTree

const Stage=preload("res://stage.gd")
const Observation=preload("res://observation.gd")
const Geometry=preload("res://mesh.gd")
const LEFT:="flags@0/panel"
const RIGHT:="flags@1/panel"
const A:=Vector3(-0.6,-0.4,0)
const C:=Vector3(0.6,0.4,0)
const D:=Vector3(-0.6,0.4,0)
const ORIGINAL:=0.2*A+0.3*C+0.5*D
var stage
var failed:=false

func expect(value:bool,reason:String)->void:
    if not value and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func close(actual:Vector3,wanted:Vector3,reason:String)->void:
    expect(actual.distance_to(wanted)<0.00006,reason+": "+str(actual)+" vs "+str(wanted))

func find(point:Vector3)->Dictionary:
    var camera:Camera3D=stage.camera
    var pixel:=camera.unproject_position(point)/camera.get_viewport().get_visible_rect().size
    return Observation.pick(stage,[pixel.x,pixel.y])

func mask(focus:String,wanted:Array,pixel_target:=Vector3.INF)->void:
    var state:=Observation.begin_pass(stage,"mask",20,focus)
    var actual:=[]
    for key in stage.skins.instances:
        var skin=stage.skins.instances[key]
        var visual:MeshInstance3D=skin.visual
        var selected:float=visual.material_override.get_shader_parameter("selected")
        if visual.is_visible_in_tree() and selected==1.0:actual.append(key)
        expect(visual.mesh==skin.surface.mesh and visual.skin.get_bind_count()==4,"lost skin in mask")
    if pixel_target.is_finite():expect(find(pixel_target).get("node")==focus,"selection diverged in posed mask")
    Observation.end_pass(state)
    expect(actual==wanted,"mask "+focus+" selected "+str(actual))
    for key in stage.skins.instances:
        expect(stage.skins.instances[key].visual.material_override==null,"mask material left on skinned draw")

func check_hit(key:String,delta:Vector3,bend:float)->Vector3:
    var skin=stage.skins.instances[key]
    var frame:Transform3D=stage.transform_for(key)
    var a:=A+delta
    var c:=C+delta+Vector3(0.2,0.2,0.3)*bend
    # D has four equal influences. B stays still relative to its carrier.
    var d:=D+delta+Vector3(-0.05,0.05,0.075)*bend
    var posed:=0.2*a+0.3*c+0.5*d
    var point:=frame*posed
    var hit:=find(point)
    expect(hit.get("node")==key and hit.get("skinned",false),"missed "+key+" at "+str(point)+" "+str(hit))
    if failed:return point
    expect(hit.triangle==1 and hit.mesh=="panel","wrong source triangle")
    close(Geometry.vec(hit.point),point,"world hit")
    close(Geometry.vec(hit.localPosedPoint),posed,"posed hit")
    close(Geometry.vec(hit.localPoint),ORIGINAL,"editable rest hit")
    close(Geometry.vec(hit.barycentric),Vector3(0.2,0.3,0.5),"CCW source barycentric")
    close(Geometry.vec(hit.normal),(c-a).cross(d-a).normalized(),"normal")
    var info:=Observation.info(stage,key)
    expect(info.visible and info.skinned and info.jointCount==4,"deformation metadata")
    close(Geometry.vec(info.aabb.min),frame*(a+Vector3.LEFT*0.05*bend),"posed min")
    close(Geometry.vec(info.aabb.max),frame*c,"posed max")
    expect(skin.visual.custom_aabb.encloses(skin.bounds()),"render culling clips a deformed vertex")
    var draw:MeshInstance3D=skin.visual
    expect(draw.get_node(draw.skeleton)==skin.skeleton and draw.get_skin_reference()!=null,"missing skeleton")
    var arrays:=draw.mesh.surface_get_arrays(0)
    var weights:PackedFloat32Array=arrays[Mesh.ARRAY_WEIGHTS]
    var bones:PackedInt32Array=arrays[Mesh.ARRAY_BONES]
    for i in 4:
        var sum:=0.0
        var position:=Vector3.ZERO
        for j in range(4*i,4*i+4):
            var bone:=bones[j]
            var rendered:Transform3D=skin.skeleton.get_bone_global_pose(bone)*draw.skin.get_bind_pose(bone)
            sum+=weights[j]
            position+=(rendered*arrays[Mesh.ARRAY_VERTEX][i])*weights[j]
        expect(absf(sum-1.0)<0.000001,"quantization lost weight")
        close(position,skin.vertices[i],"picker differs from render skeleton")
    return point

func instances()->void:
    stage.enter("main",false)
    expect(stage.skins.instances.size()==2,"missing skins")
    var left=stage.skins.instances[LEFT]
    var right=stage.skins.instances[RIGHT]
    expect(left.surface==right.surface and left.visual.skin!=right.visual.skin,"unsafe surface reuse")
    expect(stage.meshes.panel!=left.visual.mesh and stage.batched_parts==2,"ordinary draws lost rigid batching")
    var rigid:=find(ORIGINAL)
    expect(rigid.get("node")=="fixed" and not rigid.has("skinned"),"rigid hit changed")
    var rest:=check_hit(LEFT,Vector3.ZERO,0)
    check_hit(RIGHT,Vector3.ZERO,0)
    mask("flags@0",[LEFT])
    mask("flags",[LEFT,RIGHT])
    stage.set_clock(1)
    expect(left.vertices.is_empty() and not left.picker,"eager poses or stale picker")
    expect(find(rest).is_empty(),"rest geometry still intercepts pointer")
    var point:=check_hit(LEFT,Vector3.UP*1.8,1)
    check_hit(RIGHT,Vector3.DOWN*1.8,1)
    mask(LEFT,[LEFT],point)
    var picker:TriangleMesh=left.picker
    stage.set_clock(1)
    expect(left.picker==picker,"unchanged pose discarded its picker")
    stage.parts.shade.visible=true
    expect(find(point).get("node")=="shade","occlusion ordering")
    var report:=Observation.snapshot(stage,[LEFT,"shade"])
    expect(not report.boundsIntersect,"disjoint bounds")
    stage.parts.shade.position.z=0.1
    expect(Observation.snapshot(stage,[LEFT,"shade"]).boundsIntersect,"deformed bounds did not overlap")
    stage.parts.shade.visible=false
    stage.parts["flags@0"].visible=false
    mask(LEFT,[])
    expect(not Observation.info(stage,LEFT).visible and find(point).is_empty(),"hidden mesh selected")
    stage.set_clock(0)
    stage.parts["flags@0"].visible=true
    mask(LEFT,[LEFT])
    check_hit(LEFT,Vector3.ZERO,0)
    expect(left.picker!=picker and find(point).is_empty(),"old pose after seek")
    stage.set_clock(1)
    check_hit(LEFT,Vector3.UP*1.8,1)
    stage.parts["flags@0/carrier"].position+=Vector3.RIGHT
    stage.skins.solve()
    check_hit(LEFT,Vector3(1,1.8,0),1)
    check_hit(RIGHT,Vector3.DOWN*1.8,1)

func follow()->void:
    stage.enter("follow",false)
    expect(stage.skins.instances.size()==1,"stale instances after scene change")
    var part=stage.skins.instances.panel
    part.bounds()
    close(part.vertices[0],A,"rest in nested parent")
    var frame:Transform3D=stage.parts.frame.global_transform
    var offset:Transform3D=stage.parts.panel.transform
    stage.parts.goal.position=Vector3.UP*2
    stage.set_clock(0)
    part.bounds()
    var expected:=frame*(Basis(Vector3.BACK,PI/2)*(offset*A))
    close(stage.parts.panel.global_transform*part.vertices[0],expected,"skin lagged IK pose")
    stage.parts.goal.position=Vector3(1,1,0)
    stage.set_clock(0)
    part.bounds()
    close(part.vertices[0],A,"IK drift")

func miniature()->void:
    stage.enter("mini",false)
    var instance=stage.skins.instances.panel
    stage.parts.spacer.position.x+=0.0006
    stage.set_clock(0)
    var hit:=find(ORIGINAL+Vector3.RIGHT*0.3)
    expect(hit.get("node")=="panel","selection lost a magnified submillimeter mesh")
    if failed:return
    close(Geometry.vec(hit.barycentric),Vector3(0.2,0.3,0.5),"small mesh barycentrics")
    close(1000*Geometry.vec(hit.localPoint),ORIGINAL,"small mesh source point")
    var picker:TriangleMesh=instance.picker
    stage.parts.panel.position=Vector3.ONE*1e7
    stage.set_clock(0)
    expect(instance.picker==picker,"global translation invalidated local pose")
    close(1000*instance.vertices[0],A+Vector3.RIGHT*0.3,"lost submillimeter local precision")

func _initialize()->void:
    call_deferred("exercise")

func exercise()->void:
    stage=Stage.new()
    root.add_child(stage)
    var data:Dictionary=JSON.parse_string(FileAccess.get_file_as_string("res://skin.json"))
    expect(stage.load_data(data),"load")
    instances()
    var mesh=stage.meshes.panel
    follow()
    miniature()
    data=data.duplicate(true)
    data.meshes.panel=null
    data.scenes.main.nodes=null
    data.scenes.main.channels=null
    expect(stage.load_data(data),"reused mesh")
    stage.enter("main",false)
    expect(stage.meshes.panel==mesh,"lost mesh on delta")
    check_hit(LEFT,Vector3.ZERO,0)
    if not failed:print("skin player checks passed")
    quit(1 if failed else 0)
