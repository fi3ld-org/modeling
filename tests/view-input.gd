extends SceneTree

var stage:=preload("res://player.gd").new()
var failed:=false

func expect(value:bool,reason:String)->void:
    if not value:
        printerr("CHECK FAILED: "+reason)
        failed=true

func _initialize()->void:
    call_deferred("exercise")

func button(index:MouseButton,pressed:=true)->void:
    var event:=InputEventMouseButton.new()
    event.button_index=index
    event.pressed=pressed
    stage._unhandled_input(event)

func drag(x:float,y:float)->void:
    button(MOUSE_BUTTON_LEFT)
    var event:=InputEventMouseMotion.new()
    event.relative=Vector2(x,y)
    stage._unhandled_input(event)
    button(MOUSE_BUTTON_LEFT,false)

func drive(command:Dictionary)->void:
    stage.handle(command)
    while stage.busy:await process_frame
    expect(not stage.play and stage.remaining==0,"unfinished replay")

func exercise()->void:
    root.add_child(stage)
    expect(stage.load_data(JSON.parse_string(FileAccess.get_file_as_string("res://take.json"))),"load")
    stage.enter("gallery",false)
    var original:=stage.camera.position
    drag(200,40)
    expect(stage.override_view and not stage.camera.position.is_equal_approx(original),"gallery orbit")
    button(MOUSE_BUTTON_RIGHT)
    expect(not stage.override_view and stage.camera.position.is_equal_approx(original),"restore author view")

    stage.enter("boom",false)
    await physics_frame
    await physics_frame
    stage.track_camera(0)
    var near_wall:=stage.camera.position
    expect(near_wall.z>1.55 and near_wall.z<1.78,"avoid wall "+str(near_wall))
    drag(120,500)
    button(MOUSE_BUTTON_WHEEL_UP)
    expect(not stage.override_view and stage.camera.position.is_equal_approx(near_wall),"do not orbit out of a game")
    await drive({"op":"step","steps":110,"right":1,"pace":8})
    expect(stage.camera.position.x>2.7 and stage.camera.position.z>3.9,"recover after clearing wall")

    stage.enter("walk",false)
    var eye:=stage.camera.position
    expect(is_equal_approx(stage.camera.near,0.02),"close focus")
    drag(150,3000)
    button(MOUSE_BUTTON_WHEEL_DOWN)
    expect(stage.camera.position.is_equal_approx(eye) and not stage.override_view,"look at the eye")
    expect(stage.camera.basis.z.y>0.95 and stage.camera.basis.z.y<1.0,"pitch limit")
    button(MOUSE_BUTTON_RIGHT)
    expect(stage.camera.basis.z.is_equal_approx(Vector3.BACK),"reset look")
    await drive({"op":"step","take":"turnRight","pace":8})
    var end:=stage.camera.transform
    # Accelerate at 5 m/s² for 24 ticks, then 6 ticks at 2 m/s.
    expect(absf(end.origin.x-37.0/60)<0.001 and absf(end.origin.z)<0.001 and end.basis.z.x< -0.999,"walk relative to gaze "+str(end))
    stage.enter("walk",false)
    await drive({"op":"step","steps":60,"lookX":1,"pace":4})
    await drive({"op":"step","steps":30,"forward":1,"pace":8})
    expect(stage.camera.transform.is_equal_approx(end),"inline and named turns agree")
    await drive({"op":"step","steps":30,"lookY":1,"pace":8})
    expect(absf(stage.camera.basis.z.y+sqrt(0.5))<0.001,"up is positive")
    if not failed:print("view checks passed")
    stage.queue_free()
    await process_frame
    quit(1 if failed else 0)
