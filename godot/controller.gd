extends RefCounted

const Materials=preload("res://materials.gd")
var surface:={}
var ocean:ShaderMaterial
var subject:Node3D
var config:Dictionary
var actor:CharacterBody3D
var start:Transform3D
var velocity:=Vector3.ZERO
var grounded:=false
var contacts:=[]
var resets:=0
var gravity:=9.8
var travel:=0.0
var stride:=0.0
var walking:=0.0
var airborne:=0.0
var speed_ratio:=0.0
var steering:=0.0

func bind(root:Node3D,settings:Dictionary,model:Node3D,g:float)->void:
    config=settings
    subject=model
    gravity=g
    start=model.transform
    actor=CharacterBody3D.new()
    actor.floor_snap_length=0.25
    actor.floor_max_angle=deg_to_rad(52)
    var capsule:=CapsuleShape3D.new()
    capsule.radius=0.32
    capsule.height=1.55
    var collision:=CollisionShape3D.new()
    collision.shape=capsule
    collision.position.y=0.775
    actor.add_child(collision)
    actor.position=start.origin
    root.add_child(actor)
    actor.set_meta("part",settings.player)

func float_on_water(time:float,heading:float,steer:float,dt:float)->void:
    var stern:=Vector3(sin(heading),0,cos(heading))
    var beam:=Vector3(stern.z,0,-stern.x)
    var origin:=actor.position
    var bow:=Materials.height_at(surface,origin-stern,time)
    var aft:=Materials.height_at(surface,origin+stern,time)
    var port:=Materials.height_at(surface,origin-beam*0.5,time)
    var starboard:=Materials.height_at(surface,origin+beam*0.5,time)
    var fraction:=1.0-exp(-dt*6.0) if dt>0 else 1.0
    var throttle:=clampf(velocity.length()/float(config.speed),0.0,1.0)
    subject.position.y+=0.25*(bow+aft+port+starboard)
    subject.rotation.x=lerpf(subject.rotation.x,clampf(atan2(bow-aft,2.),-0.44,0.44),fraction)
    var bank:=clampf(atan(starboard-port)-steer*throttle*0.23,-0.6,0.6)
    subject.rotation.z=lerpf(subject.rotation.z,bank,fraction)
    ocean.set_shader_parameter("vessel",Vector4(origin.x,origin.z,stern.x,stern.z))
    ocean.set_shader_parameter("thrust",throttle)

func move(dt:float,axis:Vector2,lift:float,jump:bool,camera:Camera3D,time:float)->void:
    var forward:=-subject.basis.z.normalized()
    var direction:=Vector3.ZERO
    if config.mode=="walk":
        forward=Vector3.FORWARD
        if config.get("cameraRelative",true):
            forward=-camera.basis.z
            forward.y=0
            forward=forward.normalized()
        direction=(forward*axis.y+forward.cross(Vector3.UP)*axis.x).limit_length()
        if direction.length_squared()>0.01:
            subject.rotation.y=lerp_angle(subject.rotation.y,atan2(-direction.x,-direction.z),minf(1,dt*float(config.get("turn",12))))
    else:
        subject.rotation.y-=axis.x*dt*float(config.get("turn",1.35))
        var yaw:=subject.rotation.y
        direction=Vector3(-sin(yaw),0,-cos(yaw))*axis.y
        if config.mode=="fly":direction.y=lift
        if config.mode=="sail" and surface.is_empty():
            subject.rotation.z=lerpf(subject.rotation.z,-axis.x*0.19+sin(time*2.7)*0.048,dt*5.0)
            subject.rotation.x=sin(time*2.2)*0.035
    var speed:float=config.speed
    var accel:float=config.get("acceleration",speed*2.5)
    var vertical:=velocity.y
    velocity.y=0
    var horizontal:=Vector3(direction.x,0,direction.z)
    velocity=velocity.move_toward(horizontal*speed,accel*dt)
    if config.mode=="walk":
        velocity.y=vertical-gravity*dt
        if grounded and jump:velocity.y=config.get("jump",5.5)
    elif config.mode=="fly":
        velocity.y=move_toward(vertical,lift*speed,accel*dt)
        var blend:=1.0-exp(-dt*5.0)
        subject.rotation.z=lerpf(subject.rotation.z,-axis.x*0.52,blend)
        subject.rotation.x=lerpf(subject.rotation.x,0.36*velocity.y/speed,blend)
    var before:=actor.position
    var platform:=actor.get_platform_velocity() if grounded else Vector3.ZERO
    actor.velocity=velocity
    actor.move_and_slide()
    velocity=actor.velocity
    contacts.clear()
    for i in actor.get_slide_collision_count():
        var hit:=actor.get_slide_collision(i)
        var target:=hit.get_collider()
        if target and target.has_meta("part"):
            var label=target.get_meta("part")
            if not contacts.has(label):contacts.append(label)
    grounded=actor.is_on_floor()
    if config.has("floor") and actor.position.y<=config.floor:
        actor.position.y=config.floor
        velocity.y=maxf(velocity.y,0.0)
        grounded=true
    if config.has("ceiling") and actor.position.y>config.ceiling:
        actor.position.y=config.ceiling
        velocity.y=minf(velocity.y,0.0)
    if config.has("bounds"):
        var b:Array=config.bounds
        actor.position.x=clampf(actor.position.x,b[0],b[2])
        actor.position.z=clampf(actor.position.z,b[1],b[3])
    if actor.position.y<config.get("respawn",-1000.0):
        actor.position=start.origin
        velocity=Vector3.ZERO
        resets+=1
        travel=0.0
        stride=0.0
        walking=0.0
        airborne=0.0
        steering=0.0
        speed_ratio=0.0
    else:
        # Measure actual travel. A moving floor or walking against a wall
        # must not make a stationary character run in place.
        var displacement:=actor.position-before-platform*dt
        var distance:=Vector2(displacement.x,displacement.z).length()
        var factor:=1.0-exp(-dt*17.0)
        var fraction:=clampf(distance/(dt*speed),0.0,1.0)
        travel+=distance
        speed_ratio=lerpf(speed_ratio,fraction,factor)
        steering=lerpf(steering,axis.x,factor)
        if config.mode=="walk":
            if grounded:stride+=distance
            walking=lerpf(walking,fraction if grounded else 0.0,factor)
            airborne=lerpf(airborne,0.0 if grounded else 1.0,factor)
    subject.position=actor.position
    if config.mode=="sail":
        if surface.is_empty():subject.position.y+=0.1*sin(time*1.8)
        else:float_on_water(time,subject.rotation.y,axis.x,dt)
