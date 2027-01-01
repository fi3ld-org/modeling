extends RefCounted

# Draw contact shadows and lens blur over opaque surfaces before transparency.
# Reconstruct in view space so radius, slope and depth rejection work
# with perspective and orthographic cameras.
const OPTICS = """
shader_type spatial;
render_mode unshaded, cull_disabled, depth_draw_never, depth_test_disabled, fog_disabled, shadows_disabled;
#ifdef LENS
uniform sampler2D opaque_color : hint_screen_texture, filter_linear, repeat_disable;
#else
uniform sampler2D opaque_color : hint_screen_texture, filter_nearest, repeat_disable;
#endif
uniform highp sampler2D depth_map : hint_depth_texture, filter_nearest, repeat_disable;
uniform float amount;
uniform float radius;

void vertex() {
    POSITION = vec4(VERTEX.xy, 1.0, 1.0);
}

#ifdef CONTACT
vec3 unproject(vec2 uv, float z, mat4 inv) {
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
    z = 2.0 * z - 1.0;
#endif
    vec4 p = inv * vec4(uv * 2.0 - 1.0, z, 1.0);
    return p.xyz / max(p.w, 0.000001);
}

vec3 point_at(vec2 uv, mat4 inv) {
    return unproject(uv, textureLod(depth_map, uv, 0.0).r, inv);
}

// Sample pixel centers to keep sloping planes flat after depth reconstruction.
float occlusion(vec2 uv, vec2 offset, vec2 pixel, mat4 inv, vec3 center, vec3 n) {
    vec2 sample_uv = uv + round(offset) * pixel;
    if (any(lessThan(sample_uv, vec2(0.0))) || any(greaterThan(sample_uv, vec2(1.0)))) return 0.0;
    vec3 delta = point_at(sample_uv, inv) - center;
    float d2 = dot(delta, delta);
    float attenuation = max(0.0, 1.0 - d2 / (radius * radius));
    float cosine = dot(n, delta) * inversesqrt(max(d2, 1e-12));
    return max(0.0, cosine - 0.055) * attenuation * attenuation;
}

float contact(vec2 uv, vec2 pixel, mat4 proj, mat4 inv, float height, float jitter, vec3 base) {
    float depth = textureLod(depth_map, uv, 0.0).r;
    if (depth <= 0.0) return 0.0;
    bool perspective = proj[3][3] == 0.0;
    vec3 p = unproject(uv, depth, inv);
    float scale = abs(proj[1][1]) * height * 0.5;
    float reach = radius * scale / (perspective ? max(-p.z, 0.0001) : 1.0);
    if (reach < 1.0) return 0.0;
    // Use the nearer neighbor on each axis at silhouettes. Derivatives alone
    // straddle discontinuities and falsely darken the foreground object.
    vec3 left = p - point_at(uv - vec2(pixel.x, 0.0), inv);
    vec3 right = point_at(uv + vec2(pixel.x, 0.0), inv) - p;
    vec3 down = p - point_at(uv - vec2(0.0, pixel.y), inv);
    vec3 up = point_at(uv + vec2(0.0, pixel.y), inv) - p;
    vec3 dx = abs(left.z) < abs(right.z) ? left : right;
    vec3 dy = abs(down.z) < abs(up.z) ? down : up;
    vec3 n = cross(dx, dy);
    // The Y axis may flip for an offscreen viewport. Face the actual viewer.
    n *= sign(perspective ? dot(-p, n) : n.z) * inversesqrt(max(dot(n, n), 1e-30));
    if (max(abs(dx.z), abs(dy.z)) > radius || dot(n, n) < 0.5) return 0.0;
    // Area close to a contact contributes most. Use a golden-angle spiral,
    // a stable subpixel phase to break up rings and a bounded screen radius.
    float range_px = min(96.0, reach);
    float angle = (jitter - 0.5) * 0.625;
    vec2 ray = vec2(cos(angle), sin(angle));
    mat2 turn = mat2(vec2(-0.737368879, 0.675490294), vec2(-0.675490294, -0.737368879));
    const int taps = 32;
    float blocked = 0.0;
    for (int i=0; i<taps; i++) {
        float radial = (float(i)+jitter) / float(taps);
        float offset = 1.0 + range_px * radial * (0.41 + 0.34 * radial);
        blocked += occlusion(uv, ray * offset, pixel, inv, p, n);
        ray = turn * ray;
    }
    // The color buffer lacks a separate emissive pass. Protect its brightest
    // values so a luminous surface stays luminous at its opaque edges.
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float exposure = 1.0 - smoothstep(0.85, 1.0, luma);
    return exposure * amount * min(0.75, blocked * (3.55 / float(taps))) * smoothstep(1.0, 4.0, reach);
}
#endif

#ifdef LENS
uniform float focus_distance;
uniform float strength;

float circle(vec2 uv, mat4 inv, float aperture, float limit) {
    float z = textureLod(depth_map, uv, 0.0).r;
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
    z = 2.0 * z - 1.0;
#endif
    float inv_depth = (z * inv[2].w + inv[3].w) / max(1e-8, -z * inv[2].z - inv[3].z);
    return clamp(aperture * (1.0 - focus_distance * inv_depth), -limit, limit);
}

// Signed circle of confusion in pixels. Budget independent of resolution.
// Probe for foreground coverage first so a near silhouette can extend past
// its sharp bounds, even over an otherwise perfectly focused surface.
vec3 lens_color(vec2 uv, vec2 pixel, mat4 inv, float jitter, float aperture,
                float limit, float coc, vec3 central) {
    float reach_px = abs(coc);
    mat2 turn = mat2(vec2(-0.737368879, 0.675490294), vec2(-0.675490294, -0.737368879));
    vec2 ray = vec2(1.0, 0.0);
    mat2 sector = mat2(vec2(0.707107, 0.707107), vec2(-0.707107, 0.707107));
    for (int i=0; i<8; i++) {
        float reach = limit * 0.85;
        float neighbor = -circle(uv + ray * reach * pixel, inv, aperture, limit);
        reach_px = max(reach_px, neighbor * smoothstep(0.55 * reach, reach, neighbor));
        reach = limit * 0.32;
        neighbor = -circle(uv + ray * reach * pixel, inv, aperture, limit);
        reach_px = max(reach_px, neighbor * smoothstep(0.4 * reach, reach, neighbor));
        ray = sector * ray;
    }
    if (reach_px <= 0.4) return central;
    vec4 background = vec4(0.0);
    vec4 under = vec4(0.0);
    vec4 foreground = vec4(0.0);
    float cover = 0.0;
    float angle = (jitter - 0.5) * 0.45;
    ray = vec2(cos(angle), sin(angle));
    // Equal-area disc. Normalize near samples by their own aperture area
    // and prevent a defocused background from crossing a sharp edge.
    const int taps = 32;
    float area = reach_px * reach_px / float(taps);
    float split = min(-1.2, coc + 0.5);
    for (int i=0; i<taps; i++) {
        float d = reach_px * sqrt((float(i) + 0.2 + 0.6 * jitter) / float(taps));
        vec2 sample_uv = uv + pixel * (d * ray);
        float sample_coc = circle(sample_uv, inv, aperture, limit);
        float aperture_bg = coc < 0.0 ? -coc : min(coc, sample_coc);
        float backdrop = smoothstep(split, split + 1.0, sample_coc);
        float far_w = smoothstep(d - 0.65, d + 0.65, aperture_bg) * backdrop;
        float near_w = smoothstep(d - 0.65, d + 0.65, -sample_coc) * (1.0 - backdrop);
        near_w *= min(1.0, area / max(0.1, sample_coc * sample_coc));
        vec3 c = textureLod(opaque_color, sample_uv, 0.0).rgb;
        float shine = 1.0 + 1.2 * smoothstep(0.62, 1.0, max(c.r, max(c.g, c.b)));
        vec4 v = vec4(c, 1.0) * shine;
        under += v * backdrop;
        background += v * far_w;
        foreground += v * near_w;
        cover += near_w;
        ray = turn * ray;
    }
    vec3 bg = background.a > 0.0001 ? background.rgb/background.a : central;
    vec3 fg = foreground.a > 0.0001 ? foreground.rgb/foreground.a : central;
    bg = mix(central, bg, smoothstep(0.4, 1.2, abs(coc)));
    // Reconstruct the obscured background from the wider footprint near
    // foreground edges, avoiding a sharp seam through a blurred silhouette.
    if (under.a > 0.0001) bg = mix(bg, under.rgb / under.a, smoothstep(0.02, 0.39, cover));
    return mix(bg, fg, clamp(cover, 0.0, 1.0));
}

uniform mat3 display_to_curve;
uniform mat3 curve_to_linear;
uniform vec3 numerator;
uniform vec3 denominator;
uniform vec2 toe;

// The opaque copy in Compatibility is already display-referred. Undo the
// view transform at the resolved pixel so writing a transparent spatial
// material will not apply exposure and the tone curve a second time.
vec3 decode(vec3 target) {
    vec3 y = display_to_curve * pow((target + 0.055) / 1.055, vec3(2.4));
    vec3 z = max(vec3(0.0), y - (toe.x > 0.0 ? 0.18 : 0.0));
    // Positive root of the renderer's rational tone curve.
    vec3 a = numerator.x - z * denominator.x;
    vec3 b = numerator.y - z * denominator.y;
    vec3 c = numerator.z - z * denominator.z;
    vec3 x = -2.0 * c / max(vec3(1e-6), b + sqrt(max(vec3(0.0), b * b - 4.0 * a * c)));
    if (toe.x > 0.0) {
        vec3 u = clamp(y, 0.0, 0.18);
        x = mix(pow(u * toe.y / (1.0 - u), vec3(toe.x)), x + 0.18, step(vec3(0.18), y));
    }
    vec3 linear = max(vec3(0.0), curve_to_linear * x);
    // Invert the Compatibility albedo polynomial with three Newton steps.
    vec3 v = sqrt(linear);
    for (int j=0; j<3; j++) {
        vec3 p = v * (v * (0.305306011 * v + 0.682171111) + 0.012522878);
        vec3 dp = v * (0.915918033 * v + 1.36434222) + 0.012522878;
        v -= (p - linear) / dp;
    }
    return v;
}
#endif

void fragment() {
    vec2 uv = SCREEN_UV;
    vec2 pixel = 1.0 / VIEWPORT_SIZE;
    vec3 base = textureLod(opaque_color, uv, 0.0).rgb;
    // Interleaved gradient noise (Jimenez), fixed in screen space.
    float jitter = fract(52.982 * fract(dot(floor(FRAGCOORD.xy), vec2(0.06711, 0.0058388))));
    float shade = 0.0;
#ifdef CONTACT
    shade = contact(uv, pixel, PROJECTION_MATRIX, INV_PROJECTION_MATRIX, VIEWPORT_SIZE.y, jitter, base);
#endif
#ifdef LENS
    float aperture = 0.042 * strength * VIEWPORT_SIZE.y;
    float limit = min(32.0, min(0.055 * VIEWPORT_SIZE.y, aperture * 2.0));
    float coc = circle(uv, INV_PROJECTION_MATRIX, aperture, limit);
    vec3 c = lens_color(uv, pixel, INV_PROJECTION_MATRIX, jitter, aperture, limit, coc, base);
    // Share samples within a fragment quad only on the same defocused plane.
    float defocus = smoothstep(1.2, 4.0, abs(coc));
    float w = defocus * (1.0 - smoothstep(0.3, 0.8, fwidth(coc)));
    vec2 shift = vec2(0.5) - mod(floor(FRAGCOORD.xy), vec2(2.0));
    c += 0.666667 * w * (shift.x * dFdx(c) + shift.y * dFdy(c));
    c *= 1.0 - shade * (1.0 - 0.75 * defocus);
    if (all(lessThan(abs(c - base), vec3(0.0001)))) discard;
    ALBEDO = decode(clamp(c, 0.0, 1.0));
    ALPHA = 1.0;
#else
    ALBEDO = vec3(0.0);
    ALPHA = shade;
#endif
}
"""

