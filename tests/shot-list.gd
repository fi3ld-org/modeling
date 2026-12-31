extends SceneTree

const Capture=preload("res://capture.gd")
const VIEWS:=[
    {"scene":"main","nodes":["box","missing","hidden"],"pixel":[0.5,0.5]},
    {"scene":"main","position":[3,0,8],"target":[3,0,0],"pixel":[0.5,0.5]},
    {"scene":"main","fit":{"node":"group","from":[0,0,1]},"nodes":["row@1"]},
    {"scene":"sheet","time":1,"fit":{"node":"page"},"nodes":["upper"],"pixel":[0.5,0.5]},
    {"scene":"sheet","pixel":[0.5,0.5],"nodes":["upper"]},
    {"scene":"main","pixel":[0,0]},
    {"scene":"sheet","time":0.5,"position":[0,3,8],"target":[0,0,0]},
    {"scene":"sheet","time":1,"fit":{"node":"page"},"nodes":["upper"],"pixel":[0.5,0.5]},
]

# Headless Godot has no rasterizer. Mark each frame so decoding the actual
# encoded sheet can still verify read count, ordering and camera transitions.
class Reader:
    extends "res://player.gd"
    var reply:={}
    var reads:=[]
    var resize:=-1
    var lost:=-1
    var expected_pass:="beauty"
    var material_ok:=true
    var entries:=0

    func enter(key:String,animate:bool)->void:
        if camera.environment:material_ok=false
        entries+=1
        super(key,animate)

    func answer(command:Dictionary,result:Dictionary)->void:
        reply=result.duplicate(true)
        super(command,result)

    func _process(dt:float)->void:
        super(dt)
        RenderingServer.frame_post_draw.emit()

    func viewport_image()->Image:
        var aux:=expected_pass!="beauty"
        if (camera.environment!=null)!=aux:material_ok=false
        for draw in container.find_children("*","GeometryInstance3D",true,false):
            if aux and not draw.material_override is ShaderMaterial:material_ok=false
            if not aux and draw.material_override!=styles.gold:material_ok=false
        var i:=reads.size()
        reads.append([scene_id,elapsed,Observation.array(camera.position),Observation.array(pivot)])
        if i==lost:return null
        var image:=Image.create_empty(63 if i==resize else 64,24,false,Image.FORMAT_RGB8)
        image.fill(Color8(20+i*25,1,1))
        return image

var stage:=Reader.new()
var failed:=false

func expect(ok:bool,reason:String)->void:
    if not ok and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    call_deferred("exercise")

func _process(_delta:float)->bool:
    if Time.get_ticks_msec()<9000:return false
    printerr("CHECK FAILED: timeout")
    quit(1)
    return true

func execute(command:Dictionary)->Dictionary:
    stage.reply={}
    stage.reads.clear()
    stage.entries=0
    stage.expected_pass=command.get("pass","beauty")
    stage.receive([JSON.stringify(command)])
    while stage.reply.is_empty():await process_frame
    expect(not stage.busy and not stage.play and not stage.controls,"must stay paused")
    expect(not stage.camera.environment and stage.material_ok,"pass leaked or missing")
    for draw in stage.container.find_children("*","GeometryInstance3D",true,false):
        expect(draw.material_override==stage.styles.gold,"stale material")
    return stage.reply

func validate()->void:
    var command:={"op":"frame","id":"request","shots":VIEWS}
    expect(Capture.valid_shots(stage,command),"rejected valid list")
    expect(Capture.valid_shots(stage,command.merged({"width":2560})),"large contact sheet")
    var single:={"scene":"main"}
    var limits:={"scene":"sheet","time":86400,"fit":{"node":"row@1/sub-node","padding":0.4,"from":[0,1,0]}}
    expect(Capture.valid_shots(stage,{"op":"frame","shots":[single,limits],"width":128,"pass":"depth","span":0.01}),"limits")
    for extra in [{"op":"observe"},{"shots":[]},{"shots":null},{"shots":[single]},{"shots":VIEWS+[single]},
        {"width":127},{"width":2561},{"encoding":"webp"},{"pass":"mask"},{"pass":"mask","focus":"box"},
        {"span":100},{"span":10001,"pass":"depth"},{"pass":"unknown"},{"time":0},{"fit":{"node":"group"}},
        {"nodes":[]},{"pixel":[0,0]},{"scene":"main"},{"samples":[]},{"turntable":3},{"times":[0,1]},
        {"position":[0,0,4],"target":[0,0,0]},{"take":"preview"},{"ticks":[0,5]},{"sequence":[{"steps":4}]}]:
        expect(not Capture.valid_shots(stage,command.merged(extra,true)),"accepted mixed "+str(extra))
    for bad in [null,1,{},{"scene":"absent"},{"scene":"main","pass":"beauty"},{"scene":"main","time":-1},
        {"scene":"main","time":INF},{"scene":"main","pixel":[0,1.1]},{"scene":"main","pixels":[[0,0],[1,1]]},
        {"scene":"main","nodes":"box"},{"scene":"main","nodes":[1]},{"scene":"main","nodes":["#"]},
        {"scene":"main","nodes":["a","b","c","d","e","f","g","h","i"]},{"scene":"main","target":[0,0,0]},
        {"scene":"main","position":[0,0,0],"target":[0,0,0.001]},
        {"scene":"sheet","position":[0,0,10],"target":[0,0,0],"fit":{"node":"page"}}]:
        expect(not Capture.valid_shots(stage,{"op":"frame","shots":[single,bad]}),"invalid shot "+str(bad))
    for fit in [null,{},{"node":""},{"node":"box","padding":0.41},{"node":"box","from":[0,0,0]},
        {"node":"box","from":[0,0]},{"node":"box","time":0}]:
        expect(not Capture.valid_shots(stage,{"op":"frame","shots":[single,{"scene":"main","fit":fit}]}),"invalid fit")
    stage.handle({"op":"play","take":"preview"})
    var before:=stage.container
    stage.handle({"op":"frame","shots":[{"scene":"sheet"},{"scene":"absent"}]})
    expect(stage.reply.has("error") and stage.container==before and stage.play and stage.take_info().tick==0,"mutated before validation")

