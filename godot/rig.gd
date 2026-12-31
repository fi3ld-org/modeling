extends RefCounted

# A constraint owns local rotations, never the positions of its links.
# Capture the authored bases before the first pose. Every solve starts there,
# including after a seek or a direction with infinitely many solutions.
class Constraint:
    var root:Node3D
    var parent:Node3D
    var target:Node3D
    var joint:Node3D
    var pole:Node3D
    var yaw_only:=false
    var siblings:=false
    var rest:Basis
    var elbow:Basis
    var upper:Vector3
    var lower:Vector3
    var a:float
    var b:float

    func restore()->void:
        root.basis=rest
        if joint:joint.basis=elbow

var ordered:Array[Constraint]=[]

func bind(nodes:Array,parts:Dictionary)->bool:
    ordered.clear()
    var jobs:Array[Constraint]=[]
    var writers:={}
    for n in nodes:
        if not n.has("aim") and not n.has("ik"):continue
        if n.has("aim") and n.has("ik"):return false
        var item:=Constraint.new()
        item.root=parts.get(n.id)
        if not item.root or writers.has(item.root):return false
        item.parent=item.root.get_parent() as Node3D
        if not item.parent:return false
        item.rest=item.root.basis
        writers[item.root]=jobs.size()
        if n.has("ik"):
            var ik:Dictionary=n.ik
            item.joint=parts.get(ik.joint)
            var tip:Node3D=parts.get(ik.tip)
            item.pole=parts.get(ik.pole)
            item.target=parts.get(ik.target)
            if not item.joint or not tip or not item.pole or writers.has(item.joint):return false
            if item.target==item.pole:return false
            if item.joint.get_parent()!=item.root or tip.get_parent()!=item.joint:return false
            writers[item.joint]=jobs.size()
            item.elbow=item.joint.basis
            item.upper=item.rest*item.joint.position
            item.lower=item.elbow*tip.position
            item.a=item.upper.length()
            item.b=(item.rest*item.lower).length()
            if item.a<=0.0 or item.b<=0.0:return false
        else:
            item.target=parts.get(n.aim.target)
            item.yaw_only=n.aim.get("yawOnly",false)
        if not item.target:return false
        item.siblings=item.target.get_parent()==item.parent and (not item.pole or item.pole.get_parent()==item.parent)
        jobs.append(item)

    # Resolve each input through its nearest writer. Parent and nested model
    # dependencies are transitive. Keep sorting work out of the frame loop.
    var dependents:Array[Array]=[]
    var incoming:=PackedInt32Array()
    incoming.resize(jobs.size())
    for i in jobs.size():dependents.append([])
    var ready:=PackedInt32Array()
    for i in jobs.size():
        var item:=jobs[i]
        for input in [item.parent,item.target,item.pole]:
            var at:Node3D=input
            while at:
                if writers.has(at):
                    dependents[writers[at]].append(i)
                    incoming[i]+=1
                    break
                at=at.get_parent() as Node3D
        if incoming[i]==0:ready.append(i)
    var next:=0
    while next<ready.size():
        var i:=ready[next]
        next+=1
        ordered.append(jobs[i])
        for child in dependents[i]:
            incoming[child]-=1
            if incoming[child]==0:ready.append(child)
    if ordered.size()!=jobs.size():
        ordered.clear()
        return false
    return true

# Project the hint onto the plane normal to the axis, falling back first to
# the bind pose and then to a stable cardinal axis for collinear poles.
static func perpendicular(axis:Vector3,hint:Vector3,rest:Vector3)->Vector3:
    var across:=hint-axis*axis.dot(hint)
    if across.length_squared()>hint.length_squared()*1e-10:return across.normalized()
    across=rest-axis*axis.dot(rest)
    if across.length_squared()>rest.length_squared()*1e-10:return across.normalized()
    var cardinal:=Vector3.UP if absf(axis.y)<0.8 else Vector3.RIGHT
    return (cardinal-axis*axis.dot(cardinal)).normalized()

# Shortest swing with an explicit half-turn axis at opposite directions.
static func swing(origin:Vector3,destination:Vector3,hint:Vector3)->Basis:
    var start:=origin.normalized()
    var finish:=destination.normalized()
    var axis:=start.cross(finish)
    var sine:=axis.length()
    var cosine:=start.dot(finish)
    if sine>1e-6:return Basis(axis/sine,atan2(sine,cosine))
    if cosine<0.0:return Basis(perpendicular(start,hint,Vector3.UP),PI)
    return Basis.IDENTITY

static func aim(item:Constraint,direction:Vector3)->Basis:
    if direction.length_squared()<1e-16:return item.rest
    if item.yaw_only:
        var start:=-item.rest.z.normalized()
        start.y=0.0
        direction.y=0.0
        if start.length_squared()<1e-12 or direction.length_squared()<1e-16:return item.rest
        var yaw:=atan2(start.cross(direction).y,start.dot(direction))
        return Basis(Vector3.UP,yaw)*item.rest
    var forward:=direction.normalized()
    var up:=perpendicular(forward,item.rest.y,item.rest.z)
    return Basis.looking_at(forward,up)*Basis.from_scale(item.rest.get_scale())

static func solve_chain(item:Constraint,goal:Vector3,pole:Vector3)->void:
    var distance:=goal.length()
    var first:Vector3
    var second:Vector3
    if distance==0.0:
        # A folded chain has no target direction. Prefer its pole without
        # assuming that links of unequal lengths can touch the shoulder.
        first=pole if pole.length_squared()>0.0 else item.upper
        second=-first
    else:
        var axis:=goal/distance
        if distance>=item.a+item.b:
            first=axis
            second=axis
        elif distance<=absf(item.a-item.b):
            first=axis if item.a>item.b else -axis
            second=-first
        else:
            var bend:=perpendicular(axis,pole,item.upper)
            var along:=0.5*(distance+(item.a-item.b)*(item.a+item.b)/distance)
            var height:=sqrt(maxf(0.0,(item.a-along)*(item.a+along)))
            first=axis*along+bend*height
            second=axis*(distance-along)-bend*height
    item.root.basis=swing(item.upper,first,pole)*item.rest
    var to_joint:=item.root.basis.orthonormalized().transposed()
    item.joint.basis=swing(item.lower,to_joint*second,to_joint*pole)*item.elbow

func solve()->void:
    for item in ordered:
        var goal:Vector3
        var pole:Vector3
        if item.siblings:
            # Keep fine movements local even far from the world origin.
            goal=item.target.position-item.root.position
            if item.pole:pole=item.pole.position-item.root.position
        else:
            # Use the root parent's orthogonal frame for unrelated animated
            # parents, accounting for its uniform scale once.
            var frame:=item.parent.global_basis
            var factor:=frame.x.length()
            var origin:=item.root.global_position
            if not is_finite(factor) or factor<=0.0 or not frame.is_finite() or not origin.is_finite():
                item.restore()
                continue
            var local:=frame.orthonormalized().transposed()
            goal=local*(item.target.global_position-origin)/factor
            if item.pole:pole=local*(item.pole.global_position-origin)/factor
        # Deep scales can exceed the precision of Vector3 even when each
        # local value is finite. Do not retain the last frame in that case.
        if not is_finite(goal.length_squared()) or not is_finite(pole.length_squared()):
            item.restore()
        elif item.joint:solve_chain(item,goal,pole)
        else:item.root.basis=aim(item,goal)