# The 2D layer runs after the 3D viewport but below normal UI layers.
# Diffuse only the bright shoulder. A uniform patch must not add its own glow.
const FINISH = """
shader_type canvas_item;
render_mode unshaded, blend_disabled;
uniform sampler2D scene_color : hint_screen_texture, filter_linear_mipmap, repeat_disable;
uniform float bloom;
uniform float vignette;
uniform float contrast;
uniform float saturation;
uniform float split_tone;

vec3 highlight(vec3 c) {
    return c * smoothstep(0.64, 0.94, max(c.r, max(c.g, c.b)));
}

vec3 diffuse_light(vec2 uv, vec2 offset, float lod) {
    vec2 a = vec2(offset.x, offset.y);
    vec2 b = vec2(offset.x, -offset.y);
    return 0.25 * (
        highlight(textureLod(scene_color, uv + a, lod).rgb) +
        highlight(textureLod(scene_color, uv - a, lod).rgb) +
        highlight(textureLod(scene_color, uv + b, lod).rgb) +
        highlight(textureLod(scene_color, uv - b, lod).rgb));
}

void fragment() {
    vec2 uv = SCREEN_UV;
    vec4 source = textureLod(scene_color, uv, 0.0);
    vec3 c = source.rgb;
    if (bloom > 0.0) {
        float scale = max(1.0, 0.003 / SCREEN_PIXEL_SIZE.y);
        float lod = log2(scale);
        vec2 step_uv = SCREEN_PIXEL_SIZE * scale;
        vec3 soft = diffuse_light(uv, step_uv, lod + 0.5) * 0.55
                  + diffuse_light(uv, step_uv * 3.2, lod + 2.1) * 0.30
                  + diffuse_light(uv, step_uv * 8.0, lod + 3.6) * 0.15;
        c += bloom * max(vec3(0.0), soft - highlight(c)) * (1.0 - c);
    }
    if (contrast != 1.0) {
        vec3 d = c * 2.0 - 1.0;
        c = 0.5 + 0.5 * d * contrast / max(vec3(0.0001), 1.0 + abs(d) * (contrast - 1.0));
    }
    float grey = dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Keep mid-grey, black and white neutral. The tint axis preserves luma.
#ifdef SPLIT_TONE
    float tint = split_tone * (2.0 * grey - 1.0) * (4.0 * grey * (1.0 - grey));
    c += tint * vec3(0.16, -0.0254, -0.22);
#endif
    c = mix(vec3(grey), c, saturation);
    vec2 lens = 2.0 * uv - 1.0;
    c *= 1.0 - vignette * 0.7 * smoothstep(0.12, 1.95, dot(lens, lens));
    COLOR = vec4(clamp(c, vec3(0.0), vec3(1.0)), source.a);
}
"""

