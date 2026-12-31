extends SceneTree

const Geometry=preload("res://mesh.gd")
const Observation=preload("res://observation.gd")

# A take uses the player's normal input path. With no take, run the same
# simulation with neutral controls, independent of the desktop keyboard.
class Recorder extends "res://player.gd":
    var steps:=0

    func _physics_process(dt:float)->void:
        if not play or not container:return
        if controls:super(dt)
        else:
            sync_platforms()
            step(dt,Vector2.ZERO,0.0,false,false)
        steps+=1

# Only the main thread touches the scene and viewport. Each encoder owns an
# independent readback and destination until its task has been joined.
class FrameQueue extends RefCounted:
    class Encoder extends RefCounted:
        var task:int
        var status:=FAILED

        func write(image:Image,index:int)->void:
            var path:="res://frame-%06d.png"%index
            if not FileAccess.file_exists(path):
                status=image.save_png(path)

    var pending:Array[Encoder]=[]
    var capacity:int

    func _init(size:Vector2i)->void:
        # Keep at most one 4K frame's worth of pixels in flight.
        var budget:=floori(4096.0*2160.0/(size.x*size.y))
        capacity=clampi(OS.get_processor_count()-1,1,mini(5,budget))

    func join_first()->bool:
        var encoder:Encoder=pending.pop_front()
        return WorkerThreadPool.wait_for_task_completion(encoder.task)==OK and encoder.status==OK

    # Release the oldest task before reading the next image from the GPU.
    func reserve()->bool:
        return pending.size()<capacity or join_first()

    func submit(image:Image,index:int)->bool:
        if pending.size()>=capacity:return false
        var encoder:=Encoder.new()
        if capacity==1:
            encoder.write(image,index)
            return encoder.status==OK
        # This is the dedicated offline recorder. Let its bounded jobs use
        # the full worker pool instead of the low-priority subset.
        encoder.task=WorkerThreadPool.add_task(encoder.write.bind(image,index),true)
        pending.append(encoder)
        return true

    func flush()->bool:
        var ok:=true
        while not pending.is_empty():
            if not join_first():ok=false
        return ok

var output:FrameQueue
var stage:=Recorder.new()
var screen:=SubViewport.new()
var film:=Camera3D.new()
var config:Dictionary
var frames:=[]
var key:=0

func _initialize()->void:
    config=JSON.parse_string(FileAccess.get_file_as_string("res://movie-options.json"))
    # Hold the entire tree just for the initial frame. Never freeze and resume
    # physics bodies between samples, even at non-divisor frame rates.
    paused=true
    if not config.trace:
        # A hidden or occluded display can skip draws while fixed ticks
        # continue. Drive the offscreen viewport only for scheduled samples.
        RenderingServer.render_loop_enabled=false
        root.set_flag(Window.FLAG_NO_FOCUS,true)
        root.set_flag(Window.FLAG_MOUSE_PASSTHROUGH,true)
        root.transparent_bg=true
    screen.own_world_3d=true
    screen.size=Vector2i(config.width,config.height)
    if not config.trace:output=FrameQueue.new(screen.size)
    screen.msaa_3d=root.msaa_3d
    screen.render_target_update_mode=SubViewport.UPDATE_DISABLED
    root.add_child(screen)
    screen.add_child(stage)
    stage.set_process_unhandled_input(false)
    stage.set_process(false)
    screen.add_child(film)
    film.make_current()

# The gameplay camera still controls movement, chase smoothing and all input.
# Film keys are in world space at absolute output time, spanning scene changes.
func frame_camera(at:float)->Dictionary:
    var original:=stage.camera
    var target:=stage.pivot
    film.keep_aspect=original.keep_aspect
    film.global_transform=original.global_transform
    if original.projection==Camera3D.PROJECTION_ORTHOGONAL:
        film.set_orthogonal(original.size,original.near,original.far)
    else:film.set_perspective(original.fov,original.near,original.far)
    if config.has("camera"):
        var keys:Array=config.camera
        while key+1<keys.size() and keys[key+1].time<=at:key+=1
        var a:Dictionary=keys[key]
        var b:Dictionary=keys[mini(key+1,keys.size()-1)]
        var t:=0.0 if a.time==b.time else clampf((at-a.time)/(b.time-a.time),0.0,1.0)
        var eye:=Geometry.vec(a.position).lerp(Geometry.vec(b.position),t)
        target=Geometry.vec(a.target).lerp(Geometry.vec(b.target),t)
        var up:=Vector3.BACK if absf(eye.direction_to(target).y)>0.999 else Vector3.UP
        film.look_at_from_position(eye,target,up)
        if a.has("fov"):
            film.keep_aspect=Camera3D.KEEP_HEIGHT
            film.set_perspective(lerpf(a.fov,b.fov,t),original.near,original.far)
    var result:={"position":Observation.array(film.global_position),"target":Observation.array(target)}
    if film.projection==Camera3D.PROJECTION_ORTHOGONAL:result.size=film.size
    else:result.fov=film.fov
    return result

func collect(frame:Dictionary)->bool:
    screen.render_target_update_mode=SubViewport.UPDATE_ONCE
    film.force_update_transform()
    RenderingServer.force_draw(false,1.0/float(config.fps))
    if frame.tick!=stage.steps or frame.scene!=stage.scene_id:
        push_error("The movie viewport missed a physics tick")
        return false
    if not output.reserve():
        push_error("Could not save a new PNG frame")
        return false
    var image:=screen.get_texture().get_image()
    if not image or image.is_empty() or image.get_size()!=screen.size:
        push_error("The movie viewport did not render at the requested size")
        return false
    if not output.submit(image,frames.size()):
        push_error("Could not save a new PNG frame")
        return false
    frames.append(frame)
    return true

# A missed tick or an early quit also needs to join every pending task.
func _finalize()->void:
    if output and not output.flush():push_error("Could not save a new PNG frame")

func finish()->void:
    if output and not output.flush():
        push_error("Could not save a new PNG frame")
        return
    var stream:=FileAccess.open("res://movie-result.json",FileAccess.WRITE)
    if not stream:
        push_error("Cannot write the movie manifest")
        return
    stream.store_string(JSON.stringify(frames,"",false,true))
    stream.close()

func _process(_delta:float)->bool:
    if not stage.container or not film.is_current() or screen.size!=Vector2i(config.width,config.height):
        push_error("Could not prepare the movie stage")
        return true
    if frames.size()==config.ticks.size():
        finish()
        return true
    if config.has("take") and (not stage.controls or stage.controls.id!=config.take or stage.controls.tick!=stage.steps):
        push_error("The movie lost its take")
        return true
    var requested:=int(config.ticks[frames.size()])
    if stage.steps>requested:
        push_error("Skipped a scheduled movie frame")
        return true
    if stage.steps==requested:
        # A trim on a frame boundary must reproduce the original timestamps.
        var at:float=(config.start*config.fps+frames.size())/float(config.fps)
        var frame:={"at":at,"tick":stage.steps,"scene":stage.scene_id,"time":stage.elapsed,
            "camera":frame_camera(at)}
        if stage.game:frame.player=Observation.array(stage.game.subject.position)
        if config.trace:frames.append(frame)
        elif not collect(frame):return true
    paused=false
    return false
