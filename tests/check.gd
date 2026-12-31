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
        if not failed:print("modeling checks passed")
        quit(1 if failed else 0)
    return false
