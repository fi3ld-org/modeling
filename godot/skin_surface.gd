extends RefCounted

const Transfer=preload("res://transfer.gd")

# Immutable per mesh. Keep the unweighted ArrayMesh for ordinary draws and
# collision. The weighted surface is shared by all independently posed copies.
var mesh:ArrayMesh
var vertices:PackedVector3Array
var indices:PackedInt32Array
var bones:PackedInt32Array
var weights:PackedFloat32Array
var max_bone:=-1
var support:={}

func _init(arrays:Array,data:Dictionary,rigid:ArrayMesh=null)->void:
    vertices=arrays[Mesh.ARRAY_VERTEX]
    indices=arrays[Mesh.ARRAY_INDEX]
    if rigid:
        mesh=rigid
        return
    bones=Transfer.raw(data.bones).to_int32_array()
    weights=Transfer.raw(data.weights).to_float32_array()
    if bones.size()!=vertices.size()*4 or weights.size()!=bones.size():return
    for i in vertices.size():
        var first:=4*i
        var total:=0.0
        for j in range(first,first+4):
            if bones[j]<0 or bones[j]>65535 or weights[j]<0.0:return
            max_bone=maxi(max_bone,bones[j])
            total+=weights[j]
        if not is_finite(total) or absf(total-1.0)>0.0001:return
        # Godot truncates each channel to UNORM16. Round cumulative endpoints
        # so a vertex gets exactly 65535 units. Stay inside each quantization
        # bin when converting the fraction back to a float32.
        var cumulative:=0.0
        var units:=0
        for j in range(first,first+4):
            cumulative+=weights[j]
            var end:=roundi(cumulative*65535.0/total)
            var share:=end-units
            units=end
            weights[j]=minf(1.0,(share+0.25)/65535.0) if share else 0.0
            if not share:continue
            var bone:=bones[j]
            var point:=vertices[i]
            support[bone]=support[bone].expand(point) if support.has(bone) else AABB(point,Vector3.ZERO)
    var weighted:=arrays.duplicate()
    weighted[Mesh.ARRAY_BONES]=bones
    weighted[Mesh.ARRAY_WEIGHTS]=weights
    mesh=ArrayMesh.new()
    mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,weighted)
    # Picking must use precisely the channels seen by the renderer.
    weights=mesh.surface_get_arrays(0)[Mesh.ARRAY_WEIGHTS]

# Rebuilding the same skin on an ArrayMesh with blend shapes must preserve
# its quantized weights, including channels just below an integer boundary.
func attach(arrays:Array)->void:
    var upload:=weights.duplicate()
    for i in upload.size():
        if upload[i]>0.0:upload[i]=minf(1.0,upload[i]+0.25/65535.0)
    arrays[Mesh.ARRAY_BONES]=bones
    arrays[Mesh.ARRAY_WEIGHTS]=upload
