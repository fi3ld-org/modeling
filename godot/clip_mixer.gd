extends RefCounted

const Motion=preload("res://motion.gd")

# Resolve once per target and property, with a nullable track per take.
# A missing channel must restore the authored value, never inherit the
# outgoing pose or the preceding frame's additive motion and IK offsets.
class Slot:
    var node:Node3D
    var morph
    var property:StringName
    var tracks:=[]
    var rest
    var held

    func read(index:int,time:float):
        var track=tracks[index]
        return Motion.sample(track,time) if track!=null else rest

    func blend(a,b,f:float):
        if property=="rotation":
            return Quaternion.from_euler(a).slerp(Quaternion.from_euler(b),f).get_euler()
        if property=="weights":
            # Both inputs may be immutable rest or interrupt snapshots.
            var values:=PackedFloat32Array()
            values.resize(a.size())
            for i in values.size():values[i]=lerpf(a[i],b[i],f)
            return values
        return a.lerp(b,f)

var slots:Array[Slot]=[]
var count:=0
var current:=-1
var previous:=-1
var started:=0.0
var outgoing:=0.0
var duration:=0.0

# Bind after the skeleton and morph defaults, before the first pose. The
# compiled library already validates every key, time and interpolation.
func bind(library:Array,parts:Dictionary,instances:Dictionary)->bool:
    slots.clear()
    count=0
    current=-1
    previous=-1
    started=0.0
    outgoing=0.0
    duration=0.0
    if library.size()>13:return false
    var table:={}
    var total:=0
    var keys:=0
    for i in library.size():
        var clip=library[i]
        if not clip is Array or clip.size()>4096:return false
        total+=clip.size()
        if total>4096:return false
        for track in clip:
            if not track is Dictionary or not track.get("node") is String:return false
            var id:String=track.node
            if id=="camera" or track.get("property") not in ["position","rotation","scale","weights"]:return false
            if not track.get("keys") is Array or track.keys.is_empty() or track.keys.size()>2048:return false
            keys+=track.keys.size()
            if keys>65536:return false
            if not track.get("loop") is bool or typeof(track.get("duration")) not in [TYPE_FLOAT,TYPE_INT]:return false
            if not is_finite(track.duration) or track.duration<=0.0:return false
            var key:String=id+"."+track.property
            var slot:Slot=table.get(key)
            if not slot:
                var target=parts.get(id)
                if not target is Node3D or target is Camera3D or target is PhysicsBody3D:return false
                slot=Slot.new()
                slot.node=target
                slot.property=track.property
                slot.tracks.resize(library.size())
                if slot.property=="weights":
                    slot.morph=instances.get(id)
                    if not slot.morph is Object or not slot.morph.has_method("set_weights"):return false
                    var mix=slot.morph.get("mix")
                    if not mix is PackedFloat32Array or mix.is_empty() or mix.size()>8:return false
                    slot.rest=mix.duplicate()
                else:slot.rest=target.get(slot.property)
                table[key]=slot
            if slot.tracks[i]!=null:return false
            var width:int=slot.rest.size()+1 if slot.property=="weights" else 4
            if not track.keys[0] is Array or track.keys[0].size()!=width:return false
            slot.tracks[i]=track
    slots.assign(table.values())
    count=library.size()
    if count:current=0
    return true

func _amount(time:float)->float:
    return clampf((time-started)/duration,0.0,1.0) if duration>0.0 else 1.0

func _sample(slot:Slot,time:float,prior:float,f:float):
    if f>=1.0:return slot.read(current,time)
    var a=slot.held if previous<0 else slot.read(previous,prior)
    if f<=0.0:return a
    return slot.blend(a,slot.read(current,time),f)

func select(index:int,seconds:float,time:float)->bool:
    if index<0 or index>=count or not is_finite(seconds) or seconds<0.0:return false
    if not is_finite(time) or time<0.0:return false
    if index==current:return true
    var f:=_amount(time)
    if seconds>0.0 and f<1.0:
        # Interrupt from the exact mixed pose, even between rendered frames.
        # At most one held value per channel, regardless of switch history.
        var local:=maxf(0.0,time-started)
        var prior:=maxf(0.0,time-outgoing)
        for slot in slots:slot.held=_sample(slot,local,prior,f)
        previous=-1
    else:
        previous=current
        outgoing=started
    started=time
    duration=seconds
    current=index
    return true

func restore()->void:
    for slot in slots:
        if slot.property=="weights":slot.morph.set_weights(slot.rest)
        else:slot.node.set(slot.property,slot.rest)

func pose(time:float)->void:
    if current<0 or not is_finite(time):return
    var f:=_amount(time)
    var local:=maxf(0.0,time-started)
    var prior:=maxf(0.0,time-outgoing)
    for slot in slots:
        var value=_sample(slot,local,prior,f)
        if slot.property=="weights":slot.morph.set_weights(value)
        else:slot.node.set(slot.property,value)
