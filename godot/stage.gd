extends Node3D
const Geometry=preload("res://mesh.gd")
const Materials=preload("res://materials.gd")
const Film=preload("res://film.gd")
const Story=preload("res://story.gd")
var story:Story
const SoundBank=preload("res://sound.gd")
var bank:=SoundBank.new()
var shafts:=preload("res://shaft.gd").new()
const View=preload("res://view.gd")
var view_input:=View.new()
const Optics=preload("res://optics.gd")
const Motion=preload("res://motion.gd")
const Controller=preload("res://controller.gd")
const Take=preload("res://take.gd")
const Rig=preload("res://rig.gd")
const Shapes=preload("res://shapes.gd")
var rig:=Rig.new()
var shapes:=Shapes.new()
var skins=preload("res://skin.gd").new()
var fabric=preload("res://fabric.gd").new()
var camera:=Camera3D.new()
var parts:={}
var meshes:={}
var pickers:={}
var styles:={}
var glass:=Optics.new()
var maps:={}
var panoramas:={}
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
var driven:=[]
var cam:={}
var override_view:=false
var pivot:=Vector3.ZERO
var clips:=[]
var spec:={}
var batches:=0
var batched_parts:=0
var contact_log:=[]
var body_list:=[]
var platforms:Array[AnimatableBody3D]=[]
var platform_motion:={}
var platforms_running:=false
var draw_start:=0
var frame_ms:=[]
var play:=false
var pack:Dictionary
var last_scenes:=[]

func _ready()->void:
    add_child(camera)
    camera.far=4500.0
    camera.near=0.07

func take_info()->Dictionary:
    return {}

# A null buffer refers only to the same resource in the last acknowledged
# project on this player. An omitted key removes it. Reject stale deltas before
# replacing the visible scene and keep no extra copy of the binary payload.
func load_data(data:Dictionary)->bool:
    var takes=data.get("takes",{})
    if not Take.valid_library(takes,data.scenes):return false
    var geometry:={}
    var textures:={}
    var skies:={}
    var old_meshes:=0
    var old_textures:=0
    var next_shapes:=Shapes.new()
    if not next_shapes.collect(data.scenes,shapes):return false
    for key in data.meshes:
        if data.meshes[key]==null:
            if not meshes.has(key):return false
            geometry[key]=meshes[key]
            next_shapes.reuse(key,meshes[key],shapes)
            old_meshes+=1
        else:geometry[key]=Geometry.build(data.meshes[key],next_shapes.sources.get(key,[]))
    if not next_shapes.prepare(geometry,meshes,shapes):return false
    for key in data.textures:
        if data.textures[key]==null:
            if not maps.has(key):return false
            textures[key]=maps[key]
            old_textures+=1
        else:textures[key]=Materials.make_texture(data.textures[key])
        if textures[key]==null:return false
    for key in data.get("panoramas",{}):
        if data.panoramas[key]==null:
            if not panoramas.has(key):return false
            skies[key]=panoramas[key]
        else:skies[key]=Materials.make_panorama(data.panoramas[key])
    for key in data.scenes:
        for field in ["nodes","channels"]:
            if data.scenes[key][field]!=null:continue
            if not pack.get("scenes",{}).has(key):return false
            data.scenes[key][field]=pack.scenes[key][field]
    clear_story()
    pack={"entry":data.entry,"scenes":data.scenes,"materials":data.materials,"takes":takes.duplicate(true)}
    pickers.clear()
    meshes=geometry
    shapes=next_shapes
    maps=textures
    panoramas=skies
    reused={"meshes":old_meshes,"textures":old_textures}
    styles.clear()
    glass.reset(data.get("optics",{}),data.materials)
    water.clear()
    var stable_shaders:=OS.has_feature("web") and Geometry.compatibility_472() and Materials.fades_emission(data.scenes[data.entry])
    for key in data.materials:
        var mat:=Materials.build(data.materials[key],maps)
        if stable_shaders and mat is StandardMaterial3D and not mat.emission_enabled:
            mat.emission_enabled=true
            mat.emission=Color.BLACK
        styles[key]=mat
        if mat is ShaderMaterial:water.append(mat)
    last_scenes.clear()
    return true

