extends SceneTree

const Geometry=preload("res://mesh.gd")
const Stage=preload("res://stage.gd")
const Observation=preload("res://observation.gd")
const TICK:=1.0/60.0
var stage:=Stage.new()
var solver=stage.fabric
var failed:=false
var source:Dictionary
var sheet

func _initialize()->void:
    root.add_child(stage)
    call_deferred("run")

func expect(ok:bool,reason:String)->void:
    if not ok and not failed:
        printerr("CHECK FAILED: "+reason)
        failed=true

func setup(scene:String)->void:
    stage.enter(scene,false)
    sheet=stage.skins.instances.sheet

func physics()->void:
    stage.step(TICK,Vector2.ZERO,0.0,false,false)

func check_draw()->void:
    var arrays:Array=sheet.visual.mesh.surface_get_arrays(0)
    var positions:PackedVector3Array=arrays[Mesh.ARRAY_VERTEX]
    var normals:PackedVector3Array=arrays[Mesh.ARRAY_NORMAL]
    var tangents:PackedFloat32Array=arrays[Mesh.ARRAY_TANGENT]
    var indices:PackedInt32Array=arrays[Mesh.ARRAY_INDEX]
    expect(positions==sheet.vertices,"draw uses current vertices")
    expect(arrays[Mesh.ARRAY_TEX_UV]==source.uvs and indices==source.indices,"preserve topology and UVs")
    expect(tangents.size()==4*positions.size(),"tangent count")
    var expected:=PackedVector3Array()
    expected.resize(positions.size())
    for k in range(0,indices.size(),3):
        var a:=indices[k]
        var b:=indices[k+1]
        var c:=indices[k+2]
        var outward:=(positions[c]-positions[a]).cross(positions[b]-positions[a])
        for i in [a,b,c]:expected[i]+=outward
    var box:=AABB(positions[0],Vector3.ZERO)
    for i in positions.size():
        var t:=Vector3(tangents[4*i],tangents[4*i+1],tangents[4*i+2])
        var n:=normals[i]
        expect(positions[i].is_finite(),"finite live grid")
        expect(n.dot(expected[i].normalized())>0.9999,"area-weighted outward normals")
        expect(absf(t.dot(n))<0.0002 and is_equal_approx(t.length(),1.0),"tangent frame")
        expect(absf(tangents[4*i+3])==1.0,"tangent handedness")
        box=box.expand(positions[i])
    expect(box==sheet.bounds() and sheet.visual.custom_aabb.encloses(box),"posed bounds and culling")
    var info:=Observation.info(stage,"sheet")
    expect(info.fabric and info.pinCount==9 and info.fabricVertices==81,"live metadata")
    expect(info.aabb.min==Observation.array(box.position),"inspection sees posed bounds")

func check_pick()->void:
    # Source triangle 73 is the second half of the center cell, in CCW order.
    var target:Vector3=sheet.vertices[40]*0.2+sheet.vertices[50]*0.3+sheet.vertices[49]*0.5
    var rest:Vector3=source.points[40]*0.2+source.points[50]*0.3+source.points[49]*0.5
    stage.face(target+Vector3.UP*4,target)
    var hit:=Observation.pick(stage,[0.5,0.5])
    expect(hit.get("node")=="sheet" and hit.get("triangle")==73,"posed triangle selection")
    if not hit.has("localPosedPoint"):return
    expect(hit.fabric and Geometry.vec(hit.localPosedPoint).distance_to(target)<0.0001,"posed hit")
    expect(Geometry.vec(hit.localPoint).distance_to(rest)<0.0001,"editable source hit")
    expect(Geometry.vec(hit.barycentric).distance_to(Vector3(0.2,0.3,0.5))<0.0003,"CCW weights")
    sheet.visual.visible=false
    expect(Observation.pick(stage,[0.5,0.5]).is_empty(),"hidden fabric not selectable")
    sheet.visual.visible=true

