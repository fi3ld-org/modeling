extends RefCounted

# Fit a pose from its current runtime geometry. Both animated meshes and
# static instances contribute their own transformed local boxes. Solve once
# for all views of a turntable so the camera never zooms between samples.
const Observation=preload("res://observation.gd")
var pose:Transform3D
var pivot:Vector3
var size:float
var near_clip:float
var far_clip:float
var result:={}

func apply(stage,options:Dictionary,views:int)->bool:
    var camera:Camera3D=stage.camera
    var viewport:=camera.get_viewport().get_visible_rect().size
    if viewport.x<=0 or viewport.y<=0:return false
    var id:String=options.node
    var points:=PackedVector3Array()
    for key in Observation.scope(stage,id):
        if not stage.spec[key].has("mesh") or not Observation.part_visible(stage,key):continue
        var transform:Transform3D=stage.transform_for(key)
        var bounds:=Observation.local_bounds(stage,key)
        for corner in 8:points.append(transform*bounds.get_endpoint(corner))
    if points.is_empty():return false
    var box:=AABB(points[0],Vector3.ZERO)
    for p in points:box=box.expand(p)
    var center:=box.get_center()
    var axis:Vector3=camera.position-stage.pivot
    if options.has("from"):
        var v:Array=options.from
        axis=Vector3(v[0],v[1],v[2])
    if not axis.is_finite() or axis.length_squared()<1e-12:return false
    axis=axis.normalized()
    var margin:=float(options.get("padding",0.08))
    var available:=1.0-2.0*margin
    var aspect:=viewport.x/viewport.y
    var half:=Vector2(aspect,1) if camera.keep_aspect==Camera3D.KEEP_HEIGHT else Vector2(1,1.0/aspect)
    half*=available
    var parallel:=camera.projection==Camera3D.PROJECTION_ORTHOGONAL
    if not parallel:half*=tan(deg_to_rad(camera.fov)*0.5)
    var extent:=0.0005
    var distance:=0.01
    var minimum:=clampf(0.01*box.size.length(),0.001,camera.near)
    for i in views:
        var backward:=axis.rotated(Vector3.UP,TAU*i/views)
        var up:=Vector3.BACK if absf(backward.y)>0.999 else Vector3.UP
        var basis:=Basis.looking_at(-backward,up).transposed()
        for p in points:
            var delta:=basis*(p-center)
            var required:=maxf(absf(delta.x)/half.x,absf(delta.y)/half.y)
            if parallel:extent=maxf(extent,required)
            distance=maxf(distance,delta.z+maxf(minimum*1.25,0 if parallel else required))
    pose=camera.transform
    pivot=stage.pivot
    size=camera.size
    near_clip=camera.near
    far_clip=camera.far
    if parallel:
        camera.size=extent*2.0
        distance=maxf(distance,box.size.length())
    camera.near=minimum
    camera.far=maxf(far_clip,distance+box.size.length()+1.0)
    stage.face(center+axis*distance,center)
    result={"node":id,"count":points.size()/8,"padding":margin,
        "min":Observation.array(box.position),"max":Observation.array(box.end),
        "near":camera.near,"far":camera.far}
    if parallel:result.orthographic=camera.size
    return true

func restore(stage)->void:
    var camera:Camera3D=stage.camera
    camera.transform=pose
    camera.near=near_clip
    camera.far=far_clip
    camera.size=size
    stage.pivot=pivot
