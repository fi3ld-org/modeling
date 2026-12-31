extends RefCounted

# One bounded viewport image for one pose, a timeline, or an orbit. Resize each
# tile before moving to the next pose, so only one full render is ever retained.
const Observation=preload("res://observation.gd")
const MAX_BYTES:=1572864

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

static func take(stage,command:Dictionary)->Dictionary:
    var times:Array=command.get("times",[])
    var orbit:=int(command.get("turntable",0))
    var total:=maxi(1,maxi(times.size(),orbit))
    var limit:=int(command.get("width",1080))
    var camera:Camera3D=stage.camera
    var eye:=camera.position
    var target:Vector3=stage.pivot
    var keys:Array=command.get("nodes",[])
    var viewport:=camera.get_viewport()
    var images:Array[Image]=[]
    var poses:=[]
    var tile:=Vector2i.ZERO
    var grid:=Vector2i.ONE
    var state:={}
    var pass_type:String=command.get("pass","beauty")
    var overrides:=Observation.begin_pass(stage,pass_type,float(command.get("span",100)),command.get("focus",""))
    var size:=Vector2i.ZERO
    for i in total:
        if not times.is_empty():stage.set_clock(float(times[i]))
        if orbit:stage.face(target+(eye-target).rotated(Vector3.UP,TAU*i/orbit),target)
        await RenderingServer.frame_post_draw
        var shot:=viewport.get_texture().get_image()
        if shot==null or shot.is_empty():break
        if not i:
            size=shot.get_size()
            grid=layout(size,total)
            var extent:=size*grid
            var factor:=minf(1.0,float(limit)/maxi(extent.x,extent.y))
            tile=Vector2i(maxi(1,int(size.x*factor)),maxi(1,int(size.y*factor)))
        if shot.get_size()!=size:break
        if tile!=size:shot.resize(tile.x,tile.y,Image.INTERPOLATE_LANCZOS)
        images.append(shot)
        if total>1:poses.append(pose(stage,keys))
        if (orbit and i==0) or (not orbit and i==total-1):
            state=Observation.snapshot(stage,keys)
            if command.has("pixel"):state.hit=Observation.pick(stage,command.pixel)
    if orbit:stage.face(eye,target)
    Observation.end_pass(overrides)
    if images.size()!=total:return {"error":"Viewport unavailable or resized. Request a new frame."}
    state.passName=pass_type
    state.frame=encode(images,grid,command.get("encoding","jpg")=="png")
    if state.frame.is_empty():return {"error":"The requested image could not be encoded."}
    if total>1:
        var final_size:=images[0].get_size()
        state.sheet={"columns":grid.x,"rows":grid.y,"tile":[final_size.x,final_size.y],"nodes":keys,"poses":poses}
    if pass_type=="mask":
        if total==1:state.silhouette=Observation.silhouette(images[0])
        else:
            for i in total:poses[i].silhouette=Observation.silhouette(images[i])
    return state
