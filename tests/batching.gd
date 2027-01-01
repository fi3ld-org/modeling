extends SceneTree

const Stage=preload("res://stage.gd")
const Observation=preload("res://observation.gd")
const Geometry=preload("res://mesh.gd")
var stage
var failed:=false
var frames:=0
var discarded:WeakRef

func expect(value:bool,reason:String)->void:
    if not value and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    stage=Stage.new()
    root.add_child(stage)

func draws()->Array:
    return stage.container.find_children("*","GeometryInstance3D",true,false)

# Decode exactly the two mask words given to the vertex shader. Check draw
# ownership as well as IDs, including exact instance names and model prefixes.
func masks(focus:String,expected:Array)->void:
    var original:={}
    var environment=stage.camera.environment
    for draw in draws():original[draw]=draw.material_override
    var state:=Observation.begin_pass(stage,"mask",30.0,focus)
    var visible:=[]
    for draw in draws():
        var mat:ShaderMaterial=draw.material_override
        var index:int=mat.get_shader_parameter("index")
        var bits:Vector2i=mat.get_shader_parameter("selected_bits")
        var all_selected:bool=mat.get_shader_parameter("selected")==1.0
        if draw.has_meta("batch_ids"):
            var ids:PackedStringArray=draw.get_meta("batch_ids")
            for i in ids.size():
                var lane:=bits.x if i<16 else bits.y
                if all_selected or ((lane>>(i%16))&1)==1:visible.append(ids[i])
        elif draw is MultiMeshInstance3D:
            for i in draw.multimesh.instance_count:
                if all_selected or index==i:visible.append(draw.get_meta("part")+"@"+str(i))
        elif all_selected:visible.append(draw.get_parent().get_meta("part"))
    visible.sort()
    expected.sort()
    expect(visible==expected,"mask "+focus+" produced "+str(visible))
    Observation.end_pass(state)
    expect(stage.camera.environment==environment,"environment not restored")
    for draw in draws():expect(draw.material_override==original[draw],"material not restored")

func check_main()->void:
    var report:=Observation.snapshot(stage,["towers@1/pole","towers@10/pole"])
    expect(report.batches==3 and report.batchedParts==74,"static and direct repeat counts")
    expect(draws().size()==6,"expected three singleton draws")
    for key in ["remote","blue","engraving"]:
        expect(stage.parts.has(key),"singleton "+key)
    for key in ["towers@1/pole","towers@10/pole","strip@1","strip@10","flagB"]:
        var info:=Observation.info(stage,key)
        var size:Vector2=stage.camera.get_viewport().get_visible_rect().size
        var hit:=Observation.pick(stage,[info.pixel[0]/size.x,info.pixel[1]/size.y])
        expect(hit.get("node")==key,"pick "+key+" got "+str(hit))
        expect(hit.get("triangle",-1)>=0,"triangle index")
        expect(info.visible and info.visibleBoundsPx[2]>0,"projected bounds "+key+" "+str(info))
        expect(not stage.parts.has(key),"should be instanced "+key)
        masks(key,[key])
    masks("towers@1",["towers@1/lamp","towers@1/pole"])
    masks("towers@10",["towers@10/lamp","towers@10/pole"])
    masks("towers@15/lamp",["towers@15/lamp"])
    masks("towers",stage.spec.keys().filter(func(k):return k.begins_with("towers@") and k.contains("/")))
    masks("strip",stage.spec.keys().filter(func(k):return k.begins_with("strip@")))
    masks("unknown",[])
    for kind in ["depth","normals","clay"]:
        var state:=Observation.begin_pass(stage,kind,30.0,"towers@1")
        for draw in draws():
            expect(draw.material_override.get_shader_parameter("selected_bits")==Vector2i.ZERO,"stale selection "+kind)
        Observation.end_pass(state)
    discarded=weakref(draws()[0])

