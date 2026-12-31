extends SceneTree

var stage
var frames:=0
var failed:=false

func _initialize()->void:
    stage=load("res://player.gd").new()
    root.add_child(stage)

func expect(value:bool,reason:String)->void:
    if not value:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _physics_process(_dt:float)->bool:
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
        if not failed:print("modeling checks passed")
        quit(1 if failed else 0)
    return false
