extends RefCounted

# Mouse/touch gestures on a model orbit a pivot. A game or camera animation
# retains its framing. A look gesture turns at the eye, never around a prop.
var control:="orbit"
var offset:=Vector2.ZERO
var probe:PhysicsShapeQueryParameters3D

func center()->void:
    offset=Vector2.ZERO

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
