extends RefCounted

# Draw only authored route information. The map uses the same horizontal X,Z
# axes as the stage; it is deliberately not a pathfinder or a second physics map.
const INK:=Color("#102c36")
const PAPER:=Color("#fff6df")
const PANE:=Color(0.034,0.12,0.155,0.91)
const MINT:=Color("#94efd0")
const RED:=Color("#ff7659")
const GOLD:=Color("#ffcc52")

static func plaque(ui,rect:Rect2,radius:float,color:Color)->void:
    var box:=StyleBoxFlat.new()
    box.set_corner_radius_all(roundi(radius))
    box.bg_color=color
    box.shadow_color=Color(0.0,0.042,0.066,0.18)
    box.shadow_offset=Vector2(0,3)
    box.shadow_size=3
    ui.draw_style_box(box,rect)

static func line(ui,text:String,p:Vector2,px:float,width:float,tint:Color)->void:
    var fs:int=ui.fit(text,px,ui.body,maxf(1.0,width))
    ui.text_line(text,p.x,p.y-ui.body.get_height(fs)*0.5,fs,ui.body,tint,true,false)

static func arrow(ui,center:Vector2,angle:float,r:float,tint:Color)->void:
    var shape:=PackedVector2Array()
    for corner in [Vector2(0,-1),Vector2(0.82,0.74),Vector2(0,0.4),Vector2(-0.82,0.74)]:
        shape.append(center+corner.rotated(angle)*r)
    ui.draw_colored_polygon(shape,tint)

static func chart(ui,r,center:Vector2,w:float)->void:
    var span:Vector2=r.map_bounds.size
    var factor:float=(w-22)/maxf(0.001,maxf(span.x,span.y))
    var origin:Vector2=center-r.map_bounds.get_center()*factor
    var corner:=Vector2.ONE*(w*0.5-7)
    var box:=Rect2(center-Vector2.ONE*w*0.5,Vector2.ONE*w)
    plaque(ui,box,w*0.15,PANE)
    for path in r.map_lines:
        var line_points:=PackedVector2Array()
        for point in path:line_points.append(origin+point*factor)
        ui.draw_polyline(line_points,Color(0.9,0.93,0.84,0.47),maxf(2,w*0.03),true)
    # Pickup hints are authored. Never reveal a hidden objective by default.
    if r.config.get("pickups",{}).get("onMap",false):
        var radius:=clampf(w*0.026,1.9,4.0)
        for marker in r.pickups.values():
            var pos:Vector3=marker.global_position
            var point:Vector2=origin+Vector2(pos.x,pos.z)*factor
            if not box.grow(-radius-2).has_point(point):continue
            ui.draw_circle(point,radius+1.25,INK,true,-1,true)
            ui.spark(point,radius*1.35,PAPER)
    var p:Vector3=ui.story.host.game.actor.position
    var here:Vector2=(origin+Vector2(p.x,p.z)*factor).clamp(center-corner,center+corner)
    var target:Vector2=(origin+Vector2(r.target.x,r.target.z)*factor).clamp(center-corner,center+corner)
    var yaw:float=ui.story.host.game.subject.rotation.y
    ui.draw_circle(target,7*ui.unit,INK,true,-1,true)
    ui.draw_circle(target,5*ui.unit,ui.accent,true,-1,true)
    ui.draw_circle(here,9.5*ui.unit,INK,true,-1,true)
    arrow(ui,here,-yaw,7.5*ui.unit,MINT)

# The boom trails the player. A destination can already be behind the
# rider and still be in front of the camera.
static func bearing(ui,r)->float:
    var host=ui.story.host
    var delta:Vector3=r.target-host.game.actor.global_position
    var local:=delta.rotated(Vector3.UP,-host.camera.global_rotation.y)
    return atan2(local.x,-local.z)

