extends "res://story_type.gd"

const RouteUI=preload("res://route_ui.gd")
const RouteCanvas=preload("res://route_canvas.gd")
var ink:=RouteCanvas.new()

# Game content, including its text, lives on a separate canvas layer. The
# overlay uses the same authored IDs as take playback and never reads input
# while a command owns the viewport.
const Pick=preload("res://observation.gd")
signal activate(key:String)
signal deliver
var delivery_area:=Rect2()
var delivery_pointers:={}

var surfaces:={}
var story
var options:={}
var hits:={}
var hovered:=""
var selected:=""
var pressed:=""
var finger:=-2
var pointer:=Vector2(-1,-1)
var has_points:=false
var paint_at:=-1.0

func bind(source)->void:
    ink.show_behind_parent=true
    add_child(ink)
    story=source
    story.changed.connect(refresh)
    accent=Color(story.cfg.get("accent","#ffce82"))
    refresh()

func refresh()->void:
    if not story:return
    delivery_area=Rect2()
    if not story.controls_player():delivery_pointers.clear()
    var previous:=options
    options=story.available()
    if not options.has(selected):selected=""
    if not options.has(hovered):hovered=""
    if options!=previous:
        surfaces.clear()
        for key in options:
            for path in options[key].get("hitMeshes",[]):
                if not surfaces.has(path):surfaces[path]=key
        hits.clear()
        pressed=""
        finger=-2
    has_points=options.values().any(func(a):return a.has("at") or a.has("node"))
    queue_redraw()

func advance()->void:
    if not visible or not story:return
    if get_viewport_rect().size!=size:queue_redraw()
    elif not story.paused and paint_at!=story.host.elapsed:
        if has_points:queue_redraw()
        elif story.route:paint_route()

func paint_route()->void:
    paint_at=story.host.elapsed
    delivery_area=Rect2()
    ink.begin()
    RouteUI.paint(self)
    ink.finish()

func route_spark(p:Vector2,r:float,tint:Color)->void:
    ink.polygon(p,rays(Vector2.ZERO,r),tint)

func picked(p:Vector2)->String:
    var best:=""
    var nearest:=INF
    for key in hits:
        var hit=hits[key]
        if hit is Rect2:
            if hit.has_point(p):return key
        else:
            var distance:float=hit[0].distance_to(p)
            if distance<nearest and distance<hit[1]:
                nearest=distance
                best=key
    if best=="" and not surfaces.is_empty():
        var size_px:=get_viewport_rect().size
        if size_px.x>0 and size_px.y>0:
            var point:=p/size_px
            var hit:Dictionary=Pick.picks(story.host,[[point.x,point.y]],surfaces)[0]
            if hit.has("node"):return surfaces[hit.node]
    return best

func focus_at(p:Vector2)->void:
    pointer=p
    var key:=picked(p)
    if key!=hovered or not selected.is_empty():
        selected=""
        hovered=key
        queue_redraw()

func choose(key:String)->bool:
    if key.is_empty() or not options.has(key):return false
    activate.emit(key)
    return true

func shortcut(code:int,reverse:bool)->bool:
    var keys:=options.keys()
    var walking:bool=story.controls_player()
    if code==KEY_ESCAPE or code==KEY_BACKSPACE:
        if story.paused:
            for k in keys:
                if options[k].get("command")=="resume":return choose(k)
        for k in keys:
            if options[k].get("dock")=="back":return choose(k)
        for k in keys:
            if options[k].get("command")=="pause":return choose(k)
    if code>=KEY_1 and code<=KEY_9 and code-KEY_1<keys.size():return choose(keys[code-KEY_1])
    if keys.is_empty():return false
    if code==KEY_TAB or (not walking and code in [KEY_LEFT,KEY_UP,KEY_RIGHT,KEY_DOWN]):
        var backwards:bool=reverse or code in [KEY_LEFT,KEY_UP]
        var index:int=keys.find(selected)
        if index==-1 and backwards:index=0
        selected=keys[posmod(index+(-1 if backwards else 1),keys.size())]
        hovered=""
        queue_redraw()
        return true
    if code in [KEY_ENTER,KEY_KP_ENTER,KEY_SPACE]:
        # While driving these keys belong to action and brake, even when
        # Tab or a previous page left the pause shortcut selected.
        if walking and keys.size()==1 and options[keys[0]].get("command")=="pause":return false
        if selected!="":return choose(selected)
        if walking:return false
        for k in keys:
            if not options[k].has("dock"):return choose(k)
    return false

