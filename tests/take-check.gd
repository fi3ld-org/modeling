extends SceneTree

const Take=preload("res://take.gd")
const FLIGHT:={"id":"flight","tick":0,"total":55}
const TICKS:=[0,1,3,4,5,6,12,24,32,40,54,55]

# Headless Godot has no rasterizer. Supply just the image and the post-draw
# boundary. All steps, input events, cue transitions and captures are real.
class Recorder:
    extends "res://player.gd"
    var reply:={}
    var pulses:=[]
    var reads:=[]
    var clock_ok:=true

    func answer(command:Dictionary,result:Dictionary)->void:
        reply=result.duplicate(true)
        super(command,result)

    func step(dt:float,axis:Vector2,lift:float,jump:bool,action:bool)->void:
        if absf(dt-1.0/60)>0.000001:clock_ok=false
        if jump or action:pulses.append([take_info().get("tick",-1),jump,action])
        super(dt,axis,lift,jump,action)

    func _process(dt:float)->void:
        super(dt)
        RenderingServer.frame_post_draw.emit()

    func viewport_image()->Image:
        reads.append(take_info().get("tick",-1))
        var image:=Image.create_empty(64,24,false,Image.FORMAT_RGB8)
        image.fill(Color.BLACK)
        return image

var stage:=Recorder.new()
var failed:=false

func expect(value:bool,reason:String)->void:
    if not value and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    call_deferred("exercise")

func _process(_delta:float)->bool:
    if Time.get_ticks_msec()<12000:return false
    printerr("CHECK FAILED: timeout")
    quit(1)
    return true

func now(command:Dictionary)->Dictionary:
    stage.reply={}
    stage.handle(command)
    expect(not stage.reply.is_empty() and not stage.busy,"expected immediate response to "+str(command))
    return stage.reply

func execute(command:Dictionary)->Dictionary:
    stage.reply={}
    stage.reads.clear()
    stage.pulses.clear()
    stage.receive([JSON.stringify(command)])
    while stage.reply.is_empty():await process_frame
    expect(not stage.busy and not stage.play and stage.remaining==0 and stage.replay==null,"unfinished replay")
    expect(not stage.reply.has("error"),"failed "+str(stage.reply.get("error")))
    expect(Engine.time_scale==1.0 and Engine.physics_ticks_per_second==60,"engine timing")
    return stage.reply

func play_through()->Dictionary:
    now({"op":"play"})
    while stage.play:await process_frame
    return now({"op":"observe"})

func compare()->void:
    var command:={"op":"step","take":"flight","nodes":["hero","beacon"],"sampleEvery":1}
    var baseline:=await execute(command)
    expect(baseline.take=={"id":"flight","tick":55,"total":55},"completed take")
    expect(baseline.history==["launch","arrival"] and baseline.samples.size()==55,"history or length")
    expect(stage.pulses==[[4,false,true],[6,true,false]],"actions fire only once")
    var sampled:=await execute(command.merged({"op":"frame","ticks":TICKS,"width":2560},true))
    expect(stage.reads==TICKS,"captured take ticks")
    for key in ["samples","history","scene","time","player","objects","contacts","triggers","take"]:
        expect(baseline[key]==sampled[key],"different "+key+" after sampling")
    var poses:Array=sampled.sheet.poses
    expect(poses[2].scene=="launch" and poses[3].scene=="arrival" and poses[3].time==0,"scene transition")
    expect(not poses[4].points[1].visible and poses[5].points[1].visible,"jump switch")
    for cut in [4,6]:
        var partial:=await execute({"op":"frame","take":"flight","endTick":cut,"ticks":[0,3,cut]})
        expect(partial.take=={"id":"flight","tick":cut,"total":55},"trimmed take")
        var resumed:=await play_through()
        expect(resumed.player==baseline.player and resumed.take==baseline.take,"resumed trajectory")
        expect(stage.pulses==[[4,false,true],[6,true,false]],"no repeated pulse")
    expect(not now({"op":"play"}).has("take"),"manual play after completion")
    now({"op":"pause"})
    var pixels:=[[0,0],[0.5,0.5]]
    var hits:=await execute({"op":"frame","take":"flight","endTick":8,"pixels":pixels})
    var observed:=now({"op":"observe","pixels":pixels})
    expect(hits.hits.size()==2 and observed.hits==hits.hits and observed.take==hits.take,"multiple hits")

