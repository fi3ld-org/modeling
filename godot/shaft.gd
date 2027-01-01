extends RefCounted

# Draw only the exit faces of the swept aperture. For each covered pixel,
# integrate the segment inside the volume from the near plane to the first
# opaque surface. No view-facing sprites or full viewport pass.
const VOLUME="""
shader_type spatial;
render_mode unshaded, cull_front, blend_add, depth_test_disabled, depth_draw_never, shadows_disabled, fog_disabled;
uniform highp sampler2D opaque_depth : hint_depth_texture, filter_nearest, repeat_disable;
uniform vec2 aperture;
uniform float end_scale;
uniform vec3 travel;
uniform vec3 tint : source_color;
uniform float density;
uniform float softness;
varying flat mat4 local_view;

void vertex() {
    // An animated parent can shrink through zero. A singular volume has
    // no path length and must never feed an undefined inverse to clipping.
    local_view = mat4(0.0);
    if (abs(determinant(mat3(MODELVIEW_MATRIX))) > 1e-20) {
        local_view = inverse(MODELVIEW_MATRIX);
    }
    // Keep positive winding for either sign of travel.z. The fragment
    // intersection clips the actual interval, even with an exit beyond far.
    float u = 0.5 + VERTEX.z * sign(travel.z);
    vec3 surface = vec3(aperture * VERTEX.xy * mix(1.0, end_scale, u), 0.0) + u * travel;
    POSITION = PROJECTION_MATRIX * MODELVIEW_MATRIX * vec4(surface, 1.0);
    POSITION.z = 0.5 * POSITION.w;
}

vec3 to_box(vec3 p) {
    float u = p.z / travel.z;
    return vec3((p.xy - u * travel.xy) / aperture, u);
}

float profile(vec3 p) {
    // Penumbra widens away from the aperture. Taper the ends so a
    // grazing view does not reveal the far cap as a solid sheet.
    float edge = 0.5 - max(abs(p.x), abs(p.y)) / max(0.001, mix(1.0, end_scale, p.z));
    float lateral = smoothstep(0.0, softness * (0.18 + 0.82 * p.z), edge);
    return lateral * smoothstep(0.0, softness, min(9.0 * p.z, 3.0 * (1.0 - p.z)));
}

// Eight-point Gauss-Legendre quadrature on the visible chord, with samples
// concentrated near the ends where most of the soft edge variation occurs.
float coverage(vec3 center, vec3 half_span) {
    if (softness == 0.0) return 1.0;
    vec3 a = half_span * 0.96028986;
    vec3 b = half_span * 0.79666648;
    vec3 c = half_span * 0.52553241;
    vec3 d = half_span * 0.18343464;
    return 0.05061427 * (profile(center+a)+profile(center-a))
         + 0.11119052 * (profile(center+b)+profile(center-b))
         + 0.15685332 * (profile(center+c)+profile(center-c))
         + 0.18134189 * (profile(center+d)+profile(center-d));
}

void fragment() {
    vec2 ndc = SCREEN_UV * 2.0 - 1.0;
    float z = textureLod(opaque_depth, SCREEN_UV, 0.0).r;
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
    z = z * 2.0 - 1.0;
#endif
    // Reverse Z. Background depth reconstructs the far plane, not zero
    // travel. Starting at the near plane also handles orthographic rays.
    vec4 front = INV_PROJECTION_MATRIX * vec4(ndc, 1.0, 1.0);
    vec4 back = INV_PROJECTION_MATRIX * vec4(ndc, z, 1.0);
    vec3 a = front.xyz / front.w;
    vec3 b = back.xyz / max(back.w, 1e-8);
    vec3 line = mat3(local_view) * (b-a);
    float span = length(line);
    vec3 ray = line / max(1e-8, span);
    vec3 start = to_box((local_view * vec4(a, 1.0)).xyz);
    vec3 dir = to_box(ray);
    // Clip against z in [0,1] and four sloping side planes. For each
    // inequality q*t <= k, positive q limits the exit, negative the entry.
    float slope = (end_scale-1.0)*0.5;
    vec4 k = vec4(0.5 + start.z*slope) - vec4(start.xy, -start.xy);
    vec4 q = vec4(dir.xy, -dir.xy) - vec4(dir.z*slope);
    vec4 leave = k / max(q,vec4(1e-10));
    vec4 enter = k / max(-q,vec4(1e-10));
    vec4 limits = mix(leave,enter,lessThan(q,vec4(0.0)));
    vec4 lower = mix(vec4(0.0), -limits, lessThan(q,vec4(0.0)));
    vec4 upper = mix(limits, vec4(span), lessThan(q,vec4(0.0)));
    float inv_z = (dir.z<0.0 ? -1.0 : 1.0) / max(abs(dir.z),1e-10);
    vec2 ends = (vec2(0.0,1.0)-start.zz)*inv_z;
    float begin = max(max(max(lower.x,lower.y),max(lower.z,lower.w)),max(0.0,min(ends.x,ends.y)));
    float end = min(min(min(upper.x,upper.y),min(upper.z,upper.w)),min(span,max(ends.x,ends.y)));
    if (end <= begin) discard;
    vec3 middle = start + 0.5 * (begin+end) * dir;
    float depth = (end-begin) * coverage(middle, 0.5 * (end-begin) * dir);
    // Mild forward scattering when looking back toward the opening.
    float facing = max(0.0,-dot(ray, normalize(travel)));
    ALBEDO = tint;
    ALPHA = (0.76 + 0.24 * facing * facing) * (1.0 - exp(-density*depth));
}
"""

