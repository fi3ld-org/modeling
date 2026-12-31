extends RefCounted

# Screen-space transmission for a rigid, smooth or creased turned solid.
# All instances of one (mesh, material) pair share the program and profile.
# The scene supplies only data. Never concatenate file content into the shader.
const LIMIT:=64
const GLASS="""
shader_type spatial;
render_mode cull_back, depth_draw_never;

uniform vec4 contours[64]; // local (radius, axial) at the ends of each segment
uniform vec4 slopes[64];   // outward normals at these two ends
uniform int edge_count;
uniform vec3 axis;
uniform float ior;
uniform float weight;
uniform float blur;
uniform vec3 tint : source_color;
uniform sampler2D opaque_image : hint_screen_texture, filter_linear_mipmap, repeat_disable;
uniform sampler2D opaque_depth : hint_depth_texture, filter_nearest, repeat_disable;
varying vec3 local_point;
varying flat mat3 to_local;

void vertex() {
    local_point = VERTEX;
    // The full affine basis can include shear through a scaled parent.
    // Invert it once per vertex. A collapsed solid has no second surface.
    mat3 basis = mat3(MODELVIEW_MATRIX);
    to_local = mat3(0.0);
    if (abs(determinant(basis))>1e-20) {to_local = inverse(basis);}
}

// Intersect the inward ray with each axial frustum, selecting the first
// outward crossing. Caps are planes. For other segments the signed line
// n.r * radius = constant - n.y * axial gives one quadratic. The sign of
// the gradient at an exit selects a single root, even for hollow objects.
vec3 second_face(vec3 p, vec3 ray, out float distance_out) {
    float z = dot(p, axis);
    float dz = dot(ray, axis);
    vec3 radial = p - axis * z;
    vec3 dr = ray - axis * dz;
    float aa = dot(dr,dr);
    float bb = dot(dr,radial);
    float cc = dot(radial,radial);
    float closest = 1e20;
    vec3 normal_out = vec3(0.0);
    for (int i=0; i<edge_count; ++i) {
        vec4 edge = contours[i];
        vec2 delta = edge.zw-edge.xy;
        vec2 n = normalize(vec2(delta.y,-delta.x));
        float off = dot(n,edge.xy) - n.y*z;
        float rate = -n.y*dz;
        float at;
        if (abs(n.x)<0.000001) {
            if (rate>=-0.000001) {continue;}
            at = -off/rate;
        } else {
            float rr = n.x*n.x;
            float a = rr*aa-rate*rate;
            float b = rr*bb-off*rate;
            float c = rr*cc-off*off;
            float det = b*b-a*c;
            if (det<=0.0) {continue;}
            float root = sign(n.x)*sqrt(det);
            // Use the conjugate to avoid cancellation at the silhouette.
            if (b*root>0.0) {
                at = -c/(b+root);
            } else {
                if (abs(a)<1e-12) {continue;}
                at = (root-b)/a;
            }
            if ((off+at*rate)*n.x < 0.0) {continue;}
        }
        if (at<=0.0 || at>=closest) {continue;}
        vec3 in_plane = radial+at*dr;
        float r = length(in_plane);
        vec2 rel = vec2(r,z+at*dz)-edge.xy;
        float u = dot(rel,delta)/dot(delta,delta);
        if (u < -0.0002 || u > 1.0002) {continue;}
        vec4 ends = slopes[i];
        vec2 shading = mix(ends.xy,ends.zw,clamp(u,0.0,1.0));
        normal_out = in_plane*(shading.x/max(r,1e-10))+axis*shading.y;
        closest = at;
    }
    distance_out = closest;
    return normal_out;
}

// Intersect the outgoing ray with the opaque background. Reproject
// against the new depth for slanted surfaces. Stay on screen and avoid
// pulling a foreground occluder across the glass.
vec2 backdrop(vec2 original, vec3 point, vec3 ray, mat4 proj, mat4 inv_proj) {
    if (ray.z >= -0.0001) {return original;}
    vec2 uv = original;
    for (int j=0; j<5; ++j) {
        float z = textureLod(opaque_depth,uv,0.0).r;
        #if CURRENT_RENDERER == RENDERER_COMPATIBILITY
        z = z*2.0-1.0;
        #endif
        vec4 view = inv_proj*vec4(uv*2.0-1.0,z,1.0);
        float t = (view.z/view.w-point.z)/ray.z;
        if (t<=0.0) {return original;}
        vec4 pixel = proj*vec4(point+ray*t,1.0);
        vec2 next_uv = 0.5+0.5*pixel.xy/pixel.w;
        if (any(lessThan(next_uv,vec2(0.0))) || any(greaterThan(next_uv,vec2(1.0)))) {return original;}
        if (length(next_uv-uv)<0.0001) {return next_uv;}
        uv = next_uv;
    }
    return uv;
}

float reflectance(float base, float facing) {
    return base+(1.0-base)*pow(clamp(1.0-facing,0.0,1.0),5.0);
}

void fragment() {
    vec3 incoming = (PROJECTION_MATRIX[3].w>0.5) ? vec3(0.0,0.0,-1.0) : normalize(VERTEX);
    vec3 front = normalize(NORMAL);
    vec3 inside = refract(incoming,front,1.0/ior);
    vec2 uv = SCREEN_UV;
    vec3 line = to_local*inside;
    float speed = length(line);
    float travel = 0.0;
    vec3 far_normal = vec3(0.0);
    if (speed>0.0) {far_normal = second_face(local_point,line/speed,travel);}
    float ratio = (ior-1.0)/(ior+1.0);
    float f0 = ratio*ratio;
    float transmitted = 1.0-reflectance(f0,-dot(incoming,front));
    if (dot(far_normal,far_normal)>0.00001) {
        vec3 outward = normalize(transpose(to_local)*far_normal);
        vec3 away = refract(inside,-outward,ior);
        if (dot(away,away)>0.0001) {
            vec3 start = VERTEX+inside*(travel/speed);
            uv = backdrop(SCREEN_UV,start,away,PROJECTION_MATRIX,INV_PROJECTION_MATRIX);
            transmitted *= 1.0-reflectance(f0,dot(away,outward));
        } else {
            transmitted = 0.0;
        }
    }
    vec3 source = textureLod(opaque_image,uv,blur*blur*7.0).rgb;
    ALBEDO = tint*(1.0-weight);
    EMISSION = source*tint*weight*transmitted;
    ROUGHNESS = blur;
    SPECULAR = min(1.0,2.5*ratio);
    ALPHA = 1.0;
}
"""

