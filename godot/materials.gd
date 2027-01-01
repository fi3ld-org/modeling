extends RefCounted

const SUN_SCALE:=0.27
const FILL_SCALE:=0.57

const Water=preload("res://water.gd")

static func texture_map(data:Dictionary,key:String)->ImageTexture:
    var pixels := Marshalls.base64_to_raw(data[key])
    var format:=Image.FORMAT_R8 if key=="height" else Image.FORMAT_RGB8
    if key=="data" and data.get("rgba",false):format=Image.FORMAT_RGBA8
    var image := Image.create_from_data(int(data.size),int(data.size),false,format,pixels)
    image.generate_mipmaps(key=="normal")
    return ImageTexture.create_from_image(image)

static func make_texture(data:Dictionary)->ImageTexture:
    var base:=texture_map(data,"data")
    if data.get("rgba",false):base.set_meta("alpha",true)
    for key in ["normal","orm","height"]:
        if data.has(key):base.set_meta(key,texture_map(data,key))
    return base

static func build(m:Dictionary,maps:Dictionary) -> Material:
    if m.has("water"):return Water.build(m)
    var mat:=StandardMaterial3D.new()
    if not m.get("castShadow",true):mat.set_meta("no_shadow",true)
    mat.albedo_color=Color(m.color,float(m.get("opacity",1)))
    var mapped:=false
    if m.has("texture"):
        mat.albedo_texture=maps[m.texture]
        mat.uv1_scale=Vector3.ONE*float(m.get("uvScale",1))
        if mat.albedo_texture.has_meta("orm"):
            var orm:Texture2D=mat.albedo_texture.get_meta("orm")
            mapped=true
            mat.ao_enabled=true
            mat.ao_texture=orm
            mat.ao_texture_channel=BaseMaterial3D.TEXTURE_CHANNEL_RED
            mat.roughness_texture=orm
            mat.roughness_texture_channel=BaseMaterial3D.TEXTURE_CHANNEL_GREEN
            mat.metallic_texture=orm
            mat.metallic_texture_channel=BaseMaterial3D.TEXTURE_CHANNEL_BLUE
        if mat.albedo_texture.has_meta("normal"):
            mat.normal_enabled=true
            mat.normal_texture=mat.albedo_texture.get_meta("normal")
            mat.normal_scale=float(m.get("normalScale",1))
        if mat.albedo_texture.has_meta("height") and float(m.get("heightScale",0))>0:
            mat.heightmap_enabled=true
            mat.heightmap_texture=mat.albedo_texture.get_meta("height")
            mat.heightmap_scale=float(m.heightScale)
    mat.roughness=m.get("roughness",1.0 if mapped else 0.7)
    mat.metallic=m.get("metallic",1.0 if mapped else 0.0)
    if m.has("transmission"):
        # Godot Compatibility uses F0 = 0.16 * specular². Screen-space
        # refraction has a UV displacement rather than a second surface.
        # Keep coverage separate on disk and in ray-traced/offline exports.
        var ior:=float(m.get("ior",1.5))
        var coverage:=mat.albedo_color.a
        var transmission:=float(m.transmission)
        if not mapped:transmission*=1.0-mat.metallic
        mat.metallic_specular=clampf(2.5*(ior-1.0)/(ior+1.0),0.0,1.0)
        if coverage>0.0 and transmission>0.0:
            mat.albedo_color.a=coverage*(1.0-transmission)
            mat.refraction_enabled=true
            mat.refraction_scale=0.15*(1.0-1.0/ior)*coverage
    if m.has("coat"):
        mat.clearcoat_enabled=true
        mat.clearcoat=float(m.coat)
        mat.clearcoat_roughness=float(m.get("coatRoughness",0.16))
    if m.has("emission"):
        mat.emission_enabled=true
        mat.emission=Color(m.emission)
        mat.emission_energy_multiplier=m.get("energy",1.0)
    if m.get("doubleSided",false): mat.cull_mode=BaseMaterial3D.CULL_DISABLED
    if m.get("unlit",false): mat.shading_mode=BaseMaterial3D.SHADING_MODE_UNSHADED
    if m.has("alphaCutoff"):
        mat.transparency=BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR
        mat.alpha_scissor_threshold=float(m.alphaCutoff)
    elif mat.albedo_color.a<1 or mat.refraction_enabled or (mat.albedo_texture and mat.albedo_texture.has_meta("alpha")):
        mat.transparency=BaseMaterial3D.TRANSPARENCY_ALPHA
    return mat