func check_gravity()->void:
    setup("main")
    for i in 12:physics()
    expect(sheet.vertices[40].y < -0.1,"gravity")
    check_draw()
    check_pick()
    var snapshot:PackedVector3Array=sheet.vertices.duplicate()
    stage.parts.bone.position.y=0.25
    stage.skins.solve()
    var skinned=stage.skins.instances.weighted
    skinned.bounds()
    expect(is_equal_approx(skinned.vertices[40].y,0.25) and snapshot==sheet.vertices,"independent skin")
    expect(stage.meshes.panel.surface_get_arrays(0)[Mesh.ARRAY_VERTEX]==source.points,"independent rigid surface")
    var drape=stage.skins.instances.curved
    expect(drape.vertices.size()==63 and drape.vertices[0]==drape.surface.vertices[0],"curved panel pins")
    expect(drape.vertices[50].y<drape.surface.vertices[50].y,"curved rest shape deforms")
    for i in 468:physics()
    for i in 9:expect(sheet.vertices[i]==source.points[i],"immovable pins")
    expect(sheet.vertices[76].y < -1.95 and absf(sheet.vertices[76].z-1.0)<0.1,"drape settles below support")
    for i in range(9,81):
        expect(absf(sheet.vertices[i].distance_to(sheet.vertices[i-9])-0.25)<0.003,"strand length")
    check_draw()
    expect(sheet.picker==null,"selection invalidated by motion")
    stage.set_clock(2.5)
    expect(sheet.vertices==source.points and sheet.tick==0,"reset to rest")
    for i in 6:solver.step(2*TICK)
    expect(sheet.vertices==snapshot,"fixed step independent of frame grouping")

func check_wind_and_motion()->void:
    setup("wind")
    for i in 30:physics()
    var pose:PackedVector3Array=sheet.vertices.duplicate()
    expect(pose[76].y>0.2,"wind pressure without gravity")
    solver.reset()
    for i in 60:solver.step(TICK*0.5)
    expect(sheet.vertices==pose,"repeatable gusts")
    setup("inertia")
    stage.parts.carrier.position.y=0.075
    physics()
    var t:Transform3D=sheet.holder.global_transform
    expect(is_equal_approx((t*sheet.vertices[0]).y,0.075),"pins follow the actor")
    expect(absf((t*sheet.vertices[76]).y)<0.005,"free end retains world inertia")
    setup("main")
    stage.parts.carrier.rotation.x=PI
    solver.reset()
    for i in 10:physics()
    expect(sheet.vertices[40].y>0.05,"world gravity in a rotated frame")
    setup("move")
    for i in 30:
        physics()
        var pin:Vector3=sheet.holder.global_transform*sheet.vertices[0]
        expect(absf(pin.y-0.2*sin(PI*stage.elapsed))<0.00001,"attachment follows motion channel")
    stage.set_clock(1.5)
    expect(sheet.vertices==source.points and is_equal_approx(sheet.holder.global_position.y,-0.2),"seek actor and reset fabric")
    setup("storm")
    for i in 120:physics()
    for p in sheet.vertices:
        expect(p.is_finite() and p.length()<6.0,"bounded under strong gusts")

func check_sphere()->void:
    var center:=Vector3(0,-0.65,0.25)
    setup("sphere")
    var contact:=false
    for i in 180:
        physics()
        for p in sheet.vertices:
            var d:float=p.distance_to(center)
            expect(d>=0.55999,"sphere penetration")
            if d<0.56001:contact=true
    expect(contact and sheet.vertices[40].y> -0.25,"cloth rests on sphere")
    check_draw()
    sheet.previous[40]=center+Vector3.UP
    sheet.vertices[40]=center+Vector3.DOWN
    sheet.velocity[40]=Vector3.DOWN
    sheet.collide(40)
    expect(sheet.vertices[40].distance_to(center+0.56*Vector3.UP)<0.00001,"swept contact on the near side")
    expect(is_zero_approx(sheet.velocity[40].y),"no inward velocity after contact")

func run()->void:
    var packed=JSON.parse_string(FileAccess.get_file_as_string("res://fabric.json"))
    expect(stage.load_data(packed),"load compiled fabric project")
    var arrays:Array=stage.meshes.panel.surface_get_arrays(0)
    source={"points":arrays[Mesh.ARRAY_VERTEX],"indices":arrays[Mesh.ARRAY_INDEX],"uvs":arrays[Mesh.ARRAY_TEX_UV]}
    check_gravity()
    check_wind_and_motion()
    check_sphere()
    stage.enter("pair",false)
    var a=stage.skins.instances["copies@0/sail"]
    var b=stage.skins.instances["copies@1/sail"]
    stage.parts["copies@1"].position.y=0.1
    physics()
    expect(a.visual.mesh!=b.visual.mesh and a.vertices!=b.vertices,"independent model instances")
    stage.enter("empty",false)
    expect(stage.skins.instances.is_empty() and solver.sheets.is_empty(),"scene switch releases bindings")
    if not failed:print("fabric player checks passed")
    quit(1 if failed else 0)
