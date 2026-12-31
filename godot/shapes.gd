extends RefCounted

const Surface=preload("res://skin_surface.gd")

# One immutable mesh for each base, ordered set of targets and optional
# skin. Blend values belong to the MeshInstance3D, never the shared mesh.
class Binding:
    var mesh:=ArrayMesh.new()
    var surface:Surface
    var targets:Array[PackedVector3Array]=[]
    var envelope:AABB

    func build(node:Dictionary,meshes:Dictionary,sources:Dictionary)->void:
        var source:ArrayMesh=meshes[node.mesh]
        var base:Array=sources[node.mesh].duplicate()
        if node.has("joints"):
            surface=source.get_meta("skin")
            surface.attach(base)
        else:surface=Surface.new(base,{},source)
        envelope=source.get_aabb()
        var shapes:Array[Array]=[]
        for key in node.morph.targets:
            var data:Array=sources[key]
            var target:ArrayMesh=meshes[key]
            mesh.add_blend_shape(key)
            targets.append(data[Mesh.ARRAY_VERTEX])
            envelope=envelope.merge(target.get_aabb())
            var shape:=[]
            shape.resize(Mesh.ARRAY_MAX)
            # Mapped poses share a seam split and carry their own tangent frames.
            # For plain meshes let Godot generate tangents for both.
            shape[Mesh.ARRAY_VERTEX]=data[Mesh.ARRAY_VERTEX]
            shape[Mesh.ARRAY_NORMAL]=data[Mesh.ARRAY_NORMAL]
            shape[Mesh.ARRAY_TANGENT]=data[Mesh.ARRAY_TANGENT]
            shapes.append(shape)
        mesh.blend_shape_mode=Mesh.BLEND_SHAPE_MODE_NORMALIZED
        mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,base,shapes)

# Retain the already decoded channels only for recipes referenced by shapes.
# Converting a previously rigid mesh during an incremental edit is the only
# case that needs to read a surface back from the renderer.
var sources:={}
var bindings:={}
var recipes:={}

static func recipe(node:Dictionary)->Array:
    return [node.mesh,node.morph.targets,node.has("joints")]

# Null node lists are already known. Avoid walking every expanded scene for
# a material, camera or animation edit. Drop all no-longer-referenced sets.
func collect(scenes:Dictionary,previous)->bool:
    for id in scenes:
        var scene:Dictionary=scenes[id]
        var keys:={}
        if scene.nodes==null:
            if not previous.recipes.has(id):return false
            keys=previous.recipes[id]
        else:
            for node in scene.nodes:
                if node.has("morph"):keys[recipe(node)]=true
        recipes[id]=keys
        for key in keys:
            if bindings.has(key):continue
            bindings[key]=null
            sources[key[0]]=[]
            for target in key[1]:sources[target]=[]
    return true

func reuse(key:String,source:ArrayMesh,previous)->void:
    if not sources.has(key):return
    if previous.sources.has(key):
        sources[key]=previous.sources[key]
        return
    var arrays:=source.surface_get_arrays(0)
    if arrays.size()!=Mesh.ARRAY_MAX:return
    if not source.has_meta("mapped"):arrays[Mesh.ARRAY_TANGENT]=null
    sources[key]=arrays

# Preserve a generated draw mesh only when the base and every target are
# exactly the resources retained from the last acknowledged load.
func prepare(meshes:Dictionary,old:Dictionary,previous)->bool:
    for key in bindings:
        var base:String=key[0]
        if not meshes.has(base) or (key[2] and not meshes[base].has_meta("skin")):return false
        var arrays:Array=sources[base]
        if arrays.is_empty():return false
        var known:bool=old.get(base)==meshes[base] and previous.bindings.has(key)
        var reusable:=known
        for target in key[1]:
            if not meshes.has(target):return false
            if known and old.get(target)==meshes[target]:continue
            reusable=false
            var data:Array=sources[target]
            if data.is_empty() or data[Mesh.ARRAY_VERTEX].size()!=arrays[Mesh.ARRAY_VERTEX].size():return false
            if data[Mesh.ARRAY_INDEX]!=arrays[Mesh.ARRAY_INDEX]:return false
        if reusable:bindings[key]=previous.bindings[key]
    return true

func bind(node:Dictionary,meshes:Dictionary)->Binding:
    var key:=recipe(node)
    if bindings[key]:return bindings[key]
    var binding:=Binding.new()
    binding.build(node,meshes,sources)
    bindings[key]=binding
    return binding
