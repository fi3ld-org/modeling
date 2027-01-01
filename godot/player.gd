extends "res://stage.gd"

const Observation=preload("res://observation.gd")
const Capture=preload("res://capture.gd")
const Replay=preload("res://replay.gd")
const StoryUI=preload("res://story_ui.gd")
var overlay:CanvasLayer
var game_ui:StoryUI
var ui_insets:=Vector2.ZERO
var checkpoint_enabled:=false
var saved_progress:={}
var bridge
var callback
var commands:=[]
var pending:={}
var replay:Replay
var remaining:=0
var controls:Take
var total_ticks:=0
var trace:=[]
var busy:=false
var dragging:=false
var last_frame:=0
var touch:={}
var park_requested:=false
var redraws:=2
var press_action:=false
var audio_unlocked:=false
var sound_off:=false

func sync_audio()->void:
    bank.running(play and not park_requested and not busy and not get_tree().paused and (not story or not story.paused))

func unlock_audio(event:InputEvent)->void:
    if not event.is_pressed():return
    if event is InputEventKey and not event.echo and event.keycode==KEY_M:
        sound_off=not sound_off
        if story:
            story.muted=sound_off
            story.changed.emit()
    elif audio_unlocked:return
    if event is InputEventKey or event is InputEventMouseButton or event is InputEventScreenTouch:
        audio_unlocked=true
        bank.mute(sound_off)
var press_jump:=false

func _ready()->void:
    super._ready()
    get_viewport().size_changed.connect(redraw)
    if OS.has_feature("web"):
        bridge=JavaScriptBridge.get_interface("window")
        callback=JavaScriptBridge.create_callback(receive)
        bridge.modelingReady(callback)
    elif FileAccess.file_exists("res://project.json"):
        var data=JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))
        if data is Dictionary and load_data(data):
            # Only the trusted standalone launcher can request autoplay.
            if data.has("bootTake"):
                var boot:=Take.new()
                if boot.bind({"op":"play","take":data.bootTake},pack.takes):
                    begin_controls(boot)
                    running(true)
            else:enter(data.entry,true)

func load_data(data:Dictionary)->bool:
    if not super(data):return false
    clear_controls()
    checkpoint_enabled=false
    saved_progress={}
    return true

func clear_story()->void:
    if overlay:
        remove_child(overlay)
        overlay.queue_free()
        overlay=null
        game_ui=null
    super()

func enter(key:String,animate:bool)->void:
    super(key,animate)
    if not story:return
    story.muted=sound_off
    if key==pack.entry:
        story.restore(saved_progress)
        story.saved.connect(save_progress)
    overlay=CanvasLayer.new()
    overlay.layer=2
    game_ui=StoryUI.new()
    overlay.add_child(game_ui)
    add_child(overlay)
    game_ui.insets=ui_insets
    game_ui.bind(story)
    game_ui.activate.connect(user_choice)

func save_progress(data:Dictionary)->void:
    saved_progress=data
    if bridge and checkpoint_enabled:bridge.modelingCheckpoint(JSON.stringify(data))

func user_choice(key:String)->void:
    take_over()
    if not play:running(true)
    choice(key,true)
    redraw()

func choice(key:String,human:bool)->bool:
    if not story:return false
    var before:=story.paused
    # A new controller game also starts with fresh physical bodies.
    var a:Dictionary=story.available().get(key,{})
    if a.get("command")=="new" and (game or not body_list.is_empty()):
        enter(scene_id,play)
        story.local=human
        story.started=true
        story.effect(a)
        if not story.check_rules():story.save()
    elif not story.choose(key,human):return false
    if human and sound_off!=story.muted:
        sound_off=story.muted
        bank.mute(sound_off)
    if story.paused!=before:
        running(play)
        touch.clear()
        dragging=false
        press_jump=false
        press_action=false
    return true

func take_info()->Dictionary:
    if not controls or controls.id.is_empty():return {}
    return {"id":controls.id,"tick":controls.tick,"total":controls.total}

func receive(args:Array)->void:
    var command=JSON.parse_string(args[0])
    if not command is Dictionary:return
    if command.op=="parked":
        park_requested=command.value
    elif command.op=="insets":
        ui_insets=Vector2(clampf(command.top,0.0,0.25),clampf(command.bottom,0.0,0.25))
        if game_ui:
            game_ui.insets=ui_insets
            game_ui.queue_redraw()
            redraws=2
    elif commands.size()<12:
        commands.append(command)
    update_activity()

# Frozen inspections must not resubmit a whole scene on every display refresh.
# Leave a frame for the change and one for restoring the ordinary materials.
func redraw()->void:
    redraws=2
    update_activity()

