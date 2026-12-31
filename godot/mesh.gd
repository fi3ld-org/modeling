extends RefCounted

static func vec(v: Array) -> Vector3:
    return Vector3(v[0],v[1],v[2])

static func vectors(data:String) -> PackedVector3Array:
    var raw:=Marshalls.base64_to_raw(data).to_float32_array()
    var out:=PackedVector3Array()
    out.resize(raw.size()/3)
    for i in out.size():
        out[i]=Vector3(raw[3*i],raw[3*i+1],raw[3*i+2])
    return out

static func build(data:Dictionary) -> ArrayMesh:
    var mesh:=ArrayMesh.new()
    var arrays:=[]
    arrays.resize(Mesh.ARRAY_MAX)
    arrays[Mesh.ARRAY_VERTEX]=vectors(data.vertices)
    arrays[Mesh.ARRAY_NORMAL]=vectors(data.normals)
    arrays[Mesh.ARRAY_INDEX]=Marshalls.base64_to_raw(data.indices).to_int32_array()
    var raw:=Marshalls.base64_to_raw(data.uv).to_float32_array()
    var uvs:=PackedVector2Array()
    uvs.resize(raw.size()/2)
    for i in uvs.size(): uvs[i]=Vector2(raw[i*2],raw[i*2+1])
    arrays[Mesh.ARRAY_TEX_UV]=uvs
    mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,arrays)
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
        if mat is ShaderMaterial:
            visual.extra_cull_margin=20
            visual.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
        target.add_child(visual)
    if n.has("light"):
        var point:=OmniLight3D.new()
        point.light_color=Color(n.light.color)
        point.light_energy=n.light.energy
        point.omni_range=n.light.range
        target.add_child(point)
    target.transform=transform_of(n)
    target.visible=not n.get("hidden",false)
    target.set_meta("part",n.id)
    return target