func check_motion()->void:
    stage.enter("moving",false)
    var mixed:=Geometry.compatibility_472()
    expect(stage.batches==(6 if mixed else 12) and stage.batched_parts==24,"separate moving anchors")
    for key in ["slide","spin","gate","arch","base","pilot","solo","trigger","pulley","look","lamp"]:
        expect(stage.parts.has(key),"retained target "+key)
    expect(not Observation.info(stage,"gate/rack@0/right").visible,"hidden parent")
    stage.set_clock(1.0)
    stage.parts.pilot.position=Vector3(.1,0,0)
    stage.check_cues(false,false)
    expect(Observation.info(stage,"gate/rack@0/right").visible,"show parent")
    expect(not Observation.info(stage,"arch/rack@0/right").visible,"hide parent")
    expect(not stage.parts.lamp.visible,"hide single target")
    expect(stage.parts.solo.rotation.y>0.1,"solo track")
    # The headless renderer returns identity for every GPU transform readback.
    # Test the matrices and exact slot order passed to set_instance_transform.
    var planned:={}
    var animated:={"solo":{"rotation":true},"slide":{"position":true}}
    for batch in Geometry.plan_batches(stage.stage,animated,stage.styles,stage.meshes):
        planned[batch.ids[0]]=batch
    for draw in draws():
        if not draw.has_meta("batch_ids"):continue
        var ids:PackedStringArray=draw.get_meta("batch_ids")
        expect(ids.size()==(4 if mixed else 2),"moving group size")
        var anchor:String=ids[0].get_slice("/",0)
        expect(draw.get_parent()==stage.parts[anchor],"anchor "+anchor)
        var group=planned[ids[0]]
        expect(ids==group.ids,"instance order "+anchor)
        expect(not draw.global_transform.basis.is_conformal(),"stretch must remain on draw node")
        expect(group.instance_normals==mixed,"instance normal matrix path")
        for i in ids.size():
            var key:String=ids[i]
            if not mixed:expect(group.transforms[i].basis.is_conformal(),"non-uniform instance normals")
            var model:Transform3D=draw.global_transform*group.transforms[i]
            var wanted:Transform3D=stage.transform_for(key)
            expect(model.is_equal_approx(wanted),"composed transform "+key+" got "+str(model)+" expected "+str(wanted))
            var normal:=(model.basis.inverse().transposed()*Vector3.ONE).normalized()
            var expected:=(wanted.basis.inverse().transposed()*Vector3.ONE).normalized()
            expect(normal.distance_to(expected)<0.00001,"composed normal "+key)
            expect(draw.is_visible_in_tree()==Observation.info(stage,key).visible,"batch visibility "+key)
    masks("spin/rack@1",["spin/rack@1/left","spin/rack@1/right"])

func check_stretches()->void:
    # The LOD marker prevents merging distinct scales, which gives identical
    # source geometry drawn individually for a control pick at every bead.
    stage.meshes.ball.set_meta("levels",{})
    stage.enter("stretches",false)
    expect(stage.batches==0 and draws().size()==34,"LOD grouping")
    var pixels:=[]
    var size:Vector2=stage.camera.get_viewport().get_visible_rect().size
    for key in stage.spec:
        var pixel:Array=Observation.info(stage,key).pixel
        pixels.append([pixel[0]/size.x,pixel[1]/size.y])
    var control:=Observation.picks(stage,pixels)
    for i in control.size():expect(control[i].get("node")==stage.spec.keys()[i],"control pick")
    stage.meshes.ball.remove_meta("levels")
    stage.enter("stretches",false)
    expect(Observation.picks(stage,pixels)==control,"exact hit IDs, normals, triangles and positions")
    if Engine.get_version_info().string.begins_with("4.7.2.stable") and RenderingServer.get_current_rendering_method()=="gl_compatibility":
        expect(Geometry.compatibility_472(),"compatibility regression")
    if not Geometry.compatibility_472():
        expect(stage.batches==0,"unsupported renderer fallback")
        return
    expect(stage.batches==2 and stage.batched_parts==34,"32+2 mixed slots")
    for draw in draws():
        expect(draw.multimesh.mesh==stage.meshes.ball,"unexpected shape copy")
        var ids:PackedStringArray=draw.get_meta("batch_ids")
        masks(ids[0],[ids[0]])
        masks(ids[-1],[ids[-1]])

func check_exclusions()->void:
    var root_part:={"id":"root"}
    var pivot:={"id":"pivot","parent":"root"}
    var left:={"id":"left","parent":"pivot","mesh":"cube","scale":[1,2,1]}
    var right:={"id":"right","parent":"pivot","mesh":"cube","scale":[2,1,1]}
    var sample:={"camera":{},"nodes":[root_part,pivot,left,right]}
    var animate:={"pivot":{"scale":true}}
    expect(Geometry.plan_batches(sample,animate,{},stage.meshes).is_empty(),"clip scale")
    pivot.motion=[{"property":"scale"}]
    expect(Geometry.plan_batches(sample,{}, {},stage.meshes).is_empty(),"procedural scale")
    pivot.motion=[{"property":"rotation"}]
    root_part.scale=[1,0.5,1]
    expect(Geometry.plan_batches(sample,{}, {},stage.meshes).is_empty(),"ancestor cancels draw stretch")
    sample.nodes=[left,right]
    left.erase("parent")
    right.erase("parent")
    left.scale=[-2,1,1]
    expect(Geometry.plan_batches(sample,{}, {},stage.meshes).is_empty(),"reflected leaf")
    left.scale=[0,1,1]
    expect(Geometry.plan_batches(sample,{}, {},stage.meshes).is_empty(),"singular leaf")
    left.scale=[-2,1,1]
    left.id="slot@0"
    right.id="slot@1"
    expect(Geometry.plan_batches(sample,{}, {},stage.meshes).is_empty(),"reflected repeat")

func check_special()->void:
    stage.enter("special",false)
    expect(stage.batches==0 and stage.batched_parts==0,"special draws")
    expect(stage.parts.size()==stage.spec.size(),"all special nodes retained")
    expect(stage.parts.body is RigidBody3D and stage.body_list.size()==1,"body registration")
    for key in ["waterA","waterB@0","waterB@1"]:
        var water=stage.parts[key].get_child(0)
        expect(water.cast_shadow==GeometryInstance3D.SHADOW_CASTING_SETTING_OFF and water.extra_cull_margin==20,"water rendering")
    for key in ["glassA","glassB@0","glassB@1"]:
        var mat=stage.parts[key].get_child(0).material_override
        expect(mat.transparency==BaseMaterial3D.TRANSPARENCY_ALPHA,"glass sorting")