# Commit on contact while the rider is in range. Capture only that pointer
# through release, even if the prompt disappears during the delivery.
func delivery_input(event:InputEvent)->bool:
    if event is InputEventScreenDrag:return delivery_pointers.has(event.index)
    if event is InputEventMouseMotion and delivery_pointers.has(-1):return true
    if not (event is InputEventScreenTouch or (event is InputEventMouseButton and event.button_index==MOUSE_BUTTON_LEFT)):
        return false
    var index:int=event.index if event is InputEventScreenTouch else -1
    if not event.pressed:return delivery_pointers.erase(index)
    # A pointer ID may be recycled after the pane lost focus.
    delivery_pointers.erase(index)
    if not delivery_area.has_point(event.position) or not story.controls_player():return false
    var route=story.route
    if not route or not route.config.has("express"):return false
    delivery_pointers[index]=true
    if route.express_ready and not event.canceled:deliver.emit()
    return true

func input(event:InputEvent)->bool:
    if not visible or not story:return false
    var block:bool=not story.controls_player()
    if event is InputEventKey and event.pressed and not event.echo:
        if shortcut(event.keycode,event.shift_pressed):return true
        return block
    if event.device==InputEvent.DEVICE_ID_EMULATION:return block
    if (delivery_area.has_area() or not delivery_pointers.is_empty()) and delivery_input(event):return true
    if event is InputEventMouseMotion:
        focus_at(event.position)
        return block or finger==-1
    if event is InputEventScreenDrag:return block or finger==event.index
    if (event is InputEventMouseButton and event.button_index==MOUSE_BUTTON_LEFT) or event is InputEventScreenTouch:
        var index:int=event.index if event is InputEventScreenTouch else -1
        var key:=picked(event.position)
        if event.pressed:
            if key!="" and finger==-2:
                pressed=key
                finger=index
                focus_at(event.position)
                queue_redraw()
                return true
        elif finger==index:
            var hit:bool=key==pressed
            finger=-2
            pressed=""
            if index!=-1:hovered=""
            queue_redraw()
            if hit and not event.canceled:choose(key)
            return true
    return block

func focused(key:String)->bool:
    return key==selected or key==hovered or key==pressed

func button(key:String,center:Vector2,width:float,height:float,main:bool=false)->void:
    var label:String=story.label(options[key])
    var lit:=focused(key)
    var rect:=Rect2(center.x-width*0.5,center.y-height*0.5,width,height)
    hits[key]=rect.grow(2)
    var light:=main or lit
    var bg:=accent if lit else PAPER
    if pressed==key:bg=bg.darkened(0.13)
    if not light:bg=Color(0.055,0.049,0.053,0.80 if not story.paused else 0.9)
    var box:=StyleBoxFlat.new()
    box.bg_color=bg
    box.set_corner_radius_all(roundi(height*0.5))
    box.anti_aliasing=true
    box.set_border_width_all(0 if light else 1)
    box.border_color=Color(PAPER,0.35)
    draw_style_box(box,rect)
    var px:=fit(label,unit*(17 if main else 16),body,width-18*unit)
    text_line(label,center.x,center.y-body.get_height(px)*0.5,px,body,INK if light else PAPER,true,false)

func marker(key:String)->void:
    var action:Dictionary=options[key]
    var world:Vector3=story.world(action)
    var camera:Camera3D=story.host.camera
    if camera.is_position_behind(world):return
    var p:=camera.unproject_position(world).round()
    if not Rect2(Vector2.ZERO,size).has_point(p):return
    var radius:=maxf(24*unit,minf(size.y,size.x*1.5)*float(action.get("radius",0.055)))
    hits[key]=[p,radius]
    var active:=focused(key)
    var pulse:=0.5+0.5*sin(paint_at*2.7+0.01*p.x)
    var r:=unit*(15.0 if active else 11.0+1.1*pulse)
    draw_circle(p,r+2.0,Color(0.05,0.035,0.015,0.62),true,-1,true)
    draw_circle(p,r,accent if active else Color(PAPER,0.88),false,1.35*unit,true)
    if not active:draw_circle(p,r+unit*(2+pulse*5),Color(accent,0.55*(1-pulse)),false,0.9*unit,true)
    spark(p,r*0.69,accent if active else PAPER)

