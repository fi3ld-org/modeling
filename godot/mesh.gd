extends RefCounted

const Transfer=preload("res://transfer.gd")

const SkinSurface=preload("res://skin_surface.gd")
const LightBudget=preload("res://light_budget.gd")

static func vec(v: Array) -> Vector3:
    return Vector3(v[0],v[1],v[2])

static func vectors(data) -> PackedVector3Array:
    var raw:=Transfer.raw(data).to_float32_array()
    var out:=PackedVector3Array()
    out.resize(raw.size()/3)
    for i in out.size():
        out[i]=Vector3(raw[3*i],raw[3*i+1],raw[3*i+2])
    return out

static func build(data:Dictionary,arrays:Array=[]) -> ArrayMesh:
    var mesh:=ArrayMesh.new()
    arrays.resize(Mesh.ARRAY_MAX)
    arrays[Mesh.ARRAY_VERTEX]=vectors(data.vertices)
    arrays[Mesh.ARRAY_NORMAL]=vectors(data.normals)
    if data.has("tangents"):
        arrays[Mesh.ARRAY_TANGENT]=Transfer.raw(data.tangents).to_float32_array()
        mesh.set_meta("mapped",true)
    arrays[Mesh.ARRAY_INDEX]=Transfer.raw(data.indices).to_int32_array()
    var raw:=Transfer.raw(data.uv).to_float32_array()
    var uvs:=PackedVector2Array()
    uvs.resize(raw.size()/2)
    for i in uvs.size(): uvs[i]=Vector2(raw[i*2],raw[i*2+1])
    arrays[Mesh.ARRAY_TEX_UV]=uvs
    var levels:={}
    for level in data.get("levels",[]):
        levels[float(level.threshold)]=Transfer.raw(level.indices).to_int32_array()
    mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,arrays,[],levels)
    if not levels.is_empty():mesh.set_meta("levels",levels)
    if data.has("skin"):mesh.set_meta("skin",SkinSurface.new(arrays,data.skin))
    return mesh

static func collision(n:Dictionary,mesh:Mesh) -> CollisionShape3D:
    var b:Dictionary=n.body
    var bounds:=mesh.get_aabb() if mesh else AABB(Vector3(-0.5,-0.5,-0.5),Vector3.ONE)
    var size:=vec(b.size) if b.has("size") else bounds.size.max(Vector3.ONE*0.001)
    var collider:=CollisionShape3D.new()
    if not b.has("size"): collider.position=bounds.get_center()
    match b.shape:
        "sphere":
            collider.shape=SphereShape3D.new()
            collider.shape.radius=size.x*0.5
        "capsule":
            collider.shape=CapsuleShape3D.new()
            collider.shape.radius=size.x*0.5
            collider.shape.height=maxf(size.x,size.y)
        "convex":
            collider.position=Vector3.ZERO
            collider.shape=mesh.create_convex_shape(true,true)
        _:
            collider.shape=BoxShape3D.new()
            collider.shape.size=size
    return collider

static func transform_of(n:Dictionary) -> Transform3D:
    var t:=Transform3D.IDENTITY
    if n.has("rotation"): t.basis=Basis.from_euler(vec(n.rotation))
    if n.has("scale"): t.basis=t.basis*Basis.from_scale(vec(n.scale))
    if n.has("position"): t.origin=vec(n.position)
    return t

# Mixed batches use two 16-bit words to select parts in diagnostic renders.
# Nearby instances share a culling decision, even in a widely scattered model.
const CELL_SIZE := 16.0
const BATCH_LIMIT := 32