# A retained pane stops both drawing and simulation. In a visible, paused
# scene the event loop stays awake for orbit, resize and the next command.
func update_activity()->void:
    var suspended:=park_requested and not busy and commands.is_empty()
    if get_tree().paused!=suspended:
        get_tree().paused=suspended
        last_frame=0
        if suspended:
            touch.clear()
            dragging=false
            press_action=false
            press_jump=false
        else:redraws=2
    var animating:=play and (not story or not story.paused)
    var active:=not suspended and (animating or busy or not commands.is_empty() or redraws>0)
    sync_audio()
    if RenderingServer.render_loop_enabled!=active:RenderingServer.render_loop_enabled=active

func answer(command:Dictionary,result:Dictionary)->void:
    if bridge:bridge.modelingReply(command.id,JSON.stringify(result))
    busy=false
    if command.op!="observe":redraws=2
    update_activity()

func respond(command:Dictionary)->void:
    var state:=Observation.snapshot(self,command.get("nodes",[]))
    if command.op=="load":state.retained=command.get("retained",false)
    if command.has("pixel"):state.hit=Observation.pick(self,command.pixel)
    if command.has("pixels"):state.hits=Observation.picks(self,command.pixels)
    if trace.size(): state.samples=trace.duplicate()
    trace.clear()
    answer(command,state)

func aim(command:Dictionary)->void:
    view_input.center()
    if command.has("position"):
        override_view=true
        face(Geometry.vec(command.position),Geometry.vec(command.target))
    else:
        override_view=false
        if story:story.fx.settled=false
        track_camera(0)
    if game_ui:game_ui.visible=not override_view

func clear_controls()->void:
    controls=null
    touch.clear()
    dragging=false
    press_jump=false
    press_action=false

func begin_controls(input:Take)->void:
    clear_controls()
    if story:story.local=false
    controls=input
    if controls.id.is_empty():return
    last_scenes.clear()
    enter(controls.scene,false)

func take_over()->void:
    if not controls:return
    clear_controls()
    running(true)
    redraw()

func restart(animate:bool)->void:
    last_scenes.clear()
    clear_controls()
    enter(pack.entry,animate)

# Only an edit of this same open document may retain the inspection view.
# Gameplay and rigid bodies always initialize against the new geometry.
func open_data(command:Dictionary)->bool:
    var retain:bool=command.get("retain",false) and container!=null and not command.has("scene") \
        and command.data.entry==pack.entry and command.data.scenes.has(scene_id)
    var key:String=scene_id if retain else command.get("scene",command.data.entry)
    var running_before:bool=play if retain else command.get("play",true)
    var sample:=elapsed if retain and not play else 0.0
    var manual:=retain and override_view
    var eye:=camera.position
    var target:=pivot
    if not command.data.scenes.has(key) or not load_data(command.data):return false
    checkpoint_enabled=command.get("checkpointEnabled",false)==true
    if command.get("checkpoint") is Dictionary:saved_progress=command.checkpoint
    command.retained=retain
    command.play=running_before
    enter(key,false)
    if sample>0.0:set_clock(sample)
    if manual:
        override_view=true
        if game_ui:game_ui.visible=false
        face(eye,target)
    return true

func compose(command:Dictionary)->bool:
    if command.has("scene") and not pack.scenes.has(command.scene):return false
    if command.has("scene") or command.has("time") or command.has("times") or command.has("shots"):clear_controls()
    if command.has("scene"):enter(command.scene,false)
    if command.has("time"):
        running(false)
        set_clock(float(command.time))
    if command.has("position"):aim(command)
    return true

func viewport_image()->Image:
    return camera.get_viewport().get_texture().get_image()

func release_replay()->void:
    if RenderingServer.frame_post_draw.is_connected(capture_tick):
        RenderingServer.frame_post_draw.disconnect(capture_tick)
    replay.restore()
    replay=null

func _exit_tree()->void:
    if replay:release_replay()

func finish_replay(error:="")->void:
    var command:=pending
    var sheet:=replay.sheet
    release_replay()
    pending={}
    remaining=0
    if controls and controls.id.is_empty():controls=null
    running(false)
    var state:Dictionary
    if error.is_empty():
        state=Capture.finish(sheet,command,Observation.snapshot(self,command.get("nodes",[])))
        if not trace.is_empty():state.samples=trace.duplicate()
    else:state={"error":error}
    trace.clear()
    answer(command,state)

func capture_tick()->void:
    if not replay.collect(self,viewport_image(),total_ticks-remaining):
        finish_replay("Viewport unavailable or resized. Request a new frame.")
    elif remaining==0:finish_replay()

func frame(command:Dictionary)->void:
    var resume:=play and not command.has("times") and not command.has("shots")
    running(false)
    var state:=await Capture.take(self,command)
    if trace.size():state.samples=trace.duplicate()
    trace.clear()
    running(resume)
    state.playing=resume
    answer(command,state)