# Match the displaced water surface at the vessel's bow, stern and beam.
# Keep these coefficients in step with waves() in the shader above.
static func height_at(settings:Dictionary,point:Vector3,time:float)->float:
    var p:=Vector2(point.x,point.z)*float(settings.frequency)
    var t:=time*float(settings.speed)
    var height:=0.53*sin(p.dot(Vector2(0.8,0.4))+t)
    height+=0.26*sin(p.dot(Vector2(-0.2,1.3))-1.29*t)
    height+=0.15*sin(p.dot(Vector2(1.63,-1.7))+1.9*t)
    height+=0.06*cos(p.dot(Vector2(3.1,1.86))+1.78*t)
    return float(settings.amplitude)*height

# Window emitters are evaluated on the radiance cubemap. Their rectangular
# footprints affect rough and polished surfaces without obscuring the horizon.
const STUDIO = """
shader_type sky;
uniform vec3 zenith : source_color;
uniform vec3 horizon : source_color;
uniform vec3 floor_color : source_color;
uniform int count;
uniform vec3 directions[6];
uniform vec3 widths[6];
uniform vec3 heights[6];
uniform vec3 energy[6];
void sky() {
    vec3 n=EYEDIR;
    COLOR=mix(horizon,n.y>0.0?zenith:floor_color,pow(abs(n.y),0.52));
    if (AT_CUBEMAP_PASS) {
        for (int i=0;i<6;i++) {
            if (i>=count) break;
            float z=dot(directions[i],n);
            vec2 box=abs(vec2(dot(widths[i],n),dot(heights[i],n)));
            float inside=1.0-smoothstep(max(0.0,z*0.86),max(0.0,z)+0.001,max(box.x,box.y));
            if (z>0.0) COLOR+=energy[i]*inside;
        }
    }
}
"""

static func studio(e:Dictionary,sky:ProceduralSkyMaterial) -> ShaderMaterial:
    var mat:=ShaderMaterial.new()
    mat.shader=Shader.new()
    mat.shader.code=STUDIO
    mat.set_shader_parameter("zenith",sky.sky_top_color)
    mat.set_shader_parameter("horizon",sky.sky_horizon_color)
    mat.set_shader_parameter("floor_color",sky.ground_bottom_color)
    var directions:=PackedVector3Array()
    var widths:=PackedVector3Array()
    var heights:=PackedVector3Array()
    var energy:=PackedVector3Array()
    var boxes:Array=e.softboxes
    for light in boxes:
        var d:=Vector3(light.direction[0],light.direction[1],light.direction[2]).normalized()
        var ref:=Vector3.RIGHT if absf(d.y)>0.99 else Vector3.UP
        var x:=ref.cross(d).normalized().rotated(d,deg_to_rad(light.get("roll",0.0)))
        var c:=Color(light.color).srgb_to_linear()
        directions.append(d)
        widths.append(x/tan(deg_to_rad(light.size[0])*0.5))
        heights.append(d.cross(x)/tan(deg_to_rad(light.size[1])*0.5))
        energy.append(Vector3(c.r,c.g,c.b)*float(light.energy))
    for values in [directions,widths,heights,energy]:
        values.resize(6)
    mat.set_shader_parameter("count",boxes.size())
    mat.set_shader_parameter("directions",directions)
    mat.set_shader_parameter("widths",widths)
    mat.set_shader_parameter("heights",heights)
    mat.set_shader_parameter("energy",energy)
    return mat

