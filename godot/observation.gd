extends RefCounted

const Geometry=preload("res://mesh.gd")
const Film=preload("res://film.gd")
const DEBUG = """
shader_type spatial;
render_mode unshaded, cull_disabled;
uniform int mode;
uniform float span;
uniform float selected;
uniform int index;
uniform ivec2 selected_bits;
varying float tint;
void vertex(){
    if(index>=0){
        tint=INSTANCE_ID==index?1.:0.;
    }else if(selected_bits.x!=0 || selected_bits.y!=0){
        int bits=INSTANCE_ID<16?selected_bits.x:selected_bits.y;
        tint=float((bits>>(INSTANCE_ID%16))&1);
    }else{
        tint=selected;
    }
}
void fragment(){
    vec3 n=normalize(NORMAL);
    float d=clamp(-VERTEX.z/span,0.,1.);
    float shade=dot(n,normalize(vec3(.4,.8,.55)))*.38+.55;
    ALBEDO=mode==1?vec3(1.-d):mode==2?(n*.5+.5):mode==3?vec3(tint):vec3(shade);
}
"""

static func array(v:Vector3)->Array:
    return [v.x,v.y,v.z]

static func local_bounds(stage,key:String)->AABB:
    if stage.skins.instances.has(key):return stage.skins.instances[key].bounds()
    return stage.meshes[stage.spec[key].mesh].get_aabb()

static func part_visible(stage,key:String)->bool:
    if stage.skins.instances.has(key):return stage.skins.instances[key].visual.is_visible_in_tree()
    var parent:Node3D=stage.parts.get(stage.spec[key].get("parent",""),stage.container)
    var item:Node3D=stage.parts.get(key,parent)
    return item.is_visible_in_tree()

static func info(stage,key:String,include_bounds:=true)->Dictionary:
    var n:Dictionary=stage.spec[key]
    var t:Transform3D=stage.transform_for(key)
    var target=stage.parts.get(key)
    var p:=t.origin
    var camera:Camera3D=stage.camera
    var on_screen:=camera.is_position_in_frustum(p)
    var item:Dictionary={"id":key,"position":array(p),"rotation":array(t.basis.orthonormalized().get_euler()),"distance":camera.position.distance_to(p),"centerInFrustum":on_screen}
    if not camera.is_position_behind(p):
        var pixel:=camera.unproject_position(p)
        item.pixel=[pixel.x,pixel.y]
    item.visible=part_visible(stage,key)
    if stage.skins.instances.has(key):stage.skins.instances[key].describe(item)
    if include_bounds and n.has("mesh"):
        var bounds:AABB=t*local_bounds(stage,key)
        item.mesh=n.mesh
        item.aabb={"min":array(bounds.position),"max":array(bounds.end)}
        if n.has("material"):item.material=n.material
        var rect:=Rect2()
        var count:=0
        for corner in 8:
            var point:=bounds.get_endpoint(corner)
            if camera.is_position_behind(point):continue
            var xy:=camera.unproject_position(point)
            if count==0:rect=Rect2(xy,Vector2.ZERO)
            else:rect=rect.expand(xy)
            count+=1
        if count>0:
            var clipped:=rect.intersection(camera.get_viewport().get_visible_rect())
            item.visibleBoundsPx=[clipped.position.x,clipped.position.y,clipped.size.x,clipped.size.y]
    if target is RigidBody3D:
        item.velocity=array(target.get_meta("momentum",target.linear_velocity) if target.freeze else target.linear_velocity)
        item.sleeping=target.sleeping
    return item

# Hit the evaluated triangle buffers, including GPU-instanced leaves. This
# samples geometry, independent of collision shapes, opacity and vertex shaders.
static func pick(stage,pixel:Array)->Dictionary:
    return picks(stage,[pixel])[0]