func boundaries()->void:
    var long:=Take.new()
    expect(long.bind({"op":"step","take":"long"},stage.pack.takes),"full length")
    expect(long.end_tick==14400 and long.pace==8,"default pace")
    expect(long.bind({"op":"frame","take":"long","pace":1,"endTick":1800},stage.pack.takes),"trim to 1x")
    var many:=await execute({"op":"step","take":"many","endTick":67,"sampleEvery":1})
    expect(many.take.tick==67 and many.take.total==512,"saved segment limit")
    expect(many.samples.size()==64 and many.samples.back().tick==67,"sample bounds")
    var paused:=await execute({"op":"step","take":"flight","endTick":4})
    var root_before:=stage.container
    for extra in [{"take":"absent"},{"take":4},{"endTick":0},{"endTick":56},{"endTick":3.5},
        {"pace":3},{"sampleEvery":1801},{"take":"long","endTick":1801,"pace":1},
        {"ticks":[0,54]},{"endTick":8,"ticks":[2,9]},{"ticks":[0,55],"pixels":[[0,1],[0,0]]},
        {"ticks":[0,55],"fit":{"node":"hero"}},{"pixel":[0,1],"ticks":[0,55]},
        {"op":"play","endTick":2},{"op":"play","pace":2},{"op":"observe"},{"unknown":true},
        {"op":"step","pixel":[0,1]},{"op":"play","width":256},{"width":"big"},{"encoding":"none"},
        {"width":1601},{"width":2561,"ticks":TICKS},{"ticks":[0,1,2,3,4,5,6,7,8,9,10,11,55]},
        {"pass":"mask"},{"pass":"other"},{"nodes":"hero"},{"nodes":[false]},{"nodes":[""]},
        {"span":null},{"pixel":[0]},{"pixels":[[0,0],[1,2]]},{"pixels":[[0,0],[1,1]],"pixel":[0,0]},
        {"time":0},{"times":[0,1]},{"scene":"main"},{"position":[0,0,0]},{"target":[0,0,0]},
        {"turntable":2},{"fit":{}},{"sequence":[{"steps":1}]},{"steps":1},{"action":true}]:
        var command:={"op":"frame","take":"flight"}.merged(extra,true)
        expect(now(command).has("error"),"accepted invalid "+str(extra))
        if failed:return
    var library:Dictionary=JSON.parse_string(FileAccess.get_file_as_string("res://take.json"))
    for name in ["constructor","bad/id","-bad","_bad","0bad"]:
        expect(not Take.valid_library({name:stage.pack.takes.flight},stage.pack.scenes),"bad take name")
    for bad in [{"scene":"missing"},{"extra":1},{"sequence":[]},{"sequence":[{"steps":1,"lift":INF}]},
        {"sequence":[{"steps":1,"action":1}]},{"sequence":[{"steps":0}]},{"sequence":[{"steps":601}]},
        {"sequence":[{"steps":1,"reserved":1}]},{"sequence":stage.pack.takes.long.sequence+[{"steps":1}]},
        {"sequence":stage.pack.takes.many.sequence+[{"steps":1}]}]:
        library.takes.flight=stage.pack.takes.flight.merged(bad,true)
        expect(not stage.load_data(library),"invalid library accepted")
    var unchanged:=now({"op":"observe"})
    expect(stage.container==root_before and not stage.play,"invalid input replaced the scene")
    for key in ["scene","time","history","take","camera","player","triggers"]:
        expect(unchanged[key]==paused[key],"invalid input changed "+key)

func key_event(code:Key,pressed:=true)->void:
    var event:=InputEventKey.new()
    event.keycode=code
    event.pressed=pressed
    stage._unhandled_input(event)

func touch_event(pressed:bool)->void:
    var event:=InputEventScreenTouch.new()
    event.pressed=pressed
    event.position=Vector2(12,40)
    event.index=3
    stage._unhandled_input(event)

func manual()->void:
    var start:=now({"op":"play","take":"flight"})
    expect(start.take==FLIGHT and start.playing and start.scene=="launch","immediate fresh playback")
    expect(Engine.time_scale==1 and Engine.physics_ticks_per_second==60,"normal rate")
    while stage.take_info().tick<7:await physics_frame
    var paused:=now({"op":"pause"})
    for i in 4:await process_frame
    key_event(KEY_F)
    key_event(KEY_A,false)
    expect(now({"op":"observe"}).take==paused.take,"pause or unrelated input")
    now({"op":"play"})
    while stage.take_info().tick==paused.take.tick:await physics_frame
    var place:Vector3=stage.game.subject.position
    var time:=stage.elapsed
    key_event(KEY_E)
    expect(stage.play and stage.take_info().is_empty(),"keyboard takeover")
    expect(stage.elapsed==time and stage.game.subject.position==place,"takeover reset")
    stage.pulses.clear()
    for i in 3:await physics_frame
    expect(stage.pulses==[[-1,false,true]],"action takeover")
    await execute({"op":"step","take":"flight","endTick":3})
    key_event(KEY_D)
    expect(stage.play and not stage.controls and stage.scene_id=="launch","direction takeover")
    key_event(KEY_SPACE)
    touch_event(true)
    now({"op":"play","take":"idle"})
    touch_event(false)
    expect(stage.touch.is_empty() and not stage.press_jump and not stage.press_action,"ghost input")
    touch_event(true)
    expect(stage.play and not stage.controls and stage.touch.has(3),"touch takeover")
    touch_event(false)
    stage.pulses.clear()
    for i in 3:await physics_frame
    expect(stage.pulses==[[-1,true,true]],"tap after takeover")
    for command in [{"op":"scene","scene":"arrival"},{"op":"reset"},{"op":"seek","time":0.2}]:
        now({"op":"play","take":"idle"})
        expect(not now(command).has("take") and not stage.controls,"stale take "+str(command))
    now({"op":"play","take":"flight"})
    key_event(KEY_R)
    expect(stage.scene_id=="main" and not stage.controls,"keyboard restart")
    for command in [{"op":"step","steps":1},{"op":"frame","time":0.4},{"op":"frame","scene":"arrival"}]:
        now({"op":"play","take":"idle"})
        var result:=await execute(command)
        expect(not result.has("take"),"stale replay "+str(command))
    now({"op":"play","take":"idle"})
    var data=JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))
    var result:=await execute({"op":"load","data":data,"play":false})
    expect(result.scene=="main" and not result.has("take"),"bootTake must not apply from load")

func exercise()->void:
    root.add_child(stage)
    expect(stage.play and stage.take_info()==FLIGHT and stage.scene_id=="launch","standalone boot")
    now({"op":"pause"})
    await compare()
    await boundaries()
    await manual()
    expect(stage.clock_ok,"non-60 Hz step")
    if not failed:print("take checks passed")
    quit(1 if failed else 0)
