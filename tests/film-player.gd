extends SceneTree

const Film=preload("res://film.gd")
const Observation=preload("res://observation.gd")
const PIXELS:=[[0.5,0.5],[0.8,0.5]]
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
    screen.size=Vector2i(368,252)
    screen.msaa_3d=Viewport.MSAA_2X
    screen.render_target_update_mode=SubViewport.UPDATE_DISABLED
    root.add_child(screen)
    screen.add_child(stage)
    var ui:=ColorRect.new()
    ui.color=Color("e95070")
    ui.position=Vector2(3,3)
    ui.size=Vector2(12,12)
    screen.add_child(ui)

func frame()->Image:
    # Multiple scenes can be entered in this single test frame. Synchronize
    # transforms without relying on the next SceneTree idle notification.
    for node in stage.find_children("*","Node3D",true,false):node.force_update_transform()
    screen.render_target_update_mode=SubViewport.UPDATE_ONCE
    RenderingServer.force_draw(false,1./60)
    return screen.get_texture().get_image()

func auxiliary(kind:String)->PackedByteArray:
    var saved:=Observation.begin_pass(stage,kind,10,"block")
    var pixels:=frame().get_data()
    Observation.end_pass(saved)
    return pixels

func check_lighting(camera:Camera3D)->void:
    Film.apply(camera,{})
    var base:=frame()
    var c:=Vector2i(screen.size/2)
    var edge:=Vector2i(camera.unproject_position(Vector3(0.6,0,0.2)))+Vector2i(3,0)
    var light:=Vector2i(camera.unproject_position(Vector3(0,1.08,0.2)))+Vector2i(0,2)
    var flat:=Vector2i(30,30)
    Film.apply(camera,{"ao":1.0,"radius":0.65})
    var contact:=frame()
    expect(contact.get_pixelv(edge).r<base.get_pixelv(edge).r-0.01,"contact edge")
    expect(contact.get_pixelv(c)==base.get_pixelv(c),"convex surface")
    expect(contact.get_pixelv(flat)==base.get_pixelv(flat),"distant flat wall")
    Film.apply(camera,{"bloom":1.0})
    var glow:=frame()
    expect(glow.get_pixelv(light).r>base.get_pixelv(light).r+0.01,"glow near highlight")
    expect(glow.get_pixelv(flat).is_equal_approx(base.get_pixelv(flat)),"glow far from highlight")
    Film.apply(camera,{"vignette":1.0})
    var vignette:=frame()
    expect(vignette.get_pixelv(flat).r<base.get_pixelv(flat).r-0.05,"vignette")
    expect(vignette.get_pixelv(c)==base.get_pixelv(c),"vignette center")
    Film.apply(camera,{"saturation":0.0})
    var gray:=frame().get_pixelv(c)
    expect(gray.r==gray.g and gray.g==gray.b,"saturation")

func check_lens(camera:Camera3D)->void:
    Film.apply(camera,{})
    var base:=frame()
    var light:=Vector2i(camera.unproject_position(Vector3(0,1.08,0.2)))+Vector2i(0,2)
    var flat:=Vector2i(30,30)
    var settings:={"blur":0.65,"focus":5.8}
    Film.apply(camera,settings)
    var sharp:=frame()
    var layer:=camera.get_child(0) as MeshInstance3D
    var optics:=layer.material_override
    expect(sharp.get_data()==base.get_data(),"focal plane retained")
    Film.focus(camera,0.9)
    var distant:=frame()
    expect(distant.get_pixelv(light).r>base.get_pixelv(light).r+0.04,"background blur")
    expect(distant.get_pixelv(flat)==base.get_pixelv(flat),"uniform patch")
    Film.focus(camera,13.0)
    var close:=frame()
    expect(close.get_pixelv(light).r>base.get_pixelv(light).r+0.04,"foreground coverage")
    expect(close.get_data()!=distant.get_data(),"focus pull")
    expect(camera.get_child(0)==layer and layer.material_override==optics,"focus replaced material")
    Film.focus(camera)
    expect(frame().get_data()==sharp.get_data(),"focus restore")
    Film.focus(camera,13.0)
    Film.apply(camera,settings)
    expect(frame().get_data()==sharp.get_data(),"same settings, new scene")
    Film.apply(camera,{"blur":0.65})
    var default_focus:=frame()
    Film.focus(camera,3.2)
    expect(frame().get_data()==default_focus.get_data(),"default focus")

