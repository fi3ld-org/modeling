extends SceneTree

const Framing=preload("res://framing.gd")
const Observation=preload("res://observation.gd")
const Stage=preload("res://stage.gd")
var stage
var failed:=false
var frames:=0

func _initialize()->void:
    stage=Stage.new()
    root.add_child(stage)

func expect(ok:bool,reason:String)->void:
    if not ok and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func check_framing(id:String,normal:Array,instances:int,views:int)->void:
    var camera:Camera3D=stage.camera
    var transform:=camera.transform
    var size:=camera.size
    var projection:=camera.projection
    var near_clip:=camera.near
    var far_clip:=camera.far
    var pivot:Vector3=stage.pivot
    var fit:=Framing.new()
    var padding:=0.13
    var options:={"node":id,"padding":padding,"from":normal}
    expect(fit.apply(stage,options,views),"fit "+id)
    if failed:return
    expect(fit.result.count==instances,"count "+id+" "+str(fit.result))
    var target:Vector3=stage.pivot
    var arm:=camera.position-target
    var viewport:=camera.get_viewport().get_visible_rect().size
    for i in views:
        stage.face(target+arm.rotated(Vector3.UP,TAU*i/views),target)
        for key in Observation.scope(stage,id):
            if not stage.spec[key].has("mesh") or not Observation.part_visible(stage,key):continue
            for j in 8:
                var point:Vector3=stage.transform_for(key)*Observation.local_bounds(stage,key).get_endpoint(j)
                var uv:=camera.unproject_position(point)/viewport
                expect(camera.is_position_in_frustum(point),"clipped "+id+" "+str(point))
                var tolerance:=padding-0.0002
                expect(uv.x>=tolerance and uv.x<=1.0-tolerance and uv.y>=tolerance and uv.y<=1.0-tolerance,
                    "margin "+id+" "+str(uv)+" "+str(viewport)+" projection "+str(projection))
    if id=="gem":
        var hits:=Observation.picks(stage,[[0.5,0.5],[0.001,0.001],[0.5,0.5]])
        expect(hits.size()==3 and hits[0].get("node")=="gem" and hits[0]==hits[2],"pick order")
        expect(hits[0]==Observation.pick(stage,[0.5,0.5]),"single hit parity")
    fit.restore(stage)
    expect(camera.transform==transform and stage.pivot==pivot,"camera pose")
    expect(camera.projection==projection and camera.size==size,"projection")
    expect(camera.near==near_clip and camera.far==far_clip,"clipping planes")

func _physics_process(_dt:float)->bool:
    frames+=1
    if frames==2:
        var data=JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))
        expect(stage.load_data(data),"fixture")
        stage.enter("main",false)
        var camera:Camera3D=stage.camera
        var transform:=camera.transform
        for id in ["outside","absent","empty"]:
            expect(not Framing.new().apply(stage,{"node":id},1),"empty "+id)
            expect(camera.transform==transform,"camera on error")
        for size in [Vector2i(1280,720),Vector2i(443,723)]:
            root.size=size
            for aspect in [Camera3D.KEEP_HEIGHT,Camera3D.KEEP_WIDTH]:
                camera.keep_aspect=aspect
                for parallel in [false,true]:
                    if parallel:camera.set_orthogonal(12,0.07,4500)
                    else:camera.set_perspective(55,0.07,4500)
                    check_framing("pivot",[1,0.4,0.8],6,7)
                    check_framing("row",[0,0,1],5,3)
                    check_framing("row@1",[0,-1,0],1,1)
                    check_framing("tower",[0.001,1,0],1,4)
                    check_framing("gem",[0,0,1],1,1)
        if not failed:print("framing checks passed")
        quit(1 if failed else 0)
    if frames>8:quit(1)
    return false