static func make_panorama(data:Dictionary)->ImageTexture:
    var pixels:=Marshalls.base64_to_raw(data.data)
    var width:=int(data.width)
    var image:=Image.create_from_data(width,width>>1,false,Image.FORMAT_RGBE9995,pixels)
    return ImageTexture.create_from_image(image)

static func light_scene(root:Node3D,e:Dictionary,water:Array,panoramas:Dictionary={}) -> void:
    var sun:=DirectionalLight3D.new()
    root.add_child(sun)
    var direction:Array=e.get("direction",[-0.5,-0.75,-0.48])
    var axis:=Vector3(direction[0],direction[1],direction[2]).normalized()
    sun.look_at_from_position(Vector3.ZERO,axis, Vector3.RIGHT if absf(axis.y)>0.99 else Vector3.UP)
    sun.light_energy=SUN_SCALE*float(e.get("energy",1.5))
    sun.light_color=Color(e.get("sun","#ffe7c0"))
    sun.shadow_enabled=e.get("shadows",true)
    sun.directional_shadow_max_distance=e.get("shadowDistance",110)
    sun.shadow_bias=e.get("shadowBias",0.035)
    sun.shadow_normal_bias=e.get("shadowNormalBias",1.0)
    sun.shadow_opacity=e.get("shadowOpacity",1.0)
    var env:=Environment.new()
    var horizon:=Color(e.get("horizon","#c8dde0"))
    var sky:=ProceduralSkyMaterial.new()
    sky.sky_top_color=Color(e.get("sky","#4283b4"))
    sky.sky_horizon_color=horizon
    sky.ground_horizon_color=horizon
    sky.ground_bottom_color=Color(e.get("ground","#43657b"))
    sky.sky_curve=0.28
    sky.sun_angle_max=8.0
    sky.sun_curve=0.12
    env.background_mode=Environment.BG_SKY
    env.sky=Sky.new()
    env.sky.radiance_size=Sky.RADIANCE_SIZE_128 if e.has("softboxes") or e.has("panorama") else Sky.RADIANCE_SIZE_64
    if e.has("panorama"):
        var pano:=PanoramaSkyMaterial.new()
        pano.panorama=panoramas[e.panorama]
        pano.energy_multiplier=e.get("skyEnergy",1.0)
        env.sky_rotation=Vector3(0,e.get("skyRotation",0),0)
        env.sky.sky_material=pano
    else:env.sky.sky_material=studio(e,sky) if e.has("softboxes") else sky
    var sky_fill:=float(e.get("skyFill",1.0 if e.has("panorama") else 0.0))
    env.ambient_light_source=Environment.AMBIENT_SOURCE_SKY if sky_fill>0.0 else Environment.AMBIENT_SOURCE_COLOR
    env.ambient_light_sky_contribution=sky_fill
    env.ambient_light_color=Color(e.get("ambient","#dbeafe"))
    env.ambient_light_energy=FILL_SCALE*float(e.get("fill",0.57))
    env.fog_enabled=e.get("fog",0.0)>0.0
    env.fog_density=e.get("fog",0.0)
    env.fog_light_color=horizon
    env.fog_sky_affect=0
    env.tonemap_mode={"linear":Environment.TONE_MAPPER_LINEAR,"aces":Environment.TONE_MAPPER_ACES,"filmic":Environment.TONE_MAPPER_FILMIC,"reinhard":Environment.TONE_MAPPER_REINHARDT,"agx":Environment.TONE_MAPPER_AGX}[e.get("tone","filmic")]
    env.tonemap_exposure=e.get("exposure",0.9)
    var world:=WorldEnvironment.new()
    world.environment=env
    root.add_child(world)
    for shader in water:
        shader.set_shader_parameter("thrust",0.0)
        shader.set_shader_parameter("sky",horizon)
        shader.set_shader_parameter("sunlight",-axis)