static func waypoint(ui,r,u:float,top:float,bottom:float,compact:=false)->void:
    var host=ui.story.host
    var camera:Camera3D=host.camera
    var at:Vector3=r.target+Vector3.UP*2.35
    var center:Vector2=ui.size*0.5
    var screen:Vector2=camera.unproject_position(at)
    var inset:float=ui.margin+34*u
    var box:=Rect2(inset,top,ui.size.x-2*inset,maxf(1,bottom-top))
    var in_view:bool=not camera.is_position_behind(at) and box.has_point(screen)
    var angle:=PI
    var slow:bool=r.too_fast and not (r.config.has("express") and r.express_ready)
    var tint:Color=RED if slow else ui.accent
    var hold:float=r.stop.get("hold",0.0)
    var near:bool=r.distance<=r.stop.get("radius",2.0)
    if not in_view:
        angle=bearing(ui,r)
        screen=Vector2(center.x+sin(angle)*(center.x-inset),clampf(center.y-cos(angle)*(box.size.y*0.42),box.position.y,box.end.y))
        if absf(angle)>PI*0.6:screen.x=ui.size.x-inset if angle>0 else inset
    else:
        screen.y+=sin(ui.story.age*4.0)*3*u
    if near and not slow and hold<=0.0:return
    var radius:=18.0*u
    ui.draw_circle(screen,radius+2*u,PANE,true,-1,true)
    ui.draw_circle(screen,radius,tint,true,-1,true)
    if hold>0 and near and not r.too_fast:
        var a:=clampf(r.waiting/hold,0.001,1.0)
        ui.draw_arc(screen,radius*0.7,-PI*0.5,TAU*a-PI*0.5,32,INK,4*u,true)
    else:
        arrow(ui,screen,angle,radius*0.6,INK)
    var text:String=r.config.get("slow","!") if slow else "%d m"%maxi(0,roundi(r.distance))
    var w:=minf(ui.size.x-2*inset,maxf(53*u,ui.measure(text,13*u,ui.body)+14*u))
    var base:=Vector2(clampf(screen.x,w*0.5+ui.margin,ui.size.x-ui.margin-w*0.5),screen.y+31*u)
    if compact:
        var side:=1.0 if screen.x<center.x else -1.0
        w=minf(w,center.x-ui.margin-26*u)
        base=screen+Vector2.RIGHT*side*(26*u+w*0.5)
    plaque(ui,Rect2(base-Vector2(w*0.5,11*u),Vector2(w,22*u)),10*u,PANE)
    line(ui,text,base,13*u,w-10*u,RED if slow else PAPER)

# A double chevron links the action with its score. Pickups keep their star.
static func express_mark(ui,center:Vector2,u:float,tint:Color)->void:
    for i in 2:
        var stem:=center+Vector2.RIGHT*7.0*(i-1)*u
        var tip:=stem+Vector2.RIGHT*6*u
        ui.draw_polyline(PackedVector2Array([stem-Vector2.DOWN*6*u,tip,stem+Vector2.DOWN*6*u]),tint,2.7*u,true)

# Fit the actual authored label, including localized text and substitutions.
# At the smallest type size truncate within the pill instead of overflowing.
static func fitted(ui,label:String,px:float,w:float)->String:
    if ui.measure(label,px,ui.body)<=w:return label
    var low:=0
    var high:=label.length()
    while low<high:
        var cut:=(low+high+1)/2
        if ui.measure(label.left(cut)+"…",px,ui.body)<=w:low=cut
        else:high=cut-1
    return label.left(low)+"…"