func tooltip(key:String)->void:
    var p:Vector2=hits[key][0]
    var label:String=story.label(options[key])
    var fs:=fit(label,unit*16.0,body,size.x-2*margin-28*unit)
    var w:=minf(size.x-2*margin,measure(label,fs,body)+28*unit)
    var h:=36.0*unit
    var x:=clampf(p.x,w*0.5+margin,size.x-w*0.5-margin)
    var y:=p.y-42*unit if p.y>top_edge+63*unit else p.y+42*unit
    y=clampf(y,top_edge+h*0.5,size.y-bottom_edge-h*0.5)
    var box:=StyleBoxFlat.new()
    box.bg_color=Color(INK,0.93)
    box.set_corner_radius_all(int(9*unit))
    draw_style_box(box,Rect2(x-w*0.5,y-h*0.5,w,h))
    text_line(label,x,y-body.get_height(fs)*0.5,fs,body,PAPER)

func menu(page:Dictionary,items:Array)->void:
    var dialog:bool=page.layout=="dialog"
    var left:bool=page.get("align","center" if dialog else "left")=="left"
    var right:bool=page.get("align")=="right"
    var center:=narrow or dialog or (not right and not left)
    var width:=minf(size.x-2*margin,minf(630*unit,size.x*(0.84 if center else 0.52)))
    var x:=size.x*0.5 if center else size.x*0.075 if left else size.x*0.925-width
    if center:
        draw_rect(Rect2(Vector2.ZERO,size),Color(0.028,0.032,0.048,0.78 if dialog else 0.32))
        shade(size.y*0.85,0.87)
    else:
        draw_set_transform(Vector2(size.x if left else 0.0,0.0),PI*0.5,Vector2(1,1 if left else -1))
        draw_texture_rect(reverse_image,Rect2(0,0,size.y,size.x),false,Color(0.018,0.028,0.045,0.96))
        draw_set_transform(Vector2.ZERO)
        shade(size.y*0.5,0.49)
    var kicker:String=story.expand(page.get("kicker",""))
    var title:String=story.expand(page.get("title",""))
    var text:String=story.expand(page.get("text",""))
    var available:=size.y-top_edge-bottom_edge
    var fs:=fit(title,minf((52 if dialog else 93)*unit,available*0.25),display_font,width)
    var body_px:=roundi(18*unit)
    var textw:=minf(width,490*unit)
    var text_h:=paragraph_height(text,body_px,textw,body)
    var gap:=minf(24.0*unit,available*0.041)
    var h:=maxf(38.0,minf(50*unit,available*0.12))
    var buttons:float=items.size()*(h+gap*0.46)
    var chrome:float=(gap+17*unit if kicker else 0.0)+(gap*0.5+text_h if text else 0.0)+gap*1.5+buttons
    var art:Texture2D=story.host.maps.get(page.get("titleArt",""))
    var art_size:=Vector2.ZERO
    if art:
        var native_size:=art.get_size()
        var max_height:=maxf(0.0,minf(available-chrome,available*0.45))
        art_size=native_size*minf(width/native_size.x,max_height/native_size.y)
        if art_size.y<16.0:art=null
    var total:float=chrome+(art_size.y if art else display_font.get_height(fs) if title else 0.0)
    var y:=top_edge+0.5*(available-total)+(0.10*available if narrow and not dialog else 0.0)
    y=maxf(top_edge,minf(y,size.y-total-bottom_edge))
    if kicker:
        spaced(kicker,x,y,roundi(13*unit),width,center)
        y+=gap+17*unit
    if art:
        var corner:=Vector2(x-art_size.x*0.5 if center else x,y)
        draw_texture_rect(art,Rect2(corner.round(),art_size),false)
        y+=art_size.y
    elif title:
        text_line(title,x,y,fs,display_font,PAPER,center)
        y+=display_font.get_height(fs)
    if text:
        y+=gap*0.5
        paragraph(text,Rect2(x-textw*0.5 if center else x,y,textw,text_h),body_px,body,PAPER,HORIZONTAL_ALIGNMENT_CENTER if center else HORIZONTAL_ALIGNMENT_LEFT)
        y+=text_h
    y+=gap*1.5
    var bw:=194.0*unit
    for k in items:bw=maxf(bw,measure(story.label(options[k]),17*unit,body)+54*unit)
    bw=minf(width,bw)
    for i in items.size():
        button(items[i],Vector2(x if center else x+bw*0.5,y+h*0.5),bw,h,i==0)
        y+=h+gap*0.46

