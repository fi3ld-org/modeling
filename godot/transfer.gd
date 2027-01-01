extends RefCounted

# Portable projects store base64. The browser may deliver large buffers
# separately in the same callback. Only known binary fields participate,
# never project strings, identifiers, scene properties or user data.
static func raw(value)->PackedByteArray:
    if value is PackedByteArray:return value
    return Marshalls.base64_to_raw(value)

static func unpack(data:Dictionary,buffers)->bool:
    if not buffers is JavaScriptObject:return false
    var slots:={}
    for mesh in data.get("meshes",{}).values():
        if mesh==null:continue
        if not read(mesh,["vertices","normals","uv","indices","tangents"],buffers,slots):return false
        if mesh.has("skin") and not read(mesh.skin,["bones","weights"],buffers,slots):return false
        for level in mesh.get("levels",[]):
            if not read(level,["indices"],buffers,slots):return false
    for image in data.get("textures",{}).values():
        if image!=null and not read(image,["data","normal","orm","ao","height"],buffers,slots):return false
    for pano in data.get("panoramas",{}).values():
        if pano!=null and not read(pano,["data"],buffers,slots):return false
    return slots.size()==buffers.length

static func read(resource:Dictionary,fields:Array,buffers,slots:Dictionary)->bool:
    for key in fields:
        if not resource.has(key) or resource[key] is String:continue
        var n=resource[key]
        if typeof(n) not in [TYPE_INT,TYPE_FLOAT] or n!=floor(n) or n<0 or n>=buffers.length:return false
        var index:=int(n)
        if slots.has(index):return false
        var value=buffers[index]
        if not JavaScriptBridge.is_js_buffer(value):return false
        slots[index]=true
        resource[key]=JavaScriptBridge.js_buffer_to_packed_byte_array(value)
    return true