class Batch:
    var parent:String
    var mesh:String
    var material:String
    var repeat_id:String
    var frame:=Transform3D.IDENTITY
    var prototype:Mesh
    var instance_normals:=false
    var ids := PackedStringArray()
    var transforms:Array[Transform3D] = []

    func _init(root:String,n:Dictionary,source:String)->void:
        parent = root
        mesh = n.mesh
        material = n.get("material","")
        repeat_id = source

    # In 4.7.2 Compatibility the vertex shader first composes the MultiMesh
    # transform, then uses its inverse transpose if the draw node is marked
    # non-uniform. An exact factor of two keeps that flag set under a moving
    # uniform anchor. Cancel it on the left of each instance, origin included.
    # No vertex copies, extra shader or material variants are necessary.
    func prepare_instances()->void:
        frame.basis=Basis.from_scale(Vector3(1,2,1))
        for i in transforms.size():
            transforms[i]=transforms[i].scaled(Vector3(1,0.5,1))

    # Godot decides how to transform normals on the draw node. A stretch
    # present only in an instance can therefore light a curved surface as if
    # the instance were uniformly scaled. Keep the common stretch on the node.
    func prepare_frame()->bool:
        if transforms[0].basis.is_conformal():return true
        var first:=transforms[0]
        var length:=maxf(first.basis.x.length(),maxf(first.basis.y.length(),first.basis.z.length()))
        if length<=0.0:return false
        var basis:=first.basis.scaled(Vector3.ONE/length)
        if not basis.is_finite() or basis.determinant()<1.0e-6:return false
        var stretch:=Transform3D(basis,first.origin)
        var inverse:=stretch.affine_inverse()
        var local:Array[Transform3D]=[]
        for i in transforms.size():
            var relative:=inverse*transforms[i]
            if not relative.is_finite() or not relative.basis.is_conformal():return false
            local.append(relative)
        frame=stretch
        transforms=local
        return true

    # A rotating array can have the same object-space stretch in different
    # orientations. Bake it once into the draw mesh. The source mesh, object
    # transforms and triangle order stay intact for editing and picking.
    func prepare_repeat(source:ArrayMesh,cache:Dictionary)->bool:
        if repeat_id.is_empty() or transforms.size()<2:return false
        var scale:=transforms[0].basis.get_scale()
        var largest:=maxf(scale.x,maxf(scale.y,scale.z))
        if largest<=0:return false
        var size:=scale/largest
        if not size.is_finite() or size.x<=0 or size.y<=0 or size.z<=0:return false
        var inverse:=Basis.from_scale(Vector3.ONE/size)
        var key:=[mesh,size]
        for i in transforms.size():
            var relative:=transforms[i].basis*inverse
            if not relative.is_finite() or not relative.is_conformal():return false
            transforms[i].basis=relative
        if not cache.shapes.has(key):
            var count:=source.surface_get_array_len(0)
            if count<=0 or cache.vertices+count>350000 or cache.shapes.size()>=256:return false
            var arrays:=source.surface_get_arrays(0)
            var positions:PackedVector3Array=arrays[Mesh.ARRAY_VERTEX]
            var normals:PackedVector3Array=arrays[Mesh.ARRAY_NORMAL]
            var tangents=arrays[Mesh.ARRAY_TANGENT]
            for i in count:
                positions[i]*=size
                normals[i]=(normals[i]/size).normalized()
                if tangents!=null:
                    var slot:=4*i
                    var t:=(Vector3(tangents[slot],tangents[slot+1],tangents[slot+2])*size).normalized()
                    tangents[slot]=t.x
                    tangents[slot+1]=t.y
                    tangents[slot+2]=t.z
            arrays[Mesh.ARRAY_VERTEX]=positions
            arrays[Mesh.ARRAY_NORMAL]=normals
            arrays[Mesh.ARRAY_TANGENT]=tangents
            var shape:=ArrayMesh.new()
            var reduced:={}
            # Dimensions are normalized to the largest axis. Its scale lives
            # on the instance, so the input error remains an upper bound.
            if source.has_meta("levels"):reduced=source.get_meta("levels")
            shape.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,arrays,[],reduced)
            cache.shapes[key]=shape
            cache.vertices+=count
        prototype=cache.shapes[key]
        return true