func handle(command:Dictionary)->void:
    busy=true
    var op:String=command.op
    var input:Take
    if op=="frame" and not Take.valid_frame(command):
        answer(command,{"error":"Invalid frame size or sampling arguments."})
        return
    if command.has("shots") and (op!="frame" or not Capture.valid_shots(self,command)):
        answer(command,{"error":"Use 2 to 8 valid scene views with a common frame format."})
        return
    if op=="step" or command.has("take") or command.has("sequence"):
        input=Take.new()
        if not input.bind(command,pack.get("takes",{})):
            answer(command,{"error":"Unknown take or invalid replay inputs, duration or pace."})
            return
    elif command.has("endTick") or command.has("pace") or command.has("sampleEvery"):
        answer(command,{"error":"Supply a take or replay inputs."})
        return
    if command.has("ticks") and not Replay.valid(command,input):
        answer(command,{"error":"Use 2 to 12 increasing replay ticks ending at the sequence length."})
        return
    if op=="load":
        if not open_data(command):
            answer(command,{"error":"Missing previous geometry. Reload the complete scene."})
            return
        await RenderingServer.frame_post_draw
        running(command.play)
    elif not container:
        answer(command,{"error":"The scene is not ready."})
        return
    elif op=="reset":restart(command.get("play",false))
    elif op=="scene":
        var key:String=command.scene
        if not pack.scenes.has(key):
            answer(command,{"error":"Unknown scene."})
            return
        clear_controls()
        enter(key,command.get("play",false))
    elif op=="play":
        if input:begin_controls(input)
        elif controls and controls.tick==controls.total:clear_controls()
        running(true)
    elif op=="pause":running(false)
    elif op=="seek":
        clear_controls()
        running(false)
        set_clock(float(command.time))
    elif op=="camera":aim(command)
    elif op=="frame" and not compose(command):
        answer(command,{"error":"Unknown scene."})
        return
    elif input:
        begin_controls(input)
        pending=command
        total_ticks=input.end_tick
        remaining=total_ticks
        if command.has("ticks") or input.pace>1:replay=Replay.new(command,input.pace)
        running(true)
        return
    elif op=="frame":
        frame(command)
        return
    respond(command)

func _process(_delta:float)->void:
    var now:=Time.get_ticks_usec() if play and (not story or not story.paused) else 0
    if now and last_frame and now>last_frame:
        frame_ms.append((now-last_frame)*0.001)
        if frame_ms.size()>90:frame_ms.pop_front()
    last_frame=now
    if not busy and not commands.is_empty():
        handle(commands.pop_front())
    if game_ui:
        if not override_view and story.fx.view_size!=get_viewport().get_visible_rect().size:story.fx.track()
        game_ui.advance()
    if replay and replay.prepare(self,total_ticks-remaining):
        RenderingServer.frame_post_draw.connect(capture_tick,CONNECT_ONE_SHOT)
    if redraws>0:redraws-=1
    update_activity()

func _physics_process(dt:float)->void:
    sync_platforms()
    if not play or not container:return
    if replay and replay.sheet and total_ticks-remaining>=replay.next_tick():
        # A forced fixed-fps host may ignore the per-frame step limit. Never
        # label a later image with an earlier tick.
        finish_replay("The renderer skipped a requested replay tick.")
        return
    var axis:=Vector2.ZERO
    var lift:=0.0
    var look:=Vector2.ZERO
    var jump:=false
    var action:=false
    if controls and controls.tick<controls.total:
        controls.advance()
        if controls.choice!="" and not choice(controls.choice,false):
            var failure:="Unavailable story action at tick %d: %s"%[controls.tick,controls.choice]
            clear_controls()
            if replay:finish_replay(failure)
            else:
                running(false)
                if remaining>0:
                    var request:=pending
                    remaining=0
                    pending={}
                    trace.clear()
                    answer(request,{"error":failure})
            return
        axis=controls.axis
        lift=controls.lift
        look=controls.look
        jump=controls.jump
        action=controls.action
    else:
        axis.x=int(Input.is_key_pressed(KEY_D) or Input.is_key_pressed(KEY_RIGHT))-int(Input.is_key_pressed(KEY_A) or Input.is_key_pressed(KEY_LEFT))
        axis.y=int(Input.is_key_pressed(KEY_W) or Input.is_key_pressed(KEY_UP))-int(Input.is_key_pressed(KEY_S) or Input.is_key_pressed(KEY_DOWN))
        lift=float(int(Input.is_key_pressed(KEY_SPACE))-int(Input.is_key_pressed(KEY_SHIFT)))
        if view_input.control=="look":
            look.x=int(Input.is_key_pressed(KEY_L))-int(Input.is_key_pressed(KEY_J))
            look.y=int(Input.is_key_pressed(KEY_K))-int(Input.is_key_pressed(KEY_I))
        for finger in touch.values():
            if finger.altitude:lift+=finger.axis.y
            else:axis+=finger.axis
        # Steering and throttle are independent. The walk controller limits
        # the resulting world-space direction identically for all inputs.
        axis=axis.clamp(Vector2(-1,-1),Vector2.ONE)
        lift=clampf(lift,-1.0,1.0)
        jump=press_jump
        action=press_action
        press_jump=false
        press_action=false
    if story and not story.controls_player():
        look=Vector2.ZERO
        jump=false
        action=false
    if look!=Vector2.ZERO and view_input.control=="look":turn_view(look*(0.5*PI*dt))
    step(dt,axis,lift,jump,action)
    if controls and remaining==0 and controls.tick==controls.total:running(false)
    if remaining>0:
        remaining-=1
        var every:=int(pending.get("sampleEvery",0))
        if every>0 and (remaining==0 or ((total_ticks-remaining)%every==0 and trace.size()<63)):
            var sample:={"tick":total_ticks-remaining,"time":elapsed,"scene":scene_id}
            var tracks:={}
            for key in pending.get("nodes",[]).slice(0,8):
                if spec.has(key):tracks[key]=Observation.array(transform_for(key).origin)
            sample.positions=tracks
            if game:sample.player=Observation.array(game.subject.position)
            if story:sample.page=story.cfg.pause if story.paused else story.id
            trace.append(sample)
        if remaining==0:
            if controls.id.is_empty():controls=null
            if replay and replay.sheet:
                # The last render can be delayed by a background viewport.
                replay.restore_timing()
                running(false)
                return
            if replay:release_replay()
            running(false)
            var reply:=pending
            pending={}
            if reply.op=="frame":frame(reply)
            else:respond(reply)

