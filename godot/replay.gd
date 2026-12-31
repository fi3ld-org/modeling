extends RefCounted

const Capture=preload("res://capture.gd")
const Observation=preload("res://observation.gd")
const CONTROLS:=["steps","forward","right","lift","jump","action"]

static func whole(value,low:int,high:int)->bool:
    return (value is int or value is float) and value>=low and value<=high and floor(value)==value

# The direct player also accepts JSON commands. Reject an invalid sampling
# schedule before compose() changes the active scene or the camera.
static func valid(command:Dictionary)->bool:
    if command.get("op")!="frame":return false
    for key in ["time","times","turntable","pixel","topology"]+CONTROLS:
        if command.has(key):return false
    var ticks=command.get("ticks")
    if not ticks is Array or ticks.size()<2 or ticks.size()>8:return false
    var nodes=command.get("nodes",[])
    if not nodes is Array or nodes.size()>8:return false
    for key in nodes:
        if not key is String:return false
    var pace=command.get("pace",1)
    if not whole(pace,1,8) or int(pace) not in [1,2,4,8]:return false
    if command.has("sampleEvery") and not whole(command.sampleEvery,1,1800):return false
    var sequence=command.get("sequence")
    if not sequence is Array or sequence.is_empty() or sequence.size()>64:return false
    var total:=0
    for segment in sequence:
        if not segment is Dictionary or not whole(segment.get("steps"),1,600):return false
        total+=int(segment.steps)
        if total>1800:return false
        for field in segment:
            if field not in CONTROLS:return false
            var value=segment[field]
            if field=="jump" or field=="action":
                if not value is bool:return false
            elif field!="steps":
                if not (value is int or value is float) or not is_finite(value) or absf(value)>1.0:return false
    var last:=-1
    for tick in ticks:
        if not whole(tick,last+1,total):return false
        last=int(tick)
    return last==total

var sheet:Capture.Sheet
var command:Dictionary
var drawing:=false
var overrides:={}
var timing_active:=true
var previous_limit:=Engine.max_physics_steps_per_frame
var previous_rate:=Engine.physics_ticks_per_second
var previous_scale:=Engine.time_scale

func _init(request:Dictionary,pace:int)->void:
    command=request
    sheet=Capture.Sheet.new(command.ticks.size())
    Engine.physics_ticks_per_second=60*pace
    Engine.time_scale=pace

func next_tick()->int:
    return int(command.ticks[sheet.images.size()])

# The engine reads this limit once before a display frame's fixed steps.
# End the batch exactly at the requested tick, without freezing active bodies
# or replaying input. Every step still advances simulated time by 1/60 s.
func budget(tick:int)->void:
    var limit:=mini(8*int(command.get("pace",1)),next_tick()-tick)
    if limit>0 and Engine.max_physics_steps_per_frame!=limit:
        Engine.max_physics_steps_per_frame=limit

func prepare(stage,tick:int)->bool:
    if drawing:return false
    if tick!=next_tick():
        budget(tick)
        return false
    # A cue can have replaced every draw node since the preceding sample.
    overrides=Capture.begin_pass(stage,command)
    drawing=true
    return true

func collect(stage,shot:Image,tick:int)->bool:
    Observation.end_pass(overrides)
    overrides={}
    drawing=false
    if tick!=next_tick() or not Capture.collect(sheet,stage,command,shot,tick):return false
    if sheet.images.size()<sheet.total:budget(tick)
    return true

func restore_timing()->void:
    if not timing_active:return
    timing_active=false
    Engine.max_physics_steps_per_frame=previous_limit
    Engine.physics_ticks_per_second=previous_rate
    Engine.time_scale=previous_scale

func restore()->void:
    if drawing:Observation.end_pass(overrides)
    restore_timing()