static func action_pill(ui,r,rect:Rect2,progress:float,label:String)->void:
    var h:=rect.size.y
    var center:=rect.get_center()
    var key:=Vector2(rect.position.x+h*0.5,center.y)
    var ready:bool=r.express_ready
    var bg:Color=ui.accent if ready else PANE
    var fg:=PAPER
    ui.delivery_area=rect
    if ready:
        if rect.has_point(ui.pointer):bg=bg.lightened(0.13)
        if not ui.delivery_pointers.is_empty():bg=bg.darkened(0.09)
        var light:=bg.srgb_to_linear().get_luminance()
        if light>0.15:fg=INK if light>0.28 else Color.BLACK
        var glow:float=0.2+0.12*sin(ui.story.age*6.0)
        plaque(ui,rect.grow(3),h*0.5+3,Color(ui.accent,glow))
    plaque(ui,rect,h*0.5,bg)
    ui.draw_circle(key,h*0.35,INK,true,-1,true)
    if not ready:
        ui.draw_circle(key,h*0.35,Color(PAPER,0.22),false,2,true)
        ui.draw_arc(key,h*0.35,-PI*0.5,TAU*progress-PI*0.5,40,ui.accent,2,true)
    line(ui,"E",key,h*0.39,h*0.5,PAPER)
    var arrow_width:=h*0.72 if rect.size.x>h*3.1 else h*0.32
    var room:=rect.size.x-h-arrow_width
    var at:=center+Vector2.RIGHT*(h-arrow_width)*0.5
    line(ui,fitted(ui,label,12,room),at,h*0.38,room,fg)
    if arrow_width>h*0.5:
        express_mark(ui,Vector2(rect.end.x-h*0.41,center.y),h/54.0,fg if ready else ui.accent)

static func delivered(ui,r,rect:Rect2,label:String)->void:
    var quick:bool=r.notice=="express"
    var tint:=GOLD if quick else MINT
    var h:=rect.size.y
    var center:=rect.get_center()
    var check_at:=Vector2(rect.position.x+0.55*h,center.y)
    plaque(ui,rect,h*0.5,tint)
    var pulse:=sin((1.0-float(r.flash))*PI)
    ui.draw_circle(check_at,h*(0.32+0.04*pulse),INK,true,-1,true)
    ui.draw_polyline(PackedVector2Array([check_at+Vector2(-0.15,0)*h,check_at+Vector2(-0.05,0.11)*h,check_at+Vector2(0.16,-0.12)*h]),tint,h*0.065,true)
    var streak:=quick and rect.size.x>h*3.1
    var trail:=h*0.76 if streak else h*0.32
    var room:=rect.size.x-h-trail
    line(ui,fitted(ui,label,11,room),center+Vector2.RIGHT*(h-trail)*0.5,h*0.37,room,INK)
    if streak:
        express_mark(ui,Vector2(rect.end.x-h*0.45,center.y),h/47.0,INK)
        if pulse<0.12:return
        var flare:=Vector2(rect.end.x-h*0.32,rect.position.y-h*0.20*pulse)
        ui.spark(flare,h*0.20*pulse,GOLD)
        ui.spark(flare-Vector2(0.36,-0.08)*h,h*0.13*pulse,PAPER)

# Keep the action on the bottom edge between map and speed. On a narrow
# screen move it above both instruments, maintaining a 44px touch height.
static func delivery(ui,r,u:float,top:float,floor_y:float,chart_size:float,gauge:Vector2)->float:
    var instrument_top:=floor_y-maxf(chart_size,gauge.y)
    var success:bool=r.flash>0.0 and r.notice in ["stop","express"] and not r.express_ready
    if not success and not r.recipient.is_empty():return instrument_top
    var reach:float=r.config.express.radius
    var preview:=clampf(0.9*float(ui.story.host.game.config.speed),5.0,16.0)
    if not success and not r.express_ready and r.distance>reach+preview:return instrument_top
    var h:=maxf(44.0,48*u)
    var label:String=ui.story.expand(r.config.express.label)
    if success:
        label="%d/%d"%[r.completed,r.config.stops.size()]
        if r.gain>0:label+="   +"+String.num(r.gain,2)+" s"
    var desired:=clampf(ui.measure(label,h*0.38,ui.body)+h*1.95,h*3.2,h*7.0)
    var left:float=ui.margin+(chart_size+9*u if chart_size>0 else 0.0)
    var right:float=ui.size.x-ui.margin-(gauge.x+9*u if gauge.x>0 else 0.0)
    var base:=floor_y
    if right-left<minf(desired,h*4.4) and instrument_top-9*u-h>=top:
        left=ui.margin
        right=ui.size.x-ui.margin
        base=instrument_top-9*u
    var width:=minf(desired,right-left)
    if width<h*2.15 or base-h<top:return instrument_top
    var x:=clampf(ui.size.x*0.5-width*0.5,left,right-width)
    var rect:=Rect2(x,base-h,width,h)
    if success:delivered(ui,r,rect,label)
    else:action_pill(ui,r,rect,clampf(1.0-(r.distance-reach)/preview,0.001,1.0),label)
    return minf(instrument_top,rect.position.y)

