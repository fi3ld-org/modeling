extends SceneTree

var stage
var failed:=false
var samples:=0

func expect(value:bool,reason:String)->void:
    if not value and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    call_deferred("exercise")

func exercise()->void:
    stage=load("res://stage.gd").new()
    root.add_child(stage)
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://rig.json"))),"load")
    instances()
    limits("short",2,1)
    limits("long",1,2)
    limits("fold",1,1)
    aiming()
    if not failed:print("rig checks passed: ",samples," arm poses")
    quit(1 if failed else 0)

func forward(item:Node3D)->Vector3:
    return -item.global_basis.z.normalized()

func arm(prefix:String,a:float,b:float)->void:
    var root_part:Node3D=stage.parts[prefix+"shoulder"]
    var joint:Node3D=stage.parts[prefix+"elbow"]
    var tip:Node3D=stage.parts[prefix+"hand"]
    var start:=root_part.global_position
    var upper:=joint.global_position-start
    var end:=tip.global_position-start
    var goal:Vector3=stage.parts[prefix+"goal"].global_position-start
    var pole:Vector3=stage.parts[prefix+"guide"].global_position-start
    var reach:=clampf(goal.length(),absf(a-b),a+b)
    expect(absf(upper.length()-a)<0.00005,"upper link changed length")
    expect(absf(end.distance_to(upper)-b)<0.00005,"lower link changed length")
    expect(absf(end.length()-reach)<0.00005,"incorrect reach")
    expect(root_part.global_transform.is_finite() and joint.global_transform.is_finite(),"non-finite basis")
    if goal.length_squared()>0.000001:
        var axis:=goal.normalized()
        expect(end.distance_to(axis*reach)<0.00005,"endpoint outside target direction")
        var hint:=pole-axis*pole.dot(axis)
        var bend:=upper-axis*upper.dot(axis)
        if hint.length()>0.0001 and bend.length()>0.0001:
            expect(hint.normalized().dot(bend.normalized())>0.9999,"elbow bent away from pole")
    samples+=1

func instances()->void:
    stage.enter("main",false)
    expect(stage.rig.ordered.size()==9,"all constraints bound in nested instances")
    var stored:={}
    for t in [0.35,1.8,0.0,1.35,2.0,0.35]:
        stage.set_clock(t)
        for i in 3:
            var prefix:="station@"+str(i)+"/unit/"
            var length:=1.25*1.5*0.75
            arm(prefix,length,length)
            var tracker:Node3D=stage.parts[prefix+"tracker"]
            var tip:Node3D=stage.parts[prefix+"hand"]
            var goal:Node3D=stage.parts[prefix+"goal"]
            var turret:Node3D=stage.parts[prefix+"turret"]
            var pedestal:Node3D=stage.parts[prefix+"pedestal"]
            var up:=pedestal.global_basis.y.normalized()
            var lateral:=(goal.global_position-turret.global_position).slide(up).normalized()
            expect(forward(tracker).dot(tracker.global_position.direction_to(tip.global_position))>0.99999,"dependent aim before IK")
            expect(forward(turret).dot(lateral)>0.99999,"yaw used the wrong parent axes")
            expect(turret.scale.is_equal_approx(Vector3(0.5,1.2,0.8)),"aim changed nonuniform visual scale")
            if t==0.35:
                for part in ["shoulder","elbow","tracker","turret"]:
                    var id:=prefix+str(part)
                    var tr:Transform3D=stage.transform_for(id)
                    if stored.has(id):expect(stored[id].is_equal_approx(tr),"seek changed pose of "+id)
                    stored[id]=tr
    for i in 300:stage.rig.solve()
    for id in stored:expect(stage.transform_for(id).is_equal_approx(stored[id]),"pose drift: "+id)
    var other:Transform3D=stage.transform_for("station@2/unit/hand")
    stage.parts["station@0/unit/goal"].position+=Vector3(0.4,-0.1,-0.3)
    stage.rig.solve()
    expect(other.is_equal_approx(stage.transform_for("station@2/unit/hand")),"instance leaked state")

func limits(key:String,a:float,b:float)->void:
    stage.enter(key,false)
    var target:Node3D=stage.parts.goal
    var pole:Node3D=stage.parts.guide
    var root_part:Node3D=stage.parts.shoulder
    var elbow:Node3D=stage.parts.elbow
    expect(root_part.basis.is_equal_approx(Basis.IDENTITY) and elbow.basis.is_equal_approx(Basis.IDENTITY),"changed authored rest pose")
    arm("",a,b)
    for position in [Vector3.ZERO,Vector3.UP*0.1,Vector3.RIGHT*8,Vector3.LEFT*8,Vector3.DOWN*2,Vector3.BACK*0.00001]:
        target.position=position
        for hint in [Vector3.ZERO,position,Vector3.UP,Vector3.FORWARD]:
            pole.position=hint
            stage.rig.solve()
            arm("",a,b)
    for i in 96:
        var t:=float(i)*0.251
        target.position=Vector3(sin(t),cos(t),sin(3*t))*fmod(t,4.0)
        pole.position=Vector3(-cos(t),sin(t),0.25)
        stage.rig.solve()
        arm("",a,b)
    var first:=root_part.basis
    var second:=elbow.basis
    stage.container.position=Vector3.ONE*1e7
    stage.rig.solve()
    expect(first.is_equal_approx(root_part.basis) and second.is_equal_approx(elbow.basis),"lost local precision")
    stage.container.position=Vector3.ZERO
    target.position=Vector3.RIGHT*1e24
    if not is_finite(target.position.length_squared()):
        stage.rig.solve()
        expect(root_part.basis.is_equal_approx(Basis.IDENTITY) and elbow.basis.is_equal_approx(Basis.IDENTITY),"extreme target retained an old pose")
    target.position=Vector3(a,b,0)
    pole.position=Vector3(a,0,0)
    stage.rig.solve()
    expect(root_part.basis.is_equal_approx(Basis.IDENTITY) and elbow.basis.is_equal_approx(Basis.IDENTITY),"rest pose after movement")

func aiming()->void:
    stage.enter("gaze",false)
    var watch:Node3D=stage.parts.watch
    var horizontal:Node3D=stage.parts.horizontal
    var player:Node3D=stage.parts.player
    var initial:=player.position
    var rest:=horizontal.basis
    for i in 24:
        stage.step(1.0/60,Vector2(1,1),0.3,false,false)
        arm("player/unit/",1.25*1.5*0.75,1.25*1.5*0.75)
        expect(forward(watch).dot(player.global_position.normalized())>0.99999,"controller motion lags one step")
        expect(absf(forward(horizontal).y-sin(0.35))<0.00001,"yaw altered pitch")
    expect(player.position.distance_to(initial)>0.01,"player did not move")
    for direction in [Vector3.UP,Vector3.DOWN,Vector3.BACK]:
        player.global_position=direction
        stage.rig.solve()
        expect(forward(watch).dot(direction)>0.99999,"vertical aim")
        if direction.y!=0:expect(horizontal.basis.is_equal_approx(rest),"vertical yaw retained an old pose")
    player.position=Vector3.ZERO
    stage.rig.solve()
    expect(watch.basis.is_equal_approx(Basis.IDENTITY),"coincident aim retains an old pose")
    var cycle:=[{"id":"watch","aim":{"target":"horizontal"}},{"id":"horizontal","aim":{"target":"watch"}}]
    expect(not stage.rig.bind(cycle,stage.parts) and stage.rig.ordered.is_empty(),"kept an unsafe dependency order")
