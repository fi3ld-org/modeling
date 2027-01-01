extends SceneTree
const Observation=preload("res://observation.gd")

class Recorder:
    extends "res://player.gd"
    var previews:=[]
    func warm_view(view:Dictionary)->void:
        previews.append(view)
    var saved_count:=0
    var reply:={}
    func save_progress(data:Dictionary)->void:
        saved_count+=1
        super(data)
    func answer(command:Dictionary,result:Dictionary)->void:
        reply=result
        super(command,result)
    func _process(dt:float)->void:
        super(dt)
        RenderingServer.frame_post_draw.emit()

var failed:=false
var player:=Recorder.new()

func expect(value:bool,reason:String)->void:
    if not value:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    call_deferred("exercise")

func _process(_delta:float)->bool:
    if Time.get_ticks_msec()<10000:return false
    printerr("CHECK FAILED: timeout")
    quit(1)
    return true

func press(code:int)->void:
    var event:=InputEventKey.new()
    event.pressed=true
    event.keycode=code
    player._unhandled_input(event)

func step(n:int)->void:
    for i in n:player._physics_process(1.0/60)

func run(command:Dictionary)->Dictionary:
    player.reply={}
    player.handle(command)
    while player.busy:await process_frame
    return player.reply

func exercise()->void:
    var data=JSON.parse_string(FileAccess.get_file_as_string("res://signal.json"))
    root.add_child(player)
    expect(player.load_data(data),"compiled scene")
    player.enter("main",true)
    var s=player.story
    expect(s and s.id=="cover" and not s.available().has("load"),"start before a checkpoint")
    expect(s.loops.is_empty() and not player.bank.pending.has("tick"),"clock is still")
    expect(s.matches(JSON.parse_string('{"angle":[0,1]}')),"match numeric lists from JSON")
    expect(not s.matches(JSON.parse_string('{"angle":[1,2]}')),"reject non-matching list")
    var age:float=s.age
    var eye:=player.camera.position
    s.age=0.5
    player.frame_ms=[60.0,16.0]
    player._process(0.0)
    expect(player.previews.is_empty(),"busy title frame")
    player.frame_ms=[16.0,16.0]
    player.last_frame=0
    player._process(0.0)
    player._process(0.0)
    expect(player.previews==[s.cfg.views.front] and player.camera.position==eye,"one opening preview")
    expect(s.id=="cover" and not s.started and player.saved_count==0,"preview changed story")
    player.frame_ms.clear()
    s.age=age
    var opts:Dictionary=s.cfg.pages.cover.actions
    s.cfg.pages.cover.actions={"start":opts.start,"load":opts.load}
    var buttons:Dictionary=s.cfg.pages.play.actions
    s.cfg.pages.play.actions={"pause":buttons.pause,"turn":buttons.turn}
    expect(player.game_ui.display_font!=player.game_ui.body,"offline title face")
    player.receive(['{"op":"insets","top":0.14,"bottom":0.23}'])
    var ui=player.game_ui
    ui.dimensions()
    expect(absf(ui.insets.y-0.23)<0.001 and ui.bottom_edge>=ui.size.y*0.23 and ui.top_edge>=ui.size.y*0.14,"host clearance inside the overlay")
    player.receive(['{"op":"insets","top":0,"bottom":0}'])
    ui.dimensions()
    expect(ui.bottom_edge==ui.margin and ui.top_edge==ui.margin,"standalone margins")
    press(KEY_ENTER)
    expect(s.id=="play" and s.local and player.saved_count==1,"keyboard begins a human game")
    step(22)
    expect(player.camera.position.z>5.08,"curved camera path")
    step(38)
    var snap:Dictionary=Observation.snapshot(player,[]).story
    expect(snap.actions[0].id=="turn" and snap.actions[0].onScreen,"exposed world action")
    var uv:Array=snap.actions[0].uv
    expect(absf(uv[0]-0.5)<0.02 and absf(uv[1]-0.5)<0.02,"action centered in the authored shot")
    expect(player.camera.position.distance_to(Vector3(0,0,4))<0.0001,"active game camera")
    var d:=player.camera.position
    var wheel:=InputEventMouseButton.new()
    wheel.button_index=MOUSE_BUTTON_WHEEL_UP
    wheel.pressed=true
    player._unhandled_input(wheel)
    expect(d==player.camera.position,"no editor zoom")
    # Hit the exposed face without a HUD marker. A bounding rectangle
    # would include the empty area next to the circular face.
    player.game_ui.hits.clear()
    expect(player.game_ui.picked(player.camera.unproject_position(Vector3(0.52,0.12,0)))=="turn","touch actual nested geometry")
    expect(player.game_ui.picked(player.camera.unproject_position(Vector3(1.23,1.23,0)))=="","miss outside the rim")
    var p:=Vector2(uv[0],uv[1])*root.get_visible_rect().size
    player.game_ui.hits.turn=[p,32.0]
    var tap:=InputEventScreenTouch.new()
    tap.position=p
    tap.pressed=true
    player._unhandled_input(tap)
    tap.pressed=false
    player._unhandled_input(tap)
    step(24)
    expect(s.facts.angle==1 and player.saved_count==2,"tap once")
    var checkpoint:Dictionary=player.saved_progress.duplicate(true)
    var dial:Node3D=player.parts["disk/pivot"]
    expect(absf(dial.rotation.y-PI/2)<0.001,"rotation binding")
    press(KEY_ESCAPE)
    var t:=player.elapsed
    step(60)
    expect(s.paused and player.elapsed==t,"pause freezes clocks")
    player.redraws=0
    player.update_activity()
    expect(not RenderingServer.render_loop_enabled,"stationary pause does not render")
    press(KEY_TAB)
    expect(RenderingServer.render_loop_enabled,"navigation draws a new focus state")
    press(KEY_M)
    expect(s.muted and s.label(s.shown().actions.audio)=="Sound on","mute label")
    press(KEY_ESCAPE)
    expect(not s.paused and s.id=="play","resume where we left")
    expect(not s.restore({"version":"wrong","values":s.facts,"page":"play"}),"old saves")
    expect(not s.restore({"version":"edition1","values":{"angle":7,"lit":0},"page":"play"}),"range")
    player.enter("main",true)
    expect(player.story.available().keys()==["load","start"],"restore is first even if storage reordered keys")
    press(KEY_ENTER)
    step(60)
    expect(player.story.facts.angle==1 and player.story.id=="play","resume after reopening")
    var click:=InputEventMouseButton.new()
    click.button_index=MOUSE_BUTTON_LEFT
    player.game_ui.hits.turn=[p,32.0]
    click.position=p
    click.pressed=true
    player._unhandled_input(click)
    click.pressed=false
    player._unhandled_input(click)
    expect(player.story.id=="on" and player.parts.light.visible,"lit by mouse")
    expect(player.story.loops.has("tick") and player.bank.pending.has("tick"),"lit clock ticks")
    expect(player.saved_progress==checkpoint,"unskippable transition is not a checkpoint")
    step(65)
    expect(player.story.id=="done" and player.finished and player.saved_progress.page=="done","ending")
    expect(player.story.choose("menu",false) and not player.bank.pending.has("tick"),"menu stops the clock")
    expect(player.story.choose("load",false) and player.bank.pending.has("tick"),"loaded clock ticks")
    var writes:=player.saved_count
    var result:Dictionary=await run({"op":"step","id":"a","take":"solve","pace":8,"sampleEvery":30})
    expect(result.get("completed",false) and result.story.page=="done" and result.samples[0].page=="play","take reaches ending")
    expect(writes==player.saved_count,"replays have no authority to save")
    var bad:Dictionary=await run({"op":"step","id":"b","steps":1,"choice":"turn"})
    expect(bad.has("error") and not player.busy and not player.controls,"unavailable replay action fails cleanly")
    player.enter("main",false)
    var first:Dictionary=await run({"op":"step","id":"c","steps":1,"choice":"start"})
    expect(first.story.page=="play" and first.story["values"].angle==0 and player.saved_count==writes,"separate human and recorded journeys")
    player.enter("main",false)
    var state=player.story
    expect(state.restore(checkpoint) and state.choose("load",false),"reload and apply")
    expect(player.story.facts.angle==1 and not player.story.local,"saved fact restored without write authority")
    expect(player.load_data(data),"reload another version")
    player.enter("main",false)
    expect(not player.story.available().has("load"),"no progress retained across independent files")
    player.queue_free()
    await process_frame
    if not failed:print("story checks passed")
    quit(int(failed))
