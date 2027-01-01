extends Node2D

# Trusted typography for a game's 2D layer. All typography ships in the
# player archive, without accessing system fonts or network resources.
const PAPER:=Color("#fff6e2")
const INK:=Color("#191416")
var accent:=Color("#f8c679")
var display_font:Font
var body:Font
var size:=Vector2.ONE
var unit:=1.0
var margin:=24.0
var insets:=Vector2.ZERO
var top_edge:=24.0
var bottom_edge:=24.0
var narrow:=false
var fade_image:GradientTexture2D
var reverse_image:GradientTexture2D

func _ready()->void:
    body=ThemeDB.fallback_font
    var face:=FontFile.new()
    face.data=FileAccess.get_file_as_bytes("res://CormorantGaramond-SemiBold.otf")
    if face.get_glyph_index(44,76,0)!=0:
        face.fallbacks=[body]
        display_font=face
    else:display_font=body
    fade_image=gradient(false)
    reverse_image=gradient(true)

func gradient(reverse:bool)->GradientTexture2D:
    var g:=GradientTexture2D.new()
    g.gradient=Gradient.new()
    g.gradient.set_color(0,Color.WHITE)
    g.gradient.set_color(1,Color(1,1,1,0))
    g.fill_from=Vector2(0,1 if reverse else 0)
    g.fill_to=Vector2(0,0 if reverse else 1)
    g.width=2
    g.height=128
    return g

func shade(height:float,alpha:float,top:=false)->void:
    var rect:=Rect2(0,0.0 if top else size.y-height,size.x,height)
    draw_texture_rect(fade_image if top else reverse_image,rect,false,Color(0.037,0.043,0.065,alpha))

func dimensions()->void:
    size=get_viewport_rect().size
    unit=clampf(minf(size.x/1030.0,size.y/740.0),0.83,1.9)
    narrow=size.x<minf(740.0*unit,size.y*1.07)
    margin=roundf(minf(34.0*unit,minf(size.x,size.y)*0.051))
    top_edge=maxf(margin,roundf(size.y*insets.x+8*unit)) if insets.x>0 else margin
    bottom_edge=maxf(margin,roundf(size.y*insets.y+8*unit)) if insets.y>0 else margin

func measure(line:String,px:float,font:Font)->float:
    return ceilf(font.get_string_size(line,HORIZONTAL_ALIGNMENT_LEFT,-1,roundi(px)).x)

func fit(line:String,px:float,font:Font,width:float)->int:
    return maxi(10,roundi(px*minf(1.0,width/maxf(1.0,measure(line,px,font)))))

func text_origin(line:String,x:float,y:float,fs:int,font:Font,center:bool)->Vector2:
    return Vector2(x-measure(line,fs,font)*0.5 if center else x,y+font.get_ascent(fs)).round()

func text_line(line:String,x:float,y:float,px:float,font:Font,tint:Color,center:=true,shadow:=true)->void:
    var fs:=roundi(px)
    var point:=text_origin(line,x,y,fs,font,center)
    if shadow:draw_string(font,point+Vector2(0,2),line,HORIZONTAL_ALIGNMENT_LEFT,-1,fs,Color(0.05,0.03,0.02,0.5*tint.a))
    draw_string(font,point,line,HORIZONTAL_ALIGNMENT_LEFT,-1,fs,tint)

func paragraph_height(line:String,px:int,width:float,font:Font)->float:
    if line.is_empty():return 0.0
    return font.get_multiline_string_size(line,HORIZONTAL_ALIGNMENT_CENTER,width,px).y

func paragraph(line:String,rect:Rect2,px:int,font:Font,tint:Color,alignment:HorizontalAlignment)->void:
    if line.is_empty():return
    var start:=rect.position.round()+Vector2(0,font.get_ascent(px))
    draw_multiline_string(font,start+Vector2(0,2),line,alignment,rect.size.x,px,-1,Color(0.05,0.02,0.02,0.53*tint.a))
    draw_multiline_string(font,start,line,alignment,rect.size.x,px,-1,tint)

func spaced(line:String,x:float,y:float,px:int,width:float,center:=true)->void:
    if line.is_empty():return
    var chars:=line.to_upper()
    var gap:=px*0.22
    var length:float=measure(chars,px,body)+gap*(chars.length()-1)
    if length>width or chars.unicode_at(0)>256:
        text_line(chars,x,y,fit(chars,px,body,width),body,accent,center)
        return
    if center:x-=length*0.5
    for ch in chars:
        text_line(ch,x,y,px,body,accent,false)
        x+=measure(ch,px,body)+gap

func rays(p:Vector2,r:float)->PackedVector2Array:
    var points:=PackedVector2Array()
    for i in 8:
        points.append(p+Vector2.UP.rotated(i*TAU/8.0)*r*(1.0 if i%2==0 else 0.28))
    return points

func spark(p:Vector2,r:float,tint:Color)->void:
    draw_colored_polygon(rays(p,r),tint)
