extends SceneTree

var stage
var frames:=0
var failed:=false

func _initialize()->void:
    var script=load("res://player.gd")
    if not script or not script.can_instantiate():
        quit(1)
        return
    stage=script.new()
    root.add_child(stage)

func expect(value:bool,reason:String)->void:
    if not value:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _physics_process(_dt:float)->bool:
    if not stage:return true
    frames+=1
    if frames==3:
        expect(stage.parts.has("ball"),"no rigid body")
        expect(stage.batches==1,"repetition not instanced")
        expect(stage.parts.has("first/rotor"),"model hierarchy")
        expect(stage.meshes.ring.get_surface_count()==1,"mesh upload")
    if frames==48:
        var state=stage.Observation.snapshot(stage,["ball","first/rotor"])
        print("Falling: ",JSON.stringify(state))
        expect(state.objects[0].position[1]<2.5,"gravity")
        expect(state.objects[1].rotation[0]>0.05,"clip did not move")
    if frames==120:
        expect(stage.parts.ball.position.y>0.42 and stage.parts.ball.position.y<0.7,"floor collision")
        expect(not stage.contact_log.is_empty(),"contact report")
        stage.enter("test",true)
        stage.handle({"op":"step","steps":62,"forward":1,"sampleEvery":5,"nodes":["target"]})
    if frames==188:
        var state=stage.Observation.snapshot(stage,["target"])
        print("Player: ",JSON.stringify(state))
        expect(state.player.position[2]<-1.6,"controller")
        expect(state.completed,"goal")
        expect(not state.playing,"step did not pause")
        stage.enter("intro",true)
    if frames==220:
        expect(stage.scene_id=="test","animation transition")
        expect(stage.parts.has("second/rotor"),"shared model did not reopen")
        var delta=stage.pack.duplicate(true)
        delta.meshes={}
        delta.textures={}
        for key in stage.meshes:delta.meshes[key]=null
        for key in stage.maps:delta.textures[key]=null
        var ring=stage.meshes.ring
        var stone=stage.maps.stone
        delta.scenes.main.nodes=null
        delta.scenes.main.channels=null
        delta.meshes.missing=null
        expect(not stage.load_data(delta),"stale geometry reuse")
        delta.meshes.erase("missing")
        expect(stage.load_data(delta),"geometry delta")
        expect(stage.pack.scenes.main.nodes.size()>1 and stage.pack.scenes.main.channels.size()>0,"retained scene data")
        expect(stage.meshes.ring==ring and stage.maps.stone==stone,"retained mesh and texture")
        stage.receive([JSON.stringify({"op":"parked","value":true})])
        expect(paused and not RenderingServer.render_loop_enabled,"suspend retained pane")
        stage.receive([JSON.stringify({"op":"parked","value":false})])
        expect(not paused and RenderingServer.render_loop_enabled,"resume retained pane")
        stage.enter("sailing",false)
        stage.handle({"op":"step","sequence":[{"steps":30,"forward":1},{"steps":30,"action":true,"right":1}],"pace":4})
    if frames==239:
        expect(stage.parts.wheel.rotation.x==0.0,"activation waits for cue")
        expect(absf(stage.parts.boat.position.y)>0.001,"wave height")
    if frames==260:
        expect(not stage.finished and stage.triggered.has("key"),"delay after cue")
    if frames==289:
        expect(stage.finished and not stage.play,"sequence completion")
        expect(absf(stage.elapsed-1.0)<0.0001,"fixed acceleration timestep")
        expect(stage.parts.wheel.rotation.x>0.38,"wheel turned")
        expect(Engine.time_scale==1.0 and Engine.physics_ticks_per_second==60,"restore interactive speed")
        stage.enter("aim",false)
        var hit=stage.Observation.pick(stage,[0.5,0.5])
        expect(hit.get("node")=="markers@1","pick nearest instance")
        expect(hit.get("triangle",-1)>=0,"triangle index")
        expect(absf(hit.get("point",[0,0,0])[2]-0.8)<0.0001,"world point")
        expect(stage.Observation.pick(stage,[0.05,0.05]).is_empty(),"pointer miss")
        verify_view()
        verify_flight()
        if not failed:print("modeling checks passed")
        quit(1 if failed else 0)
    return false

func verify_view()->void:
    expect(stage.compose({"scene":"test","time":0.65,"position":[5,4,3],"target":[1,2,0]}),"direct frame")
    expect(stage.scene_id=="test" and not stage.play and stage.override_view,"direct camera")
    expect(not stage.compose({"scene":"missing","time":3.0}),"unknown scene")
    var before=stage.parts["second/rotor"].transform
    var delta=stage.pack.duplicate(true)
    delta.meshes={}
    delta.textures={}
    for key in stage.meshes:delta.meshes[key]=null
    for key in stage.maps:delta.textures[key]=null
    var edit:={"data":delta,"retain":true}
    expect(stage.open_data(edit) and edit.retained and not edit.play,"paused edit")
    expect(stage.scene_id=="test" and is_equal_approx(stage.elapsed,0.65),"restored time")
    expect(stage.parts["second/rotor"].transform.is_equal_approx(before),"restored pose")
    expect(stage.pivot==Vector3(1,2,0) and stage.camera.position==Vector3(5,4,3),"restored camera")
    var deleted=delta.duplicate(true)
    deleted.scenes.erase("test")
    deleted.scenes.erase("intro")
    edit={"data":deleted,"retain":true}
    expect(stage.open_data(edit) and not edit.retained and edit.play,"removed scene resumes entry")
    expect(stage.scene_id=="main" and not stage.override_view,"cleared camera")

func finger(index:int,location:Vector2,pressed:bool)->void:
    var event:=InputEventScreenTouch.new()
    event.index=index
    event.position=location
    event.pressed=pressed
    stage._unhandled_input(event)

func drag(index:int,location:Vector2)->void:
    var event:=InputEventScreenDrag.new()
    event.index=index
    event.position=location
    stage._unhandled_input(event)

func verify_flight()->void:
    stage.enter("flight",true)
    var far_right:float=stage.get_viewport().get_visible_rect().size.x*0.9
    finger(0,Vector2(1,180),true)
    finger(1,Vector2(far_right,180),true)
    drag(0,Vector2(171,10))
    drag(1,Vector2(far_right,10))
    for i in 45:stage._physics_process(1.0/60)
    var flown:Transform3D=stage.game.subject.transform
    expect(is_equal_approx(flown.origin.y,2.0) and absf(stage.game.subject.rotation.z)>0.25,"ceiling and banking")
    drag(1,Vector2(far_right,360))
    for i in 60:stage._physics_process(1.0/60)
    expect(is_zero_approx(stage.game.subject.position.y),"descent")
    finger(0,Vector2(171,10),false)
    finger(1,Vector2(far_right,360),false)
    expect(not stage.press_action and stage.touch.is_empty(),"drag is not a tap")
    stage.enter("flight",false)
    stage.handle({"op":"step","steps":45,"forward":1,"right":1,"lift":1})
    for i in 45:stage._physics_process(1.0/60)
    expect(stage.game.subject.transform.is_equal_approx(flown),"manual and scripted throttle match")
    stage.handle({"op":"reset"})
    expect(stage.scene_id=="main" and stage.last_scenes==["main"] and not stage.play,"restart at entry")
    finger(2,Vector2(45,50),true)
    finger(2,Vector2(45,50),false)
    expect(stage.press_action and stage.press_jump,"tap action")
