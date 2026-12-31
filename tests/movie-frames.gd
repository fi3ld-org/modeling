extends SceneTree

const Movie=preload("res://movie.gd")

func path(index:int)->String:
    return "res://frame-%06d.png"%index

# Use unrelated images with alpha so an encoder reading another job's
# image or silently changing any channel cannot pass a pose-only check.
func pixels(index:int)->Image:
    var image:=Image.create_empty(137,101,false,Image.FORMAT_RGBA8)
    image.fill(Color8(73,index*5,196,217))
    image.set_pixel(index,100-index,Color8(183,125,34,index))
    return image

func check()->bool:
    var queue:=Movie.FrameQueue.new(Vector2i(137,101))
    if queue.capacity<1 or queue.capacity>5:return false
    for i in 27:
        if not queue.reserve() or not queue.submit(pixels(i),i):return false
    if not queue.flush() or not queue.pending.is_empty():return false
    for i in 27:
        var image:=Image.new()
        if image.load_png_from_buffer(FileAccess.get_file_as_bytes(path(i)))!=OK:return false
        if image.get_data()!=pixels(i).get_data():return false

    # A collision fails the entire recording.
    # A failed job must not prevent later jobs from being joined.
    var first:=FileAccess.get_file_as_bytes(path(0))
    var accepted:=queue.submit(pixels(1),0)
    if queue.capacity>1:
        if not accepted or not queue.submit(pixels(31),31):return false
        if queue.flush() or not queue.pending.is_empty():return false
        if not FileAccess.file_exists(path(31)):return false
    elif accepted:return false
    if FileAccess.get_file_as_bytes(path(0))!=first:return false
    var full:=Movie.FrameQueue.new(Vector2i(4096,2160))
    if full.capacity!=1 or not full.submit(pixels(29),29) or not full.pending.is_empty():return false
    if full.submit(pixels(21),29):return false
    return full.flush()

func _initialize()->void:
    if check():
        print("MOVIE PNG VERIFIED")
        quit()
    else:quit(1)