func check_tone(camera:Camera3D)->void:
    var colors:StandardMaterial3D=stage.styles.copper
    var original:=colors.albedo_color
    var c:=Vector2i(screen.size/2)
    Film.apply(camera,{"splitTone":1.0})
    colors.albedo_color=Color("404040")
    var shadow:=frame().get_pixelv(c)
    expect(shadow.b>shadow.r+0.06,"cool shadows")
    colors.albedo_color=Color("bfbfbf")
    var highlight:=frame().get_pixelv(c)
    expect(highlight.r>highlight.b+0.06,"warm highlights")
    colors.albedo_color=original
    var env:=Environment.new()
    env.tonemap_exposure=0.8
    camera.environment=env
    var edge:=Vector2i(camera.unproject_position(Vector3(0.6,0,0.2)))+Vector2i(1,0)
    for mode in [Environment.TONE_MAPPER_LINEAR,Environment.TONE_MAPPER_REINHARDT,
            Environment.TONE_MAPPER_FILMIC,Environment.TONE_MAPPER_ACES,Environment.TONE_MAPPER_AGX]:
        env.tonemap_mode=mode
        Film.apply(camera,{})
        var image:=frame()
        var wall:=image.get_pixel(30,30)
        var block:=image.get_pixelv(c)
        Film.apply(camera,{"blur":1.0,"focus":0.9})
        var blend:=frame().get_pixelv(edge)
        for channel in 3:
            var value:float=inverse_lerp(wall[channel],block[channel],blend[channel])
            expect(value>0.15 and value<0.7,"edge blend preserved exposure "+str(mode))
    camera.environment=null

func check_render(hits:Array)->void:
    var camera:Camera3D=stage.camera
    stage.enter("main",false)
    var base:=frame()
    var passes:={}
    for mode in ["depth","normals","mask","clay"]:passes[mode]=auxiliary(mode)
    stage.enter("graded",false)
    var beauty:=frame()
    expect(beauty.get_data()!=base.get_data(),"first frame effect")
    var ui:=base.get_pixel(6,6)
    expect(ui.r>0.85 and ui==beauty.get_pixel(6,6),"2D overlay")
    for mode in passes:
        expect(auxiliary(mode)==passes[mode],mode)
        expect(frame().get_data()==beauty.get_data(),"restore "+mode)
    expect(Observation.picks(stage,PIXELS)==hits,"pick changed")
    Film.enabled(camera,false)
    expect(frame().get_data()==base.get_data(),"disable")
    Film.apply(camera,stage.stage.environment.film)
    expect(frame().get_data()==beauty.get_data(),"reuse and enable")
    check_lighting(camera)
    check_tone(camera)
    check_lens(camera)
    camera.set_orthogonal(4.5,0.07,4500)
    check_lighting(camera)
    check_lens(camera)
    stage.enter("main",false)
    expect(frame().get_data()==base.get_data(),"reset")
    Film.apply(camera,{"ao":0.0,"radius":1,"contrast":1.0,"saturation":1.0,"focus":2.5,"blur":0.0,"splitTone":0.0})
    Film.focus(camera,3.5)
    expect(camera.get_child_count()==0,"neutral settings")

func _process(_dt:float)->bool:
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://project.json"))),"load")
    stage.enter("main",false)
    var hits:=Observation.picks(stage,PIXELS)
    expect(hits[0].node=="block" and hits[1].node=="wall","missing baseline picks")
    stage.enter("graded",false)
    expect(Observation.picks(stage,PIXELS)==hits,"film picks")
    if DisplayServer.get_name()=="headless":
        expect(stage.camera.get_child_count()==0,"headless effects")
        if not failed:print("FILM HEADLESS VERIFIED")
    else:
        check_render(hits)
        if not failed:print("FILM PIXELS VERIFIED")
    return true