func draw_batch(group:Geometry.Batch)->void:
    var instances:=MultiMesh.new()
    instances.transform_format=MultiMesh.TRANSFORM_3D
    instances.mesh=group.prototype if group.prototype!=null else meshes[group.mesh]
    instances.instance_count=group.ids.size()
    for j in group.ids.size():
        instances.set_instance_transform(j,group.transforms[j])
    var batch:=MultiMeshInstance3D.new()
    batch.transform=group.frame
    batch.multimesh=instances
    if group.repeat_id.is_empty():batch.set_meta("batch_ids",group.ids)
    else:batch.set_meta("part",group.repeat_id)
    batch.material_override=styles.get(group.material)
    if batch.material_override and batch.material_override.has_meta("no_shadow"):
        batch.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
    parts.get(group.parent,container).add_child(batch)
    batches+=1

func clear_story()->void:
    if story:
        if story.route:story.route.close(self)
        story.fx.close()
    story=null

# Restart a kinematic route without rebuilding thousands of unchanged
# buildings, lights and collision shapes. A new project drops the story
# in load_data(), even if the scene ID is the same. Physical simulations
# with independent state always rebuild the entire world.
func can_restart_drive(key:String)->bool:
    return story!=null and scene_id==key and game!=null and game.drive!=null \
        and body_list.is_empty() and platforms.is_empty() and fabric.sheets.is_empty() \
        and rig.ordered.is_empty() and not stage.has("cues") and not stage.game.has("water")

func enter(key:String,animate:bool)->void:
    var reuse:=can_restart_drive(key)
    if reuse:
        # A mixer binds missing channels to the original rest pose.
        for mixer in story.fx.mixers.values():mixer.restore()
    clear_story()
    bank.running(false)
    if reuse:
        game.subject.transform=game.start
        container.remove_child(game.actor)
        game.actor.queue_free()
    else:
        if container:
            remove_child(container)
            container.queue_free()
        container=Node3D.new()
        add_child(container)
        parts.clear()
        spec.clear()
        motion.clear()
        driven.clear()
        batches=0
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
    platforms.clear()
    platform_motion.clear()
    platforms_running=false
    finished=false
    game=null
    bank.enter(container,stage.get("sounds",{}))
    sync_audio()
    var env:Dictionary=stage.get("environment",{})
    var gravity:float=env.get("gravity",9.8)
    if not reuse:build_world(env,gravity,animate)
    if stage.has("game"):
        game=Controller.new()
        game.bind(container,stage.game,parts[stage.game.player],gravity)
        if stage.game.has("water"):
            var mat:String=spec[stage.game.water].material
            game.surface=pack.materials[mat].water
            game.ocean=styles[mat]
            game.float_on_water(0.0,game.subject.rotation.y,0.0,0.0)
    # A reusable model outside the player keeps the rest pose of any
    # driver channel. Only the player's descendants receive live input.
    for i in range(driven.size()-1,-1,-1):
        if not game or not game.subject.is_ancestor_of(driven[i].object):
            motion.append(driven[i])
            driven.remove_at(i)
    var c:Dictionary=stage.camera
    view_input.reset(stage)
    cam={"position":Geometry.vec(c.position),"target":Geometry.vec(c.target)}
    if c.has("orthographic"):camera.set_orthogonal(c.orthographic,c.get("near",0.07),c.get("far",4500))
    else:camera.set_perspective(c.get("fov",55),c.get("near",0.07),c.get("far",4500))
    Film.apply(camera,env.get("film",{}))
    if stage.has("story"):
        story=Story.new()
        story.bind(self)
    pose()
    fabric.reset()
    track_camera(0)

