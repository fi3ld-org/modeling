extends RefCounted

# One bounded image for a pose, timeline, orbit, replay or shot list. Resize each
# tile before moving to the next pose, so only one full render is ever retained.
const Observation=preload("res://observation.gd")
const Framing=preload("res://framing.gd")
const Take=preload("res://take.gd")
const MAX_BYTES:=1572864

class Sheet:
    var total:int
    var size:=Vector2i.ZERO
    var tile:=Vector2i.ZERO
    var grid:=Vector2i.ONE
    var images:Array[Image]=[]
    var poses:=[]

    func _init(count:int)->void:
        total=count

# Validate all shots before entering even the first scene. A fit's actual
# visibility and drawable geometry are only known at its evaluated pose.
static func valid_shots(stage,command:Dictionary)->bool:
    if command.get("op")!="frame" or not stage.pack.has("scenes"):return false
    for key in command:
        if key not in ["op","id","shots","width","encoding","pass","span"]:return false
    if not Take.valid_frame(command):return false
    if command.has("span") and command.get("pass")!="depth":return false
    var shots=command.get("shots")
    if not shots is Array or shots.size()<2 or shots.size()>8:return false
    for shot in shots:
        if not shot is Dictionary or not shot.get("scene") is String:return false
        if not stage.pack.scenes.has(shot.scene):return false
        for key in shot:
            if key not in ["scene","time","fit","position","target","pixel","nodes"]:return false
        if not Take.valid_frame(shot):return false
        if shot.has("fit") and (shot.has("position") or not Framing.valid_fit(shot.fit)):return false
        var nodes=shot.get("nodes",[])
        if not nodes is Array or nodes.size()>8:return false
        for name in nodes:
            if not Framing.valid_path(name):return false
    return true

static func layout(size:Vector2i,total:int)->Vector2i:
    var best:=Vector2i.ONE
    var best_edge:=INF
    for cols in range(1,total+1):
        var rows:=ceili(float(total)/cols)
        var edge:=maxf(float(cols)*size.x,float(rows)*size.y)
        if edge<best_edge or (edge==best_edge and cols*rows<best.x*best.y):
            best_edge=edge
            best=Vector2i(cols,rows)
    return best

static func combined(images:Array[Image],grid:Vector2i)->Image:
    if images.size()==1:return images[0]
    var tile:=images[0].get_size()
    var extent:=tile*grid
    var output:=Image.create_empty(extent.x,extent.y,false,images[0].get_format())
    output.fill(Color(0,0,0))
    for i in images.size():
        output.blit_rect(images[i],Rect2i(Vector2i.ZERO,tile),tile*Vector2i(i%grid.x,i/grid.x))
    return output

static func encode(images:Array[Image],grid:Vector2i,png:bool)->Dictionary:
    var output:=combined(images,grid)
    var bytes:=output.save_png_to_buffer() if png else output.save_jpg_to_buffer(0.92)
    if bytes.size()>MAX_BYTES:
        # Keep the requested format and exact tile boundaries. Report the true
        # dimensions and measure masks only after the final downsample.
        var ratio:=minf(0.85,sqrt(float(MAX_BYTES)/float(bytes.size()))*0.91)
        var size:=images[0].get_size()
        for attempt in 3:
            size=Vector2i(maxi(1,floori(size.x*ratio)),maxi(1,floori(size.y*ratio)))
            for image in images:image.resize(size.x,size.y,Image.INTERPOLATE_LANCZOS)
            output=combined(images,grid)
            bytes=output.save_png_to_buffer() if png else output.save_jpg_to_buffer(0.92)
            if bytes.size()<=MAX_BYTES:break
            ratio=0.65
    if bytes.size()==0 or bytes.size()>MAX_BYTES:return {}
    return {"mime":"image/png" if png else "image/jpeg","base64":Marshalls.raw_to_base64(bytes),
        "width":output.get_width(),"height":output.get_height()}

static func pose(stage,keys:Array)->Dictionary:
    var camera:Camera3D=stage.camera
    var viewport:=camera.get_viewport().get_visible_rect().size
    var points:=[]
    for key in keys:
        if not stage.spec.has(key):
            points.append(null)
            continue
        var item:=Observation.info(stage,key,false)
        var point:={"position":item.position,"visible":item.visible,"inFrame":item.centerInFrustum}
        if item.has("pixel"):
            point.uv=[item.pixel[0]/viewport.x,item.pixel[1]/viewport.y]
        points.append(point)
    return {"time":stage.elapsed,"eye":Observation.array(camera.position),
        "target":Observation.array(stage.pivot),"points":points}

static func begin_pass(stage,command:Dictionary)->Dictionary:
    return Observation.begin_pass(stage,command.get("pass","beauty"),
        float(command.get("span",100)),command.get("focus",""))

