extends SceneTree

const Replay=preload("res://replay.gd")
const Capture=preload("res://capture.gd")
const Take=preload("res://take.gd")
const TICKS:=[0,1,2,7,8,9,15,20,31,43,59,60]
const NODES:=["hero","ball","flag","beacon"]
const INPUT:=[{"steps":7,"forward":1},{"steps":1,"action":true,"right":1},
    {"steps":12,"jump":true,"lift":0.4},{"steps":40,"forward":1,"right":0.2}]

# Headless Godot has no rasterizer or post-draw signal. Exercise the actual
# player, physics, material overrides and image encoder. Supply only the frame
# boundary and a known strip whose length encodes the true physics tick.
class HeadlessPlayer:
    extends "res://player.gd"
    var reply:={}
    var reads:=[]
    var full_size:=false
    var resize_tick:=-1
    var omitted_tick:=-1
    var mask_ok:=true
    var max_batch:=0
    var count:=0

    func _physics_process(dt:float)->void:
        if remaining>0:
            count+=1
            if replay and camera.environment!=null:mask_ok=false
        super(dt)

    func _process(dt:float)->void:
        max_batch=maxi(count,max_batch)
        count=0
        super(dt)
        if replay and replay.drawing and total_ticks-remaining==omitted_tick:return
        RenderingServer.frame_post_draw.emit()

    func viewport_image()->Image:
        var tick:=total_ticks-remaining
        reads.append(tick)
        if replay and pending.get("pass")=="mask":
            var draw:MeshInstance3D=parts.hero.get_child(0)
            var mat:=draw.material_override
            mask_ok=mask_ok and mat is ShaderMaterial and mat.get_shader_parameter("selected")==1.0
        var shot:=Image.create_empty(800,628,false,Image.FORMAT_RGBA8) if full_size else \
            Image.create_empty(72 if tick==resize_tick else 68,16,false,Image.FORMAT_RGB8)
        shot.fill(Color.BLACK)
        shot.fill_rect(Rect2i(0,0,tick+1,1),Color.WHITE)
        return shot

    func answer(command:Dictionary,result:Dictionary)->void:
        reply=result.duplicate(true)
        super(command,result)

var stage:=HeadlessPlayer.new()
var failed:=false

func expect(value:bool,reason:String)->void:
    if not value and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    call_deferred("exercise")

func request(scene:String)->Dictionary:
    return {"op":"frame","scene":scene,"sequence":INPUT,"nodes":NODES,"pace":8,
        "pass":"mask","focus":"hero","encoding":"png","sampleEvery":1}

func execute(command:Dictionary)->Dictionary:
    stage.reply={}
    stage.reads.clear()
    stage.last_scenes.clear()
    stage.receive([JSON.stringify(command)])
    var limit:=Time.get_ticks_msec()+4000
    while stage.reply.is_empty() and Time.get_ticks_msec()<limit:await process_frame
    expect(not stage.reply.is_empty(),"no reply")
    expect(not stage.busy and not stage.play and stage.remaining==0 and stage.replay==null,"unfinished replay")
    expect(stage.pending.is_empty() and stage.trace.is_empty(),"pending or stale samples")
    expect(stage.camera.environment==null and stage.parts.hero.get_child(0).material_override==stage.styles.gold,"stale pass")
    return stage.reply

func validate()->void:
    expect(Take.valid_frame({"width":1600}),"single-frame limit")
    for fields in [{"times":[0,1,2,3,4,5,6,7]},{"turntable":8},{"ticks":TICKS}]:
        expect(Take.valid_frame(fields.merged({"width":2560})),"sheet limit")
        expect(not Take.valid_frame(fields.merged({"width":2561})),"oversized sheet")
    var before:=stage.container
    for fields in [{"width":1601},{"times":[0]},{"times":[0,1,2,3,4,5,6,7,8]},
        {"turntable":1},{"turntable":9},{"turntable":2.5},{"times":[0,1],"turntable":3},
        {"time":0,"times":[0,1]},{"times":[0,-1]},{"times":[0,1],"nodes":NODES+NODES+["extra"]}]:
        stage.reply={}
        stage.handle({"op":"frame","scene":"arrival","width":2560}.merged(fields,true))
        expect(stage.reply.has("error") and stage.container==before,"invalid view mutated player "+str(fields))
    var valid:=request("main")
    valid.ticks=TICKS
    valid.width=2560
    expect(Replay.valid(valid),"valid schedule rejected")
    var segment:={"steps":600}
    expect(Replay.valid(valid.merged({"sequence":[segment,segment,segment],"ticks":[0,1800]},true)),"max length")
    for fields in [{"ticks":[60]},{"ticks":[0,1,2,3,4,5,6,7,8,9,10,11,60]},{"ticks":[-1,60]},{"width":2561},
        {"ticks":[2,1,60]},{"ticks":[0,0,60]},{"ticks":[2.5,60]},{"ticks":[0,59]},
        {"ticks":[0,61]},{"ticks":["0",60]},{"sequence":[]},{"sequence":[{"steps":60.1}]},
        {"sequence":[segment,segment,segment,{"steps":1}]},{"sequence":[{"steps":601}]},
        {"sequence":[{"steps":60,"action":1}]},{"time":0},{"times":[0,1]},{"pixel":[0,0]},
        {"turntable":3},{"nodes":NODES+NODES+["extra"]},{"op":"step"},{"pace":3}]:
        var bad:=valid.merged(fields,true)
        expect(not Replay.valid(bad),"invalid "+str(fields))
    stage.handle(valid.merged({"scene":"arrival","ticks":[0,59]},true))
    expect(stage.scene_id=="main" and stage.reply.has("error"),"invalid schedule changed scene")

