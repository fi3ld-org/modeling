extends RefCounted

# A route lives on one story page. Check after movement, in fixed time, never
# from an animation or a UI redraw. A replay uses the same goal tests.
var config:Dictionary
var timed:=false
var seconds:=0.0
var completed:=0
var collected:=0
var stop:Dictionary
var target:Vector3
var distance:=0.0
var waiting:=0.0
var too_fast:=false
var previous:Vector3
var pickups:={}
var reset_visible:={}
var impact_wait:=0.0
var flash:=0.0
var gain:=0.0
var notice:=""
var recovery:Transform3D
var last_reset:=0
var original_start:Transform3D
var express_ready:=false
var express_count:=0
var cooldown:=0.0
var prop:Node3D
var prop_transform:Transform3D
var prop_visible:=false
var launch:Vector3
var recipient:=""
var flight:=0.0
var arrival:={}
var map_lines:=[]
var map_bounds:=Rect2()

func _init(host,cfg:Dictionary)->void:
    config=cfg
    timed=cfg.has("seconds")
    seconds=cfg.get("seconds",0.0)
    recovery=host.game.subject.transform
    if config.has("startAt"):
        original_start=host.game.start
        var anchor:Transform3D=host.transform_for(config.startAt)
        var heading:=anchor.basis.orthonormalized().get_euler().y
        recovery=checkpoint(anchor.origin,heading)
        host.game.start=recovery
        place(host)
    if config.has("transfer"):
        prop=host.parts[config.transfer.node]
        prop_transform=prop.transform
        prop_visible=prop.visible
        prop.visible=false
    previous=host.game.actor.position
    last_reset=host.game.resets
    for id in config.get("pickups",{}).get("nodes",[]):
        var item:Node3D=host.parts[id]
        pickups[id]=item
        reset_visible[id]=item.visible
        item.visible=true
    for road in config.get("roads",[]):
        var line:=PackedVector2Array()
        for point in road:
            var at:=Vector2(point[0],point[1])
            if line.is_empty() and map_lines.is_empty():map_bounds.position=at
            else:map_bounds=map_bounds.expand(at)
            line.append(at)
        map_lines.append(line)
    locate(host)

func close(host)->void:
    for id in reset_visible:host.parts[id].visible=reset_visible[id]
    if config.has("startAt"):host.game.start=original_start
    if prop:
        prop.visible=prop_visible
        prop.transform=prop_transform

func transfer(host)->void:
    recipient=stop.recipient
    # The next target can become active before this flight is over.
    arrival=stop.get("setOnArrival",{})
    flight=0.0
    launch=host.transform_for(config.transfer["from"]).origin
    prop.global_position=launch
    prop.visible=true

func land(host)->void:
    recipient=""
    prop.visible=false
    if not arrival.is_empty():
        host.story.effect({"set":arrival},reset_visible)
        arrival={}

func animate_transfer(host,dt:float)->void:
    flight+=dt
    var duration:float=config.transfer.duration
    if flight+0.000001>=duration:
        land(host)
        return
    var t:=flight/duration
    var end:Vector3=host.transform_for(recipient).origin
    prop.global_position=launch.lerp(end,t)+Vector3.UP*(4.0*t*(1.0-t)*config.transfer.height)

func locate(host)->void:
    stop=config.stops[completed]
    target=host.transform_for(stop.node).origin
    distance=host.game.actor.position.distance_to(target)
    express_ready=config.has("express") and recipient.is_empty() and cooldown<=0.000001 and distance<=config.express.radius

func award(host,item:Dictionary,what:String)->void:
    gain=item.get("seconds",0)
    var sound:String=item.get("sound","")
    if what=="express":
        express_count+=1
        gain+=config.express.get("seconds",0)
        sound=config.express.get("sound",sound)
    if not sound.is_empty():host.bank.play(sound)
    seconds+=gain
    flash=1.0
    notice=what

func checkpoint(at:Vector3,heading:float)->Transform3D:
    var basis:=Basis(Vector3.UP,heading)
    if config.has("startAt"):basis=basis*Basis.from_scale(original_start.basis.get_scale())
    return Transform3D(basis,at)

func place(host)->void:
    host.game.relocate(recovery,config.has("startAt"))
    host.view_input.trailing=false
    waiting=0
    previous=recovery.origin
    too_fast=false

