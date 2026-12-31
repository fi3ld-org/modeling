extends SceneTree

# The player still applies each input to real fixed physics ticks. This
# standalone observer samples after physics. It never advances the controls.
const Observation = preload("res://observation.gd")

var stage
var stride:int
var paths:Array
var previous:=0
var samples:=[]

func _initialize()->void:
    var config=JSON.parse_string(FileAccess.get_file_as_string("res://trace-options.json"))
    stride=int(config.every)
    paths=config.nodes
    stage=load("res://player.tscn").instantiate()
    root.add_child(stage)

func _process(_delta:float)->bool:
    if not stage.controls:
        push_error("Could not start saved take")
        return true
    var tick:int=stage.controls.tick
    if tick==previous:return false
    if tick!=previous+1:
        push_error("Missing physics step in recording")
        return true
    previous=tick
    var end:bool=tick==stage.controls.total
    if end or tick%stride==0:
        var sample:={"tick":tick,"scene":stage.scene_id,"time":stage.elapsed}
        var tracked:={}
        for path in paths:
            if stage.spec.has(path):
                tracked[path]=Observation.array(stage.transform_for(path).origin)
        if not paths.is_empty():sample.positions=tracked
        if stage.game:sample.player=Observation.array(stage.game.subject.position)
        samples.append(sample)
    if not end:return false
    var out:=FileAccess.open("res://trace-result.json",FileAccess.WRITE)
    if not out:
        push_error("Cannot store take samples")
        return true
    out.store_string(JSON.stringify({"take":stage.controls.id,"ticks":tick,"hz":60,
        "every":stride,"history":stage.last_scenes,"completed":stage.finished,
        "scene":stage.scene_id,"time":stage.elapsed,"samples":samples}))
    out.close()
    return true
