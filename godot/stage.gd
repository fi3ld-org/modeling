extends Node3D
const Geometry=preload("res://mesh.gd")
const Materials=preload("res://materials.gd")
const Motion=preload("res://motion.gd")
const Controller=preload("res://controller.gd")
var camera:=Camera3D.new()
var parts:={}
var meshes:={}
var pickers:={}
var styles:={}
var maps:={}
var reused:={}
var water:=[]
var stage:Dictionary
var container:Node3D
var game
var scene_id:=""
var triggered:={}
var started:={}
var finished:=false
var elapsed:=0.0
var motion:=[]
var cam:={}
var override_view:=false
var pivot:=Vector3.ZERO
var clips:=[]
var spec:={}
var batches:=0
var contact_log:=[]
var body_list:=[]
var draw_start:=0
var frame_ms:=[]
var play:=false
var pack:Dictionary
var last_scenes:=[]

func _ready()->void:
    add_child(camera)
    camera.far=4500.0
    camera.near=0.07

# A null buffer refers only to the same resource in the last acknowledged
# project on this player. An omitted key removes it. Reject stale deltas before
# replacing the visible scene and keep no extra copy of the binary payload.
func load_data(data:Dictionary)->bool:
    var geometry:={}
    var textures:={}
    var old_meshes:=0
    var old_textures:=0
    for key in data.meshes:
        if data.meshes[key]==null:
            if not meshes.has(key):return false
            geometry[key]=meshes[key]
            old_meshes+=1
        else:geometry[key]=Geometry.build(data.meshes[key])
    for key in data.textures:
        if data.textures[key]==null:
            if not maps.has(key):return false
            textures[key]=maps[key]
            old_textures+=1
        else:textures[key]=Materials.make_texture(data.textures[key])
    for key in data.scenes:
        for field in ["nodes","channels"]:
            if data.scenes[key][field]!=null:continue
            if not pack.get("scenes",{}).has(key):return false
            data.scenes[key][field]=pack.scenes[key][field]
    pack={"entry":data.entry,"scenes":data.scenes,"materials":data.materials}
    pickers.clear()
    meshes=geometry
    maps=textures
    reused={"meshes":old_meshes,"textures":old_textures}
    styles.clear()
    water.clear()
    for key in data.materials:
        var mat:=Materials.build(data.materials[key],maps)
        styles[key]=mat
        if mat is ShaderMaterial:water.append(mat)
    last_scenes.clear()
    return true

func draw_batch(parent:Node3D,group:Array)->void:
    var representative:Dictionary=group[0]
    var instances:=MultiMesh.new()
    instances.transform_format=MultiMesh.TRANSFORM_3D
    instances.mesh=meshes[representative.mesh]
    instances.instance_count=group.size()
    for j in group.size():
        instances.set_instance_transform(j,Geometry.transform_of(group[j]))
    var batch:=MultiMeshInstance3D.new()
    batch.multimesh=instances
    batch.set_meta("part",representative.id.rsplit("@",true,1)[0])
    batch.material_override=styles.get(representative.get("material",""))
    parent.add_child(batch)
    batches+=1

func enter(key:String,animate:bool)->void:
    if container:
        remove_child(container)
        container.queue_free()
    scene_id=key
    stage=pack.scenes[key]
    last_scenes.append(key)
    if last_scenes.size()>32:last_scenes.pop_front()
    elapsed=0.0
    draw_start=Time.get_ticks_usec()
    override_view=false
    play=animate
    triggered.clear()
    started.clear()
    contact_log.clear()
    frame_ms.clear()
    body_list.clear()
    parts.clear()
    spec.clear()
    motion.clear()
    finished=false
    batches=0
    game=null
    container=Node3D.new()
    add_child(container)
    var env:Dictionary=stage.get("environment",{})
    var gravity:float=env.get("gravity",9.8)
    Materials.light_scene(container,env,water)
    var batches_by_parent:={}
    var parents:={}
    var animated:={}
    for cue in stage.get("cues",{}).values():
        for id in cue.get("activate",[]):
            started[id]=-1.0
    for channel in stage.channels:
        if not animated.has(channel.node):animated[channel.node]={}
        animated[channel.node][channel.property]=true
    for n in stage.nodes:
        if n.has("parent"): parents[n.parent]=true
    for n in stage.nodes:
        var parent:Node3D=parts.get(n.get("parent",""),container)
        spec[n.id]=n
        # Identical repeated static leaves use a single draw. Keep each transform
        # addressable by the observation channel even with GPU instancing.
        if n.id.get_file().contains("@") and n.has("mesh") and not parents.has(n.id) and not n.has("motion") and not n.has("body") and not n.has("light") and not n.get("hidden",false):
            var group:String=n.id.rsplit("@",true,1)[0]
            if not batches_by_parent.has(group): batches_by_parent[group]=[]
            batches_by_parent[group].append(n)
            continue
        var item:=Geometry.create(n,meshes.get(n.get("mesh","")),styles.get(n.get("material","")),gravity)
        parent.add_child(item)
        parts[n.id]=item
        if item is RigidBody3D:
            body_list.append(item)
            item.freeze=not animate
        if n.has("motion"):
            var track:={"object":item,"spec":n,"animated":animated.get(n.id,{})}
            for m in n.motion:track[m.property]=item.get(m.property)
            motion.append(track)
    for group in batches_by_parent.values():
        draw_batch(parts.get(group[0].get("parent",""),container),group)
    if stage.has("game"):
        game=Controller.new()
        game.bind(container,stage.game,parts[stage.game.player],gravity)
        if stage.game.has("water"):
            var mat:String=spec[stage.game.water].material
            game.surface=pack.materials[mat].water
            game.ocean=styles[mat]
            game.float_on_water(0.0,game.subject.rotation.y,0.0,0.0)
    var c:Dictionary=stage.camera
    cam={"position":Geometry.vec(c.position),"target":Geometry.vec(c.target)}
    if c.has("orthographic"):camera.set_orthogonal(c.orthographic,0.07,4500)
    else:camera.set_perspective(c.get("fov",55),0.07,4500)
    pose()
    track_camera(0)

