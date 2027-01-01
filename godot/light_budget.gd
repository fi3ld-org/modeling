extends RefCounted

# Compatibility chooses lights per draw. Coalescing two lit surfaces is safe
# when the *whole draw*, for its entire life, cannot exhaust the light slots.
# Count hidden lamps. Treat every lamp with unbounded motion as always nearby.
var available:int
var regions:Array[AABB]=[]
var unbounded:={}
var nodes:={}
var transforms:={}
var offsets:={}
var turns:={}

func _init(stage:Dictionary,limit:int,pose:Callable,compatibility:bool)->void:
    available=limit
    if stage.has("game"):unbounded[stage.game.player]=true
    for channel in stage.get("channels",[]):unbounded[channel.node]=true
    for library in stage.get("mixers",{}).values():
        for clip in library:
            for track in clip:unbounded[track.node]=true
    var story:Dictionary=stage.get("story",{})
    for binding in story.get("bindings",[]):
        if binding.get("property")=="rotation":turns[binding.node]=true
        if binding.get("property")!="position":continue
        var v:Dictionary=story.variables[binding.variable]
        var step:=vec(binding.step)
        var a:=step*float(v.get("min",0))
        var b:=step*float(v.max)
        # Also include the unbound pose and every interpolated value.
        offsets[binding.node]=AABB().expand(a).expand(b)
    var spots:=0
    for n in stage.nodes:
        var key:String=n.id
        if n.has("light") and n.light.has("spot"):spots+=1
        nodes[key]=n
        transforms[key]=pose.call(n)
        if n.has("body") or n.has("aim") or n.has("ik"):unbounded[key]=true
        for target in n.get("ik",{}).values():unbounded[target]=true
        for m in n.get("motion",[]):
            if m.property=="rotation":
                turns[key]=true
            elif m.property=="position" and not m.has("driver") and m.wave!="spin":
                var delta:=vec(m.amount).abs()
                var prior:AABB=offsets.get(key,AABB())
                offsets[key]=AABB(prior.position-delta,prior.size+delta*2.0)
            else:unbounded[key]=true
    # In 4.7.2 Compatibility the renderer pairs spot and omni lights
    # independently. Spots within their own capacity cannot evict a point
    # light. For an overflowing set of cones, keep the conservative path.
    var separate:=compatibility and spots<=limit
    for n in stage.nodes:
        if not n.has("light"):continue
        if n.light.has("spot"):
            if not separate:available-=1
            continue
        var region=sweep(n.id,AABB())
        if region==null:
            available-=1
            continue
        var d:=reach(n.id,float(n.light.range))
        if d.is_finite():regions.append(AABB(region.position-d,region.size+2*d))
        else:available-=1

# A point light is culled against its transformed cube. For fixed axes and
# uniform scales, the row sums of the absolute basis give the exact extents.
# Include the unscaled range too. When the axes may turn or shear, enclose
# every orientation with the circumsphere instead.
func reach(key:String,radius:float)->Vector3:
    var fixed:=true
    var axes:=Basis.IDENTITY
    while not key.is_empty():
        var node:Dictionary=nodes[key]
        if turns.has(key):fixed=false
        if node.has("rotation"):axes=Basis.from_euler(vec(node.rotation))*axes
        if node.has("scale"):
            var s:=vec(node.scale)
            if s.x<=0 or s.x!=s.y or s.y!=s.z:fixed=false
            s=s.abs()
            radius*=maxf(1.0,s[s.max_axis_index()])
        key=node.get("parent","")
    var extent:=axes.x.abs()+axes.y.abs()+axes.z.abs() if fixed else Vector3.ONE*1.733
    return extent*radius+Vector3.ONE*0.01

static func vec(a:Array)->Vector3:
    return Vector3(a[0],a[1],a[2])

# Start in the coordinates of the nearest moving / visibility anchor.
# For turns, enclose all orientations about that node's actual pivot.
func sweep(key:String,bounds:AABB):
    while not key.is_empty():
        if unbounded.has(key):return null
        var n:Dictionary=nodes[key]
        var t:Transform3D=transforms[key]
        if turns.has(key):
            var extent:=bounds.position.abs().max(bounds.end.abs())
            if n.has("scale"):extent*=vec(n.scale).abs()
            bounds=AABB(t.origin,Vector3.ZERO).grow(extent.length())
        else:
            bounds=t*bounds
        if offsets.has(key):
            var offset:AABB=offsets[key]
            bounds=AABB(bounds.position+offset.position,bounds.size+offset.size)
        key=n.get("parent","")
    return bounds if bounds.is_finite() else null

func fits(parent:String,frame:Transform3D,instances:Array[Transform3D],mesh:Mesh)->bool:
    if available<=0:return false
    var shape:=mesh.get_aabb()
    var bounds:=instances[0]*shape
    for i in range(1,instances.size()):bounds=bounds.merge(instances[i]*shape)
    var sweep_box=sweep(parent,frame*bounds)
    if sweep_box==null:return false
    var slots:=available
    for region in regions:
        if region.intersects(sweep_box):
            slots-=1
            if slots<0:return false
    return true