func _unhandled_input(event:InputEvent)->void:
    if not container:return
    if not busy:
        unlock_audio(event)
        if game_ui and game_ui.input(event):
            if not play or story.paused:redraw()
            get_viewport().set_input_as_handled()
            return
    if event is InputEventScreenTouch and not event.pressed:
        var released:Dictionary=touch.get(event.index,{})
        touch.erase(event.index)
        if not busy and not event.canceled and released.get("tap",false):
            press_action=true
            press_jump=true
        return
    if event is InputEventMouseButton and event.button_index==MOUSE_BUTTON_LEFT and not event.pressed:
        dragging=false
    if busy:return
    if event is InputEventKey and event.pressed and not event.echo:
        if view_input.control=="look" and event.keycode in [KEY_I,KEY_J,KEY_K,KEY_L]:
            take_over()
        if event.keycode in [KEY_W,KEY_A,KEY_S,KEY_D,KEY_UP,KEY_LEFT,KEY_DOWN,KEY_RIGHT,KEY_SPACE,KEY_SHIFT,KEY_E,KEY_ENTER]:
            take_over()
        if event.keycode==KEY_SPACE:press_jump=true
        if event.keycode==KEY_E or event.keycode==KEY_ENTER:press_action=true
        if event.keycode==KEY_R:
            restart(true)
            redraw()
    if event is InputEventMouse and event.device==InputEvent.DEVICE_ID_EMULATION:return
    if event is InputEventMouseButton:
        redraw()
        if event.button_index==MOUSE_BUTTON_LEFT:dragging=event.pressed
        if event.button_index==MOUSE_BUTTON_WHEEL_UP and event.pressed:drag_view(Vector2.ZERO,0.88)
        if event.button_index==MOUSE_BUTTON_WHEEL_DOWN and event.pressed:drag_view(Vector2.ZERO,1.14)
        if event.button_index==MOUSE_BUTTON_RIGHT and event.pressed:
            aim({})
    if event is InputEventMouseMotion and dragging:
        if view_input.control=="look":take_over()
        drag_view(event.relative,1.0)
        redraw()
    if event is InputEventScreenTouch:
        take_over()
        var half:=get_viewport().get_visible_rect().size.x*0.5
        var altitude:bool=game!=null and game.config.mode=="fly" and event.position.x>half
        touch[event.index]={"origin":event.position,"tap":true,"axis":Vector2.ZERO,"altitude":altitude}
    if event is InputEventScreenDrag and touch.has(event.index):
        redraw()
        var finger:Dictionary=touch[event.index]
        var drag:Vector2=event.position-finger.origin
        if finger.tap and drag.length()<7.0:return
        finger.tap=false
        if view_input.control=="look" and (not game or finger.origin.x>get_viewport().get_visible_rect().size.x*0.5):
            drag_view(event.relative,1.0)
        elif game:
            var size:=get_viewport().get_visible_rect().size
            var radius:=clampf(minf(size.x,size.y)*0.13,32.0,120.0)
            finger.axis=Vector2(drag.x,-drag.y)/radius
        else:drag_view(event.relative,1.0)
