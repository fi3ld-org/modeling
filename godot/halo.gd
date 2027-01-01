extends RefCounted

# This glow is optical. Test the emitter against the opaque depth buffer,
# not the corners of its camera-facing quad. A background plane at an angle
# must not cut a visible sun in half. Hidden sources still contribute nothing.
const OPTICS="""
shader_type spatial;
render_mode unshaded, cull_disabled, blend_add, depth_draw_never, depth_test_disabled, shadows_disabled, fog_disabled;
uniform highp sampler2D opaque_depth : hint_depth_texture, filter_nearest, repeat_disable;
uniform vec3 tint : source_color;
uniform float gain;
uniform float rays;
uniform float diameter;
varying flat vec3 source;
varying flat float near_fade;

void vertex() {
    vec4 center = MODELVIEW_MATRIX[3];
    vec4 clip = PROJECTION_MATRIX * center;
    source = clip.xyz / max(clip.w, 1e-6);
    source.xy = source.xy * 0.5 + 0.5;
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
    source.z = source.z * 0.5 + 0.5;
#endif
    float scale = min(length(MODELVIEW_MATRIX[0].xyz), min(length(MODELVIEW_MATRIX[1].xyz), length(MODELVIEW_MATRIX[2].xyz)));
    float extent = max(1e-6, diameter * scale);
    near_fade = PROJECTION_MATRIX[3].w == 0.0 ? smoothstep(0.03,0.5,-center.z/extent) : 1.0;
    center.xy += extent * VERTEX.xy;
    POSITION = PROJECTION_MATRIX * center;
}

void fragment() {
    if (source.x < 0.0 || source.y < 0.0 || source.x > 1.0 || source.y > 1.0) discard;
    if (textureLod(opaque_depth,source.xy,0.0).r > source.z + 0.000001) discard;
    vec2 p = abs(2.0 * UV - 1.0);
    float r = length(p);
    float core = exp(-40.0*r*r) + 1.8*exp(-500.0*r*r);
    float veil = 0.44*exp(-4.6*r);
    float line = min(p.y,abs(0.8660254*p.x - 0.5*p.y));
    float star = rays * exp(-line*90.0) * exp(-r*3.2);
    ALBEDO = mix(tint,vec3(1.0),0.42*exp(-100.0*r*r));
    ALPHA = clamp(gain*(core+veil+star)*near_fade*(1.0-smoothstep(0.6,1.0,r)),0.0,1.0);
}
"""
var shader:Shader
var quad:QuadMesh

func build(parent:Node3D,s:Dictionary)->MeshInstance3D:
    if not shader:
        shader=Shader.new()
        shader.code=OPTICS
        quad=QuadMesh.new()
    var visual:=MeshInstance3D.new()
    visual.mesh=quad
    var style:=ShaderMaterial.new()
    style.shader=shader
    style.set_shader_parameter("tint",Color(s.color))
    style.set_shader_parameter("diameter",s.diameter)
    style.set_shader_parameter("gain",s.get("energy",1.0))
    style.set_shader_parameter("rays",s.get("rays",0.0))
    visual.material_override=style
    visual.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
    visual.custom_aabb=AABB(-Vector3.ONE*s.diameter,2.0*Vector3.ONE*s.diameter)
    parent.add_child(visual)
    return visual