const KEY:=&"_modeling_film"

static func enabled(camera:Camera3D,active:bool)->void:
    if not camera.has_meta(KEY):return
    for effect in camera.get_meta(KEY).effects:effect.visible=active

static func material(code:String,parameters:Dictionary)->ShaderMaterial:
    var mat:=ShaderMaterial.new()
    mat.shader=Shader.new()
    mat.shader.code=code
    for key in parameters:mat.set_shader_parameter(key,parameters[key])
    return mat

# Inverses for Godot Compatibility's SDR tone curves and color transforms.
# Supply constants at scene entry. No texture, readback or per-frame CPU LUT.
static func transfer(camera:Camera3D,mat:ShaderMaterial)->void:
    var env:=camera.environment
    if not env and camera.is_inside_tree():env=camera.get_world_3d().environment
    if not env:env=Environment.new()
    var to_curve:=Basis.IDENTITY
    var to_linear:=Basis.IDENTITY
    var num:=Vector3(0,1,0)
    var den:=Vector3(0,0,1)
    var toe:=Vector2.ZERO
    var white:=maxf(0.001,env.tonemap_white)
    match env.tonemap_mode:
        Environment.TONE_MAPPER_REINHARDT:
            num.x=1.0/(white*white)
            den.y=1
        Environment.TONE_MAPPER_FILMIC:
            num=Vector3(0.85066667,0.04,0.0)
            den=Vector3(0.88,0.6,0.06)
        Environment.TONE_MAPPER_ACES:
            white*=1.8
            num=Vector3(1.0,0.0245786,-0.000090537)
            den=Vector3(0.983729,0.432951,0.238081)
            to_curve=Basis(Vector3(1.60475,-0.53108,-0.07367),Vector3(-0.10208,1.10813,-0.00605),
                Vector3(-0.00327,-0.07276,1.07602)).transposed().inverse()
            to_linear=Basis(Vector3(0.59719,0.35458,0.04823),Vector3(0.076,0.90834,0.01566),
                Vector3(0.0284,0.13383,0.83777)).transposed().inverse()*(1.0/1.8)
        Environment.TONE_MAPPER_AGX:
            var contrast:=env.tonemap_agx_contrast
            var headroom:=env.tonemap_agx_white-0.18
            toe=Vector2(1.0/contrast,0.82*pow(0.18,contrast-1.0))
            num=Vector3(0.82/(headroom*headroom),0.82*contrast,0)
            den=Vector3(0,contrast,1)
            to_curve=Basis(Vector3(1.9648874,-0.29931336,-0.16435274),Vector3(-0.8559885,1.326398,-0.23818397),
                Vector3(-0.1088989,-0.0270846,1.4025367)).inverse()
            to_linear=Basis(Vector3(0.54481475,0.14041695,0.08881042),Vector3(0.3737874,0.75413755,0.17887176),
                Vector3(0.08139786,0.1054455,0.73231782)).inverse()
    if env.tonemap_mode in [Environment.TONE_MAPPER_FILMIC,Environment.TONE_MAPPER_ACES]:
        var powers:=Vector3(white*white,white,1)
        to_curve*=num.dot(powers)/den.dot(powers)
    mat.set_shader_parameter("display_to_curve",to_curve)
    mat.set_shader_parameter("curve_to_linear",to_linear*(1.0/maxf(0.001,env.tonemap_exposure)))
    mat.set_shader_parameter("numerator",num)
    mat.set_shader_parameter("denominator",den)
    mat.set_shader_parameter("toe",toe)