func check_arrays()->void:
    stage.enter("arrays",false)
    var groups:=Geometry.plan_batches(stage.stage,{},stage.styles,stage.meshes)
    expect(groups.size()==3 and stage.batched_parts==14,"repeat group count")
    if groups.size()!=3:return
    var shape:Mesh
    for group in groups:
        var source:Mesh=stage.meshes[group.mesh]
        var basis:=Basis.IDENTITY
        if group.repeat_id=="stone":
            expect(group.prototype==null,"static array shares source")
        else:
            expect(group.prototype!=null and group.prototype!=source,"baked shape")
            if group.prototype==null:return
            if shape:expect(shape==group.prototype,"shared rotating shape")
            shape=group.prototype
            var old:=source.surface_get_arrays(0)
            var baked:=shape.surface_get_arrays(0)
            expect(old[Mesh.ARRAY_INDEX]==baked[Mesh.ARRAY_INDEX],"triangle order")
            var scale:=Vector3(0.54,1.56,0.34)/1.56
            basis=Basis.from_scale(scale)
            for i in old[Mesh.ARRAY_VERTEX].size():
                var vertex:Vector3=old[Mesh.ARRAY_VERTEX][i]*scale
                var normal:Vector3=(old[Mesh.ARRAY_NORMAL][i]/scale).normalized()
                expect(vertex.distance_to(baked[Mesh.ARRAY_VERTEX][i])<0.0001,"baked vertex")
                expect(normal.distance_to(baked[Mesh.ARRAY_NORMAL][i])<0.001,"baked normal")
        for i in group.ids.size():
            expect(group.transforms[i].basis.is_conformal(),"scaled repeat normals")
            var model:Transform3D=group.frame*group.transforms[i]*Transform3D(basis,Vector3.ZERO)
            expect(model.is_equal_approx(stage.transform_for(group.ids[i])),"scaled repeat placement")
    masks("right@3",["right@3"])

func check_dense()->void:
    stage.enter("dense",false)
    var count:=0
    for draw in draws():
        var n:int=draw.multimesh.instance_count
        expect(n>=2 and n<=32,"mixed batch size")
        count+=n
    expect(count==2471 and stage.spec.size()==2824,"dense scene coverage")
    expect(draws().size()==78 and stage.batches==78,"dense scene submissions")
    var selected:=[]
    for i in 7:selected.append("forest@4/leaf"+str(i))
    masks("forest@4",selected)
    masks("forest@10/leaf6",["forest@10/leaf6"])

func reload_main(opacity:float)->void:
    var delta:Dictionary=stage.pack.duplicate(true)
    delta.meshes={"cube":null,"ball":null}
    delta.textures={}
    delta.scenes.main.nodes=null
    delta.scenes.main.channels=null
    delta.materials.copper.opacity=opacity
    expect(stage.load_data(delta),"material delta")
    stage.enter("main",false)
    expect(not stage.spec.has("forest@1/leaf0"),"stale stage data")
    expect(stage.pickers.is_empty(),"stale pick cache")
    expect(stage.batches==(3 if opacity==1.0 else 0),"material delta batching")

func _physics_process(_dt:float)->bool:
    frames+=1
    if frames==2:
        var data=JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))
        expect(stage.load_data(data),"fixture")
        stage.enter("main",false)
        check_main()
        check_motion()
        check_stretches()
        check_exclusions()
        check_special()
        for id in ["lamps","travelling","interactive","rotating","tilted","broad","small","cones"]:
            stage.enter(id,false)
            expect(stage.batched_parts==2 and stage.parts.has("a") and stage.parts.has("b"),"object light limit "+id)
        for id in ["distant","fixed"]:
            stage.enter(id,false)
            expect(stage.batched_parts==4 and not stage.parts.has("a"),"safe draw "+id)
        stage.enter("crowded",false)
        expect(stage.batches==2 and stage.batched_parts==4 and stage.parts.has("center"),"crowded subgroups")
        for draw in draws():
            if not draw.has_meta("batch_ids"):continue
            var keys:PackedStringArray=draw.get_meta("batch_ids")
            expect(Array(keys) in [["left","west"],["right","east"]],"incompatible lamp lists")
            masks(keys[1],[keys[1]])
        stage.enter("mixed_lights",false)
        var paired:=Geometry.compatibility_472()
        expect(stage.batched_parts==(4 if paired else 2) and stage.parts.has("a")!=paired,"independent light lists")
        check_arrays()
        check_dense()
    if frames==5:
        expect(discarded.get_ref()==null,"retained draw after scene change")
        reload_main(0.55)
        reload_main(1.0)
        check_main()
        if not failed:print("batching checks passed")
        quit(1 if failed else 0)
    return false
