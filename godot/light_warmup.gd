extends RefCounted

# GLES specializes a material differently under street lighting, a moving
# headlight on its own, and both at once. A title can hide every local lamp.
# Request just those passes before handing off control. Do not advance the
# story, move the vehicle, change an authored light or enable a hidden body.
const PREVIEW_LAYER:=1<<19

static func receivers(container:Node3D,pool:Node3D)->void:
    # Grouped windows and signs can introduce a distinct instanced shader.
    # Reuse their GPU data on a layer only seen by the warm-up camera.
    for node in container.find_children("*","MultiMeshInstance3D",true,false):
        if node.is_visible_in_tree() or not node.material_override:continue
        var item:=MultiMeshInstance3D.new()
        item.layers=PREVIEW_LAYER
        item.multimesh=node.multimesh
        item.transform=node.global_transform
        item.material_override=node.material_override
        item.cast_shadow=GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
        pool.add_child(item)

static func prepare(host)->void:
    if host.story.fx.visibility.is_empty():return
    var lamps:Array[Light3D]=[]
    var bounds:AABB
    for node in host.container.find_children("*","Light3D",true,false):
        if node is DirectionalLight3D:continue
        # Never take a light slot from the visible scene or allocate shadow
        # maps for the previews. Fall back to the normal camera in either case.
        if node.is_visible_in_tree() or node.shadow_enabled:return
        if lamps.is_empty():bounds=AABB(node.global_position,Vector3.ZERO)
        bounds=bounds.expand(node.global_position)
        lamps.append(node)
    if lamps.is_empty():return
    var pool:=Node3D.new()
    host.add_child(pool)
    for lamp in lamps:
        var clone:=lamp.duplicate(0) as Light3D
        clone.transform=lamp.global_transform
        clone.light_energy=0.0
        clone.visible=true
        pool.add_child(clone)
    var mask:int=host.camera.cull_mask
    host.camera.cull_mask=mask & ~PREVIEW_LAYER
    receivers(host.container,pool)
    var radius:=maxf(2.0,bounds.get_longest_axis_size())
    var target:=bounds.get_center()
    var eye:=target+Vector3.UP*radius*0.9
    host.warm_camera(eye,target,92.0,false)
    if lamps.any(func(t):return t is SpotLight3D) and lamps.any(func(t):return t is OmniLight3D):
        await RenderingServer.frame_post_draw
        for lamp in pool.get_children():
            if lamp is Light3D:lamp.visible=false
        # Cover the materials the moving cone can meet beyond the fixed lamps.
        var spill:=SpotLight3D.new()
        spill.light_energy=0.0
        spill.spot_range=radius*3
        spill.spot_angle=50.0
        pool.add_child(spill)
        spill.look_at_from_position(target+Vector3.UP*radius,target,Vector3.BACK)
        host.warm_camera(eye,target,92.0,false)
    await RenderingServer.frame_post_draw
    host.camera.cull_mask=mask
    pool.queue_free()
    host.warm_camera(eye,target,92.0,false)