func check_sheet(result:Dictionary)->void:
    expect(stage.reads==TICKS,"captured ticks "+str(stage.reads))
    var sheet:Dictionary=result.sheet
    expect(sheet.nodes==NODES and sheet.poses.size()==TICKS.size(),"sheet metadata")
    var decoded:=Image.new()
    expect(decoded.load_png_from_buffer(Marshalls.base64_to_raw(result.frame.base64))==OK,"PNG")
    expect(decoded.get_width()==sheet.tile[0]*sheet.columns and decoded.get_height()==sheet.tile[1]*sheet.rows,"tile grid")
    for i in TICKS.size():
        var tick:int=TICKS[i]
        var pose:Dictionary=sheet.poses[i]
        expect(pose.tick==tick and pose.silhouette.pixels==tick+1,"mask metadata at "+str(tick))
        var x:int=(i%sheet.columns)*sheet.tile[0]
        var y:int=(i/sheet.columns)*sheet.tile[1]
        expect(decoded.get_pixel(x+tick,y).r>0.9 and decoded.get_pixel(x+tick+1,y).r<0.1,"tile order")
        expect(pose.points[0].has("uv") and pose.points[0].visible,"camera projection")
        if tick==0:
            expect(pose.time==0.0 and pose.scene==result.history[0],"initial pose")
            continue
        var sample:Dictionary=result.samples[tick-1]
        expect(sample.tick==tick and pose.scene==sample.scene and pose.time==sample.time,"scene or time")
        for j in NODES.size():
            var key:String=NODES[j]
            if sample.positions.has(key):expect(pose.points[j].position==sample.positions[key],"pose lost "+key)
            else:expect(pose.points[j]==null,"missing "+key)
    expect(sheet.poses.back().eye==result.camera.position and sheet.poses.back().target==result.camera.target,"last camera")

func compare(scene:String)->void:
    var command:=request(scene)
    var baseline:=await execute(command)
    expect(stage.reads==[60] and not baseline.has("sheet"),"legacy frame")
    command.ticks=TICKS
    command.width=2560
    stage.full_size=scene=="launch"
    Engine.max_physics_steps_per_frame=5
    var result:=await execute(command)
    expect(not result.has("error"),"sample error "+str(result.get("error","")))
    if failed:return
    expect(Engine.time_scale==1.0 and Engine.physics_ticks_per_second==60 and Engine.max_physics_steps_per_frame==5,"engine settings")
    expect(result.samples.size()==60 and not result.playing and stage.mask_ok,"sampling or pass")
    for key in ["samples","history","scene","time","completed","player","objects","contacts","triggers"]:
        expect(baseline[key]==result[key],"different "+key+" after sampling "+scene)
    check_sheet(result)
    if stage.full_size:
        stage.full_size=false
        expect(result.sheet.tile==[800,628] and result.frame.width==2400 and result.frame.height==2512,"lost native pixels")
        expect(Marshalls.base64_to_raw(result.frame.base64).size()<=Capture.MAX_BYTES,"large sheet budget")
    if scene=="main":
        expect(not result.contacts.is_empty(),"missing impact")
        var bottom:float=result.samples[31].positions.ball[1]
        expect(bottom<0.5 and result.samples[43].positions.ball[1]>bottom+0.3,"no actual bounce")
        expect(not result.sheet.poses[3].points[2].visible and result.sheet.poses[4].points[2].visible,"action boundary")
    else:
        expect(result.scene=="arrival" and result.history==["launch","arrival"],"transition")
        expect(result.sheet.poses[4].time==0.0 and result.sheet.poses[4].eye==[0.0,4.0,10.0],"first new camera "+str(result.sheet.poses[4]))
        expect(not result.sheet.poses[4].points[3].visible and result.sheet.poses[5].points[3].visible,"jump boundary")

