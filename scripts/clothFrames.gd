extends SceneTree

# Use the movie recorder's neutral physics path. Never sample keyboard state.
class Recorder extends "res://player.gd":
    var steps:=0

    func _physics_process(dt:float)->void:
        if not play or not container:return
        sync_platforms()
        step(dt,Vector2.ZERO,0.0,false,false)
        steps+=1

var stage:=Recorder.new()
var config:Dictionary
var samples:=[]
var tracks:=[]
var stream:FileAccess

func _initialize()->void:
    config=JSON.parse_string(FileAccess.get_file_as_string("res://cloth-options.json"))
    # Hold the tree only for the zero pose. Never pause between samples.
    paused=true
    root.add_child(stage)
    stage.set_process_unhandled_input(false)
    stage.set_process(false)
    stream=FileAccess.open("res://cloth-samples.bin",FileAccess.WRITE)

func record()->bool:
    if samples.is_empty():
        for node in stage.stage.nodes:
            if not node.has("fabric"):continue
            var sheet=stage.skins.instances.get(node.id)
            if not sheet:return false
            var material:Dictionary=stage.pack.materials.get(node.get("material",""),{})
            var texture=stage.maps.get(material.get("texture",""))
            var mapped:bool=texture!=null and texture.has_meta("normal")
            tracks.append({"id":node.id,"vertices":sheet.vertices.size(),"mapped":mapped})
    for track in tracks:
        var sheet=stage.skins.instances[track.id]
        var vertices:PackedVector3Array=sheet.vertices
        var normals:PackedVector3Array=sheet.normals
        if vertices.size()!=track.vertices or normals.size()!=track.vertices:return false
        stream.store_buffer(vertices.to_byte_array())
        stream.store_buffer(normals.to_byte_array())
        if track.mapped:
            var tangents:PackedFloat32Array=sheet.tangents
            if tangents.size()!=4*track.vertices:return false
            stream.store_buffer(tangents.to_byte_array())
    samples.append(stage.steps)
    return stream.get_error()==OK

func _process(_delta:float)->bool:
    if not stream or not stage.container or stage.scene_id!=config.scene or stage.controls:
        push_error("Could not start cloth capture")
        return true
    var requested:=int(config.ticks[samples.size()])
    if stage.steps>requested:
        push_error("Skipped a scheduled cloth tick")
        return true
    if stage.steps==requested:
        if not record():
            push_error("Inconsistent cloth simulation")
            return true
        if samples.size()==config.ticks.size():
            stream.close()
            var out:=FileAccess.open("res://cloth-result.json",FileAccess.WRITE)
            if not out:
                push_error("Cannot write cloth manifest")
                return true
            out.store_string(JSON.stringify({"scene":stage.scene_id,"ticks":samples,"tracks":tracks}))
            out.close()
            return true
    paused=false
    return false