static func score(ui,r,left:float,y:float,u:float,express:bool)->float:
    var row_y:=y+7*u
    var row_x:=left
    if express:u=minf(u,(ui.size.x-left-ui.margin)/303.0)
    var gap:=7*u
    if r.timed:
        var t:=maxi(0,ceili(r.seconds-0.000001))
        var clock:="%d:%02d"%[t/60,t%60]
        var shade:Color=RED if t<=10 else PAPER
        plaque(ui,Rect2(row_x,row_y,86*u,32*u),16*u,shade)
        var at:=Vector2(row_x+17*u,row_y+16*u)
        ui.draw_arc(at,7*u,0,TAU,24,INK,1.7*u,true)
        ui.draw_line(at,at+Vector2.UP*5*u,INK,1.8*u,true)
        ui.draw_line(at,at+Vector2.RIGHT*4*u,INK,1.8*u,true)
        line(ui,clock,Vector2(row_x+53*u,row_y+16*u),17*u,49*u,INK)
        row_x+=86*u+gap
    if r.config.has("pickups"):
        var n:="%d/%d"%[r.collected,r.config.pickups.nodes.size()]
        plaque(ui,Rect2(row_x,row_y,75*u,32*u),16*u,PANE)
        ui.spark(Vector2(row_x+16*u,row_y+16*u),10*u,GOLD)
        line(ui,n,Vector2(row_x+46*u,row_y+16*u),15*u,43*u,PAPER)
        row_x+=75*u+gap
    if express and r.express_count>0:
        var fresh:bool=r.flash>0 and r.notice=="express"
        plaque(ui,Rect2(row_x,row_y,57*u,32*u),16*u,GOLD if fresh else PANE)
        express_mark(ui,Vector2(row_x+17*u,row_y+16*u),u,INK if fresh else GOLD)
        line(ui,str(r.express_count),Vector2(row_x+39*u,row_y+16*u),16*u,24*u,INK if fresh else PAPER)
        row_x+=57*u+gap
    if r.flash>0 and r.gain!=0 and not (express and r.notice in ["stop","express"]):
        var label:=("+" if r.gain>0 else "")+String.num(r.gain,2)+" s"
        plaque(ui,Rect2(row_x,row_y,63*u,32*u),16*u,MINT if r.gain>0 else RED)
        line(ui,label,Vector2(row_x+31.5*u,row_y+16*u),16*u,56*u,INK)
    return row_y+32*u