# Equal B * transpose(B) up to a scalar means the two bases only differ
# by rotation and uniform scale in this frame. Quantization is just a lookup
# aid. Recheck each relative transform before accepting the batch.
static func stretch_key(basis:Basis)->Array:
    if basis.is_conformal():return []
    var metric:=basis*basis.transposed()
    var diagonal:=Vector3(metric.x.x,metric.y.y,metric.z.z)
    var shear:=Vector3(metric.x.y,metric.y.z,metric.z.x)
    var largest:=maxf(diagonal.x,maxf(diagonal.y,diagonal.z))
    if not is_finite(largest) or largest<=0:return [null]
    return [Vector3i((diagonal/ largest * 10000.0).round()),Vector3i((shear/ largest * 10000.0).round())]

static func retained_nodes(stage:Dictionary,animated:Dictionary)->Dictionary:
    # These are retained in the scene tree even when they are leaves. Other
    # static descendants can still be instanced relative to them.
    var keep := {}
    for key in animated: keep[key] = true
    if stage.camera.has("follow"): keep[stage.camera.follow] = true
    for n in stage.nodes:
        if n.has("morph") or n.has("fabric"):keep[n.id]=true
        if n.has("joints"):
            keep[n.id]=true
            for key in n.joints:keep[key]=true
        if n.has("aim"):
            keep[n.id]=true
            keep[n.aim.target]=true
        if n.has("ik"):
            keep[n.id]=true
            for key in n.ik.values():keep[key]=true
    if stage.has("game"):
        keep[stage.game.player] = true
        if stage.game.has("water"): keep[stage.game.water] = true
    for cue in stage.get("cues",{}).values():
        if cue.has("near"): keep[cue.near] = true
        for field in ["show","hide","activate","toggle","visible"]:
            for key in cue.get(field,[]): keep[key] = true
    return keep

# Keep renderer-specific light pairing and the instance normal transform
# on the verified version. Forward+ and Mobile form their normal matrix
# before multiplying in the instance and retain the shared-stretch path.
static func compatibility_472()->bool:
    var version:=Engine.get_version_info()
    return version.hex==0x040702 and version.status=="stable" and RenderingServer.get_current_rendering_method()=="gl_compatibility"

static func uniform_scale(n:Dictionary)->bool:
    if not n.has("scale"):return true
    var s:Array=n.scale
    return s[0]>0 and s[0]==s[1] and s[1]==s[2]

static func stays_uniform(n:Dictionary,animated:Dictionary)->bool:
    if not uniform_scale(n):return false
    var tracks=animated.get(n.id)
    if tracks!=null and (not tracks is Dictionary or tracks.has("scale")):return false
    for m in n.get("motion",[]):
        if m.property=="scale":return false
    return true

# Face winding is selected per draw. Preserve reflected and singular parts
# as individual draws, including the whole array if a repeat slot is unsafe.
static func positive_transform(t:Transform3D)->bool:
    var determinant:=t.basis.determinant()
    return t.is_finite() and is_finite(determinant) and determinant>0