const DUST="""
shader_type spatial;
render_mode unshaded, blend_add, depth_draw_never, shadows_disabled, fog_disabled;
uniform vec2 aperture;
uniform float end_scale;
uniform vec3 travel;
uniform vec3 tint : source_color;
uniform float radius;
uniform float cycle;
varying flat float energy;

void vertex() {
    // Closed trajectories, evaluated from scene time rather than frame
    // history. Motes fade near the boundary and wrap only while invisible.
    vec4 seed = INSTANCE_CUSTOM;
    float angle = 6.28318531 * (cycle * (3.0 + floor(6.0*seed.w)) + seed.z);
    vec3 q = fract(seed.xyz + vec3(0.052*sin(angle),
                   0.016*cos(angle) - cycle * (1.0 + floor(3.0*seed.x)),
                   0.019*sin(2.0*angle)));
    vec3 edge = min(q,1.0-q);
    float fade = smoothstep(0.0,0.1,min(edge.x,min(edge.y,edge.z)));
    vec3 center = vec3((q.xy-0.5) * aperture * mix(1.0, end_scale, q.z), 0.0) + travel*q.z;
    // Reduce sparkle from subpixel spheres, preserving projected energy.
    float size = radius * (0.65 + 0.7*seed.w);
    vec4 eye = MODELVIEW_MATRIX * vec4(center,1.0);
    float distance_w = PROJECTION_MATRIX[3].w == 0.0 ? max(0.001,-eye.z) : 1.0;
    float pixels = size * length(MODELVIEW_MATRIX[0].xyz) * abs(PROJECTION_MATRIX[1].y)
                 * VIEWPORT_SIZE.y * 0.5 / distance_w;
    float spread = clamp(0.8/max(pixels,0.001),1.0,3.0);
    VERTEX = center + VERTEX * size * spread;
    // Let motes go softly out of focus as they approach the lens, rather
    // than projecting a large, bright polygon when walking through one.
    float focus = smoothstep(0.06,0.25,pixels) * (1.0 - smoothstep(1.0,6.0,pixels));
    energy = fade * focus * (0.65+0.18*sin(2.0*angle+seed.x*6.28)) / (spread*spread);
}

void fragment() {
    vec3 eye = PROJECTION_MATRIX[3].w == 0.0 ? -normalize(VERTEX) : vec3(0.0,0.0,1.0);
    ALBEDO = tint;
    float face = clamp(dot(NORMAL,eye),0.0,1.0);
    ALPHA = energy * face * face * face;
}
"""