var shader:Shader
var profiles:={}
var materials:={}
var clear:={}
var variants:={}

func reset(optics:Dictionary,source:Dictionary)->void:
    profiles=optics.get("profiles",{})
    materials=source
    clear.clear()
    variants.clear()
    for key in optics.get("materials",[]):clear[key]=true

static func uniform_rows(list:Array)->PackedVector4Array:
    var rows:=PackedVector4Array()
    rows.resize(LIMIT)
    for i in list.size():
        var row:Array=list[i]
        rows[i]=Vector4(row[0],row[1],row[2],row[3])
    return rows

func resolve(node:Dictionary, fallback:Material)->Material:
    var mesh:String=node.get("mesh","")
    var mat:String=node.get("material","")
    if not profiles.has(mesh) or not clear.has(mat):return fallback
    if node.has("morph") or node.has("joints") or node.has("fabric"):return fallback
    var key:=mesh+"/"+mat
    if variants.has(key):return variants[key]
    var profile:Dictionary=profiles[mesh]
    if profile.edges.is_empty() or profile.edges.size()>LIMIT or profile.normals.size()!=profile.edges.size():return fallback
    if shader==null:
        shader=Shader.new()
        shader.code=GLASS
    var style:=ShaderMaterial.new()
    style.shader=shader
    var m:Dictionary=materials[mat]
    var axis:=Vector3.UP
    if profile.axis=="x":axis=Vector3.RIGHT
    elif profile.axis=="z":axis=Vector3.BACK
    style.set_shader_parameter("axis",axis)
    style.set_shader_parameter("contours",uniform_rows(profile.edges))
    style.set_shader_parameter("slopes",uniform_rows(profile.normals))
    style.set_shader_parameter("edge_count",profile.edges.size())
    style.set_shader_parameter("tint",Color(m.color))
    style.set_shader_parameter("weight",float(m.transmission))
    style.set_shader_parameter("ior",float(m.get("ior",1.5)))
    style.set_shader_parameter("blur",float(m.get("roughness",0.7)))
    variants[key]=style
    return style