func dock_width(a:Dictionary)->float:
    return minf(size.x*0.42,maxf(42*unit,measure(story.label(a),unit*16,body)+36*unit))

func scene_text(page:Dictionary,items:Array)->void:
    var kicker:String=story.expand(page.get("kicker",""))
    var title:String=story.expand(page.get("title",""))
    var text:String=story.expand(page.get("text",""))
    var hint:String=story.expand(page.get("hint",""))
    var w:=minf(740.0*unit,size.x-2*margin)
    var caption:bool=page.get("layout")=="caption"
    var cx:=size.x*0.5
    var top:=top_edge
    var tw:=w
    for a in options.values():
        if a.get("dock","") in ["back","menu"]:
            tw=minf(tw,size.x-2*(margin+dock_width(a)+10*unit))
    if tw<minf(235*unit,w):
        top+=maxf(38,40*unit)+8*unit
        tw=w
    if kicker or title:
        shade(top+140*unit,0.88,true)
        if kicker:
            spaced(kicker,cx,top,roundi(13*unit),tw)
            top+=24*unit
        if title:
            var fs:=fit(title,37*unit,display_font,tw)
            text_line(title,cx,top,fs,display_font,PAPER)
    var h:=maxf(38.0,46.0*unit)
    var space:=12*unit
    var line_width:=0.0
    var widths:=[]
    for k in items:
        var width:=maxf(112.0*unit,measure(story.label(options[k]),17.0*unit,body)+46*unit)
        widths.append(width)
        line_width+=width+space
    var factor:=minf(1.0,(size.x-2*margin+space)/maxf(1.0,line_width))
    var x:float=cx-(line_width*factor-space)*0.5
    var y:=size.y-bottom_edge
    var face:Font=display_font if caption else body
    var fs:=roundi((31.0 if caption else 18.0)*unit)
    var text_h:=paragraph_height(text,fs,w,face)
    var hint_fs:=roundi(15*unit)
    var hint_h:=paragraph_height(hint,hint_fs,w,body)
    if not items.is_empty() or hint or text:shade(170*unit+bottom_edge-margin+text_h+hint_h,0.94)
    if not items.is_empty():
        y-=h
        for i in items.size():
            var bw:float=widths[i]*factor-space*(1.0-factor)
            button(items[i],Vector2(x+bw*0.5,y+h*0.5),bw,h,caption and i==0)
            x+=bw+space
        y-=19*unit
    if hint:
        y-=hint_h
        paragraph(hint,Rect2(cx-w*0.5,y,w,hint_h),hint_fs,body,accent,HORIZONTAL_ALIGNMENT_CENTER)
        y-=11*unit
    if text:
        y-=text_h
        paragraph(text,Rect2(cx-w*0.5,y,w,text_h),fs,face,PAPER,HORIZONTAL_ALIGNMENT_CENTER)

func _draw()->void:
    if not story:return
    dimensions()
    paint_at=story.host.elapsed
    delivery_area=Rect2()
    hits.clear()
    var page:Dictionary=story.shown()
    var items:=[]
    for key in options:
        var a:Dictionary=options[key]
        if not a.has("node") and not a.has("at") and not a.has("dock"):items.append(key)
    ink.visible=story.route!=null and not story.paused
    if ink.visible:paint_route()
    elif page.get("layout") in ["title","dialog","end"]:menu(page,items)
    else:scene_text(page,items)
    for key in options:
        var a:Dictionary=options[key]
        if a.has("node") or a.has("at"):marker(key)
        elif a.has("dock"):
            var side:bool=a.dock=="side"
            var h:=maxf(38,40*unit)
            var bw:=dock_width(a)
            var x:=margin+bw*0.5 if a.dock=="back" else size.x-margin-bw*0.5
            var y:=size.y-bottom_edge-h*0.5 if side else top_edge+h*0.5
            button(key,Vector2(x,y),bw,h)
    var tip:=selected if selected!="" else hovered
    if hits.get(tip) is Array:tooltip(tip)