func check_shots()->void:
    var command:={"op":"frame","shots":VIEWS,"encoding":"png","width":512,"pass":"clay"}
    var reply:=await execute(command)
    expect(not reply.has("error") and not reply.has("take"),"list failed "+str(reply.get("error","")))
    if failed:return
    var sheet:Dictionary=reply.sheet
    expect(stage.entries==4 and stage.reads.size()==8 and sheet.poses.size()==8,"unnecessary scene construction or missed shot")
    var image:=Image.new()
    expect(image.load_png_from_buffer(Marshalls.base64_to_raw(reply.frame.base64))==OK,"PNG")
    for i in VIEWS.size():
        var item:Dictionary=sheet.poses[i]
        expect(item.scene==VIEWS[i].scene and item.time==VIEWS[i].get("time",0),"clock or scene")
        expect([item.scene,item.time,item.eye,item.target]==stage.reads[i],"stale pose "+str(i))
        expect(item.has("nodes")==VIEWS[i].has("nodes") and item.get("nodes")==VIEWS[i].get("nodes"),"tracked names")
        expect(item.points.size()==VIEWS[i].get("nodes",[]).size(),"points")
        expect(item.has("hit")==VIEWS[i].has("pixel") and item.has("fit")==VIEWS[i].has("fit"),"optional metadata")
        var x:int=(i%sheet.columns)*sheet.tile[0]
        var y:int=(i/sheet.columns)*sheet.tile[1]
        expect(image.get_pixel(x,y).r8==20+i*25,"tile order")
    var poses:Array=sheet.poses
    expect(poses[0].hit.node=="box" and poses[0].points[1]==null and not poses[0].points[2].visible,"visibility")
    expect(poses[1].hit.node=="row@1" and poses[1].eye==[3.0,0.0,8.0],"temporary eye")
    expect(poses[2].fit.count==3 and poses[2].points[0].inFrame,"parent fit")
    expect(poses[3]==poses[7] and poses[3].hit.skinned,"posed pick repeatability")
    expect(absf(poses[3].hit.localPoint[1])<0.0001 and absf(poses[3].hit.localPosedPoint[1]-1)<0.0001,"posed and rest point")
    expect(poses[3].fit.max[1]==3.0 and poses[4].points[0].position[1]==1.0,"pose rewind")
    expect(poses[4].eye==[0.0,0.0,8.0] and poses[5].hit.is_empty(),"authored view after fit or miss")
    expect(reply.scene=="sheet" and reply.time==1 and not reply.playing,"last sample")
    expect(reply.camera.position==[0.0,0.0,10.0] and stage.camera.size==6 and not stage.override_view,"camera restoration")
    expect(stage.pivot==Vector3.ZERO and is_equal_approx(stage.camera.near,0.07) and stage.camera.far==4500,"clip restoration")
    var again:=await execute(command.merged({"pass":"beauty"},true))
    expect(again.sheet.poses==poses and again.frame==reply.frame,"repeatable list")

func failures()->void:
    var command:={"op":"frame","pass":"depth","span":8,"shots":[VIEWS[0],VIEWS[3]]}
    for key in ["hidden","empty","absent"]:
        var bad:=command.merged({"shots":[VIEWS[3],{"scene":"main","fit":{"node":key}}]},true)
        var problem:=await execute(bad)
        expect(problem.has("error") and problem.error.contains("Shot 2") and problem.error.contains(key),"fit error")
        expect(stage.reads.size()==1 and stage.camera.position==Vector3(0,0,7),"invalid shot leaked camera")
    stage.resize=1
    var resized:=await execute(command)
    expect(resized.has("error") and not resized.has("frame") and stage.camera.size==6,"resize")
    stage.resize=-1
    stage.lost=1
    var lost:=await execute(command)
    expect(lost.has("error") and not lost.has("frame") and stage.camera.size==6,"lost image")
    stage.lost=-1
    var last:=await execute({"op":"frame","shots":[VIEWS[0],VIEWS[1]]})
    expect(last.camera.position==[0.0,0.0,7.0] and last.sheet.poses[1].eye!=last.camera.position,"manual camera restore")
    var mask:=await execute({"op":"frame","pass":"mask","focus":"box"})
    expect(mask.has("silhouette"),"single mask after shots")

func exercise()->void:
    root.add_child(stage)
    validate()
    await check_shots()
    await failures()
    if not failed:print("shot list checks passed")
    quit(1 if failed else 0)
