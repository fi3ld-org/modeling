extends RefCounted

# A small finite game state. Both genuine input and recorded takes choose
# the same authored action IDs. Only genuine input can publish progress.
const Route=preload("res://route.gd")
var route:Route
const Stage=preload("res://story_stage.gd")
const Observation=preload("res://observation.gd")
const Geometry=preload("res://mesh.gd")
signal saved(data:Dictionary)
signal changed
var fx:=Stage.new()
var host
var cfg:Dictionary
var facts:={}
var page:Dictionary
var id:=""
var age:=0.0
var paused:=false
var muted:=false
var local:=false
var checkpoint:={}
var started:=false
var loops:={}

func bind(stage)->void:
    host=stage
    cfg=stage.stage.story
    fx.bind(stage)
    initial()
    enter(cfg.start,true)

func initial()->void:
    facts.clear()
    var variables:Dictionary=cfg.get("variables",{})
    for k in variables:facts[k]=int(variables[k].get("initial",0))

func shown()->Dictionary:
    return cfg.pages[cfg.pause] if paused else page

func controls_player()->bool:
    return not paused and page.get("controller",false)

func matches(condition:Dictionary)->bool:
    for key in condition:
        var value=condition[key]
        if value is Array:
            # JSON stores numeric array entries as floats. Array.has is type-sensitive.
            var expected:int=facts[key]
            if not value.any(func(n):return int(n)==expected):return false
        elif facts[key]!=value:return false
    return true

func expand(line:String)->String:
    if not line.contains("{"):return line
    return line.format(facts)

func label(action:Dictionary)->String:
    if muted and action.has("mutedLabel"):return action.mutedLabel
    return expand(action.label)

func world(action:Dictionary)->Vector3:
    var offset:=Geometry.vec(action.get("at",[0,0,0]))
    return host.transform_for(action.node)*offset if action.has("node") else offset

func available()->Dictionary:
    var result:={}
    var current:=shown()
    var list:Dictionary=current.get("actions",{})
    for key in current.get("order",list):
        var a:Dictionary=list[key]
        if a.get("command")=="continue" and checkpoint.is_empty():continue
        if a.has("node") and not Observation.part_visible(host,a.node):continue
        if a.has("when") and not matches(a.when):continue
        result[key]=a
    return result

func restore(data)->bool:
    if not cfg.has("save") or not data is Dictionary or data.get("version")!=cfg.save:return false
    var where=data.get("page")
    if not where is String or not cfg.pages.has(where) or where==cfg.get("pause"):return false
    if not cfg.pages[where].get("checkpoint",true):return false
    var values=data.get("values")
    if not values is Dictionary or values.size()!=facts.size():return false
    var checked:={}
    for k in facts:
        var v:Dictionary=cfg.variables[k]
        var n=values.get(k)
        if not (n is float or n is int) or floor(n)!=n or n<v.get("min",0) or n>v.max:return false
        checked[k]=int(n)
    checkpoint={"version":cfg.save,"page":where,"values":checked}
    changed.emit()
    return true

func save()->void:
    if not local or not cfg.has("save") or not page.get("checkpoint",true) or paused:return
    var data:={"version":cfg.save,"page":id,"values":facts.duplicate()}
    if data==checkpoint:return
    checkpoint=data
    saved.emit(data)

# Loops are state, not a one-off event. Apply the same rules on resume
# without replaying clicks, restarting a live loop or touching global mute.
func sync_loops()->void:
    for key in cfg.get("loops",{}):
        if matches(cfg.loops[key]):
            if not loops.has(key):
                host.bank.play(key)
                loops[key]=true
        elif loops.has(key):
            host.bank.stop(key)
            loops.erase(key)

func enter(key:String,instant:=false)->void:
    if route:
        route.close(host)
        route=null
    paused=false
    id=key
    age=0.0
    page=cfg.pages[id]
    sync_loops()
    fx.apply(facts,matches,instant)
    fx.choose(page,instant)
    if page.has("route"):route=Route.new(host,page.route)
    host.finished=page.get("layout")=="end"
    changed.emit()

func effect(e:Dictionary,protected_visibility:Dictionary={})->void:
    var set_values:Dictionary=e.get("set",{})
    for k in set_values:facts[k]=int(set_values[k])
    var deltas:Dictionary=e.get("add",{})
    for k in deltas:
        var v:Dictionary=cfg.variables[k]
        var n:int=int(facts[k])+int(deltas[k])
        var low:=int(v.get("min",0))
        var high:=int(v.max)
        facts[k]=low+posmod(n-low,high-low+1) if v.get("wrap",false) else clampi(n,low,high)
    if e.has("stopSound"):host.bank.stop(e.stopSound)
    if e.has("sound"):host.bank.play(e.sound)
    if e.has("next"):enter(e.next)
    else:
        sync_loops()
        fx.apply(facts,matches,false,protected_visibility)
        changed.emit()

func check_rules()->bool:
    # At most one transition per physics step, including cyclic authored graphs.
    for rule in page.get("rules",[]):
        if age+0.000001<rule.get("after",0):continue
        if rule.has("cue") and not host.triggered.has(rule.cue):continue
        if rule.has("when") and not matches(rule.when):continue
        effect(rule)
        save()
        return true
    return false

func choose(key:String,human:bool)->bool:
    var options:=available()
    if not options.has(key):return false
    var action:Dictionary=options[key]
    var cmd:String=action.get("command","")
    if cmd=="pause" or cmd=="resume":
        paused=cmd=="pause"
        changed.emit()
        return true
    if cmd=="mute":
        muted=not muted
        changed.emit()
        return true
    if cmd=="menu":
        initial()
        local=false
        enter(cfg.start)
        # A chase scene may use the parked vehicle for its title shot. Clear
        # drift, momentum and the old delivery pose when going back to it.
        if host.game and host.game.drive and not controls_player():
            host.game.relocate(host.game.start,true)
            host.view_input.trailing=false
            host.finish_pose()
        return true
    local=human
    started=true
    if cmd=="continue":
        facts=checkpoint["values"].duplicate()
        enter(checkpoint.page)
        return true
    if cmd=="new":initial()
    effect(action)
    if not check_rules():save()
    return true

func progress(dt:float,action:bool)->void:
    if not route:return
    var next:=route.tick(host,dt,action)
    if not next.is_empty():
        route.results(facts,cfg.get("variables",{}))
        enter(next)
        save()

func step(dt:float)->void:
    age+=dt
    fx.step(dt)
    if page.has("rules"):check_rules()

# Never include off-screen save contents, internal drawing data or the source.
func snapshot()->Dictionary:
    var p:=shown()
    var actions:=[]
    var list:=available()
    var camera:Camera3D=host.camera
    var size:=camera.get_viewport().get_visible_rect().size
    for key in list:
        var a:Dictionary=list[key]
        var entry:={"id":key,"label":label(a)}
        if a.has("node"):entry.node=a.node
        if a.has("node") or a.has("at"):
            var at:=world(a)
            if not camera.is_position_behind(at) and size.x>0 and size.y>0:
                var uv:=camera.unproject_position(at)/size
                if Rect2(Vector2.ZERO,Vector2.ONE).has_point(uv):entry.uv=[uv.x,uv.y]
            entry.onScreen=entry.has("uv")
        actions.append(entry)
    var result:={"page":cfg.pause if paused else id,"time":age,"paused":paused,
        "values":facts.duplicate(),"actions":actions,"muted":muted}
    if route:result.route=route.snapshot()
    for key in ["title","text","hint","kicker"]:
        if p.has(key):result[key]=expand(p[key])
    return result
