extends RefCounted

# A trusted material library. Documents can choose parameters, never upload shader source.
const WATER = """
shader_type spatial;
render_mode cull_disabled, unshaded;
uniform vec3 shallow : source_color;
uniform vec3 deep : source_color;
uniform vec3 foam : source_color;
uniform float height;
uniform float frequency;
uniform float rate;
uniform float clock;
uniform vec3 sunlight;
uniform vec3 sky : source_color;
varying vec3 world;
varying float swell;
varying vec3 wave_normal;
float waves(vec2 uv, float t) {
    return 0.53*sin(dot(uv,vec2(0.8,0.4))+t)
      +0.26*sin(dot(uv,vec2(-0.2,1.3))-1.29*t)
      +0.15*sin(dot(uv,vec2(1.63,-1.7))+1.9*t)
      +0.06*cos(dot(uv,vec2(3.1,1.86))+1.78*t);
}
void vertex() {
    world=(MODEL_MATRIX*vec4(VERTEX,1.0)).xyz;
    vec2 p=world.xz*frequency;
    float t=clock*rate;
    swell=waves(p,t);
    VERTEX.y+=swell*height;
    world.y+=swell*height;
    vec2 slope=vec2(waves(p+vec2(.03,0.),t),waves(p+vec2(0.,.03),t))-vec2(swell);
    wave_normal=normalize(vec3(-slope.x*height*frequency,.03,-slope.y*height*frequency));
}
void fragment() {
    vec2 p=world.xz*frequency;
    float t=clock*rate;
    float fine=waves(p*3.1,t*1.6)+0.4*waves(p*8.0,t*2.7);
    vec3 n=normalize(wave_normal+vec3(fine*.08,0.,.04*sin(p.x*7.+t)+.03*fine));
    vec3 eye=normalize(CAMERA_POSITION_WORLD-world);
    float rim=pow(1.-clamp(dot(n,eye),0.,1.),3.);
    vec3 reflection=reflect(-eye,n);
    float glint=pow(max(0.,dot(reflection,normalize(sunlight))),65.);
    float crest=smoothstep(.72,.86,swell+.18*fine);
    vec3 water=mix(deep,shallow,clamp(.45+.44*swell+.11*fine,0.,1.));
    water=mix(water,sky,.68*rim);
    ALBEDO=mix(water,foam,.72*crest)+foam*glint*1.7;
}
"""

static func make_texture(data: Dictionary) -> ImageTexture:
    var pixels := Marshalls.base64_to_raw(data.data)
    var image := Image.create_from_data(int(data.size),int(data.size),false,Image.FORMAT_RGB8,pixels)
    image.generate_mipmaps()
    return ImageTexture.create_from_image(image)

static func build(m:Dictionary,maps:Dictionary) -> Material:
    if m.has("water"):
        var water := ShaderMaterial.new()
        water.shader=Shader.new()
        water.shader.code=WATER
        water.set_shader_parameter("shallow",Color(m.color))
        water.set_shader_parameter("deep",Color(m.water.depth))
        water.set_shader_parameter("foam",Color(m.water.foam))
        water.set_shader_parameter("height",float(m.water.amplitude))
        water.set_shader_parameter("frequency",float(m.water.frequency))
        water.set_shader_parameter("rate",float(m.water.speed))
        return water
    var mat:=StandardMaterial3D.new()
    mat.albedo_color=Color(m.color,float(m.get("opacity",1)))
    if m.has("texture"):
        mat.albedo_texture=maps[m.texture]
        mat.uv1_scale=Vector3.ONE*float(m.get("uvScale",1))
    mat.roughness=m.get("roughness",0.7)
    mat.metallic=m.get("metallic",0.0)
    if m.has("emission"):
        mat.emission_enabled=true
        mat.emission=Color(m.emission)
        mat.emission_energy_multiplier=m.get("energy",1.0)
    if m.get("doubleSided",false): mat.cull_mode=BaseMaterial3D.CULL_DISABLED
    if m.get("unlit",false): mat.shading_mode=BaseMaterial3D.SHADING_MODE_UNSHADED
    if mat.albedo_color.a<1: mat.transparency=BaseMaterial3D.TRANSPARENCY_ALPHA
    return mat

static func light_scene(root:Node3D,e:Dictionary,water:Array) -> void:
    var sun:=DirectionalLight3D.new()
    root.add_child(sun)
    var direction:Array=e.get("direction",[-0.5,-0.75,-0.48])
    var axis:=Vector3(direction[0],direction[1],direction[2]).normalized()
    sun.look_at_from_position(Vector3.ZERO,axis, Vector3.RIGHT if absf(axis.y)>0.99 else Vector3.UP)
    sun.light_energy=0.27*float(e.get("energy",1.5))
    sun.light_color=Color(e.get("sun","#ffe7c0"))
    sun.shadow_enabled=e.get("shadows",true)
    sun.directional_shadow_max_distance=110
    sun.shadow_bias=0.035
    sun.shadow_normal_bias=1.0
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
    env.sky.radiance_size=Sky.RADIANCE_SIZE_64
    env.sky.sky_material=sky
    env.ambient_light_source=Environment.AMBIENT_SOURCE_COLOR
    env.ambient_light_color=Color(e.get("ambient","#dbeafe"))
    env.ambient_light_energy=0.57*float(e.get("fill",0.57))
    env.fog_enabled=e.get("fog",0.0)>0.0
    env.fog_density=e.get("fog",0.0)
    env.fog_light_color=horizon
    env.fog_sky_affect=0
    env.tonemap_mode=Environment.TONE_MAPPER_FILMIC
    env.tonemap_exposure=0.9
    var world:=WorldEnvironment.new()
    world.environment=env
    root.add_child(world)
    for shader in water:
        shader.set_shader_parameter("sky",horizon)
        shader.set_shader_parameter("sunlight",-axis)
