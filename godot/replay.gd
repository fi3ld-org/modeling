extends RefCounted

const Capture=preload("res://capture.gd")
const Observation=preload("res://observation.gd")
const Take=preload("res://take.gd")

# The direct player also accepts JSON commands. Reject an invalid sampling
# schedule before compose() changes the active scene or the camera.
static func valid(command:Dictionary,controls:Take=null)->bool:
    if command.get("op")!="frame":return false
    for key in ["time","times","turntable","shots","pixel","pixels","fit","topology"]:
        if command.has(key):return false
    if not controls:
        controls=Take.new()
        if not controls.bind(command,{}):return false
    var ticks=command.get("ticks")
    if not ticks is Array or ticks.size()<2 or ticks.size()>8:return false
    var nodes=command.get("nodes",[])
    if not nodes is Array or nodes.size()>8:return false
    for key in nodes:
        if not key is String:return false
    var last:=-1
    for tick in ticks:
        if not Take.whole(tick,last+1,controls.end_tick):return false
        last=int(tick)
    return last==controls.end_tick

var sheet:Capture.Sheet
var command:Dictionary
var limit:int
var drawing:=false
var overrides:={}
var timing_active:=true
var previous_limit:=Engine.max_physics_steps_per_frame
var previous_rate:=Engine.physics_ticks_per_second
var previous_scale:=Engine.time_scale

func _init(request:Dictionary,pace:int)->void:
    command=request
    if command.has("ticks"):sheet=Capture.Sheet.new(command.ticks.size())
    limit=8*pace
    Engine.max_physics_steps_per_frame=limit
    Engine.physics_ticks_per_second=60*pace
    Engine.time_scale=pace

func next_tick()->int:
    return int(command.ticks[sheet.images.size()])

# The engine reads this limit once before a display frame's fixed steps.
# End the batch exactly at the requested tick, without freezing active bodies
# or replaying input. Every step still advances simulated time by 1/60 s.
func budget(tick:int)->void:
    var steps:=mini(limit,next_tick()-tick)
    if steps>0 and Engine.max_physics_steps_per_frame!=steps:
        Engine.max_physics_steps_per_frame=steps

func prepare(stage,tick:int)->bool:
    if not sheet or drawing:return false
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
