extends RefCounted

const Surface=preload("res://skin_surface.gd")

# One flat render skeleton per draw. Its bones mirror the existing scene
# hierarchy in the mesh's local frame, including controllers and solved rigs.
# No authored nodes need to move or surrender their visibility semantics.
class Instance:
    var holder:Node3D
    var visual:MeshInstance3D
    var surface:Surface
    var skeleton:=Skeleton3D.new()
    var links:Array[Node3D]=[]
    var parents:=PackedInt32Array()
    var frames:Array[Transform3D]=[]
    var slots:=PackedInt32Array()
    var poses:Array[Transform3D]=[]
    var palette:Array[Transform3D]=[]
    var initialized:=false
    var coarse:AABB
    var exact:AABB
    var vertices:=PackedVector3Array()
    var picker:TriangleMesh
    var pick_scale:float

    # Keep paths local to the authored model. The same parent can be shared
    # by several joints and intermediary nodes need not be joints themselves.
    func link(node:Node3D,known:Dictionary)->int:
        if not node:return -1
        if known.has(node):return known[node]
        var parent:=link(node.get_parent() as Node3D,known)
        if parent<0:return -1
        var index:=links.size()
        known[node]=index
        links.append(node)
        parents.append(parent)
        frames.append(Transform3D.IDENTITY)
        return index

    func update_frames()->void:
        if links[0]!=holder:frames[0]=holder.transform.affine_inverse()
        for i in range(1,links.size()):
            frames[i]=frames[parents[i]]*links[i].transform

    func bind(node:Dictionary,parts:Dictionary)->bool:
        holder=parts.get(node.id)
        if not holder:return false
        for child in holder.get_children():
            if child is MeshInstance3D:
                visual=child
                break
        if not visual or not visual.mesh or not visual.mesh.has_meta("skin"):return false
        surface=visual.mesh.get_meta("skin")
        if not surface.mesh or surface.max_bone>=node.joints.size():return false
        if node.joints.is_empty():return false
        var root:Node3D=parts.get(node.joints[0])
        if not root:return false
        var anchor:=root.get_parent() as Node3D
        if anchor!=holder and anchor!=holder.get_parent():return false
        links.append(anchor)
        parents.append(-1)
        frames.append(Transform3D.IDENTITY)
        var known:={anchor:0}
        for key in node.joints:
            var slot:=link(parts.get(key),known)
            if slot<1:return false
            slots.append(slot)
        update_frames()
        var skin:=Skin.new()
        for i in slots.size():
            var rest:=frames[slots[i]]
            if not rest.is_finite() or rest.basis.determinant()==0.0:return false
            skeleton.add_bone("joint"+str(i))
            skeleton.set_bone_rest(i,rest)
            skin.add_bind(i,rest.affine_inverse())
        holder.add_child(skeleton)
        visual.skin=skin
        visual.skeleton=visual.get_path_to(skeleton)
        visual.mesh=surface.mesh
        poses.resize(slots.size())
        palette.resize(slots.size())
        return true

    func solve()->void:
        update_frames()
        var dirty:=false
        for i in slots.size():
            var pose:=frames[slots[i]]
            if initialized and poses[i]==pose:continue
            poses[i]=pose
            dirty=true
            skeleton.set_bone_pose(i,pose)
            palette[i]=skeleton.get_bone_pose(i)*visual.skin.get_bind_pose(i)
        if not dirty:return
        initialized=true
        # A convex blend of transformed vertices lies inside the union box of
        # the transformed joint supports. No per-frame CPU vertex loop.
        var first:=true
        for i in surface.support:
            var box:AABB=palette[i]*surface.support[i]
            coarse=box if first else coarse.merge(box)
            first=false
        coarse=coarse.grow(maxf(0.00001,coarse.size.length()*0.000001))
        visual.custom_aabb=coarse
        vertices=PackedVector3Array()
        picker=null

    # Exact CPU evaluation is lazy and belongs to this pose only. Reuse it
    # between bounds, intersections and pointer queries at a paused frame.
    func bounds()->AABB:
        if not vertices.is_empty():return exact
        vertices.resize(surface.vertices.size())
        var weights:=surface.weights
        var bones:=surface.bones
        for i in vertices.size():
            var point:=surface.vertices[i]
            var posed:=Vector3.ZERO
            for j in range(4*i,4*i+4):
                if weights[j]>0.0:posed+=(palette[bones[j]]*point)*weights[j]
            vertices[i]=posed
            exact=exact.expand(posed) if i else AABB(posed,Vector3.ZERO)
        return exact

    func build_picker()->bool:
        bounds()
        # TriangleMesh snaps input coordinates to a fixed grid. Normalize the
        # pose for this query so a small mesh enlarged by its parent still hits.
        var size:=exact.size[exact.size.max_axis_index()]
        if size<=0.0:return false
        pick_scale=2048.0/size
        var center:=exact.get_center()
        var indices:=surface.indices
        var faces:=PackedVector3Array()
        faces.resize(indices.size())
        for i in indices.size():faces[i]=(vertices[indices[i]]-center)*pick_scale
        picker=TriangleMesh.new()
        if not picker.create_from_faces(faces):picker=null
        return picker!=null

    func intersect(start:Vector3,ray:Vector3)->Dictionary:
        if coarse.intersects_ray(start,ray)==null:return {}
        if not picker and not build_picker():return {}
        var center:=exact.get_center()
        var near:=maxf(0.0,ray.dot(center-start)-exact.size.length())
        var hit:=picker.intersect_ray((start+ray*near-center)*pick_scale,ray)
        if not hit.is_empty():hit.position=hit.position/pick_scale+center
        return hit

    func source_point(hit:Dictionary,result:Dictionary)->void:
        # The wire order is clockwise. Restore the source's CCW corner order
        # before returning barycentrics and the editable bind-pose point.
        var first:int=3*hit.face_index
        var a:=surface.indices[first]
        var b:=surface.indices[first+2]
        var c:=surface.indices[first+1]
        var w:=Geometry3D.get_triangle_barycentric_coords(hit.position,vertices[a],vertices[b],vertices[c])
        var point:=surface.vertices[a]*w.x+surface.vertices[b]*w.y+surface.vertices[c]*w.z
        result.skinned=true
        result.barycentric=[w.x,w.y,w.z]
        result.localPosedPoint=result.localPoint
        result.localPoint=[point.x,point.y,point.z]

var instances:={}

func bind(nodes:Array,parts:Dictionary)->bool:
    instances.clear()
    for node in nodes:
        if not node.has("joints"):continue
        var item:=Instance.new()
        if not item.bind(node,parts):
            item.skeleton.free()
            instances.clear()
            return false
        instances[node.id]=item
    return true

func solve()->void:
    for key in instances:instances[key].solve()
