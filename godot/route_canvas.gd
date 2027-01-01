extends Node2D

# Keep one canvas item per visible stroke in paint order. Godot retains its
# draw commands across frames, so moving a marker needs only a transform.
# Every callable comes from the trusted painter below, never the project.
class Stroke extends Node2D:
    var command:Callable
    var style:Array

    func paint(draw_command:Callable,values:Array)->void:
        if command==draw_command and style==values:return
        command=draw_command
        style=values
        queue_redraw()

    func _draw()->void:
        if command.is_valid():command.callv(style)

    func panel(size:Vector2,radius:float,color:Color)->void:
        var box:=StyleBoxFlat.new()
        box.set_corner_radius_all(roundi(radius))
        box.bg_color=color
        box.shadow_color=Color(0.0,0.042,0.066,0.18)
        box.shadow_offset=Vector2(0,3)
        box.shadow_size=3
        draw_style_box(box,Rect2(Vector2.ZERO,size))

var cursor:=0

func begin()->void:
    cursor=0

func stroke(at:=Vector2.ZERO,angle:=0.0)->Stroke:
    if cursor==get_child_count():add_child(Stroke.new())
    var item:Stroke=get_child(cursor)
    cursor+=1
    if item.position!=at:item.position=at
    if item.rotation!=angle:item.rotation=angle
    if not item.visible:item.show()
    return item

func finish()->void:
    for i in range(cursor,get_child_count()):get_child(i).hide()

func plaque(rect:Rect2,radius:float,color:Color)->void:
    var s:=stroke(rect.position)
    s.paint(s.panel,[rect.size,radius,color])

func label(at:Vector2,font:Font,text:String,px:int,color:Color)->void:
    var s:=stroke(at)
    s.paint(s.draw_string,[font,Vector2.ZERO,text,HORIZONTAL_ALIGNMENT_LEFT,-1,px,color])

func circle(at:Vector2,r:float,color:Color,width:=-1.0)->void:
    var s:=stroke(at)
    s.paint(s.draw_circle,[Vector2.ZERO,r,color,width<0,width,true])

func arc(at:Vector2,r:float,a:float,b:float,n:int,color:Color,width:float)->void:
    var s:=stroke(at)
    s.paint(s.draw_arc,[Vector2.ZERO,r,a,b,n,color,width,true])

func polygon(at:Vector2,points:PackedVector2Array,color:Color,angle:=0.0)->void:
    var s:=stroke(at,angle)
    s.paint(s.draw_colored_polygon,[points,color])

func polyline(points:PackedVector2Array,color:Color,width:float)->void:
    var s:=stroke()
    s.paint(s.draw_polyline,[points,color,width,true])

func segment(a:Vector2,b:Vector2,color:Color,width:float)->void:
    var s:=stroke()
    s.paint(s.draw_line,[a,b,color,width,true])
