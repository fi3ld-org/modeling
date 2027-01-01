extends RefCounted

# Each frame goes straight into its own slot. Hold one bounded sheet, not a
# list of full viewport images or a second set of already scaled tiles.
const Observation=preload("res://observation.gd")
const Framing=preload("res://framing.gd")
const Take=preload("res://take.gd")
const MAX_BYTES:=1572864

class Sheet:
    var total:int
    var size:=Vector2i.ZERO
    var tile:=Vector2i.ZERO
    var grid:=Vector2i.ONE
    var image:Image
    var count:=0
    var poses:=[]

    func _init(length:int)->void:
        total=length

    func cell(index:int)->Vector2i:
        return Vector2i(index%grid.x,index/grid.x)

    func region(index:int)->Image:
        if total==1:return image
        return image.get_region(Rect2i(tile*cell(index),tile))

    func canvas(dimensions:Vector2i,format:int)->Image:
        var extent:=dimensions*grid
        var output:=Image.create_empty(extent.x,extent.y,false,format)
        if total<grid.x*grid.y:output.fill(Color.BLACK)
        return output

# Validate all shots before entering even the first scene. A fit's actual
# visibility and drawable geometry are only known at its evaluated pose.
static func valid_shots(stage,command:Dictionary)->bool:
    if command.get("op")!="frame" or not stage.pack.has("scenes"):return false
    for key in command:
        if key not in ["op","id","shots","width","encoding","pass","span"]:return false
    if not Take.valid_frame(command):return false
    if command.has("span") and command.get("pass")!="depth":return false
    var shots=command.get("shots")
    if not shots is Array:return false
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

# Quantize the long edge of a single frame first. The sheet may be
# limited by its rows even when the viewport is landscape. A later
# request for that tile's long edge must produce the same two dimensions.
static func tile_size(size:Vector2i,grid:Vector2i,width:int)->Vector2i:
    var extent:=size*grid
    var edge:=maxi(extent.x,extent.y)
    if edge<=width:return size
    var side:=maxi(size.x,size.y)
    var budget:=maxi(1,side*width/edge)
    return Vector2i(maxi(1,size.x*budget/side),maxi(1,size.y*budget/side))

static func append(sheet:Sheet,shot:Image,width:int)->bool:
    if not shot or shot.is_empty() or sheet.count>=sheet.total:return false
    if not sheet.count:
        sheet.size=shot.get_size()
        sheet.grid=layout(sheet.size,sheet.total)
        sheet.tile=tile_size(sheet.size,sheet.grid,width)
        if sheet.total>1:sheet.image=sheet.canvas(sheet.tile,shot.get_format())
    if shot.get_size()!=sheet.size:return false
    if sheet.tile!=sheet.size:shot.resize(sheet.tile.x,sheet.tile.y,Image.INTERPOLATE_LANCZOS)
    if sheet.total==1:sheet.image=shot
    else:
        if shot.get_format()!=sheet.image.get_format():return false
        sheet.image.blit_rect(shot,Rect2i(Vector2i.ZERO,sheet.tile),sheet.tile*sheet.cell(sheet.count))
    sheet.count+=1
    return true

# Resample each tile independently from the first sheet. Filtering the whole
# sheet would mix neighboring views at the borders. Repeated retries must
# never resample the previous attempt's already reduced pixels.
static func reduced(sheet:Sheet,tile:Vector2i)->Image:
    if sheet.total==1:
        var image:=sheet.image.get_region(Rect2i(Vector2i.ZERO,sheet.tile))
        image.resize(tile.x,tile.y,Image.INTERPOLATE_LANCZOS)
        return image
    var output:=sheet.canvas(tile,sheet.image.get_format())
    for i in sheet.total:
        var region:=sheet.region(i)
        region.resize(tile.x,tile.y,Image.INTERPOLATE_LANCZOS)
        output.blit_rect(region,Rect2i(Vector2i.ZERO,tile),tile*sheet.cell(i))
    return output

static func encode(sheet:Sheet,png:bool)->Dictionary:
    var output:=sheet.image
    var tile:=sheet.tile
    var quality:=0.92
    for attempt in 4:
        var bytes:=output.save_png_to_buffer() if png else output.save_jpg_to_buffer(quality)
        if bytes.is_empty():return {}
        if bytes.size()<=MAX_BYTES:
            sheet.image=output
            sheet.tile=tile
            return {"mime":"image/png" if png else "image/jpeg","base64":Marshalls.raw_to_base64(bytes),
                "width":output.get_width(),"height":output.get_height()}
        if attempt==3:break
        var fraction:=float(MAX_BYTES)/bytes.size()
        bytes.clear()
        # A modest JPEG adjustment often preserves every pixel. Skip a
        # second full-size encode when the first is far over budget.
        if not png and sheet.total>1 and attempt==0 and fraction>=0.5:
            quality=clampf(0.91-0.31*(1.0-fraction),0.82,0.90)
            continue
        var ratio:=sqrt(fraction)*(0.95 if attempt<2 else 0.80)
        if attempt==2:
            # Filtering can increase the entropy of an indexed-looking PNG.
            # Leave room for scanlines and headers even if the last attempt
            # compresses no better than raw RGBA.
            ratio=minf(ratio,sqrt(0.96*MAX_BYTES/(4.0*output.get_size().x*output.get_size().y)))
        tile=tile_size(sheet.size,Vector2i.ONE,maxi(1,floori(maxi(tile.x,tile.y)*ratio)))
        output=null
        output=reduced(sheet,tile)
    return {}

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
    var settings:=Observation.begin_pass(stage,command.get("pass","beauty"),
        float(command.get("span",100)),command.get("focus",""))
    if "game_ui" in stage and stage.game_ui and stage.game_ui.visible and (
        not settings.is_empty() or command.has("shots") or command.has("fit") or command.has("turntable")):
        settings.overlay=stage.game_ui
        stage.game_ui.visible=false
    return settings

static func collect(sheet:Sheet,stage,command:Dictionary,shot:Image,tick:=-1)->bool:
    if not append(sheet,shot,command.get("width",1080)):return false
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
    if sheet.count!=sheet.total:return {"error":"Viewport unavailable or resized. Request a new frame."}
    state.passName=command.get("pass","beauty")
    state.frame=encode(sheet,command.get("encoding","jpg")=="png")
    if state.frame.is_empty():return {"error":"The requested image could not be encoded."}
    if sheet.total>1:
        state.sheet={"columns":sheet.grid.x,"rows":sheet.grid.y,"tile":[sheet.tile.x,sheet.tile.y],
            "poses":sheet.poses}
        if not command.has("shots"):state.sheet.nodes=command.get("nodes",[])
    if state.passName=="mask":
        if sheet.total==1:state.silhouette=Observation.silhouette(sheet.image)
        else:
            for i in sheet.total:sheet.poses[i].silhouette=Observation.silhouette(sheet.region(i))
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