# Compiled parents precede their children. Accumulate static transforms only
# up to the nearest independently moving or visibility-controlled ancestor.
static func plan_batches(
    stage:Dictionary, animated:Dictionary, styles:Dictionary, meshes:Dictionary
) -> Array[Batch]:
    var keep := retained_nodes(stage,animated)
    var parents := {}
    var lights:=0
    for n in stage.nodes:
        if n.has("parent"): parents[n.parent] = true
        if n.has("light"):lights+=1
    # Compatibility picks local lights per draw. Combining distant surfaces
    # can displace a nearby lamp when the renderer runs out of slots. Count
    # hidden lights too because gameplay may turn them on without rebuilding.
    var limit:=int(ProjectSettings.get_setting("rendering/limits/opengl/max_lights_per_object",8))
    var compatibility:=compatibility_472()
    var budget:=LightBudget.new(stage,limit,transform_of,compatibility) if lights>limit else null
    # A chase camera traverses groups of buildings quickly. Keep the
    # conservative light test on the full bounds of each proposed draw.
    # Screen-error meshes retain their existing distance groups.
    var local_cell:=6.0 if stage.get("game",{}).get("mode")=="drive" else 2.5
    var anchors := {"":""}
    var offsets := {"":Transform3D.IDENTITY}
    var uniform_ancestors:={}
    if compatibility:uniform_ancestors[""]=true
    var active := {}
    var groups:Array[Batch] = []
    for n in stage.nodes:
        var id:String = n.id
        var parent:String = n.get("parent","")
        var pinned:bool = (
            keep.has(id) or n.has("body") or n.has("motion") or n.has("light") or n.get("hidden",false)
        )
        if parents.has(id):
            anchors[id] = id if pinned else anchors[parent]
            offsets[id] = Transform3D.IDENTITY if pinned else offsets[parent] * transform_of(n)
            if uniform_ancestors.has(parent) and stays_uniform(n,animated):uniform_ancestors[id]=true
            continue
        if pinned or not n.has("mesh"): continue
        # Preserve per-object transparency sorting and shader-specific culling and shadows.
        var style:String = n.get("material","")
        var mat:Material = styles.get(style)
        if mat is ShaderMaterial: continue
        if mat is BaseMaterial3D and mat.transparency not in [BaseMaterial3D.TRANSPARENCY_DISABLED,BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR]: continue
        var local := transform_of(n)
        var batch:Batch
        if id.get_file().contains("@"):
            # Preserve the direct repeat index and parent for existing authored arrays.
            var source:String = id.rsplit("@",true,1)[0]
            if not active.has(source):
                active[source] = Batch.new(parent,n,source)
                groups.append(active[source])
            batch = active[source]
        else:
            var anchor:String = anchors[parent]
            local = offsets[parent] * local
            if not positive_transform(local):continue
            var center:Vector3 = local * meshes[n.mesh].get_aabb().get_center()
            # Keep crowded draws local for both camera and shadow frusta.
            var size:=CELL_SIZE
            if budget and not unlit(mat):size=4.0 if meshes[n.mesh].has_meta("levels") else local_cell
            var cell:Vector3 = (center / size + Vector3.ONE * 0.5).floor()
            var key := [anchor,n.mesh,style,cell]
            # A changing anchor scale can cancel the draw stretch. Meshes with
            # authored screen-error thresholds retain their existing LOD groups.
            var mixed:bool=uniform_ancestors.has(anchor) and not meshes[n.mesh].has_meta("levels")
            if not mixed:key.append(stretch_key(local.basis))
            if not active.has(key) or active[key].ids.size() == BATCH_LIMIT:
                active[key] = Batch.new(anchor,n,"")
                groups.append(active[key])
            batch = active[key]
            if mixed and (not uniform_ancestors.has(parent) or not uniform_scale(n)):
                batch.instance_normals=true
        batch.ids.append(id)
        batch.transforms.append(local)
    var result:Array[Batch] = []
    var cache:={"shapes":{},"vertices":0}
    for batch in groups:
        if batch.ids.size()<2 and batch.repeat_id.is_empty():continue
        if not batch.repeat_id.is_empty() and not batch.transforms.all(positive_transform):continue
        if batch.instance_normals:
            batch.prepare_instances()
        elif not batch.prepare_frame() and not batch.prepare_repeat(meshes[batch.mesh],cache):continue
        if budget and batch.repeat_id.is_empty():
            var mat:Material=styles.get(batch.material)
            if not unlit(mat):
                fit_lights(batch,budget,meshes[batch.mesh],result)
                continue
        result.append(batch)
    return result

