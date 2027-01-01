extends SceneTree

const Observation=preload("res://observation.gd")
const PIXELS:=[[0.5,0.5],[0.65,0.5],[0.35,0.5],[0.5,0.3]]
var screen:=SubViewport.new()
var stage:=preload("res://stage.gd").new()
var failed:=false

func expect(ok:bool,detail:String)->void:
    if not ok:
        printerr("CHECK FAILED: "+detail)
        failed=true

func _initialize()->void:
    RenderingServer.render_loop_enabled=false
    if DisplayServer.get_name()!="headless":
        root.set_flag(Window.FLAG_NO_FOCUS,true)
        root.set_flag(Window.FLAG_MOUSE_PASSTHROUGH,true)
        root.transparent_bg=true
    screen.own_world_3d=true
    screen.size=Vector2i(384,256)
    screen.render_target_update_mode=SubViewport.UPDATE_DISABLED
    root.add_child(screen)
    screen.add_child(stage)

func frame()->Image:
    for node in stage.find_children("*","Node3D",true,false):node.force_update_transform()
    screen.render_target_update_mode=SubViewport.UPDATE_ONCE
    RenderingServer.force_draw(false,1./60)
    return screen.get_texture().get_image()

func auxiliary(mode:String)->PackedByteArray:
    var saved:=Observation.begin_pass(stage,mode,12,"middle")
    var data:=frame().get_data()
    Observation.end_pass(saved)
    return data

func check_chord(base:Image,lit:Image,point:Vector2i,chord:float,label:String,forward:=false)->void:
    var delta:=lit.get_pixelv(point).r-base.get_pixelv(point).r
    var expected:float=(1.0-exp(-0.16*chord))*(1.0 if forward else 0.76)
    expect(absf(delta-expected)<0.012,"%s: got %.5f, expected %.5f"%[label,delta,expected])

func check_render()->void:
    stage.enter("blank",false)
    var base:=frame()
    var passes:={}
    for mode in ["depth","normals","mask","clay"]:passes[mode]=auxiliary(mode)
    stage.enter("main",false)
    var lit:=frame()
    var center:=Vector2i(screen.size/2)
    var sky:=center-Vector2i(0,51)
    check_chord(base,lit,center-Vector2i(58,0),0,"opaque in front")
    check_chord(base,lit,center,1.5,"opaque halfway")
    check_chord(base,lit,center+Vector2i(58,0),3,"opaque behind")
    check_chord(base,lit,sky,3,"open sky")
    check_chord(base,lit,sky+Vector2i(100,0),0,"outside the volume")
    for mode in passes:
        expect(auxiliary(mode)==passes[mode],"beam visible in "+mode)
        expect(frame().get_data()==lit.get_data(),"restore beam after "+mode)
    stage.parts.source.scale=Vector3(1,1,1.5)
    stage.parts.source.position.z=2.25
    check_chord(base,frame(),sky,3,"density uses local length")
    stage.parts.source.visible=false
    expect(frame().get_data()==base.get_data(),"visibility")
    stage.enter("reverse",false)
    check_chord(base,frame(),sky,3,"positive local Z",true)
    stage.enter("skew",false)
    lit=frame()
    check_chord(base,lit,sky,1.5,"inclined volume")
    check_chord(base,lit,sky+Vector2i(96,0),0.375,"inclined edge")
    stage.enter("cone",false)
    lit=frame()
    check_chord(base,lit,sky+Vector2i(96,0),1.5,"tapered beam")
    check_chord(base,lit,sky-Vector2i(96,0),1.5,"opposite side")
    check_chord(base,lit,sky+Vector2i(150,0),0,"outside wide end")
    stage.enter("beacon",false)
    var glow:=frame()
    var rim:=sky+Vector2i(16,0)
    expect(glow.get_pixelv(sky).r>glow.get_pixelv(rim).r+0.12,"beacon core")
    expect(glow.get_pixelv(rim).r>base.get_pixelv(rim).r+0.03,"beacon penumbra")
    for mode in passes:expect(auxiliary(mode)==passes[mode],"halo visible in "+mode)
    stage.parts.source.position=Vector3(0,0,-1)
    expect(frame().get_data()==base.get_data(),"glow leaked from behind a wall")
    # A photographed skyline viewed obliquely intersects the billboard at
    # its edge, while the actual emitter is in front of the plane.
    stage.parts.source.position=Vector3(0,0.8,1.5)
    var plane:Node3D=stage.parts.middle
    plane.position=Vector3(0,0.8,1.34)
    plane.scale=Vector3(3,3,1)
    plane.rotation.y=-0.5
    glow=frame()
    stage.parts.source.visible=false
    expect(glow.get_pixelv(rim).r>frame().get_pixelv(rim).r+0.03,"truncated optical glow")
    stage.enter("soft",false)
    var soft:=frame()
    var edge:=center-Vector2i(0,61)
    expect(soft.get_pixelv(edge).r>base.get_pixelv(edge).r,"lost penumbra")
    expect(soft.get_pixelv(edge).r<soft.get_pixelv(sky).r-0.03,"hard penumbra")
    stage.enter("dust",false)
    var dust:=frame().get_data()
    expect(dust!=base.get_data(),"missing dust")
    stage.set_clock(3.75)
    expect(frame().get_data()!=dust,"stationary dust")
    stage.set_clock(0)
    expect(frame().get_data()==dust,"seek changed the trajectory")
    stage.set_clock(120)
    expect(frame().get_data()==dust,"cycle seam")
    for mode in passes:expect(auxiliary(mode)==passes[mode],"dust visible in "+mode)
    stage.enter("main",false)
    var camera:Camera3D=stage.camera
    camera.look_at_from_position(Vector3(0,0.8,0),Vector3(0,0.8,-1))
    for far_limit in [8.0,0.87]:
        camera.set_perspective(45,0.07,far_limit)
        stage.shafts.enabled(false)
        var plain:=frame()
        stage.shafts.enabled(true)
        check_chord(plain,frame(),center,minf(1.5,far_limit)-0.07,"inside, clipped to far")
    stage.enter("blank",false)
    expect(frame().get_data()==base.get_data(),"leak across scene switch")
    for mode in ["orthogonal","perspective"]:
        stage.enter(mode,false)
        var mirrored:=Vector2i(camera.unproject_position(Vector3(0,-0.8,0)))
        var reflection:=frame().get_pixelv(mirrored)
        expect(reflection.r>reflection.b+0.12,mode+" missing reflection "+str(reflection))
        stage.parts.buoy.visible=false
        var clean:=frame().get_pixelv(mirrored)
        expect(clean.b>clean.r and clean.r<reflection.r-0.1,mode+" stale reflection "+str(clean))

func _process(_dt:float)->bool:
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))),"load")
    stage.enter("blank",false)
    var hits:=Observation.picks(stage,PIXELS)
    expect(hits[0].node=="middle" and hits[3].is_empty(),"invalid baseline")
    for scene in ["main","reverse","skew","cone","dust","beacon"]:
        stage.enter(scene,false)
        expect(Observation.picks(stage,PIXELS)==hits,"pick changed in "+scene)
    if DisplayServer.get_name()=="headless":
        expect(stage.parts.source.get_child_count()==0,"headless draw")
        if not failed:print("SHAFT HEADLESS VERIFIED")
    else:
        check_render()
        if not failed:print("SHAFT PIXELS VERIFIED")
    return true
