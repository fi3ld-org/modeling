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
uniform vec4 vessel;
uniform float thrust;
uniform vec3 sky : source_color;
#ifdef REFLECTIONS
uniform highp sampler2D opaque_depth : hint_depth_texture, filter_nearest, repeat_disable;
uniform sampler2D opaque_color : hint_screen_texture, filter_linear, repeat_disable;
uniform float strength;
uniform float reach;

// Reconstruct positive view distance for the compatibility and reverse-Z
// backends. This works for perspective or orthographic projection.
float depth_of(vec2 uv, mat4 inv) {
    float z=textureLod(opaque_depth,uv,0.0).r;
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
    z=z*2.0-1.0;
#endif
    float w=inv[2].w*z+inv[3].w;
    return -(inv[2].z*z+inv[3].z)/max(w,1e-8);
}

// Fixed work, biased toward the contact line. Intersect the sampled
// depth plane a second time to reject disconnected foreground objects.
// The fallback is the authored water, never a clamped strip of sky.
vec4 trace_water(vec3 origin, vec3 ray, mat4 project, mat4 inv) {
    float last=0.0;
    for (int i=1;i<=12;i++) {
        float a=float(i)/12.0;
        float t=reach*a*a;
        vec3 sample_pos=origin+t*ray;
        vec4 h=project*vec4(sample_pos,1.0);
        if(h.w<0.0001) break;
        vec2 uv=0.5+0.5*h.xy/h.w;
        if(max(abs(uv.x-0.5),abs(uv.y-0.5))>=0.5) break;
        float z=depth_of(uv,inv);
        float delta=-sample_pos.z-z;
        if(delta>0.0 && delta<1.6*(t-last) && ray.z<-0.001) {
            float refined=clamp(t+delta/ray.z,last,t);
            vec3 hit=origin+ray*refined;
            h=project*vec4(hit,1.0);
            uv=0.5+0.5*h.xy/h.w;
            float drift=abs(depth_of(uv,inv)+hit.z);
            float confidence=1.0-smoothstep(0.01,0.015+0.46*(t-last),drift);
            float edge=min(min(uv.x,uv.y),min(1.0-uv.x,1.0-uv.y));
            confidence*=smoothstep(0.0,0.045,edge)*(1.0-smoothstep(0.69,1.0,refined/reach));
            if(confidence>0.02) return vec4(textureLod(opaque_color,uv,0.0).rgb,confidence);
        }
        last=t;
    }
    return vec4(0.0);
}
#endif
#ifdef EDGE_FADE
uniform float fade_border;
#endif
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
    vec3 eye=PROJECTION_MATRIX[3].w==0.0 ? normalize(CAMERA_POSITION_WORLD-world) : INV_VIEW_MATRIX[2].xyz;
#ifdef REFLECTIONS
    // Keep a calm, flat surface when wave height is zero. Smaller bands
    // break up reflections without displacing more vertices.
    float ripple=clamp(height*frequency,0.0,0.16);
    n=normalize(wave_normal+ripple*vec3(fine*0.42,0.0,0.27*sin(p.x*7.0+t)+0.13*fine));
#endif
    float rim=pow(1.-clamp(dot(n,eye),0.,1.),3.);
    vec3 reflection=reflect(-eye,n);
    float glint=pow(max(0.,dot(reflection,normalize(sunlight))),65.);
    float crest=smoothstep(.72,.86,swell+.18*fine);
    vec3 water=mix(deep,shallow,clamp(.45+.44*swell+.11*fine,0.,1.));
    water=mix(water,sky,.68*rim);
#ifdef REFLECTIONS
    vec3 bounced=normalize(mix(reflect(-eye,vec3(0.,1.,0.)),reflection,0.52));
    vec4 reflected=trace_water(VERTEX, mat3(VIEW_MATRIX)*bounced, PROJECTION_MATRIX, INV_PROJECTION_MATRIX);
    float fresnel=0.46+0.54*rim;
    water=mix(water,reflected.rgb,strength*reflected.a*fresnel);
    crest*=0.34;
#endif
#ifdef EDGE_FADE
    vec2 border=min(UV,vec2(1.0)-UV);
    ALPHA=smoothstep(0.,fade_border,min(border.x,border.y));
#endif
    if (thrust>.001) {
        vec2 drift=world.xz-vessel.xy;
        float aft=dot(drift,vessel.zw);
        float beam=abs(dot(drift,vec2(-vessel.w,vessel.z)));
        float tail=smoothstep(-1.1,.7,aft)*(1.-smoothstep(1.,10.,aft));
        float distance_to_wake=abs(beam-(.52+.32*aft+.09*fine));
        float trails=1.-smoothstep(.0,.48,distance_to_wake);
        float spray=smoothstep(.03,.6,.35+fine*.45+.22*sin(aft*9.-clock*4.));
        crest=clamp(crest+tail*trails*thrust*spray*1.6,0.,1.);
    }
    ALBEDO=mix(water,foam,.8*crest)+foam*glint*1.7;
}
"""

# At most four shader variants exist. Material parameters, time, colors
# and boat wakes stay local even when a story switches water surfaces.
static var variants:={}

static func build(m:Dictionary)->ShaderMaterial:
    var water := ShaderMaterial.new()
    var defines:=""
    if m.water.get("reflection",0)>0:
        defines+="#define REFLECTIONS\n"
    if m.water.get("edgeFade",0)>0:
        defines+="#define EDGE_FADE\n"
    if not variants.has(defines):
        var shader:=Shader.new()
        shader.code=defines+WATER
        variants[defines]=shader
    water.shader=variants[defines]
    # Screen-reading water and feathered edges use the transparent pass.
    # They sit after the film and before spray, light shafts and glass.
    if not defines.is_empty():
        water.render_priority=Material.RENDER_PRIORITY_MIN+1
    if m.water.get("reflection",0)>0:
        water.set_shader_parameter("strength",float(m.water.reflection))
        water.set_shader_parameter("reach",float(m.water.get("reach",8)))
    if m.water.get("edgeFade",0)>0:
        water.set_shader_parameter("fade_border",float(m.water.edgeFade))
    water.set_meta("displaces_vertices",true)
    water.set_shader_parameter("shallow",Color(m.color))
    water.set_shader_parameter("deep",Color(m.water.depth))
    water.set_shader_parameter("foam",Color(m.water.foam))
    water.set_shader_parameter("height",float(m.water.amplitude))
    water.set_shader_parameter("frequency",float(m.water.frequency))
    water.set_shader_parameter("rate",float(m.water.speed))
    return water
