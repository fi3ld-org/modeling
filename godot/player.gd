extends "res://stage.gd"

const Observation=preload("res://observation.gd")
var bridge
var callback
var commands:=[]
var pending:={}
var remaining:=0
var trace:=[]
var busy:=false
var dragging:=false
var last_frame:=0
var touch:={}
var press_action:=false
var press_jump:=false

func _ready()->void:
    super._ready()
    if OS.has_feature("web"):
        bridge=JavaScriptBridge.get_interface("window")
        callback=JavaScriptBridge.create_callback(receive)
        bridge.modelingReady(callback)
    elif FileAccess.file_exists("res://project.json"):
        var data=JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))
        if data is Dictionary:
            load_data(data)
            enter(data.entry,true)

func receive(args:Array)->void:
    var command=JSON.parse_string(args[0])
    if command is Dictionary and commands.size()<12:
        commands.append(command)

func answer(command:Dictionary,result:Dictionary)->void:
    if bridge:bridge.modelingReply(command.id,JSON.stringify(result))
    busy=false

func respond(command:Dictionary)->void:
    var state:=Observation.snapshot(self,command.get("nodes",[]))
    if trace.size(): state.samples=trace.duplicate()
    trace.clear()
    answer(command,state)

func frame(command:Dictionary)->void:
    var resume:=play
    running(false)
    var pass_type:String=command.get("pass","beauty")
    var overrides:=Observation.begin_pass(self,pass_type,float(command.get("span",100)),command.get("focus",""))
    await RenderingServer.frame_post_draw
    var state:=Observation.snapshot(self,command.get("nodes",[]))
    state.passName=pass_type
    state.frame=Observation.capture(self,int(command.get("width",1080)),command.get("encoding","jpg"),state)
    Observation.end_pass(overrides)
    running(resume)
    state.playing=resume
    answer(command,state)

func handle(command:Dictionary)->void:
    busy=true
    var op:String=command.op
    if op=="load":
        load_data(command.data)
        enter(command.get("scene",pack.entry),command.get("play",true))
        await RenderingServer.frame_post_draw
    elif not container:
        answer(command,{"error":"The scene is not ready."})
        return
    elif op=="scene" or op=="reset":
        var key:String=command.get("scene",scene_id)
        if not pack.scenes.has(key):
            answer(command,{"error":"Unknown scene."})
            return
        enter(key,command.get("play",false))
    elif op=="play":running(true)
    elif op=="pause":running(false)
    elif op=="seek":
        running(false)
        set_clock(float(command.time))
    elif op=="camera":
        if command.has("position"):
            override_view=true
            face(Geometry.vec(command.position),Geometry.vec(command.target))
        else:
            override_view=false
            track_camera(0)
    elif op=="step":
        pending=command
        remaining=int(command.steps)
        running(true)
        return
    elif op=="frame":
        frame(command)
        return
    respond(command)

func _process(_delta:float)->void:
    var now:=Time.get_ticks_usec()
    if last_frame and now>last_frame:
        frame_ms.append((now-last_frame)*0.001)
        if frame_ms.size()>90:frame_ms.pop_front()
    last_frame=now
    if not busy and not commands.is_empty():
        handle(commands.pop_front())

func _physics_process(dt:float)->void:
    if not play or not container:return
    var axis:=Vector2.ZERO
    var lift:=0.0
    var jump:=false
    var action:=false
    if remaining>0:
        axis=Vector2(pending.get("right",0),pending.get("forward",0))
        lift=float(pending.get("lift",0))
        jump=pending.get("jump",false) and remaining==int(pending.steps)
        action=pending.get("action",false) and remaining==int(pending.steps)
    else:
        axis.x=int(Input.is_key_pressed(KEY_D) or Input.is_key_pressed(KEY_RIGHT))-int(Input.is_key_pressed(KEY_A) or Input.is_key_pressed(KEY_LEFT))
        axis.y=int(Input.is_key_pressed(KEY_W) or Input.is_key_pressed(KEY_UP))-int(Input.is_key_pressed(KEY_S) or Input.is_key_pressed(KEY_DOWN))
        lift=float(int(Input.is_key_pressed(KEY_SPACE))-int(Input.is_key_pressed(KEY_SHIFT)))
        for v in touch.values():axis+=v
        axis=axis.limit_length()
        jump=press_jump
        action=press_action
        press_jump=false
        press_action=false
    step(dt,axis,lift,jump,action)
    if remaining>0:
        remaining-=1
        var every:=int(pending.get("sampleEvery",0))
        if every>0 and (remaining==0 or (int(pending.steps)-remaining)%every==0) and trace.size()<64:
            var sample:={"time":elapsed,"scene":scene_id}
            var tracks:={}
            for key in pending.get("nodes",[]).slice(0,8):
                if spec.has(key):tracks[key]=Observation.array(transform_for(key).origin)
            sample.positions=tracks
            if game:sample.player=Observation.array(game.subject.position)
            trace.append(sample)
        if remaining==0:
            running(false)
            var reply:=pending
            pending={}
            respond(reply)

func _unhandled_input(event:InputEvent)->void:
    if not container or busy:return
    if event is InputEventKey and event.pressed and not event.echo:
        if event.keycode==KEY_SPACE:press_jump=true
        if event.keycode==KEY_E or event.keycode==KEY_ENTER:press_action=true
        if event.keycode==KEY_R:
            last_scenes.clear()
            enter(pack.entry,true)
    if event is InputEventMouseButton:
        if event.button_index==MOUSE_BUTTON_LEFT:dragging=event.pressed
        if event.button_index==MOUSE_BUTTON_WHEEL_UP:orbit(Vector2.ZERO,0.88)
        if event.button_index==MOUSE_BUTTON_WHEEL_DOWN:orbit(Vector2.ZERO,1.14)
        if event.button_index==MOUSE_BUTTON_RIGHT:
            override_view=false
            track_camera(0)
    if event is InputEventMouseMotion and dragging:
        orbit(event.relative,1.0)
    if event is InputEventScreenTouch:
        if event.pressed:
            touch[event.index]=Vector2.ZERO
            press_action=true
            press_jump=true
        else:touch.erase(event.index)
    if event is InputEventScreenDrag and game:
        var size:=get_viewport().get_visible_rect().size
        touch[event.index]=Vector2(event.position.x/size.x*2-1,1-event.position.y/size.y*2).limit_length()