var halo:=preload("res://halo.gd").new()
var beam:Shader
var dust:Shader
var visuals:Array[GeometryInstance3D]=[]
var moving:Array[ShaderMaterial]=[]

func enabled(active:bool)->void:
    for visual in visuals:visual.visible=active

func pose(seconds:float)->void:
    if moving.is_empty():return
    var cycle:=fposmod(seconds,120.0)/120.0
    for material in moving:material.set_shader_parameter("cycle",cycle)

func attach(parent:Node3D,visual:GeometryInstance3D,bounds:AABB,program:Shader,settings:Dictionary)->ShaderMaterial:
    var material:=ShaderMaterial.new()
    material.shader=program
    material.set_shader_parameter("aperture",Vector2(settings.size[0],settings.size[1]))
    material.set_shader_parameter("end_scale",settings.get("endScale",1.0))
    var d:Array=settings.direction
    material.set_shader_parameter("travel",Vector3(d[0],d[1],d[2]))
    material.set_shader_parameter("tint",Color(settings.get("color","#ffdda0")))
    visual.material_override=material
    visual.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
    visual.custom_aabb=bounds
    parent.add_child(visual)
    visuals.append(visual)
    return material

func build(parent:Node3D,s:Dictionary)->void:
    var d:=Vector3(s.direction[0],s.direction[1],s.direction[2])
    var opening:=Vector3(s.size[0],s.size[1],0)
    var extent:=opening*maxf(1.0,s.get("endScale",1.0))
    var bounds:=AABB(d.min(Vector3.ZERO)-0.5*extent,extent+d.abs())
    var density:float=s.get("density",0.08)
    if density>0.0:
        if not beam:
            beam=Shader.new()
            beam.code=VOLUME
        var solid:=MeshInstance3D.new()
        solid.mesh=BoxMesh.new()
        var material:=attach(parent,solid,bounds,beam,s)
        material.render_priority=Material.RENDER_PRIORITY_MIN+2
        material.set_shader_parameter("density",density)
        material.set_shader_parameter("softness",s.get("softness",0.16))
    var count:=clampi(s.get("dust",0),0,256)
    if not count:return
    if not dust:
        dust=Shader.new()
        dust.code=DUST
    var radius:float=s.get("dustSize",0.005)
    var sphere:=SphereMesh.new()
    sphere.radius=1.0
    sphere.height=2.0
    sphere.radial_segments=6
    sphere.rings=2
    var group:=MultiMesh.new()
    group.mesh=sphere
    group.transform_format=MultiMesh.TRANSFORM_3D
    group.use_custom_data=true
    group.instance_count=count
    var rng:=RandomNumberGenerator.new()
    rng.seed=int(s.get("seed",1))
    for i in count:
        group.set_instance_transform(i,Transform3D.IDENTITY)
        group.set_instance_custom_data(i,Color(rng.randf(),rng.randf(),rng.randf(),rng.randf()))
    var particles:=MultiMeshInstance3D.new()
    particles.multimesh=group
    var material:=attach(parent,particles,bounds.grow(radius*4.1),dust,s)
    material.render_priority=Material.RENDER_PRIORITY_MIN+3
    material.set_shader_parameter("radius",radius)
    moving.append(material)

func bind(nodes:Array,parts:Dictionary)->void:
    visuals.clear()
    moving.clear()
    if DisplayServer.get_name()=="headless":return
    for item in nodes:
        if item.has("shaft"):build(parts[item.id],item.shaft)
        if item.has("halo"):visuals.append(halo.build(parts[item.id],item.halo))