func last_transition()->void:
    var command:=request("launch")
    command.sequence=[{"steps":59},{"steps":1,"action":true}]
    command.ticks=TICKS
    var result:=await execute(command)
    check_sheet(result)
    var poses:Array=result.sheet.poses
    expect(poses[10].scene=="launch" and poses[11].scene=="arrival","last tick missed scene change")
    expect(result.scene=="arrival" and result.time==0.0 and poses[11].time==0.0,"stale final frame")
    expect(poses[10].points[3]==null and not poses[11].points[3].visible,"last tick tracked parts")

func rates()->void:
    var command:={"op":"frame","scene":"main","nodes":NODES,"sampleEvery":1,
        "sequence":[{"steps":9,"forward":1},{"steps":11,"right":0.7,"action":true}]}
    var reference:=await execute(command)
    command.ticks=[1,9,10,20]
    for speed in [1,2,4,8]:
        command.pace=speed
        var result:=await execute(command)
        expect(stage.reads==command.ticks,"wrong sample times at "+str(speed))
        expect(result.samples==reference.samples and result.player==reference.player,"trajectory at "+str(speed))
        expect(result.passName=="beauty" and not result.sheet.poses[0].has("silhouette"),"beauty metadata")
    command.sequence=[{"steps":1}]
    command.ticks=[0,1]
    Engine.time_scale=0.5
    Engine.physics_ticks_per_second=30
    var single:=await execute(command)
    expect(single.sheet.poses.size()==2 and absf(single.time-1.0/60)<0.000001,"one-tick capture")
    expect(Engine.time_scale==0.5 and Engine.physics_ticks_per_second==30,"nondefault speed not restored")
    Engine.time_scale=1.0
    Engine.physics_ticks_per_second=60

func jpeg_budget()->void:
    # A detailed band next to a flat area puts this sheet just over the
    # default JPEG budget. Keep the original pixels with a modest quality
    # adjustment before resorting to per-tile resampling.
    var bytes:=PackedByteArray()
    bytes.resize(800*628*3)
    var rng:=RandomNumberGenerator.new()
    rng.seed=82
    for i in range(0,800*180*3):bytes[i]=rng.randi()%256
    var shot:=Image.create_from_data(800,628,false,Image.FORMAT_RGB8,bytes)
    var sheet:=Capture.Sheet.new(12)
    for i in 12:
        shot.fill_rect(Rect2i(0,180,800,448),Color8(10+20*i,12,16))
        expect(Capture.append(sheet,shot,2560),"full-size JPEG tile")
    var encoded:=Capture.encode(sheet,false)
    var packed:=Marshalls.base64_to_raw(encoded.base64)
    expect(packed.size()<=Capture.MAX_BYTES and encoded.mime=="image/jpeg","JPEG budget")
    var decoded:=Image.new()
    expect(decoded.load_jpg_from_buffer(packed)==OK and decoded.get_size()==Vector2i(2400,2512),"JPEG resolution")
    for i in 12:
        var pixel:=sheet.cell(i)*sheet.tile+Vector2i(400,314)
        expect(absi(decoded.get_pixelv(pixel).r8-(10+20*i))<=3,"JPEG tile order")

func exercise()->void:
    root.add_child(stage)
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://replay.json"))),"load")
    stage.enter("main",false)
    validate()
    await compare("main")
    await compare("launch")
    await last_transition()
    expect(stage.max_batch>1,"no multi-tick frames")
    await rates()
    var command:=request("main")
    command.ticks=[1,8,60]
    stage.resize_tick=8
    var bad:=await execute(command)
    expect(bad.has("error") and not bad.has("frame") and stage.reads==[1,8],"resize")
    expect(Engine.time_scale==1.0 and Engine.physics_ticks_per_second==60 and Engine.max_physics_steps_per_frame==5,"engine restoration after error")
    stage.resize_tick=-1
    stage.omitted_tick=8
    var skipped:=await execute(command)
    expect(skipped.has("error") and not skipped.has("frame") and stage.reads==[1],"discard mislabeled images")
    expect(not RenderingServer.frame_post_draw.is_connected(stage.capture_tick),"dangling frame callback")
    expect(Engine.time_scale==1.0 and Engine.physics_ticks_per_second==60 and Engine.max_physics_steps_per_frame==5,"engine restoration after skipped render")
    stage.omitted_tick=-1
    var after:=await execute({"op":"frame","scene":"main","times":[0,0.2,0.1],"width":2560})
    expect(after.sheet.poses.size()==3 and not after.sheet.poses[0].has("tick"),"timeline after error")
    var spin:=await execute({"op":"frame","scene":"main","turntable":3,"width":2560})
    expect(spin.sheet.poses[0].eye==spin.camera.position and spin.sheet.poses[1].eye!=spin.camera.position,"preserve orbit")
    jpeg_budget()
    if not failed:print("replay checks passed")
    quit(1 if failed else 0)