# All rays see one pose. Look up visibility, transforms and broad-phase
# bounds once per instance, even in a dense instanced scene.
# When a page exposes a set of touch surfaces, these are the only meshes
# considered. In particular, picking a dial through a glass cover is possible.
static func picks(stage,pixels:Array,surfaces:Dictionary={})->Array:
    var camera:Camera3D=stage.camera
    var size:=camera.get_viewport().get_visible_rect().size
    var origins:=PackedVector3Array()
    var directions:=PackedVector3Array()
    var nearest:=PackedFloat64Array()
    var hits:=[]
    for pixel in pixels:
        var screen:=Vector2(pixel[0],pixel[1])*size
        origins.append(camera.project_ray_origin(screen))
        directions.append(camera.project_ray_normal(screen))
        nearest.append(INF)
        hits.append({})
    for key in stage.spec if surfaces.is_empty() else surfaces:
        var part:Dictionary=stage.spec[key]
        if not part.has("mesh") or not part_visible(stage,key):continue
        var transform:Transform3D=stage.transform_for(key)
        if absf(transform.basis.determinant())<1.0e-15:continue
        var local:=transform.affine_inverse()
        var deform=stage.skins.instances.get(key)
        var mesh:Mesh=stage.meshes[part.mesh]
        var bounds:=mesh.get_aabb().grow(0.00001)
        for i in pixels.size():
            var origin:=origins[i]
            var start:=local*origin
            var ray:=(local.basis*directions[i]).normalized()
            var hit:Dictionary
            if deform:
                hit=deform.intersect(start,ray)
            else:
                if bounds.intersects_ray(start,ray)==null:continue
                if not stage.pickers.has(part.mesh):
                    stage.pickers[part.mesh]=mesh.generate_triangle_mesh()
                var picker:TriangleMesh=stage.pickers[part.mesh]
                if not picker:continue
                hit=picker.intersect_ray(start,ray)
            if hit.is_empty():continue
            var point:Vector3=transform*hit.position
            var distance:=point.distance_to(origin)
            var depth:float=-camera.global_basis.z.dot(point-camera.global_position)
            if distance>=nearest[i] or depth<camera.near or depth>camera.far:continue
            nearest[i]=distance
            var normal:Vector3=(local.basis.transposed()*hit.normal).normalized()
            var result:={"node":key,"mesh":part.mesh,"triangle":hit.face_index,
                "distance":distance,"point":array(point),"normal":array(normal),
                "localPoint":array(hit.position),"localOrigin":array(start),"localDirection":array(ray)}
            if part.has("material"):result.material=part.material
            if deform:deform.source_point(hit,result)
            hits[i]=result
    return hits

static func snapshot(stage, requested:Array)->Dictionary:
    var camera:Camera3D=stage.camera
    var size:=camera.get_viewport().get_visible_rect().size
    # Performance's global counters can still describe the previous scene
    # at frame_post_draw. Read the viewport that actually supplied the image.
    var rid:=camera.get_viewport().get_viewport_rid()
    var visible:=RenderingServer.VIEWPORT_RENDER_INFO_TYPE_VISIBLE
    var shadow:=RenderingServer.VIEWPORT_RENDER_INFO_TYPE_SHADOW
    var calls:=RenderingServer.VIEWPORT_RENDER_INFO_DRAW_CALLS_IN_FRAME
    var faces:=RenderingServer.VIEWPORT_RENDER_INFO_PRIMITIVES_IN_FRAME
    var draws:=RenderingServer.viewport_get_render_info(rid,visible,calls)
    var shadows:=RenderingServer.viewport_get_render_info(rid,shadow,calls)
    var count:=RenderingServer.viewport_get_render_info(rid,visible,faces)+RenderingServer.viewport_get_render_info(rid,shadow,faces)
    var ms:Array=stage.frame_ms.duplicate()
    ms.sort()
    var data:={"scene":stage.scene_id,"time":stage.elapsed,"playing":stage.play,
        "reused":stage.reused,"parts":stage.spec.size(),"meshes":stage.meshes.size(),
        "batches":stage.batches,"batchedParts":stage.batched_parts,"completed":stage.finished,
        "triggers":stage.triggered,"history":stage.last_scenes,"contacts":stage.contact_log,
        "camera":{"position":array(camera.position),"target":array(stage.pivot),"viewport":[size.x,size.y],"fov":camera.fov},
        "render":{"fps":Engine.get_frames_per_second(),"drawCalls":draws+shadows,
            "presented":Engine.get_frames_drawn(),
            "shadowDraws":shadows,"primitives":count,
            "videoBytes":Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED),
            "frames":ms.size(),"medianMs":ms[ms.size()/2] if ms.size() else 0,
            "p95Ms":ms[floori(ms.size()*0.95)] if ms.size() else 0}}
    var take:Dictionary=stage.take_info()
    if not take.is_empty():data.take=take
    if stage.story:data.story=stage.story.snapshot()
    if stage.game:
        data.player={"id":stage.game.config.player,"position":array(stage.game.subject.global_position),
            "travel":stage.game.travel,"stride":stage.game.stride,"airborne":stage.game.airborne,
            "velocity":array(stage.game.velocity),"grounded":stage.game.grounded,"resets":stage.game.resets}
        if stage.game.drive:data.player.drive=stage.game.drive.snapshot()
    var objects:=[]
    for key in requested.slice(0,32):
        if stage.spec.has(key):objects.append(info(stage,key))
        else:objects.append({"id":key,"missing":true})
    data.objects=objects
    if requested.size()==2 and stage.spec.has(requested[0]) and stage.spec.has(requested[1]):
        var a:Transform3D=stage.transform_for(requested[0])
        var b:Transform3D=stage.transform_for(requested[1])
        data.distance=a.origin.distance_to(b.origin)
        var na:Dictionary=stage.spec[requested[0]]
        var nb:Dictionary=stage.spec[requested[1]]
        if na.has("mesh") and nb.has("mesh"):
            var first:AABB=a*local_bounds(stage,requested[0])
            var second:AABB=b*local_bounds(stage,requested[1])
            data.boundsIntersect=first.intersects(second)
    return data

