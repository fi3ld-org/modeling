extends SceneTree

class Inspector:
    extends "res://player.gd"
    var reply:={}
    var log:=[]

    func _physics_process(dt:float)->void:
        var active:=remaining>0
        super(dt)
        if active:
            var state:=PhysicsServer3D.body_get_direct_state(parts.platform.get_rid())
            log.append([game.actor.position,game.velocity,game.grounded,game.stride,
                game.actor.get_platform_velocity(),state.linear_velocity,state.angular_velocity])

    func answer(command:Dictionary,result:Dictionary)->void:
        reply=result.duplicate(true)
        super(command,result)

var stage:=Inspector.new()
var failed:=false

func expect(value:bool,reason:String)->void:
    if not value and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    call_deferred("exercise")

func invoke(sequence:Array)->void:
    stage.reply={}
    stage.receive([JSON.stringify({"op":"step","sequence":sequence,"pace":8})])
    while stage.reply.is_empty():await process_frame
    expect(not stage.reply.has("error") and not stage.play,"unexpected command result")

func route(scene:String,split:int)->Array:
    stage.enter(scene,false)
    stage.log=[]
    var left:=34
    if split>0:
        if split==35:await invoke([{"steps":34},{"steps":1,"jump":true}])
        else:await invoke([{"steps":split}])
        left-=split
        for i in 6:await process_frame
    var sequence:=[]
    if left>0:sequence.append({"steps":left})
    if left<0:sequence.append({"steps":31})
    else:sequence.append({"steps":32,"jump":true})
    await invoke(sequence)
    return stage.log

func exercise()->void:
    root.add_child(stage)
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://take.json"))),"load")
    for scene in ["main","arc"]:
        var reference:=await route(scene,0)
        expect(reference[31][2] and not reference[35][2],"must jump from the moving platform")
        expect(reference[31][5].length()>0.1,"stationary platform")
        if scene=="arc":expect(reference[31][6].length()>0.01,"missing rotation")
        for split in [29,34,35]:
            var actual:=await route(scene,split)
            for i in reference.size():
                if reference[i]!=actual[i]:
                    expect(false,scene+" split "+str(split)+" first difference at tick "+str(i+1)+" expected "+str(reference[i])+" actual "+str(actual[i]))
                    break
    if not failed:print("platform checks passed")
    quit(1 if failed else 0)