# In a crowded cell one piece can put the whole draw over budget. Try
# smaller groups in source order. Each addition must still fit for every
# pose of the anchor and lamps. At most BATCH_LIMIT pieces enter this path.
static func fit_lights(batch:Batch,budget:LightBudget,source:Mesh,result:Array[Batch])->void:
    var shape:=source.get_aabb()
    var bounds:=batch.transforms[0]*shape
    for i in range(1,batch.ids.size()):bounds=bounds.merge(batch.transforms[i]*shape)
    if budget.fits(batch.parent,batch.frame*bounds):
        result.append(batch)
        return
    if batch.ids.size()<=2 or source.has_meta("levels") or budget.available<=0:return
    var candidates:Array[Batch]=[]
    var boxes:Array[AABB]=[]
    for i in batch.ids.size():
        var piece:=batch.transforms[i]*shape
        if not budget.fits(batch.parent,batch.frame*piece):continue
        var slot:=0
        while slot<candidates.size():
            var merged:=boxes[slot].merge(piece)
            if budget.fits(batch.parent,batch.frame*merged):
                boxes[slot]=merged
                break
            slot+=1
        if slot==candidates.size():
            var group:=Batch.new(batch.parent,{"mesh":batch.mesh,"material":batch.material},"")
            group.frame=batch.frame
            group.instance_normals=batch.instance_normals
            boxes.append(piece)
            candidates.append(group)
        candidates[slot].ids.append(batch.ids[i])
        candidates[slot].transforms.append(batch.transforms[i])
    for group in candidates:
        if group.ids.size()>1:result.append(group)

static func unlit(mat:Material)->bool:
    return mat is BaseMaterial3D and mat.shading_mode==BaseMaterial3D.SHADING_MODE_UNSHADED

static func create(n:Dictionary,mesh:Mesh,mat:Material,gravity:float) -> Node3D:
    var target: Node3D
    if n.has("body"):
        var b:Dictionary=n.body
        if b.kind=="rigid":
            var rigid:=RigidBody3D.new()
            rigid.mass=b.get("mass",1.0)
            rigid.gravity_scale=gravity/9.8
            if b.has("velocity"):rigid.linear_velocity=vec(b.velocity)
            rigid.contact_monitor=true
            rigid.max_contacts_reported=8
            target=rigid
        elif b.kind=="moving":
            var moving:=AnimatableBody3D.new()
            moving.sync_to_physics=false
            target=moving
        else:target=StaticBody3D.new()
        var surface:=PhysicsMaterial.new()
        surface.bounce=b.get("bounce",0)
        surface.friction=b.get("friction",0.8)
        target.set("physics_material_override",surface)
        target.add_child(collision(n,mesh))
    else: target=Node3D.new()
    if mesh:
        var visual:=MeshInstance3D.new()
        visual.mesh=mesh
        visual.material_override=mat
        if mat and mat.has_meta("no_shadow"):visual.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
        if mat is ShaderMaterial:
            if mat.has_meta("displaces_vertices"):visual.extra_cull_margin=20
            visual.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
        target.add_child(visual)
    if n.has("light"):
        var light:Light3D
        if n.light.has("spot"):
            var spot:=SpotLight3D.new()
            spot.spot_angle=n.light.spot
            spot.spot_angle_attenuation=n.light.get("edge",1.0)
            spot.spot_range=n.light.range
            spot.spot_attenuation=n.light.get("attenuation",1.0)
            light=spot
        else:
            var point:=OmniLight3D.new()
            point.omni_range=n.light.range
            point.omni_attenuation=n.light.get("attenuation",1.0)
            light=point
        light.light_color=Color(n.light.color)
        light.light_energy=n.light.energy
        light.shadow_enabled=n.light.get("shadows",false)
        light.shadow_bias=n.light.get("bias",0.03)
        target.add_child(light)
    target.transform=transform_of(n)
    target.visible=not n.get("hidden",false)
    target.set_meta("part",n.id)
    return target