# Compiled instances arrive parent first. Parent links also include siblings
# attached with "parent" whose IDs do not share their owner's path.
static func scope(stage,focus:String)->Dictionary:
    var selected:={}
    if focus.is_empty():return selected
    for key in stage.spec:
        if key==focus or key.begins_with(focus+"@") or selected.has(stage.spec[key].get("parent","")):
            selected[key]=true
    return selected

# A mixed batch's GPU slots need not match authoring order or numeric suffixes.
# Two 16-bit words cover Geometry.BATCH_LIMIT, including noncontiguous matches.
static func batch_mask(ids:PackedStringArray,selection:Dictionary,mats:Array)->ShaderMaterial:
    var bits := Vector2i.ZERO
    var selected := 0
    for i in ids.size():
        if not selection.has(ids[i]): continue
        if i < 16: bits.x |= 1 << i
        else: bits.y |= 1 << (i-16)
        selected += 1
    if selected == 0: return mats[0]
    if selected == ids.size(): return mats[1]
    var mixed:ShaderMaterial = mats[0].duplicate()
    mixed.set_shader_parameter("selected_bits",bits)
    return mixed

# Hold the camera and pause simulation for all auxiliary passes. A black
# background and linear tonemapping give the mask a stable zero point.
static func begin_pass(stage,kind:String,span:float,focus:String)->Dictionary:
    var mode:=["beauty","depth","normals","mask","clay"].find(kind)
    if mode<1:return {}
    Film.enabled(stage.camera,false)
    stage.shafts.enabled(false)
    var saved:={"camera":stage.camera,"environment":stage.camera.environment,"shafts":stage.shafts,"overrides":[]}
    var blank:=Environment.new()
    blank.background_mode=Environment.BG_COLOR
    blank.background_color=Color.BLACK
    stage.camera.environment=blank
    var shader:=Shader.new()
    shader.code=DEBUG
    var mats:=[]
    for selected in [0.0,1.0]:
        var material:=ShaderMaterial.new()
        material.shader=shader
        material.set_shader_parameter("selected",selected)
        material.set_shader_parameter("index",-1)
        material.set_shader_parameter("selected_bits",Vector2i.ZERO)
        material.set_shader_parameter("mode",mode)
        material.set_shader_parameter("span",maxf(0.01,span))
        mats.append(material)
    var selection:=scope(stage,focus) if mode==3 else {}
    for draw in stage.container.find_children("*","GeometryInstance3D",true,false):
        saved.overrides.append([draw,draw.material_override])
        if mode!=3:
            draw.material_override=mats[0]
            continue
        if draw.has_meta("batch_ids"):
            draw.material_override=batch_mask(draw.get_meta("batch_ids"),selection,mats)
            continue
        var key:String=draw.get_meta("part",draw.get_parent().get_meta("part",""))
        if draw is MultiMeshInstance3D and focus.begins_with(key+"@") and stage.spec.has(focus):
            var single:ShaderMaterial=mats[0].duplicate()
            single.set_shader_parameter("index",int(focus.rsplit("@",true,1)[1]))
            draw.material_override=single
        else:
            var any_match:bool=selection.has(key) or (draw is MultiMeshInstance3D and selection.has(key+"@0"))
            draw.material_override=mats[1 if any_match else 0]
    return saved

static func end_pass(saved:Dictionary)->void:
    if saved.has("overlay") and is_instance_valid(saved.overlay):saved.overlay.visible=true
    if not saved.has("camera"):return
    Film.enabled(saved.camera,true)
    saved.shafts.enabled(true)
    saved.camera.environment=saved.environment
    for pair in saved.overrides:
        if is_instance_valid(pair[0]):pair[0].material_override=pair[1]

# Projected AABBs can include occluded or empty space. Measure actual silhouettes
# from one thresholded red channel in the returned frame's pixel coordinates.
static func silhouette(shot:Image)->Dictionary:
    var width:=shot.get_width()
    var height:=shot.get_height()
    var x0:=width
    var y0:=height
    var x1:=-1
    var y1:=-1
    var pixels:=0
    var sx:=0
    var sy:=0
    var data:=shot.get_data()
    var stride:=data.size()/(width*height)
    for y in height:
        var row:=y*width*stride
        for x in width:
            if data[row+x*stride]<128:continue
            pixels+=1
            sx+=x
            sy+=y
            x0=mini(x0,x)
            x1=maxi(x1,x)
            y0=mini(y0,y)
            y1=maxi(y1,y)
    if not pixels:return {"pixels":0,"fraction":0}
    return {"pixels":pixels,"fraction":float(pixels)/(width*height),
        "rect":[x0,y0,x1-x0+1,y1-y0+1],"centroid":[float(sx)/pixels,float(sy)/pixels]}
