extends RefCounted

const Deform=preload("res://skin.gd")
const Rest=preload("res://skin_surface.gd")
const TICK:=1.0/60.0
const SUBSTEPS:=3
const H:=TICK/SUBSTEPS

# Use the existing posed-surface bounds, ray queries and rest point mapping.
# Each grid owns its simulation and draw mesh, even if its source is shared.
class Sheet extends Deform.Instance:
    var columns:int
    var free_ids:=PackedInt32Array()
    var mobile:=PackedByteArray()
    var first:=PackedInt32Array()
    var second:=PackedInt32Array()
    var lengths:=PackedFloat32Array()
    var gains:=PackedFloat32Array()
    var anchors:=PackedInt32Array()
    var reach:=PackedFloat32Array()
    var velocity:=PackedVector3Array()
    var previous:=PackedVector3Array()
    var rest_normals:PackedVector3Array
    var normals:=PackedVector3Array()
    var tangents:=PackedFloat32Array()
    var arrays:Array
    var draw:=ArrayMesh.new()
    var last:Transform3D
    var gravity:Vector3
    var wind:Vector3
    var gust:float
    var decay:float
    var speed_limit:float
    var centers:=PackedVector3Array()
    var radii:=PackedFloat32Array()
    var tick:=0

    func describe(result:Dictionary)->void:
        result.fabric=true
        result.fabricVertices=vertices.size()
        result.pinCount=vertices.size()-free_ids.size()

    func tie(a:int,b:int,strength:float)->void:
        var mass:=mobile[a]+mobile[b]
        if mass==0 or strength<=0:return
        first.append(a)
        second.append(b)
        lengths.append(surface.vertices[a].distance_to(surface.vertices[b]))
        gains.append(strength/mass)

    func tether(i:int,j:int)->void:
        var path:=reach[j]+surface.vertices[i].distance_to(surface.vertices[j])
        if path<reach[i]:
            reach[i]=path
            anchors[i]=anchors[j]

    # Two distance-transform sweeps find a short path along the rest grid
    # to a pin. Its length is a unilateral stretch limit, not a spring to
    # the original pose. Curved panels can unfold up to their path length.
    func tethers(count:int)->void:
        anchors.resize(count)
        reach.resize(count)
        for i in count:
            anchors[i]=i
            reach[i]=INF if mobile[i] else 0.0
        for direction:int in [1,-1]:
            for j in count:
                var i:=j if direction==1 else count-1-j
                if not mobile[i]:continue
                var col:=i%columns
                var row:=i-direction*columns
                if col-direction>=0 and col-direction<columns:tether(i,i-direction)
                if row>=0 and row<count:
                    tether(i,row)
                    if col>0:tether(i,row-1)
                    if col+1<columns:tether(i,row+1)

    func setup(n:Dictionary,parts:Dictionary,g:float)->bool:
        holder=parts.get(n.id)
        if not holder:return false
        for child in holder.get_children():
            if child is MeshInstance3D:
                visual=child
                break
        if not visual or not visual.mesh is ArrayMesh:return false
        arrays=visual.mesh.surface_get_arrays(0)
        surface=Rest.new(arrays,{},visual.mesh)
        rest_normals=arrays[Mesh.ARRAY_NORMAL]
        var count:=surface.vertices.size()
        # A clockwise grid cell starts a,c,b a,d,c, with d one row below a.
        if count>1024 or surface.indices.size()<6:return false
        columns=surface.indices[4]
        if columns<2 or count%columns or surface.indices.size()*columns!=6*(columns-1)*(count-columns):return false
        var fabric:Dictionary=n.fabric
        mobile.resize(count)
        mobile.fill(1)
        for p in fabric.pins:
            var i:=int(p)
            if i<0 or i>=count or not mobile[i]:return false
            mobile[i]=0
        var bend:float=fabric.get("bend",0.25)
        for i in count:
            if mobile[i]:free_ids.append(i)
            var col:=i%columns
            # Warp and weft, both shear diagonals (independent of the draw
            # split), and more compliant two-edge chords resisting folds.
            if col+1<columns:tie(i,i+1,1.0)
            if i+columns<count:
                tie(i,i+columns,1.0)
                if col+1<columns:
                    tie(i,i+columns+1,0.8)
                    tie(i+1,i+columns,0.8)
            if col+2<columns:tie(i,i+2,bend)
            if i+2*columns<count:tie(i,i+2*columns,bend)
        if free_ids.is_empty() or free_ids.size()==count:return false
        tethers(count)
        for sphere in fabric.get("spheres",[]):
            var c:Array=sphere.center
            centers.append(Vector3(c[0],c[1],c[2]))
            radii.append(sphere.radius)
        var air:Array=fabric.get("wind",[0,0,0])
        wind=Vector3(air[0],air[1],air[2])
        gust=fabric.get("gust",0.0)
        gravity=Vector3.DOWN*g
        decay=exp(-8.0*H*fabric.get("damping",0.12))
        speed_limit=maxf(0.000001,visual.mesh.get_aabb().size.length()*0.1)
        velocity.resize(count)
        previous.resize(count)
        tangents.resize(count*4)
        return true

    func reset()->void:
        tick=0
        last=holder.global_transform
        vertices=surface.vertices.duplicate()
        velocity.fill(Vector3.ZERO)
        normals=rest_normals.duplicate()
        upload()
        if visual.mesh!=draw:visual.mesh=draw

    # One Gauss-Seidel projection per small fixed step. Hard links have zero
    # compliance. The other gains include inverse mass and the fixed step
    # stiffness. A stable ordering avoids pumping the bending modes.
    func constrain()->void:
        for k in first.size():
            var a:=first[k]
            var b:=second[k]
            var delta:=vertices[b]-vertices[a]
            var length:=delta.length()
            if length==0.0:continue
            var correction:=delta*((1.0-lengths[k]/length)*gains[k])
            if mobile[a]:vertices[a]+=correction
            if mobile[b]:vertices[b]-=correction

    # Sweep the predicted segment as well as resolving penetrations. For a
    # fast crossing, slide along the near tangent instead of popping through
    # to the far hemisphere. Pins always take precedence over obstacles.
    func collide(i:int)->void:
        var p:=vertices[i]
        var start:=previous[i]
        var normal:=Vector3.ZERO
        for k in centers.size():
            var r:=radii[k]
            var rel:=start-centers[k]
            var end:=p-centers[k]
            var travel:=p-start
            var toward:=-travel.dot(rel)
            var gap:=rel.length_squared()-r*r
            if gap>=0.0 and toward>0.0:
                var len2:=travel.length_squared()
                var det:=toward*toward-len2*gap
                if det>=0.0:
                    var t:=gap/(toward+sqrt(det))
                    if t<=1.0:
                        normal=(rel+travel*t).normalized()
                        p+=normal*maxf(0.0,r-normal.dot(end))
                        continue
            if end.length_squared()<r*r:
                normal=end.normalized() if end.length_squared()>0.0 else normals[i]
                p=centers[k]+normal*r
        vertices[i]=p
        if not normal.is_zero_approx():velocity[i]=velocity[i].slide(normal)*0.99

    func integrate(frame:Transform3D,substep:int)->void:
        var inverse:=frame.basis.inverse()
        var move:=frame!=last
        # Express the old inertial position and velocity in the new holder
        # frame. Translate relative origins first to retain local precision.
        var rotation:=inverse*last.basis
        var shift:=inverse*(last.origin-frame.origin)
        var acceleration:=inverse*gravity
        var air:=wind.length()
        var normal_frame:=inverse.transposed()
        var clock:=(tick*SUBSTEPS+substep)*H
        var flow:=wind*(1.0+gust*0.35*sin(4.1*clock))
        for i in free_ids:
            var pos:=vertices[i]
            if not centers.is_empty():previous[i]=pos
            var speed:=velocity[i]
            if move:
                pos=rotation*pos+shift
                speed=rotation*speed
            # Store displacement per fixed step. Pressure depends on the
            # current surface orientation and air velocity relative to it.
            var force:=acceleration
            if air>0.0:
                var normal:=(normal_frame*normals[i]).normalized()
                var relative:=flow-frame.basis*speed/H
                var pressure:=normal.dot(relative)
                if gust>0.0:
                    var uv:Vector2=arrays[Mesh.ARRAY_TEX_UV][i]
                    pressure+=air*gust*0.38*sin(8.7*clock-5.0*uv.x+2.6*uv.y)
                # Bound the load for extreme winds. The grid has no tearing
                # model and quadratic pressure can otherwise invert cells.
                var drag:=relative*0.3+normal*pressure*absf(pressure)*0.42
                force+=inverse*drag.limit_length(48.0)
            # Reuse the velocity slot for the start position in this frame
            # until projection has supplied the corrected displacement.
            velocity[i]=pos
            vertices[i]=pos+(speed*decay+force*(H*H)).limit_length(speed_limit)
        constrain()
        for i in free_ids:
            var anchor:=surface.vertices[anchors[i]]
            var distance:=vertices[i]-anchor
            if distance.length_squared()>reach[i]*reach[i]:
                vertices[i]=anchor+distance.limit_length(reach[i])
            velocity[i]=(vertices[i]-velocity[i]).limit_length(speed_limit)
            if not centers.is_empty():collide(i)
        last=frame

    func shade()->void:
        normals.fill(Vector3.ZERO)
        var indices:=surface.indices
        for k in range(0,indices.size(),3):
            var a:=indices[k]
            var b:=indices[k+2]
            var c:=indices[k+1]
            var face:=(vertices[b]-vertices[a]).cross(vertices[c]-vertices[a])
            normals[a]+=face
            normals[b]+=face
            normals[c]+=face
        for i in normals.size():
            var n:=normals[i]
            normals[i]=n.normalized() if n.length_squared()>0 else rest_normals[i]

    func upload()->void:
        var box:=AABB(vertices[0],Vector3.ZERO)
        var count:=vertices.size()
        for i in count:
            box=box.expand(vertices[i])
            var n:=normals[i]
            var column:=i%columns
            var du:=vertices[i+1 if column+1<columns else i]-vertices[i-1 if column>0 else i]
            var dv:=vertices[i+columns if i+columns<count else i]-vertices[i-columns if i>=columns else i]
            var t:=(du-n*n.dot(du)).normalized()
            if t==Vector3.ZERO:t=n.cross(Vector3.RIGHT if absf(n.x)<0.9 else Vector3.UP).normalized()
            tangents[4*i]=t.x
            tangents[4*i+1]=t.y
            tangents[4*i+2]=t.z
            tangents[4*i+3]=-1.0 if n.cross(t).dot(dv)<0 else 1.0
        exact=box
        set_envelope(box)
        picker=null
        # Keep the original indices, UVs and any extra attributes. Let Godot
        # encode normals and tangents for the active renderer, including Web.
        arrays[Mesh.ARRAY_VERTEX]=vertices
        arrays[Mesh.ARRAY_NORMAL]=normals
        arrays[Mesh.ARRAY_TANGENT]=tangents
        draw.clear_surfaces()
        draw.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,arrays)
        arrays[Mesh.ARRAY_VERTEX]=null
        arrays[Mesh.ARRAY_NORMAL]=null
        arrays[Mesh.ARRAY_TANGENT]=null

    func advance(ticks:int)->void:
        var target:=holder.global_transform
        var det:=target.basis.determinant()
        if not target.is_finite() or not is_finite(det) or absf(det)<1.0e-15:
            reset()
            return
        # A discontinuous cut in the actor transform is not an impulse.
        # Keep the cloth in the new frame without integrating through a
        # singular basis or across a teleport.
        if last!=target:
            var old:=last.basis.determinant()
            var shift:=target.basis.inverse()*(target.origin-last.origin)
            if not last.is_finite() or not is_finite(old) or old*det<=0.0 or absf(old)<1.0e-15 or shift.length()>speed_limit*20:
                last=target
                velocity.fill(Vector3.ZERO)
        var start:=last
        for j in ticks:
            for k in SUBSTEPS:
                var frame:=target
                if start!=target:
                    var progress:=float(j*SUBSTEPS+k+1)/(ticks*SUBSTEPS)
                    if progress<1.0:
                        if start.basis==target.basis:frame.origin=start.origin.lerp(target.origin,progress)
                        else:frame=start.interpolate_with(target,progress)
                integrate(frame,k)
            tick+=1
            shade()
        upload()

var sheets:Array[Sheet]=[]
var remainder:=0.0

func bind(nodes:Array,parts:Dictionary,instances:Dictionary,gravity:float)->bool:
    sheets.clear()
    remainder=0.0
    var count:=0
    var ready:={}
    for n in nodes:
        if not n.has("fabric"):continue
        var sheet:=Sheet.new()
        if instances.has(n.id) or ready.has(n.id) or not sheet.setup(n,parts,gravity):return false
        count+=sheet.surface.vertices.size()
        if count>2048:return false
        ready[n.id]=sheet
    for id in ready:
        instances[id]=ready[id]
        sheets.append(ready[id])
    return true

func reset()->void:
    remainder=0.0
    for sheet in sheets:sheet.reset()

func step(dt:float)->void:
    if sheets.is_empty() or dt<=0 or not is_finite(dt):return
    remainder+=minf(dt,0.25)
    var ticks:=floori((remainder+1.0e-8)/TICK)
    if ticks==0:return
    remainder-=ticks*TICK
    for sheet in sheets:sheet.advance(ticks)