static func paint(ui)->void:
    var r=ui.story.route
    var size:Vector2=ui.size
    if size.x<180 or size.y<125:return
    var u:float=minf(ui.unit,maxf(0.65,size.y/550.0))
    var small:=size.x<590*u
    var express:bool=r.config.has("express")
    var side:=Vector2.ZERO
    var top:float=ui.top_edge
    var right:float=ui.margin
    var left:float=ui.margin
    for a in ui.options.values():
        if a.get("dock")=="menu":right+=ui.dock_width(a)+10*u
        if a.get("dock")=="back":left+=ui.dock_width(a)+10*u
        if express and a.get("dock")=="side":side=Vector2(ui.dock_width(a),maxf(38,40*ui.unit)+8*u)
    var tw:=minf(325*u,size.x-left-right)
    if tw<150*u:
        top+=46*ui.unit+6
        left=ui.margin
        tw=size.x-left*2.0
    var h:=maxf(40*u,36)
    plaque(ui,Rect2(left,top,tw,h),h*0.5,PANE)
    var count:="%d/%d"%[mini(r.completed+1,r.config.stops.size()),r.config.stops.size()]
    var badge:=Vector2(left+32*u,top+h*0.5)
    plaque(ui,Rect2(left+4*u,top+4*u,55*u,h-8*u),h*0.5,ui.accent)
    line(ui,count,badge,15*u,47*u,INK)
    var floor_y:float=size.y-ui.bottom_edge
    var safe:=floor_y-top-h
    var score_bottom:=top+h
    if not express or safe>=maxf(44,48*u)+47*u:
        score_bottom=score(ui,r,left,score_bottom,u,express)
    var map_size:=0.0
    var gauge:=side
    if not r.map_lines.is_empty() and size.y>=330 and size.x>=300:
        map_size=(106 if small else 143)*u
        if express:
            map_size=minf(map_size,maxf(0.0,floor_y-score_bottom-12*u))
            if map_size<60*u:map_size=0.0
    if map_size>0.0:
        chart(ui,r,Vector2(ui.margin+map_size*0.5,floor_y-map_size*0.5),map_size)
    var game=ui.story.host.game
    if game.drive and size.y>=240 and (not express or floor_y-score_bottom-side.y>92*u):
        var d=game.drive
        gauge=Vector2(maxf(side.x,84*u),side.y+84*u)
        var center:=Vector2(size.x-ui.margin-42*u,floor_y-side.y-42*u)
        ui.draw_circle(center,40*u,PANE,true,-1,true)
        var arc:=4.8*clampf(game.speed_ratio,0.001,1.0)
        ui.draw_arc(center,35*u,2.31,7.11,45,Color(1,1,1,0.15),4*u,true)
        ui.draw_arc(center,35*u,2.31,2.31+arc,45,MINT if d.boost else ui.accent,4*u,true)
        line(ui,str(roundi(absf(d.speed)*3.6)),center-Vector2(0,6*u),24*u,53*u,PAPER)
        line(ui,"km/h",center+Vector2(0,12*u),11*u,45*u,MINT)
        if d.charge>0.0 or d.boost>0.0:
            var energy:float=maxf(d.charge,d.boost)
            var a:=center+Vector2(-30,29)*u
            ui.draw_line(a,a+Vector2.RIGHT*60*u,INK,7*u,true)
            ui.draw_line(a,a+Vector2.RIGHT*60*u*energy,MINT if energy>=0.35 else PAPER,5*u,true)
    if express:
        var clear_y:=delivery(ui,r,u,score_bottom+8*u,floor_y,map_size,gauge)
        if r.completed<r.config.stops.size():
            if clear_y-score_bottom>81*u:
                waypoint(ui,r,u,score_bottom+27*u,clear_y-49*u)
            elif clear_y-score_bottom>51*u:
                waypoint(ui,r,u,score_bottom+24*u,clear_y-24*u,true)
            else:
                # When the instruments leave no space, keep a heading in the destination.
                arrow(ui,Vector2(left+tw-20*u,top+h*0.5),bearing(ui,r),10*u,MINT)
                tw-=28*u
    elif size.y>245:
        var row_y:=score_bottom-32*u
        waypoint(ui,r,u,row_y+59*u,maxf(row_y+60*u,floor_y-124*u))
    var destination:String=ui.story.expand(r.stop.label)
    if express:destination=fitted(ui,destination,11,tw-78*u)
    line(ui,destination,Vector2(left+(tw+51*u)*0.5,top+h*0.5),17*u,tw-78*u,PAPER)
