extends RefCounted

# A kinematic bicycle at fixed physics cadence. Heading steers the chassis,
# tire grip brings the velocity around it. Vertical motion and collisions
# stay with CharacterBody3D, so the same ramps, moving platforms and replay
# clock work for a walking player and a vehicle.
var settings:Dictionary
var steer:=0.0
var slip:=0.0
var braking:=0.0
var charge:=0.0
var boost:=0.0
var impact:=0.0
var distance:=0.0
var tilt:=0.0
var pitch:=0.0
var yaw_rate:=0.0
var facing:=Vector3.FORWARD
var speed:=0.0
var throttle:=0.0
var handbrake:=false
var brake_hold:=0.0
var before_slide:=Vector3.ZERO
var spring:=0.0
var lift_velocity:=0.0

func _init(options:Dictionary)->void:
    settings=options

func advance(control,axis:Vector2,brake:bool,dt:float)->Vector3:
    var driver:Node3D=control.subject
    var g:Dictionary=control.config
    var top:float=g.speed
    var traction:float=settings.get("grip",14.0)
    var power:float=g.get("acceleration",top*0.92)
    var t:=1.0-exp(-dt*12.0)
    var v:Vector3=control.velocity
    var vertical:=v.y
    v.y=0.0
    var yaw:=driver.rotation.y
    var forward:=Vector3(-sin(yaw),0,-cos(yaw))
    var longitudinal:=forward.dot(v)
    var ratio:=clampf(absf(longitudinal)/top,0.0,1.0)
    var road:bool=control.grounded
    throttle=axis.y
    steer=lerpf(steer,axis.x,t)
    var opposite:=axis.y*longitudinal< -0.02
    var slowing:bool=brake or opposite
    braking=lerpf(braking,1.0 if slowing else 0.0,t)
    if axis.y< -0.1 and longitudinal>0.15:brake_hold=0.18
    elif axis.y>=0.0:brake_hold=0.0
    else:brake_hold=maxf(0.0,brake_hold-dt)
    var drifting:bool=brake and absf(steer)>0.26 and longitudinal>top*0.28 and road
    var strength:float=settings.get("boost",0.0)
    boost=maxf(0.0,boost-dt*1.35)
    impact=maxf(0.0,impact-dt*3.5)
    if drifting and strength>0.0 and boost<=0.0:
        charge=minf(1.0,charge+dt*1.7*absf(steer))
    elif not brake and handbrake:
        if charge>=0.35 and road and longitudinal>top*0.2:
            boost=charge
        charge=0.0
    else:charge=maxf(0.0,charge-dt*0.85)
    handbrake=brake
    # Limit the yaw rate on fast straights. A small allowance under power
    # makes it possible to steer off a wall without turning in place at idle.
    var wheelbase:float=settings.get("wheelbase",1.3)
    var angle:float=settings.get("steerAngle",0.56)
    var rolling:=longitudinal
    if absf(rolling)<1.7 and absf(axis.y)>0.1 and not opposite and not brake:
        rolling=lerpf(rolling,signf(axis.y)*1.7,absf(axis.y))
    var limit:float=g.get("turn",2.5)
    var rate:=rolling*tan(angle*absf(steer))/wheelbase
    rate=clampf(rate,-limit*absf(steer),limit*absf(steer))*signf(steer)
    if drifting:rate*=1.24
    yaw_rate=lerpf(yaw_rate,rate if road else 0.0,1.0-exp(-dt*(18.0 if road else 2.8)))
    yaw=wrapf(yaw-yaw_rate*dt,-PI,PI)
    driver.rotation.y=yaw
    facing=Vector3(-sin(yaw),0,-cos(yaw))
    var right:=Vector3(-facing.z,0,facing.x)
    var along:=v.dot(facing)
    var across:=v.dot(right)
    var target:=top*maxf(axis.y,boost)*(1.0+strength*boost) if axis.y>=0.0 else top*axis.y*0.32
    var force:=power
    if boost>0.0:force*=1.0+2.6*boost
    if axis.y< -0.1:force*=0.72
    if not drifting and (slowing or brake_hold>0.0):
        target=0.0
        force=settings.get("brake",power*1.9)
    elif drifting:
        target=top*0.48*maxf(axis.y,0.0)
        force=power*0.48
    elif absf(axis.y)<0.02 and boost<=0.0:
        target=0.0
        force=settings.get("coast",power*0.34)
    if road:
        along=move_toward(along,target,force*dt)
        across*=exp(-dt*traction*(0.21 if drifting else 1.0))
        var normal:Vector3=control.actor.get_floor_normal() if control.actor.is_on_floor() else Vector3.UP
        # The ground normal provides both the hill load and the target
        # chassis slope. No per-wheel ray queries on every physics tick.
        var hill:=facing.dot(normal)
        if absf(axis.y)>0.02 or absf(along)>0.08:
            along+=dt*clampf(hill,-0.75,0.75)*float(control.gravity)*0.46
        pitch=lerpf(pitch,-asin(clampf(hill,-0.85,0.85)),1.0-exp(-dt*14.0))
    else:
        pitch=lerpf(pitch,atan2(vertical,maxf(2.0,v.length()))*0.52,t)
    var target_slip:=clampf(-across/maxf(top*0.44,0.01),-1.0,1.0)
    if not road:target_slip=0.0
    elif not drifting:target_slip*=0.23
    slip=lerpf(slip,target_slip,t)
    var lean:float=settings.get("bank",0.0)
    tilt=lerpf(tilt,-signf(longitudinal)*steer*lean*sqrt(ratio),1.0-exp(-8.5*dt))
    before_slide=facing*along+right*across
    # CharacterBody3D removes the vertical component while in contact
    # with a ramp. Rebuild the uphill tangent before gravity so a fast
    # rider can leave the crest. Slower wheels stay on the ground.
    if road and control.actor.is_on_floor():
        var surface:Vector3=control.actor.get_floor_normal()
        if surface.y>0.6:
            var rising:float=-surface.dot(before_slide)/surface.y
            if rising>0.0:vertical=maxf(vertical,rising)
    before_slide.y=vertical-control.gravity*dt
    return before_slide

func finish(control,displacement:Vector3,dt:float)->void:
    var actual:Vector3=control.velocity
    actual.y=0.0
    var max_speed:float=control.config.speed
    var body:CharacterBody3D=control.actor
    speed=actual.dot(facing)
    distance+=displacement.dot(facing)
    for i in body.get_slide_collision_count():
        var normal:=body.get_slide_collision(i).get_normal()
        if absf(normal.y)>0.65:continue
        var lost:float=-before_slide.dot(normal)
        if lost>max_speed*0.14:
            impact=maxf(impact,clampf(lost/max_speed,0,1))
            charge=0
            boost=0
    # Critically damped suspension after landing, with a small braking dive.
    if control.grounded and before_slide.y< -2.0:lift_velocity=minf(lift_velocity,maxf(-1.5,before_slide.y*0.18))
    var step:=minf(dt,0.04)
    lift_velocity+=(-spring*250.0-lift_velocity*22.0)*step
    spring=clampf(spring+lift_velocity*step,-0.06,0.04)
    var chassis:Node3D=control.subject
    chassis.rotation.x=pitch-0.045*braking*minf(1.0,absf(speed)*0.4)+boost*0.036
    chassis.rotation.z=tilt
    chassis.position.y+=spring

func snapshot()->Dictionary:
    return {"speed":speed,"slip":slip,"charge":charge,"boost":boost,
        "impact":impact,"odometer":distance,"brake":braking,"steer":steer}
