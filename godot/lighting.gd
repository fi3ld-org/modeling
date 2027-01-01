extends RefCounted

const Materials=preload("res://materials.gd")

# Cache only the properties mentioned in at least one look. The stage shares
# its StandardMaterial3D resources across instances and scenes. Tint them in
# place without replacing their maps, alpha, emission strength or shading mode.
class Channel:
    var subject:Object
    var field:StringName
    var base:Variant
    var auxiliary:Variant
    var values:={}
    var start:Variant
    var end:Variant
    var exact:Variant
    var enabled:bool

    func _init(object:Object,key:StringName)->void:
        subject=object
        field=key
        base=object.get(key)
        if key==&"fog_density":auxiliary=subject.fog_enabled
        if key==&"emission":auxiliary=subject.emission_enabled
        if key==&"ambient_light_sky_contribution":auxiliary=subject.ambient_light_source

    func prepare(id:String)->bool:
        if not is_instance_valid(subject):return false
        start=subject.get(field)
        exact=values.get(id,base)
        end=exact
        var changed:bool=start!=exact
        if field==&"emission":
            # Disabled materials can retain a tint. Fade from/to black but
            # put back the authored color and enable flag at the endpoint.
            enabled=values.has(id) or auxiliary
            if enabled!=subject.emission_enabled:changed=true
            if not subject.emission_enabled:start=Color.BLACK
            if not enabled:end=Color.BLACK
        if field==&"fog_density":
            enabled=exact>0.0 if values.has(id) else auxiliary
            if enabled!=subject.fog_enabled:changed=true
            if not subject.fog_enabled:start=0.0
            if not enabled:end=0.0
        if changed and base is Color:
            start=start.srgb_to_linear()
            end=end.srgb_to_linear()
        return changed

    func write(t:float,water:Array[ShaderMaterial])->bool:
        if not is_instance_valid(subject):return false
        var value:Variant=exact
        if t<1.0:
            # Interpolate rotations, including vertical and opposite sun directions.
            value=start.slerp(end,t) if base is Basis else lerp(start,end,t)
            if base is Color:value=value.linear_to_srgb()
        if field==&"emission":
            var emit:=t<1.0 or enabled
            if subject.emission_enabled!=emit:subject.emission_enabled=emit
        if field==&"basis":
            for shader in water:shader.set_shader_parameter("sunlight",value.z)
        if field==&"sky_horizon_color":
            for shader in water:shader.set_shader_parameter("sky",value)
        if field==&"fog_density":
            var fog:bool=enabled if t>=1.0 else value>0.0
            if subject.fog_enabled!=fog:subject.fog_enabled=fog
        if field==&"ambient_light_sky_contribution":
            var mode:=Environment.AMBIENT_SOURCE_SKY if value>0.0 else Environment.AMBIENT_SOURCE_COLOR
            if t==1.0 and value==base:mode=auxiliary
            if subject.ambient_light_source!=mode:subject.ambient_light_source=mode
        if field==&"tonemap_exposure":
            var before:float=subject.tonemap_exposure
            subject.tonemap_exposure=value
            return before!=subject.tonemap_exposure
        subject.set(field,value)
        return false

var looks:={}
var channels:={}
var active:Array[Channel]=[]
var water:Array[ShaderMaterial]=[]
var elapsed:=0.0
var duration:=0.0

# The field names below come from the player, never from a project key.
func add(id:String,subject:Object,field:StringName,value:Variant)->void:
    var fields:Dictionary=channels.get_or_add(subject.get_instance_id(),{})
    if not fields.has(field):fields[field]=Channel.new(subject,field)
    fields[field].values[id]=value

