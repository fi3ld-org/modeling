extends RefCounted

const Geometry=preload("res://mesh.gd")

static func point(key:Array) -> Vector3:
    return Vector3(key[1],key[2],key[3])

static func sample(track:Dictionary,time:float):
    var keys:Array=track["keys"]
    var last:=keys.size()-1
    var t:=fposmod(time,track.duration) if track.loop else time
    var a:=0
    var b:=last
    if t<=keys[0][0]:b=0
    elif t>=keys[last][0]:a=last
    while b-a>1:
        var middle:=(a+b)>>1
        if keys[middle][0]<=t: a=middle
        else:b=middle
    var f:float=(t-keys[a][0])/(keys[b][0]-keys[a][0]) if a!=b else 0.0
    var mode:String=track.get("interpolation","linear")
    if mode=="step":f=0.0
    elif mode=="smooth":f=smoothstep(0.0,1.0,f)
    if track.property=="weights":
        var values:=PackedFloat32Array()
        values.resize(keys[a].size()-1)
        for i in values.size():values[i]=lerpf(keys[a][i+1],keys[b][i+1],f)
        return values
    var first:=point(keys[a])
    if f==0.0:return first
    var second:=point(keys[b])
    if mode=="cubic":
        return first.cubic_interpolate(second,point(keys[maxi(0,a-1)]),point(keys[mini(last,b+1)]),f)
    return first.lerp(second,f)

# Targets started by a cue hold their first pose until the trigger fires.
static func local_time(id:String,time:float,started:Dictionary)->float:
    var start:float=started.get(id,0.0)
    return 0.0 if start<0 else maxf(0.0,time-start)

static func weight(m:Dictionary,n:Dictionary,clock:float,controller)->float:
    var amplitude:=1.0
    if m.has("driver"):
        if not controller:return 0.0
        match m.driver:
            "airborne":return controller.airborne
            "speed":return controller.speed_ratio
            "steer":return controller.steering
            "slide":return controller.drive.slip if controller.drive else 0.0
            "boost":return controller.drive.boost if controller.drive else 0.0
            "impact":return controller.drive.impact if controller.drive else 0.0
            "brake":return controller.drive.braking if controller.drive else 0.0
            "odometer":
                if not controller.drive:return 0.0
                var offset:float=m.get("delay",0)
                return (controller.drive.distance-offset)/m.period+float(m.get("phase",0))*n.get("phaseIndex",0)/TAU
            "travel":clock=controller.travel
            "stride":
                clock=controller.stride
                if m.wave!="spin":amplitude=controller.walking
    var x:float=maxf(0,clock-float(m.get("delay",0)))/m.period
    var phase:float=m.get("phase",0)*n.get("phaseIndex",0)
    if m.wave=="spin":return x+phase/TAU
    var value:=sin(TAU*x+phase)
    return amplitude*(0.5*(value+1) if m.wave=="pulse" else value)

static func animate(entries:Array,channels:Array,nodes:Dictionary,cam:Dictionary,t:float,started:Dictionary,instances:Dictionary) -> void:
    for track in channels:
        var v=sample(track,local_time(track.node,t,started))
        if track.property=="weights":instances[track.node].set_weights(v)
        elif track.node=="camera":cam[track.property]=v
        else:nodes[track.node].set(track.property,v)
    apply(entries,t,started,null)

static func apply(entries:Array,t:float,started:Dictionary,controller)->void:
    for entry in entries:
        var n:Dictionary=entry.spec
        var position:=Vector3.ZERO
        var rotation:=Vector3.ZERO
        var scale:=Vector3.ZERO
        for m in n.motion:
            var delta:=Geometry.vec(m.amount)*weight(m,n,local_time(n.id,t,started),controller)
            match m.property:
                "position":position+=delta
                "rotation":rotation+=delta
                "scale":scale+=delta
        var target:Node3D=entry.object
        if entry.has("position"):target.position=(target.position if entry.animated.has("position") else entry.position)+position
        if entry.has("rotation"):target.rotation=(target.rotation if entry.animated.has("rotation") else entry.rotation)+rotation
        if entry.has("scale"):target.scale=((target.scale if entry.animated.has("scale") else entry.scale)+scale).max(Vector3.ONE*0.001)