func transform_for(key:String)->Transform3D:
    if parts.has(key):return parts[key].global_transform
    var n:Dictionary=spec[key]
    var parent:Node3D=parts.get(n.get("parent",""),container)
    return parent.global_transform*Geometry.transform_of(n)

func pose()->void:
    Motion.animate(motion,stage.channels,parts,cam,elapsed,started)
    for shader in water:shader.set_shader_parameter("clock",elapsed)

func face(pos:Vector3,target:Vector3)->void:
    if pos.distance_squared_to(target)<0.00001:return
    var up:=Vector3.UP
    if absf(pos.direction_to(target).dot(up))>0.999:up=Vector3.BACK
    camera.look_at_from_position(pos,target,up)
    pivot=target

func track_camera(dt:float)->void:
    if override_view:return
    var c:Dictionary=stage.camera
    var eye:Vector3=cam.position
    var target:Vector3=cam.target
    if c.has("follow"):
        var location:=transform_for(c.follow)
        if c.get("chase",false):
            var yaw:=location.basis.get_euler().y
            eye=eye.rotated(Vector3.UP,yaw)
            target=target.rotated(Vector3.UP,yaw)
        eye+=location.origin
        target+=location.origin
    if dt>0 and c.get("smoothing",0)>0:
        var factor:=1.0-exp(-dt*float(c.smoothing))
        eye=camera.position.lerp(eye,factor)
        target=pivot.lerp(target,factor)
    face(eye,target)

func orbit(delta:Vector2,zoom:float)->void:
    override_view=true
    var arm:=camera.position-pivot
    var distance:=clampf(arm.length()*zoom,0.05,4000.0)
    var angle:=atan2(arm.x,arm.z)-delta.x*0.007
    var pitch:=clampf(asin(clampf(arm.normalized().y,-1,1))+delta.y*0.007,-1.56,1.56)
    var offset:=Vector3(sin(angle)*cos(pitch),sin(pitch),cos(angle)*cos(pitch))
    face(pivot+offset*distance,pivot)

func set_clock(value:float)->void:
    elapsed=value
    if game and game.ocean:
        game.subject.position=game.actor.position
        game.float_on_water(value,game.subject.rotation.y,0.0,0.0)
    pose()
    track_camera(0)

func running(value:bool)->void:
    play=value
    for body in body_list:
        if body.freeze==value:
            if value:
                body.freeze=false
                body.linear_velocity=body.get_meta("momentum",body.linear_velocity)
                body.angular_velocity=body.get_meta("spin",body.angular_velocity)
            else:
                body.set_meta("momentum",body.linear_velocity)
                body.set_meta("spin",body.angular_velocity)
                body.freeze=true

func check_cues(action:bool,jump:bool)->void:
    var cues:Dictionary=stage.get("cues",{})
    for key in cues:
        if triggered.has(key):continue
        var cue:Dictionary=cues[key]
        if elapsed+0.000001<cue.get("at",0):continue
        if cue.get("key","")=="action" and not action:continue
        if cue.get("key","")=="jump" and not jump:continue
        var delay:float=cue.get("delay",0.0)
        if not cue.get("after",[]).all(func(k):return triggered.has(k) and elapsed+0.000001>=triggered[k]+delay):continue
        if cue.has("near") and game.subject.global_position.distance_to(parts[cue.near].global_position)>cue.get("radius",2.0):continue
        triggered[key]=elapsed
        for id in cue.get("show",[]):parts[id].visible=true
        for id in cue.get("hide",[]):parts[id].visible=false
        for id in cue.get("activate",[]):started[id]=elapsed
        if cue.has("next"):
            enter(cue.next,play)
            return
        if cue.get("finish",false):finished=true

func step(dt:float,axis:Vector2,lift:float,jump:bool,action:bool)->void:
    elapsed+=dt
    pose()
    if game and not finished:
        game.move(dt,axis,lift,jump,camera,elapsed)
        for label in game.contacts:
            if not contact_log.has(label) and contact_log.size()<64: contact_log.append(label)
    for body in body_list:
        for other in body.get_colliding_bodies():
            var pair:String=str(body.get_meta("part"))+":"+str(other.get_meta("part","ground"))
            if not contact_log.has(pair) and contact_log.size()<64: contact_log.append(pair)
    check_cues(action,jump)
    track_camera(dt)