static func collect(sheet:Sheet,stage,command:Dictionary,shot:Image,tick:=-1)->bool:
    if not shot or shot.is_empty():return false
    if sheet.images.is_empty():
        sheet.size=shot.get_size()
        sheet.grid=layout(sheet.size,sheet.total)
        var extent:=sheet.size*sheet.grid
        var factor:=minf(1.0,float(command.get("width",1080))/maxi(extent.x,extent.y))
        sheet.tile=Vector2i(maxi(1,int(sheet.size.x*factor)),maxi(1,int(sheet.size.y*factor)))
    if shot.get_size()!=sheet.size:return false
    if sheet.tile!=sheet.size:shot.resize(sheet.tile.x,sheet.tile.y,Image.INTERPOLATE_LANCZOS)
    sheet.images.append(shot)
    if sheet.total>1:
        var view:Dictionary=command.shots[sheet.poses.size()] if command.has("shots") else command
        var sample:=pose(stage,view.get("nodes",[]))
        if tick>=0:
            sample.tick=tick
            sample.scene=stage.scene_id
        elif command.has("shots"):
            sample.scene=stage.scene_id
            if view.has("nodes"):sample.nodes=view.nodes
            if view.has("pixel"):sample.hit=Observation.pick(stage,view.pixel)
        sheet.poses.append(sample)
    return true

static func finish(sheet:Sheet,command:Dictionary,state:Dictionary)->Dictionary:
    if sheet.images.size()!=sheet.total:return {"error":"Viewport unavailable or resized. Request a new frame."}
    state.passName=command.get("pass","beauty")
    state.frame=encode(sheet.images,sheet.grid,command.get("encoding","jpg")=="png")
    if state.frame.is_empty():return {"error":"The requested image could not be encoded."}
    if sheet.total>1:
        var final_size:=sheet.images[0].get_size()
        state.sheet={"columns":sheet.grid.x,"rows":sheet.grid.y,"tile":[final_size.x,final_size.y],
            "poses":sheet.poses}
        if not command.has("shots"):state.sheet.nodes=command.get("nodes",[])
    if state.passName=="mask":
        if sheet.total==1:state.silhouette=Observation.silhouette(sheet.images[0])
        else:
            for i in sheet.total:sheet.poses[i].silhouette=Observation.silhouette(sheet.images[i])
    return state

static func shot_list(stage,command:Dictionary)->Dictionary:
    var sheet:=Sheet.new(command.shots.size())
    for i in sheet.total:
        var view:Dictionary=command.shots[i]
        # Always reset the first scene, including live physics and cues. A
        # consecutive view of the same frozen scene needs only a new pose.
        if i==0 or stage.scene_id!=view.scene:stage.enter(view.scene,false)
        var time:=float(view.get("time",0))
        if stage.elapsed!=time:stage.set_clock(time)
        var framing:Framing
        if view.has("fit"):
            framing=Framing.new()
            if not framing.apply(stage,view.fit,1):
                return {"error":"Shot %d. %s"%[i+1,framing.reason]}
        elif view.has("position"):
            framing=Framing.new()
            framing.save(stage)
            stage.face(stage.Geometry.vec(view.position),stage.Geometry.vec(view.target))
        var overrides:=begin_pass(stage,command)
        await RenderingServer.frame_post_draw
        var image:Image=stage.viewport_image()
        Observation.end_pass(overrides)
        var captured:=collect(sheet,stage,command,image)
        if framing:
            if captured and view.has("fit"):sheet.poses.back().fit=framing.result
            framing.restore(stage)
        if not captured:return {"error":"Viewport unavailable or resized. Request a new frame."}
    var last:Dictionary=command.shots.back()
    return finish(sheet,command,Observation.snapshot(stage,last.get("nodes",[])))

static func take(stage,command:Dictionary)->Dictionary:
    if command.has("shots"):return await shot_list(stage,command)
    var times:Array=command.get("times",[])
    var orbit:=int(command.get("turntable",0))
    var total:=maxi(1,maxi(times.size(),orbit))
    var sheet:=Sheet.new(total)
    var camera:Camera3D=stage.camera
    var framing:Framing
    if command.has("fit"):
        framing=Framing.new()
        if not framing.apply(stage,command.fit,total):
            return {"error":framing.reason}
    var eye:=camera.position
    var target:Vector3=stage.pivot
    var state:={}
    var overrides:=begin_pass(stage,command)
    for i in total:
        if not times.is_empty():stage.set_clock(float(times[i]))
        if orbit:stage.face(target+(eye-target).rotated(Vector3.UP,TAU*i/orbit),target)
        await RenderingServer.frame_post_draw
        if not collect(sheet,stage,command,stage.viewport_image()):break
        if (orbit and i==0) or (not orbit and i==total-1):
            state=Observation.snapshot(stage,command.get("nodes",[]))
            if command.has("pixel"):state.hit=Observation.pick(stage,command.pixel)
            if command.has("pixels"):state.hits=Observation.picks(stage,command.pixels)
    if framing:
        state.fit=framing.result
        framing.restore(stage)
    elif orbit:stage.face(eye,target)
    Observation.end_pass(overrides)
    return finish(sheet,command,state)