func recover(host)->void:
    if completed==config.stops.size():return
    if not recipient.is_empty():land(host)
    place(host)
    locate(host)
    host.finish_pose()
    host.track_camera(0)
    if timed:seconds=maxf(0,seconds-2.0)
    notice="reset"
    flash=1
    gain=-2.0 if timed else 0.0

func inside(center:Vector3,radius:float,now:Vector3,sweep:bool)->bool:
    if center.distance_squared_to(now)<=radius*radius:return true
    if not sweep:return false
    var path:=now-previous
    if path.length_squared()<0.000001:return false
    var t:=clampf((center-previous).dot(path)/path.length_squared(),0.0,1.0)
    return center.distance_squared_to(previous+t*path)<=radius*radius

func tick(host,dt:float,action:bool)->String:
    var g=host.game
    var pos:Vector3=g.actor.position
    flash=maxf(0.0,flash-dt*1.35)
    cooldown=maxf(0.0,cooldown-dt)
    if not recipient.is_empty():
        animate_transfer(host,dt)
        # The last stop is already credited. Finish its arc without risking a timeout.
        if completed==config.stops.size():
            distance=pos.distance_to(target)
            return config.finish if recipient.is_empty() else ""
    if g.resets!=last_reset:
        express_ready=false
        last_reset=g.resets
        previous=pos
    if timed:seconds=maxf(0.0,seconds-dt)
    impact_wait=maxf(0.0,impact_wait-dt)
    if g.drive and config.has("impactSeconds") and impact_wait<=0.0 and g.drive.impact>0.38:
        impact_wait=1.0
        gain=-float(config.impactSeconds)
        seconds=maxf(0.0,seconds+gain)
        notice="hit"
        flash=1.0
    if timed and seconds<=0.000001:
        if not recipient.is_empty():land(host)
        return config.timeout
    if not pickups.is_empty():
        var p:Dictionary=config.pickups
        for id in pickups.keys():
            if inside(pickups[id].global_position,p.get("radius",1.3),pos,true):
                pickups[id].visible=false
                pickups.erase(id)
                collected+=1
                award(host,p,"pickup")
    # Movement runs before the route. Honor an action on the final lit
    # frame as well as an action just entering the zone.
    var offered:=express_ready
    locate(host)
    var hold:float=stop.get("hold",0.0)
    var fast:bool=g.velocity.length()>stop.get("maxSpeed",INF)
    var reached:=inside(target,stop.get("radius",2.0),pos,hold<=0.0)
    too_fast=fast and distance<=stop.get("radius",2.0)*1.75
    previous=pos
    if not recipient.is_empty():return ""
    var express:=action and (offered or express_ready)
    if action and config.has("express") and cooldown<=0.000001:
        cooldown=0.35
        express_ready=false
    if not express:
        if not reached or fast:
            waiting=0.0
            return ""
        waiting+=dt
        if waiting+0.000001<hold:return ""
    completed+=1
    award(host,stop,"express" if express else "stop")
    if stop.has("recipient"):transfer(host)
    if stop.has("set"):host.story.effect({"set":stop["set"]},reset_visible)
    waiting=0.0
    too_fast=false
    express_ready=false
    if completed==config.stops.size():return config.finish if recipient.is_empty() else ""
    recovery=checkpoint(pos,g.subject.rotation.y)
    locate(host)
    return ""

func results(facts:Dictionary,variables:Dictionary)->void:
    var totals:={"completed":completed,"remaining":maxi(0,ceili(seconds-0.000001)),"collected":collected}
    if config.get("express",{}).has("result"):
        var result:String=config.express.result
        facts[result]=mini(int(variables[result].max),express_count)
    for key in totals:
        if config.has(key):
            var name:String=config[key]
            facts[name]=mini(int(variables[name].max),totals[key])

func snapshot()->Dictionary:
    var out:={"node":stop.node,"label":stop.label,"target":[target.x,target.y,target.z],
        "distance":distance,"completed":completed,"total":config.stops.size(),"waiting":waiting,
        "tooFast":too_fast,"collected":collected}
    if timed:out.seconds=seconds
    if config.has("express"):
        out.expressReady=express_ready
        out.expressCount=express_count
    return out
