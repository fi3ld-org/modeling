extends RefCounted

# Mouse/touch gestures on a model orbit a pivot. A game or camera animation
# retains its framing. A look gesture turns at the eye, never around a prop.
var control:="orbit"
var offset:=Vector2.ZERO
var probe:PhysicsShapeQueryParameters3D
var trailing:=false
var heading:=0.0
var height:=0.0
var clearance:=1.0
var eye_height:=0.0

func center()->void:
    offset=Vector2.ZERO
    trailing=false

func reset(scene:Dictionary)->void:
    center()
    probe=null
    var c:Dictionary=scene.camera
    var directed:bool=scene.has("game") or scene.has("story") or c.has("follow") or scene.channels.any(func(channel):return channel.node=="camera")
    control=c.get("control","directed" if directed else "orbit")
    if c.has("obstacleRadius"):
        probe=PhysicsShapeQueryParameters3D.new()
        var ball:=SphereShape3D.new()
        ball.radius=c.obstacleRadius
        probe.shape=ball

func turn(delta:Vector2)->void:
    offset.x=wrapf(offset.x+delta.x,-PI,PI)
    offset.y=clampf(offset.y+delta.y,-PI,PI)

func look(direction:Vector3)->Vector3:
    var length:=direction.length()
    if length<0.00001:return direction
    var yaw:=atan2(direction.x,-direction.z)+offset.x
    var pitch:=asin(clampf(direction.y/length,-1,1))
    var angle:=clampf(pitch-offset.y,-1.47,1.47)
    offset.y=pitch-angle
    return Vector3(sin(yaw)*cos(angle),sin(angle),-cos(yaw)*cos(angle))*length

# Follow the chassis heading rather than the bank or pitch. Smooth the
# angle, never interpolate the eye through a bend. Retract instantly on
# collision and ease back out. Aim above the wheels even when reversing.
func chase(driver,source:Dictionary,dt:float)->void:
    var game=driver.game
    var camera:Camera3D=driver.camera
    var subject:Node3D=game.subject
    var origin:Vector3=subject.global_position
    var yaw:float=subject.rotation.y
    var amount:float=source.get("smoothing",10.0)
    var cut:=not trailing or dt<=0 or amount<=0
    var chase_rate:=1.0 if cut else 1.0-exp(-amount*dt)
    var k:float=game.speed_ratio
    heading=lerp_angle(heading,yaw,chase_rate)
    height=lerpf(height,origin.y,1.0 if cut else 1.0-exp(-13.0*dt))
    origin.y=clampf(height,origin.y-0.45,origin.y+0.4)
    var shift:Vector3=driver.cam.position
    shift.z*=1.0+0.06*k
    var eye:=origin+shift.rotated(Vector3.UP,heading)
    var offset_target:Vector3=driver.cam.target
    offset_target.x+=clampf(game.drive.yaw_rate*0.18,-0.5,0.5)*k
    var target:=origin+offset_target.rotated(Vector3.UP,heading)
    # Query from above the vehicle, never from a look-ahead point that
    # might be inside a wall.
    var anchor:=origin+Vector3.UP*minf(1.05,maxf(0.35,shift.y*0.55))
    var clear:=safe_eye(camera,anchor,eye,game.actor)
    var length:=maxf(0.001,anchor.distance_to(eye))
    var ratio:=clampf(anchor.distance_to(clear)/length,0.001,1.0)
    clearance=ratio if cut or ratio<=clearance else lerpf(clearance,ratio,1.0-exp(-dt*5.5))
    var retracted:=anchor.lerp(eye,clearance)
    if clearance<0.999 and shift.y>0.0:
        # Keep the eye above the rider as the horizontal boom shortens.
        # Probe this shorter, steeper line too: a roof or doorway can limit
        # the lift even when the lower line of sight was completely clear.
        var raised:=retracted
        raised.y=eye.y+minf(1.0,length*0.18)*(1.0-clearance)
        # Limit the ascent when emerging from a low doorway. Do this
        # before the cast so the final eye still has a clear sight line.
        if not cut:raised.y=minf(raised.y,origin.y+eye_height+dt*4.0)
        if raised.y>retracted.y:retracted=safe_eye(camera,anchor,raised,game.actor)
    eye_height=retracted.y-origin.y
    eye=retracted
    var close:=anchor-Vector3(sin(heading),0.17,cos(heading))
    target=close.lerp(target,smoothstep(0.35,0.55,clearance))
    var desired:float=source.get("fov",55.0)+k*3.0+game.drive.boost*5.0
    var viewport:=camera.get_viewport().get_visible_rect().size
    if viewport.x>0 and viewport.y>0:
        desired+=maxf(0.0,1.23-viewport.x/viewport.y)*16.0
    camera.fov=lerpf(camera.fov,minf(145,desired),chase_rate)
    driver.face(eye,target)
    trailing=true

# Optional boom collision in world space. Keep the entire camera probe
# clear of scenery, excluding the moving player's own capsule.
func safe_eye(camera:Camera3D,target:Vector3,eye:Vector3,actor:CharacterBody3D)->Vector3:
    if probe==null or not camera.is_inside_tree() or eye.is_equal_approx(target):return eye
    probe.transform=Transform3D(Basis.IDENTITY,target)
    probe.motion=eye-target
    var ignore:Array[RID]=[]
    if actor:ignore.append(actor.get_rid())
    probe.exclude=ignore
    var hit:=camera.get_world_3d().direct_space_state.cast_motion(probe)
    if hit.size()<1 or hit[0]>=1.0:return eye
    return target.lerp(eye,maxf(0.0001,hit[0]-0.0001))
