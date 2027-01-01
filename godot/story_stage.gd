extends RefCounted

# A shot, a blend of lighting presets and a set of animated bindings all
# belong to the same scene. There is no second 3D hierarchy for gameplay.
const Geometry=preload("res://mesh.gd")
const Film=preload("res://film.gd")
const Mixer=preload("res://clip_mixer.gd")
var lighting:=preload("res://lighting.gd").new()
var host
var cfg:Dictionary
var camera:Camera3D
var transforms:=[]
var visibility:=[]
var mixers:={}
var changes:=[]
var shot:={}
var origin:={}
var age:=0.0
var length:=0.0
var depth:=0.0
var view_size:=Vector2.ZERO
var settled:=false

# Prevent instancing a target that needs independent properties. Children
# still batch against that transform, exactly as with a keyframed parent.
static func retain(scene:Dictionary,animated:Dictionary)->void:
    for page in scene.story.pages.values():
        var route:Dictionary=page.get("route",{})
        if route.has("transfer"):
            var prop:String=route.transfer.node
            if not animated.has(prop):animated[prop]={}
        for key in route.get("pickups",{}).get("nodes",[]):
            if not animated.has(key):animated[key]={}
    for binding in scene.story.get("bindings",[]):
        var id:String=binding.node
        if not animated.has(id):animated[id]={}
        if binding.has("property"):animated[id][binding.property]=true
    for library in scene.get("mixers",{}).values():
        for clip in library:
            for track in clip:
                var id:String=track.node
                if not animated.has(id):animated[id]={}
                animated[id][track.property]=true

func bind(stage)->void:
    host=stage
    camera=host.camera
    cfg=host.stage.story
    lighting.bind(host.container,host.parts,host.styles,cfg.get("lighting",{}))
    for b in cfg.get("bindings",[]):
        var object:Node3D=host.parts[b.node]
        if b.has("visible"):
            visibility.append({"id":b.node,"object":object,"when":b.visible})
        elif b.has("clips"):
            var mixer:=Mixer.new()
            if mixer.bind(host.stage.mixers[b.node],host.parts,host.skins.instances):
                mixers[b.node]=mixer
                changes.append({"animation":mixer,"spec":b})
            else:push_error("Cannot bind story animation")
        else:
            # Preserve authored Euler components, including full turns.
            var base:=Geometry.vec(host.spec[b.node].get(b.property,[0,0,0]))
            var entry:={"object":object,"spec":b,"base":base,"step":Geometry.vec(b.step),
                "start":base,"end":base,"at":0.0,"seconds":0.0,"current":base}
            transforms.append(entry)
            changes.append(entry)

func close()->void:
    if lighting.restore():Film.refresh_exposure(camera)

func apply(state:Dictionary,matches:Callable,instant:bool,protected_visibility:Dictionary={})->void:
    for item in visibility:
        if not protected_visibility.has(item.id):item.object.visible=matches.call(item.when)
    for entry in changes:
        var binding:Dictionary=entry.spec
        var value:int=state[binding.variable]
        var duration:=0.0 if instant else float(binding.get("seconds",0.28))
        if entry.has("animation"):
            entry.animation.select(value,duration,host.elapsed)
            continue
        var goal:Vector3=entry.base+entry.step*value
        if goal==entry.end and not instant:continue
        entry.start=entry.current
        if binding.property=="rotation" and duration>0.0:
            # Cross the wrap seam on a dial without spinning back the long way.
            for axis in 3:
                entry.start[axis]=goal[axis]+angle_difference(goal[axis],entry.start[axis])
        entry.end=goal
        entry.seconds=duration
        entry.at=host.elapsed
        if duration<=0.0:entry.current=goal

func pose(time:float)->void:
    for animation in mixers.values():animation.pose(time)
    for entry in transforms:
        var t:=1.0 if entry.seconds<=0.0 else smoothstep(0.0,entry.seconds,time-entry.at)
        entry.current=entry.start.lerp(entry.end,t)
        entry.object.set(entry.spec.property,entry.current)

func choose(page:Dictionary,instant:bool)->void:
    age=0.0
    length=0.0 if instant else float(page.get("transition",0.72))
    var v:Dictionary=cfg.get("views",{}).get(page.get("view",""),{})
    # Capturing the current pose also handles an interrupted transition.
    origin={"position":camera.position,"target":host.pivot,"fov":camera.fov,"focus":depth}
    if page.has("via"):origin.via=Geometry.vec(page.via)
    shot=v
    settled=false
    if lighting.select(page.get("lighting",""),length):Film.refresh_exposure(camera)
    if shot.is_empty():
        if camera.projection==Camera3D.PROJECTION_PERSPECTIVE:camera.fov=host.stage.camera.get("fov",55)
        Film.focus(camera)
        depth=0.0
    elif length<=0.0:track()

func step(dt:float)->void:
    age+=dt
    if lighting.step(dt):Film.refresh_exposure(camera)

func track()->bool:
    if shot.is_empty():return false
    var size:=camera.get_viewport().get_visible_rect().size
    if size.x<=0 or size.y<=0:return true
    if settled and size==view_size:return true
    view_size=size
    var v:Dictionary=shot.portrait if size.x<size.y and shot.has("portrait") else shot
    var fov:=float(v.get("fov",shot.get("fov",host.stage.camera.get("fov",55))))
    var fit:=float(v.get("fit",shot.get("fit",0)))
    if fit>0 and size.x<fit*size.y:
        fov=minf(145,rad_to_deg(2.0*atan(tan(deg_to_rad(fov*0.5))*fit*size.y/size.x)))
    var eye:=Geometry.vec(v.position)
    var target:=Geometry.vec(v.target)
    var focus:=float(v.get("focus",eye.distance_to(target)))
    var t:=1.0 if length<=0 else smoothstep(0.0,length,age)
    settled=t>=1.0
    if t<1.0:
        var from:Vector3=origin.position
        var curve:Vector3=Vector3.ZERO
        if origin.has("via") and not from.is_equal_approx(eye):
            curve=(origin.via-(from+eye)*0.5)*(2.0*t*(1.0-t))
        eye=from.lerp(eye,t)
        target=origin.target.lerp(target,t)
        fov=lerpf(origin.fov,fov,t)
        focus=lerpf(origin.focus if origin.focus>0.0 else origin.position.distance_to(origin.target),focus,t)
        # Account for the extra focus distance on the curved path.
        focus=maxf(0.01,focus+(eye+curve).distance_to(target)-eye.distance_to(target))
        eye+=curve
    camera.fov=fov
    host.face(eye,target)
    Film.focus(camera,focus)
    depth=focus
    return true