func bind(container:Node3D,parts:Dictionary,styles:Dictionary,presets:Dictionary)->void:
    restore()
    if presets.is_empty():return
    var sun:DirectionalLight3D
    var env:Environment
    var lights:={}
    for child in container.get_children():
        if child is DirectionalLight3D:sun=child
        if child is WorldEnvironment:env=child.environment
        if sun and env:break
    var sky:ProceduralSkyMaterial
    if env and env.sky:sky=env.sky.sky_material as ProceduralSkyMaterial
    # In web Compatibility the automatic incremental filter can still show
    # a previous sky after an accelerated take stops drawing. Finish the
    # small procedural reflection map on the same frame as the new light.
    if sky and OS.has_feature("web") and env.sky.radiance_size==Sky.RADIANCE_SIZE_64:
        for look in presets.values():
            if look.has("sun") or look.has("direction") or look.has("energy") or look.has("sky") or look.has("ground") or look.has("horizon"):
                env.sky.process_mode=Sky.PROCESS_MODE_QUALITY
                break
    for style in styles.values():
        if style is ShaderMaterial:water.append(style)
    for id in presets:
        var p:Dictionary=presets[id]
        looks[id]=true
        if sun and p.has("sun"):add(id,sun,&"light_color",Color(p.sun))
        if sun and p.has("energy"):add(id,sun,&"light_energy",Materials.SUN_SCALE*float(p.energy))
        if sun and p.has("direction"):
            var d:Array=p.direction
            var axis:=Vector3(d[0],d[1],d[2]).normalized()
            var up:=Vector3.RIGHT if absf(axis.y)>0.99 else Vector3.UP
            add(id,sun,&"basis",Basis.looking_at(axis,up))
        if env and p.has("fog"):add(id,env,&"fog_density",float(p.fog))
        if sky and p.has("sky"):add(id,sky,&"sky_top_color",Color(p.sky))
        if sky and p.has("ground"):add(id,sky,&"ground_bottom_color",Color(p.ground))
        if sky and p.has("horizon"):
            var horizon:=Color(p.horizon)
            add(id,sky,&"sky_horizon_color",horizon)
            add(id,sky,&"ground_horizon_color",horizon)
            add(id,env,&"fog_light_color",horizon)
        if env and p.has("ambient"):add(id,env,&"ambient_light_color",Color(p.ambient))
        if env and p.has("fill"):add(id,env,&"ambient_light_energy",Materials.FILL_SCALE*float(p.fill))
        if env and p.has("skyFill"):add(id,env,&"ambient_light_sky_contribution",float(p.skyFill))
        if env and p.has("exposure"):add(id,env,&"tonemap_exposure",float(p.exposure))
        for key in p.get("lights",{}):
            if not lights.has(key):
                var node:Node3D=parts.get(key)
                if not node:continue
                for child in node.get_children():
                    if child is Light3D:
                        lights[key]=child
                        break
            var lamp:Light3D=lights.get(key)
            if not lamp:continue
            var target:Dictionary=p.lights[key]
            if target.has("color"):add(id,lamp,&"light_color",Color(target.color))
            if target.has("energy"):add(id,lamp,&"light_energy",float(target.energy))
        for key in p.get("materials",{}):
            var mat:=styles.get(key) as StandardMaterial3D
            if not mat:continue
            var tint:Dictionary=p.materials[key]
            if tint.has("color"):add(id,mat,&"albedo_color",Color(tint.color,mat.albedo_color.a))
            if tint.has("emission"):add(id,mat,&"emission",Color(tint.emission))

# Return true only when the camera needs to refresh its exposure correction.
# A new selection interrupts smoothly from the values actually on screen.
func select(id:String,seconds:float=0.0)->bool:
    if not id.is_empty() and not looks.has(id):return false
    if not is_finite(seconds) or seconds<0.0:return false
    active.clear()
    elapsed=0.0
    duration=seconds
    for instance in channels:
        var fields:Dictionary=channels[instance]
        for key in fields:
            var channel:Channel=fields[key]
            if channel.prepare(id):active.append(channel)
    if seconds>0.0:return false
    return apply(1.0)

func step(dt:float)->bool:
    if active.is_empty() or not is_finite(dt) or dt<=0.0:return false
    elapsed+=dt
    if elapsed>=duration*(1.0-1e-12):return apply(1.0)
    return apply(smoothstep(0.0,duration,elapsed))

func apply(t:float)->bool:
    var exposure:=false
    for channel in active:
        if channel.write(t,water):exposure=true
    if t>=1.0:active.clear()
    return exposure

func restore()->bool:
    var exposure:=select("")
    channels.clear()
    water.clear()
    looks.clear()
    return exposure