# A shot can pull focus without replacing the material. Omit the distance
# to restore the current scene's authored setting.
static func focus(camera:Camera3D,distance:float=0.0)->void:
    if not camera.has_meta(KEY):return
    var props:Dictionary=camera.get_meta(KEY)
    if not props.lens:return
    if not is_finite(distance) or distance<=0.0:distance=props.settings.get("focus",3.2)
    props.lens.set_shader_parameter("focus_distance",clampf(distance,0.01,10000.0))

static func refresh_exposure(camera:Camera3D)->void:
    if camera.has_meta(KEY) and camera.get_meta(KEY).lens:
        transfer(camera,camera.get_meta(KEY).lens)

static func apply(camera:Camera3D,settings:Dictionary)->void:
    if camera.has_meta(KEY):
        var previous:Dictionary=camera.get_meta(KEY)
        if previous.settings==settings:
            if previous.lens:
                transfer(camera,previous.lens)
                focus(camera)
            enabled(camera,true)
            return
        for effect in previous.effects:
            camera.remove_child(effect)
            effect.queue_free()
        camera.remove_meta(KEY)
    if settings.is_empty() or DisplayServer.get_name()=="headless":return
    var strength:=clampf(settings.get("ao",0.0),0.0,1.0)
    var radius:=clampf(settings.get("radius",0.35),0.01,20.0)
    var bloom:=clampf(settings.get("bloom",0.0),0.0,1.0)
    var vignette:=clampf(settings.get("vignette",0.0),0.0,1.0)
    var contrast:=clampf(settings.get("contrast",1.0),0.0,2.0)
    var saturation:=clampf(settings.get("saturation",1.0),0.0,2.0)
    var split:=clampf(settings.get("splitTone",0.0),0.0,1.0)
    var blur:=clampf(settings.get("blur",0.0),0.0,1.0)
    var effects:=[]
    var lens:ShaderMaterial
    if strength>0.0 or blur>0.0:
        var plane:=QuadMesh.new()
        plane.size=Vector2(2,2)
        var overlay:=MeshInstance3D.new()
        overlay.mesh=plane
        overlay.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
        RenderingServer.instance_set_ignore_culling(overlay.get_instance(),true)
        var defines:="#define CONTACT\n" if strength>0.0 else ""
        if blur>0.0:defines+="#define LENS\n"
        var optics:=material(defines+OPTICS,{"amount":strength,"radius":radius})
        if blur>0.0:
            lens=optics
            lens.set_shader_parameter("strength",blur)
            transfer(camera,lens)
        overlay.material_override=optics
        overlay.material_override.render_priority=Material.RENDER_PRIORITY_MIN
        camera.add_child(overlay)
        effects.append(overlay)
    if bloom>0.0 or vignette>0.0 or contrast!=1.0 or saturation!=1.0 or split>0.0:
        var rect:=ColorRect.new()
        rect.mouse_filter=Control.MOUSE_FILTER_IGNORE
        rect.z_index=RenderingServer.CANVAS_ITEM_Z_MIN
        camera.add_child(rect)
        rect.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
        var code:=FINISH if bloom>0.0 else FINISH.replace("filter_linear_mipmap","filter_linear")
        if split>0.0:code="#define SPLIT_TONE\n"+code
        rect.material=material(code,{"bloom":bloom,"vignette":vignette,"contrast":contrast,"saturation":saturation,"split_tone":split})
        # Offscreen movie capture may force a frame before the first queued
        # draw. A normal Control redraw then replaces this initial command.
        RenderingServer.canvas_item_add_rect(rect.get_canvas_item(),Rect2(Vector2.ZERO,rect.size),Color.WHITE)
        effects.append(rect)
    if not effects.is_empty():
        camera.set_meta(KEY,{"settings":settings.duplicate(),"effects":effects,"lens":lens})
        if lens:focus(camera)
