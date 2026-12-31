extends SceneTree

const Observation=preload("res://observation.gd")

# Run the ordinary player, including the saved controls and its fixed physics
# steps. Keep the uploaded skin normals before the draw API compresses them.
class Recorder extends "res://player.gd":
    var originals:={}

    func load_data(data:Dictionary)->bool:
        for key in data.meshes:
            var source:Dictionary=data.meshes[key]
            if source.has("skin"):originals[key]=source.normals
        return super(data)

    func normals(key:String)->PackedVector3Array:
        if shapes.sources.has(key):return shapes.sources[key][Mesh.ARRAY_NORMAL]
        if originals[key] is String:originals[key]=Geometry.vectors(originals[key])
        return originals[key]

var stage:=Recorder.new()
var config:Dictionary
var viewport_size:Vector2i

func _initialize()->void:
    config=JSON.parse_string(FileAccess.get_file_as_string("res://pose-options.json"))
    viewport_size=Vector2i(config.width,config.height)
    # Headless windows clamp each side to two. Preserve even a one-pixel
    # request's aspect ratio before the camera projects anything.
    if mini(viewport_size.x,viewport_size.y)==1:viewport_size*=2
    root.content_scale_mode=Window.CONTENT_SCALE_MODE_VIEWPORT
    root.content_scale_size=viewport_size
    root.content_scale_aspect=Window.CONTENT_SCALE_ASPECT_IGNORE
    stage.ready.connect(prepare)
    root.add_child(stage)

func prepare()->void:
    if not stage.container:return
    if not config.has("take"):
        # A scrub samples authored animation. No elapsed physics or input.
        stage.running(false)
        stage.set_clock(config.time)
    elif config.tick==0:stage.running(false)

func matrix(t:Transform3D)->Array:
    var b:=t.basis
    var p:=t.origin
    return [b.x.x,b.x.y,b.x.z,0,b.y.x,b.y.y,b.y.z,0,b.z.x,b.z.y,b.z.z,0,p.x,p.y,p.z,1]

func camera()->Dictionary:
    var c:=stage.camera
    var scale:=float(config.height)/float(config.width) if c.keep_aspect==Camera3D.KEEP_WIDTH else 1.0
    var fov:=c.fov if scale==1.0 else rad_to_deg(2.0*atan(tan(deg_to_rad(c.fov)*0.5)*scale))
    var result:={"matrix":matrix(c.global_transform),"fov":fov}
    if c.projection==Camera3D.PROJECTION_ORTHOGONAL:result.size=c.size*scale
    return result

# Preserve authored normal splits. Use the same active shapes and quantized
# influence palette as the player's posed vertices, in the same local space.
func posed_normals(n:Dictionary,item)->PackedVector3Array:
    if n.has("fabric"):return item.normals
    var base:=stage.normals(n.mesh)
    var result:=PackedVector3Array()
    result.resize(base.size())
    var shapes:Array[PackedVector3Array]=[]
    var amounts:=PackedFloat32Array()
    if item.morph:
        for j in item.mix.size():
            if j+1==item.mix.size() or not is_zero_approx(item.mix[j]):
                shapes.append(stage.normals(n.morph.targets[j]))
                amounts.append(item.mix[j])
    var weights:PackedFloat32Array=item.surface.weights
    var bones:PackedInt32Array=item.surface.bones
    var palette:Array[Transform3D]=item.palette
    var base_weight:float=item.base_weight
    var skinned:bool=item.skeleton!=null
    for i in base.size():
        var normal:=base[i]*base_weight
        for j in amounts.size():normal+=shapes[j][i]*amounts[j]
        if skinned:
            var posed:=Vector3.ZERO
            for j in range(4*i,4*i+4):
                if weights[j]>0.0:posed+=(palette[bones[j]].basis*normal)*weights[j]
            normal=posed
        result[i]=normal.normalized() if normal.length_squared()>0.0 else base[i]
    return result

func snapshot()->void:
    if Vector2i(stage.camera.get_viewport().get_visible_rect().size)!=viewport_size:
        push_error("Could not set the requested pose viewport")
        return
    var stream:=FileAccess.open("res://pose-data.bin",FileAccess.WRITE)
    if not stream:
        push_error("Could not write posed surfaces")
        return
    var nodes:=[]
    for n in stage.stage.nodes:
        if not Observation.part_visible(stage,n.id):continue
        var part:={"id":n.id,"matrix":matrix(stage.transform_for(n.id))}
        if stage.skins.instances.has(n.id):
            var item=stage.skins.instances[n.id]
            item.bounds()
            var vertices:PackedVector3Array=item.vertices
            var normals:=posed_normals(n,item)
            if vertices.size()!=normals.size():
                push_error("Inconsistent posed surface")
                return
            part.vertices=vertices.size()
            stream.store_buffer(vertices.to_byte_array())
            stream.store_buffer(normals.to_byte_array())
        nodes.append(part)
    stream.close()
    var result:={"scene":stage.scene_id,"time":stage.elapsed,"camera":camera(),"nodes":nodes}
    if stage.controls:result.tick=stage.controls.tick
    var out:=FileAccess.open("res://pose-result.json",FileAccess.WRITE)
    if not out:
        push_error("Could not write pose")
        return
    out.store_string(JSON.stringify(result,"",false,true))
    out.close()

func _process(_delta:float)->bool:
    if not stage.container:
        push_error("The player did not load the scene")
        return true
    if config.has("take"):
        if not stage.controls or stage.controls.id!=config.take:
            push_error("Could not start saved take")
            return true
        if stage.controls.tick<config.tick:return false
        if stage.controls.tick!=config.tick:
            push_error("Missed the requested physics tick")
            return true
    snapshot()
    return true