func build_world(env:Dictionary,gravity:float,animate:bool)->void:
    Materials.light_scene(container,env,water,panoramas)
    var animated:={}
    for cue in stage.get("cues",{}).values():
        for id in cue.get("activate",[]):
            started[id]=-1.0
    for channel in stage.channels:
        if not animated.has(channel.node):animated[channel.node]={}
        animated[channel.node][channel.property]=true
    if stage.has("story"):Story.Stage.retain(stage,animated)
    var groups:=Geometry.plan_batches(stage,animated,styles,meshes)
    var instanced:={}
    for group in groups:
        for id in group.ids:instanced[id]=true
    batched_parts=instanced.size()
    for n in stage.nodes:
        # Preserve the original hierarchy for inspection, local picking and bounds.
        spec[n.id]=n
        if instanced.has(n.id):continue
        var parent:Node3D=parts.get(n.get("parent",""),container)
        var style:Material=styles.get(n.get("material",""))
        if not glass.profiles.is_empty():style=glass.resolve(n,style)
        var item:=Geometry.create(n,meshes.get(n.get("mesh","")),style,gravity)
        parent.add_child(item)
        parts[n.id]=item
        if item is RigidBody3D:
            body_list.append(item)
            item.freeze=not animate
        elif item is AnimatableBody3D:platforms.append(item)
        if n.has("motion"):
            var track:={"object":item,"spec":n,"animated":animated.get(n.id,{})}
            for m in n.motion:track[m.property]=item.get(m.property)
            if n.motion.any(func(m):return m.has("driver")):driven.append(track)
            else:motion.append(track)
    for group in groups:draw_batch(group)
    shafts.bind(stage.nodes,parts)
    rig.bind(stage.nodes,parts)
    skins.bind(stage.nodes,parts,meshes,shapes)
    if not fabric.bind(stage.nodes,parts,skins.instances,gravity):
        push_error("Could not bind fabric grid")

func transform_for(key:String)->Transform3D:
    if parts.has(key):return parts[key].global_transform
    var n:Dictionary=spec[key]
    var parent:Node3D=parts.get(n.get("parent",""),container)
    return parent.global_transform*Geometry.transform_of(n)

func pose(finish:=true)->void:
    shafts.pose(elapsed)
    if story:story.fx.pose(elapsed)
    Motion.animate(motion,stage.channels,parts,cam,elapsed,started,skins.instances)
    for shader in water:shader.set_shader_parameter("clock",elapsed)
    if finish:finish_pose()

func finish_pose()->void:
    Motion.apply(driven,elapsed,started,game)
    rig.solve()
    skins.solve()

func face(pos:Vector3,target:Vector3)->void:
    if pos.distance_squared_to(target)<0.00001:return
    var up:=Vector3.UP
    if absf(pos.direction_to(target).dot(up))>0.999:up=Vector3.BACK
    camera.look_at_from_position(pos,target,up)
    pivot=target

func track_camera(dt:float)->void:
    if override_view:return
    if story and story.fx.track():
        view_input.trailing=false
        return
    var c:Dictionary=stage.camera
    if (game and game.drive and c.get("follow")==game.config.player and c.get("chase",false)
        and not c.has("orthographic") and view_input.control=="directed"):
        view_input.chase(self,c,dt)
        return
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
    if view_input.control=="look":target=eye+view_input.look(target-eye)
    if dt>0 and c.get("smoothing",0)>0:
        var factor:=1.0-exp(-dt*float(c.smoothing))
        eye=camera.position.lerp(eye,factor)
        target=pivot.lerp(target,factor)
    if c.has("obstacleRadius"):
        eye=view_input.safe_eye(camera,target,eye,game.actor if game else null)
    face(eye,target)

func turn_view(delta:Vector2)->void:
    override_view=false
    view_input.turn(delta)
    track_camera(0)

func drag_view(delta:Vector2,zoom:float)->void:
    if view_input.control=="look":
        if delta!=Vector2.ZERO:turn_view(delta*0.004)
    elif override_view or view_input.control=="orbit":orbit(delta,zoom)

