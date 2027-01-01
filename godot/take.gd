extends RefCounted

const CONTROLS:=["steps","forward","right","lift","lookX","lookY","jump","action","choice"]
const CAPTURE:=["ticks","width","encoding","pass","focus","span","pixel","pixels"]
const MAX_TICKS:=12
const MAX_VIEWS:=8
const PROTOTYPE_NAMES:=["constructor","hasOwnProperty","isPrototypeOf","propertyIsEnumerable",
    "toLocaleString","toString","valueOf"]

static func whole(value,low:int,high:int)->bool:
    return (value is int or value is float) and value>=low and value<=high and floor(value)==value

static func bounded(value,low:float,high:float)->bool:
    return (value is int or value is float) and is_finite(value) and value>=low and value<=high

static func vector(values,size:int,low:float,high:float)->bool:
    if not values is Array or values.size()!=size:return false
    for value in values:
        if not bounded(value,low,high):return false
    return true

static func duration(inputs,saved:bool)->int:
    if not inputs is Array or inputs.is_empty() or inputs.size()>(512 if saved else 64):return 0
    var steps:=0
    for input in inputs:
        if not input is Dictionary or not whole(input.get("steps"),1,600):return 0
        steps+=int(input.steps)
        if steps>(14400 if saved else 1800):return 0
        for field in input:
            if field not in CONTROLS:return 0
            var value=input[field]
            if field=="choice":
                if not value is String or value.length()>63 or value.begins_with("-") or value.begins_with("_"):return 0
                if not value.replace("-","_").is_valid_ascii_identifier() or value in PROTOTYPE_NAMES:return 0
            elif field=="jump" or field=="action":
                if not value is bool:return 0
            elif field!="steps" and not bounded(value,-1,1):return 0
    return steps

static func valid_library(takes,scenes:Dictionary)->bool:
    if not takes is Dictionary or takes.size()>32:return false
    for key in takes:
        if not key is String or key.length()>63 or key.begins_with("-") or key.begins_with("_"):return false
        if not key.replace("-","_").is_valid_ascii_identifier() or key in PROTOTYPE_NAMES:return false
        var item=takes[key]
        if not item is Dictionary or item.size()!=2 or not item.get("scene") is String:return false
        if not scenes.has(item.scene) or not duration(item.get("sequence"),true):return false
    return true

# Only a real sheet can use the larger image budget. Never infer it from
# the presence of a flag, a sequence length or a single timeline sample.
static func frame_count(command:Dictionary)->int:
    var count:=1
    for key in ["ticks","times","shots","turntable"]:
        if not command.has(key):continue
        if count!=1:return 0
        var value=command[key]
        if key=="turntable":
            if not whole(value,2,MAX_VIEWS):return 0
            count=int(value)
        else:
            if not value is Array or value.size()<2 or value.size()>(MAX_TICKS if key=="ticks" else MAX_VIEWS):return 0
            count=value.size()
    return count

# These are public JSON requests, even without the editor. Check pose and
# output arguments before starting an input stream that changes the scene.
static func valid_frame(command:Dictionary)->bool:
    var count:=frame_count(command)
    if not count or not whole(command.get("width",1080),128,2560 if count>1 else 1600):return false
    if count>1:
        if command.has("pixel") or command.has("pixels"):return false
        var nodes=command.get("nodes",[])
        if not nodes is Array or nodes.size()>8:return false
        if command.has("times"):
            if command.has("time") or command.has("fit"):return false
            for time in command.times:
                if not bounded(time,0,86400):return false
    if not bounded(command.get("span",100),0.01,10000):return false
    if command.get("encoding","jpg") not in ["jpg","png"]:return false
    if command.get("pass","beauty") not in ["beauty","clay","normals","mask","depth"]:return false
    if not command.get("focus","") is String:return false
    if command.get("pass")=="mask" and command.get("focus","").is_empty():return false
    if command.has("pixel") and not vector(command.pixel,2,0,1):return false
    if command.has("pixels"):
        if command.has("pixel") or not command.pixels is Array:return false
        if command.pixels.size()<2 or command.pixels.size()>16:return false
        for pixel in command.pixels:
            if not vector(pixel,2,0,1):return false
    if not bounded(command.get("time",0),0,86400):return false
    if command.has("position") or command.has("target"):
        if not vector(command.get("position"),3,-10000,10000) or not vector(command.get("target"),3,-10000,10000):return false
        var distance:=0.0
        for i in 3:distance+=pow(command.position[i]-command.target[i],2)
        if distance<0.0032*0.0032:return false
    return true

# Named and inline controls use the same cursor. An inspection may stop at
# end_tick while leaving the rest of the original recording ready to resume.
var id:=""
var scene:=""
var sequence:Array
var total:=0
var end_tick:=0
var pace:=1
var tick:=0
var segment:=0
var offset:=0
var axis:=Vector2.ZERO
var lift:=0.0
var look:=Vector2.ZERO
var jump:=false
var action:=false
var choice:=""

func bind(command:Dictionary,takes:Dictionary)->bool:
    var op=command.get("op")
    if op not in ["step","frame","play"]:return false
    var saved:=command.has("take")
    for field in command:
        if field in ["op","id","take","nodes"]:continue
        if op=="play":return false
        if field in ["pace","sampleEvery"]:continue
        if op=="frame" and field in CAPTURE:continue
        if saved:
            if field!="endTick":return false
        elif op=="frame":
            if field not in ["sequence","scene","time","position","target"]:return false
        elif field!="sequence" and (command.has("sequence") or field not in CONTROLS):return false
    var nodes=command.get("nodes",[])
    if not nodes is Array or nodes.size()>32:return false
    for node in nodes:
        if not node is String or node.is_empty() or node.length()>1024:return false
    if op=="frame" and not valid_frame(command):return false
    if saved:
        if not command.take is String or not takes.has(command.take):return false
        id=command.take
        scene=takes[id].scene
        sequence=takes[id].sequence
    elif command.has("sequence"):
        if not command.sequence is Array:return false
        sequence=command.sequence
    elif op=="step":
        var single:={}
        for field in CONTROLS:
            if command.has(field):single[field]=command[field]
        sequence=[single]
    else:return false

    total=duration(sequence,saved)
    if not total:return false
    if op=="play":
        end_tick=total
        return true
    var speed=command.get("pace",8 if saved else 1)
    if not whole(speed,1,8) or int(speed) not in [1,2,4,8]:return false
    pace=int(speed)
    if command.has("sampleEvery") and not whole(command.sampleEvery,1,1800):return false
    var end=command.get("endTick",total)
    if not whole(end,1,mini(total,1800*pace)):return false
    end_tick=int(end)
    return true

func advance()->void:
    var input:Dictionary=sequence[segment]
    axis=Vector2(input.get("right",0),input.get("forward",0))
    lift=float(input.get("lift",0))
    look=Vector2(input.get("lookX",0),-input.get("lookY",0))
    jump=offset==0 and input.get("jump",false)
    action=offset==0 and input.get("action",false)
    choice=input.get("choice","") if offset==0 else ""
    tick+=1
    offset+=1
    if offset==int(input.steps):
        segment+=1
        offset=0
