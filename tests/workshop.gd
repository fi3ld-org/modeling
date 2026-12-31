extends SceneTree

const Player=preload("res://player.gd")
const Capture=preload("res://capture.gd")
var stage=Player.new()
var tick:=0
var failed:=false

func _initialize()->void:
    root.add_child(stage)

func expect(value:bool,reason:String)->void:
    if not value:
        if not failed:printerr("CHECK FAILED: "+reason)
        failed=true

func check_targets()->void:
    for root_name in ["arm@0/","arm@1/"]:
        var tip:Vector3=stage.transform_for(root_name+"hand").origin
        var handle:Vector3=stage.transform_for(root_name+"handle").origin
        var pivot:Transform3D=stage.transform_for(root_name+"pointer")
        expect(tip.distance_to(handle)<0.0001,"effector "+root_name)
        expect(-pivot.basis.z.normalized().dot(pivot.origin.direction_to(handle))>0.99999,"aim "+root_name)
    var direction:Transform3D=stage.transform_for("compass")
    var delta:Vector3=stage.transform_for("beacon").origin-direction.origin
    delta.y=0.0
    expect(-direction.basis.z.normalized().dot(delta.normalized())>0.99999,"live pointer")

func check_sheet()->void:
    # A border on each deterministic tile also detects accidental interpolation
    # between neighbors in the final, size-limited contact sheet.
    var images:Array[Image]=[]
    var rng:=RandomNumberGenerator.new()
    rng.seed=289
    for i in 4:
        var bytes:=PackedByteArray()
        bytes.resize(630*600*3)
        for k in bytes.size():bytes[k]=rng.randi()%256
        var shot:=Image.create_from_data(630,600,false,Image.FORMAT_RGB8,bytes)
        shot.fill_rect(Rect2i(0,0,630,17),Color.RED if i%2 else Color.BLUE)
        images.append(shot)
    var encoded:=Capture.encode(images,Vector2i(2,2),true)
    var packed:=Marshalls.base64_to_raw(encoded.base64)
    expect(packed.size()<=Capture.MAX_BYTES,"image byte budget")
    var decoded:=Image.new()
    expect(decoded.load_png_from_buffer(packed)==OK,"sheet decoding")
    expect(decoded.get_size()==images[0].get_size()*2,"sheet size")
    for i in 4:
        var xy:=Vector2i(i%2,i/2)*images[0].get_size()+Vector2i(2,2)
        expect(decoded.get_pixelv(xy)==(Color.RED if i%2 else Color.BLUE),"tile order")
    expect(Capture.layout(Vector2i(600,400),6)==Vector2i(2,3),"sheet shape")

func _physics_process(dt:float)->bool:
    tick+=1
    if tick==2:
        stage.running(false)
        expect(stage.meshes.ring.get_meta("levels").size()==2,"uploaded levels")
        for t in [1.0,2.4,0.0,1.0]:
            stage.set_clock(t)
            check_targets()
        stage.check_cues(true,false)
        expect(stage.parts.lamp1.visible and not stage.parts.gate.visible,"first switch")
        stage.check_cues(false,false)
        expect(stage.parts.lamp1.visible,"no automatic toggle")
        stage.check_cues(true,false)
        expect(not stage.parts.lamp1.visible,"undo")
        stage.check_cues(false,true)
        stage.check_cues(true,false)
        expect(stage.parts.gate.visible,"alignment")
        stage.check_cues(true,true)
        expect(stage.parts.lamp1.visible and stage.parts.lamp2.visible,"locked")
        stage.restart(false)
        expect(stage.triggered.is_empty() and not stage.parts.lamp1.visible,"new run")
    if tick>=3 and tick<=92:
        var axis:=Vector2(1,1) if tick<=28 else Vector2.ZERO
        stage.step(dt,axis,0.0,tick==30,false)
        check_targets()
        var hip=stage.parts["hero/hip"]
        expect(absf(stage.parts["still/hip"].rotation.x)<0.00001,"shared resting rig")
        if tick==24:
            expect(stage.game.stride>0.7 and stage.game.walking>0.9,"ground stride")
            expect(absf(hip.rotation.x)>0.1 and stage.parts["hero/needle"].rotation.y>0.7,"velocity pose")
            expect(stage.parts["hero/steering"].rotation.z>0.4,"steering")
        if tick==40:expect(stage.parts["hero/hand"].position.y>1.0,"jump pose")
        if tick==92:
            expect(stage.parts["hero/hand"].position.y<0.03 and absf(hip.rotation.x)<0.001,"back to rest")
            expect(stage.parts["hero/wheel"].rotation.z>0.1,"stationary travel offset")
            check_sheet()
            if not failed:print("workshop passed")
            quit(1 if failed else 0)
    return false