func orbit(delta:Vector2,zoom:float)->void:
    override_view=true
    var arm:=camera.position-pivot
    var distance:=clampf(arm.length()*zoom,0.05,4000.0)
    var angle:=atan2(arm.x,arm.z)-delta.x*0.007
    var pitch:=clampf(asin(clampf(arm.normalized().y,-1,1))+delta.y*0.007,-1.56,1.56)
    var offset:=Vector3(sin(angle)*cos(pitch),sin(pitch),cos(angle)*cos(pitch))
    face(pivot+offset*distance,pivot)

func set_clock(value:float)->void:
    platform_motion.clear()
    platforms_running=false
    elapsed=value
    if game and game.ocean:
        game.subject.position=game.actor.position
        game.float_on_water(value,game.subject.rotation.y,0.0,0.0)
    pose()
    fabric.reset()
    track_camera(0)

# move_and_slide reads the supporting body's velocity from the last solver
# step. Its first idle step would replace this with zero. Save at the next
# physics callback (the final moving step has now been simulated) and restore
# only once, before resuming the character, including a jump on that tick.
func sync_platforms()->void:
    if platforms.is_empty() or platforms_running==play:return
    platforms_running=play
    for platform in platforms:
        var state:=PhysicsServer3D.body_get_direct_state(platform.get_rid())
        if not state:continue
        if not play:
            platform_motion[platform]=[state.linear_velocity,state.angular_velocity]
        elif platform_motion.has(platform):
            var motion_at_pause:Array=platform_motion[platform]
            state.linear_velocity=motion_at_pause[0]
            state.angular_velocity=motion_at_pause[1]
    if play:platform_motion.clear()

func sync_audio()->void:
    bank.running(play)

func running(value:bool)->void:
    play=value
    sync_audio()
    rigid_motion(value and (not story or not story.paused))

func rigid_motion(value:bool)->void:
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
        var cue:Dictionary=cues[key]
        if triggered.has(key) and not cue.get("repeat",false):continue
        if cue.has("until") and triggered.has(cue.until):continue
        if elapsed+0.000001<cue.get("at",0):continue
        if cue.get("key","")=="action" and not action:continue
        if cue.get("key","")=="jump" and not jump:continue
        if cue.has("visible") and not cue.visible.all(func(k):return parts[k].is_visible_in_tree()):continue
        var delay:float=cue.get("delay",0.0)
        if not cue.get("after",[]).all(func(k):return triggered.has(k) and elapsed+0.000001>=triggered[k]+delay):continue
        if cue.has("near") and game.subject.global_position.distance_to(parts[cue.near].global_position)>cue.get("radius",2.0):continue
        triggered[key]=elapsed
        if cue.has("sound"):bank.play(cue.sound)
        if cue.has("stopSound"):bank.stop(cue.stopSound)
        for id in cue.get("show",[]):parts[id].visible=true
        for id in cue.get("hide",[]):parts[id].visible=false
        for id in cue.get("toggle",[]):parts[id].visible=not parts[id].visible
        for id in cue.get("activate",[]):started[id]=elapsed
        if cue.has("next"):
            enter(cue.next,play)
            return
        if cue.get("finish",false):finished=true

func step(dt:float,axis:Vector2,lift:float,jump:bool,action:bool)->void:
    if story and story.paused:return
    elapsed+=dt
    if story:story.step(dt)
    pose(false)
    if game and not finished and (not story or story.controls_player()):
        game.move(dt,axis,lift,jump,camera,elapsed)
        for label in game.contacts:
            if not contact_log.has(label) and contact_log.size()<64: contact_log.append(label)
    if story and story.route:story.progress(dt,action)
    if game and game.drive:
        var d=game.drive
        if not finished and (not story or story.controls_player()):
            bank.drive(game.speed_ratio,d.throttle,d.slip,d.boost,d.impact,dt)
        else:bank.drive(0.0,0.0,0.0,0.0,0.0,dt)
    for body in body_list:
        for other in body.get_colliding_bodies():
            var pair:String=str(body.get_meta("part"))+":"+str(other.get_meta("part","ground"))
            if not contact_log.has(pair) and contact_log.size()<64: contact_log.append(pair)
    finish_pose()
    fabric.step(dt)
    check_cues(action,jump)
    track_camera(dt)
