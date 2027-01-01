extends SceneTree

const Bank=preload("res://sound.gd")
var bank:=Bank.new()
var host:=Node3D.new()
var failed:=false

func expect(ok:bool,detail:String)->void:
    if not ok:
        printerr("CHECK FAILED: "+detail)
        failed=true

func energy(data:PackedByteArray,start:int,count:int)->float:
    var power:=0.0
    for i in range(start,start+count):
        var value:=data.decode_s16(2*i)
        power+=value*value
    return power/count

func verify_pcm()->void:
    bank.enter(host,{"window":{"preset":"rain","autostart":true}})
    bank.running(true)
    bank.mute(false)
    bank.play("window")
    expect(bank.voices.is_empty() and bank.samples.is_empty(),"headless playback")
    for id in ["rain","wind","surf","tick","click","paper","step","bell"]:
        var sound:={"preset":id,"seed":27}
        var wav:=Bank.Synth.new().render(sound)
        var data:=wav.data
        var count:=data.size()/2
        var repeat:bool=id in ["rain","wind","surf","tick"]
        expect(not wav.stereo and wav.format==AudioStreamWAV.FORMAT_16_BITS,id+" format")
        expect((wav.loop_mode==AudioStreamWAV.LOOP_FORWARD)==repeat,id+" loop")
        expect(data==Bank.Synth.new().render(sound).data,id+" seed")
        expect(data!=Bank.Synth.new().render({"preset":id,"seed":41}).data,id+" variation")
        expect(data.decode_s16(0)==0,id+" onset")
        var peak:=0
        var largest_step:=0
        var previous:=0
        var dc:=0.0
        for i in count:
            var sample:=data.decode_s16(i*2)
            peak=maxi(peak,absi(sample))
            largest_step=maxi(largest_step,absi(sample-previous))
            dc+=sample
            previous=sample
        expect(peak>4000 and peak<13000 and absf(dc/count)<80.0,id+" gain and bias")
        if repeat:
            expect(wav.loop_end==count and wav.loop_begin<count/10,id+" loop bounds")
            var seam:=absi(data.decode_s16(wav.loop_begin*2)-previous)
            expect(seam<=largest_step,id+" discontinuity")
        else:
            expect(previous==0,id+" release")
        if id=="tick":
            var span:=count/16
            expect(energy(data,0,span)>1000 and energy(data,count/2,span)>1000,"two contacts")
            expect(energy(data,count/4,span)==0,"escapement rest")
        if id=="bell":
            var span:=count/4
            var decay:=energy(data,span,span)
            expect(energy(data,0,span)>decay and decay>energy(data,3*span,span),"decaying resonance")
        var short:=Bank.Synth.new().render({"preset":id,"duration":0.08,"loop":false,"pitch":2,"brightness":0})
        var pcm:=short.data
        expect(pcm.size()==2*roundi(short.mix_rate*0.08) and pcm.decode_s16(pcm.size()-2)==0,id+" trim")
    var long:=Bank.Synth.new().render({"preset":"paper","duration":8,"loop":true,"pitch":0.5,"seed":4294967295})
    expect(long.data.size()==8*22050*2 and long.loop_end==8*22050,"longest loop")

func verify_transport()->void:
    bank.enter(host,{
        "bed":{"preset":"wind","duration":0.24,"autostart":true,"volume":0.6},
        "copy":{"preset":"wind","duration":0.24,"volume":0.4},
        "silent":{"preset":"step","volume":0.0,"autostart":true},
        "strike":{"preset":"bell","loop":false},
        "click":{"preset":"click"},
    })
    bank.play("copy")
    bank.stop("copy")
    bank.play("strike")
    bank.running(true)
    expect(bank.samples.is_empty() and host.get_child_count()==0,"locked")
    bank.mute(false)
    expect(bank.voices.keys()==["bed"],"unexpected delayed events")
    var bed:AudioStreamPlayer=bank.voices.bed
    bank.play("copy")
    expect(bed.playing and bed.stream==bank.voices.copy.stream,"shared immutable sample")
    expect(absf(bed.volume_linear-0.6)<0.001,"per-voice volume")
    bank.running(false)
    bank.play("click")
    expect(bed.stream_paused and not bank.voices.has("click"),"pause")
    bank.running(true)
    expect(bed.playing and not bank.voices.has("click"),"resume")
    bank.play("strike")
    var bell:AudioStreamPlayer=bank.voices.strike
    # Allow the dummy server to mix its first packet before muting it.
    await process_frame
    await process_frame
    expect(bell.playing,"one-shot")
    bank.mute(true)
    paused=true
    paused=false
    expect(bed.stream_paused and not bell.playing,"mute across scene tree pause")
    bank.mute(false)
    expect(bed.playing and not bell.playing,"no stale bell")
    bank.stop("bed")
    expect(not bed.playing,"stop")
    await process_frame
    bank.enter(host,{})
    expect(bank.samples.is_empty() and bank.voices.is_empty(),"scene reset")
    # Let the dummy mixer retire its last playback before checking teardown.
    await create_timer(0.13).timeout
    expect(host.get_child_count()==0,"orphaned player")

func run()->void:
    if DisplayServer.get_name()=="headless":
        verify_pcm()
        if not failed:print("SOUND PCM VERIFIED")
    else:
        await verify_transport()
        if not failed:print("SOUND TRANSPORT VERIFIED")
    quit(1 if failed else 0)

func _initialize()->void:
    if AudioServer.get_driver_name()!="Dummy":
        quit(1)
        return
    RenderingServer.render_loop_enabled=false
    if DisplayServer.get_name()!="headless":
        root.set_flag(Window.FLAG_NO_FOCUS,true)
        root.set_flag(Window.FLAG_MOUSE_PASSTHROUGH,true)
    root.add_child(host)
    call_deferred("run")
