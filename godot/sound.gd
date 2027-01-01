extends RefCounted

# Duration and peak amplitude. One mono voice per authored id, at most 16.
const PROFILE:={
    "rain":[3.6,0.18],"wind":[4.8,0.18],"surf":[5.4,0.22],"tick":[1.0,0.30],
    "engine":[0.72,0.22],"skid":[0.68,0.18],"impact":[0.31,0.36],"boost":[0.55,0.24],
    "click":[0.18,0.36],"paper":[0.46,0.30],"step":[0.36,0.34],"bell":[2.9,0.38],
}

# Each render has its own noise source. No microphone, external samples, shared
# random state or per-frame audio generator. Pitch changes the filters and
# resonances without changing step duration, tick cadence or loop length.
class Synth:
    var rng:=RandomNumberGenerator.new()
    var wave:=PackedFloat32Array()
    var rate:int
    var pitch:float
    var bright:float

    static func looping(sound:Dictionary)->bool:
        return sound.get("loop",sound.preset in ["rain","wind","surf","tick","engine","skid"])

    # A damped resonator excited at rest. The second order recurrence avoids
    # evaluating trigonometric and exponential functions for every sample.
    func ring(at:float,hz:float,level:float,decay:float)->void:
        var first:=roundi(at*rate)
        var omega:=TAU*minf(0.44,hz*pitch/rate)
        var damping:=exp(-1.0/(decay*rate))
        var arm:=2.0*damping*cos(omega)
        var loss:=damping*damping
        var prev:=0.0
        var current:=level*sin(omega)*damping
        for i in range(first+1,mini(wave.size(),first+ceili(7.0*decay*rate))):
            wave[i]+=current
            var next:=arm*current-loss*prev
            prev=current
            current=next

    func noise(at:float,hz:float,level:float,decay:float)->void:
        var first:=roundi(at*rate)
        var damping:=exp(-1.0/(decay*rate))
        var cutoff:=1.0-exp(-TAU*hz*pitch*(0.35+bright*1.3)/rate)
        var low:=0.0
        var slow:=0.0
        for i in range(first,mini(wave.size(),first+ceili(6.0*decay*rate))):
            low+=cutoff*(rng.randf()*2.0-1.0-low)
            slow+=0.12*cutoff*(low-slow)
            wave[i]+=(low-slow)*level
            level*=damping

    func weather(name:String,count:int)->void:
        var rain:=name=="rain"
        var sea:=name=="surf"
        var high:=1.0-exp(-TAU*(3900.0 if rain else 1800.0)*pitch*(0.18+1.35*bright)/rate)
        var low:=1.0-exp(-TAU*(380.0 if rain else 140.0)*pitch/rate)
        var rumble:=1.0-exp(-TAU*32.0/rate)
        var mist:=0.0
        var body:=0.0
        var pressure:=0.0
        var gust:=rng.randf()*TAU
        for i in wave.size():
            mist+=high*(rng.randf()*2.0-1.0-mist)
            body+=low*(mist-body)
            pressure+=rumble*(body-pressure)
            var phase:=TAU*i/count
            var swell:=0.5-0.5*cos(phase)
            var spray:=mist-body
            var air:=body-pressure
            if rain:
                wave[i]=(0.26*air+0.12*spray)*(0.8+0.2*swell)
            elif sea:
                # The low surge leads the crest and its trailing foam.
                wave[i]=air*(0.68-0.42*cos(phase+0.65))+spray*(0.025+0.21*swell*swell)
            else:
                wave[i]=(air+0.065*spray)*(0.45+0.38*swell+0.16*sin(phase*3.0+gust))
        if rain:
            var t:=0.0
            while t*rate<wave.size():
                var drop:=rng.randf_range(0.04,0.42)
                ring(t,rng.randf_range(660,3100),drop,0.009)
                ring(t,548.0,drop*0.42,0.018)
                noise(t,2900,drop*0.9,0.004)
                t+=rng.randf_range(0.015,0.076)

    # An uneven exhaust pulse and its first two overtones. Integer cycles
    # keep the motor in phase across the loop, even at custom durations.
    func motor(count:int)->void:
        var turns:=maxi(1,roundi(84.0*pitch*count/rate))
        var step:=TAU*turns/count
        var phase:=rng.randf()*TAU
        var pressure:=0.0
        var flutter:=0.0
        for i in wave.size():
            var air:=rng.randf()*2.0-1.0
            pressure+=0.19*(air-pressure)
            flutter+=0.006*(pressure-flutter)
            var pulse:=sin(step*i+phase+flutter*1.6)
            var second:=2.0*pulse*pulse-1.0
            var third:=pulse*(1.0-2.0*second)
            var exhaust:=pulse*0.68+second*0.30+third*(0.1+bright*0.24)
            wave[i]=exhaust*(0.87+0.12*pressure)+pressure*(0.1+0.14*bright)

    # A noise-driven, damped tire resonance over a wider band of friction.
    # No tonal oscillator continues ringing once the contact goes quiet.
    func tire()->void:
        var arm:=1.88*cos(TAU*(860.0+710.0*bright)*pitch/rate)
        var high:=1.0-exp(-TAU*(1650.0+1900.0*bright)*pitch/rate)
        var low:=1.0-exp(-TAU*480.0*pitch/rate)
        var fast:=0.0
        var slow:=0.0
        var last:=0.0
        var current:=0.0
        for i in wave.size():
            fast+=high*(rng.randf()*2.0-1.0-fast)
            slow+=low*(fast-slow)
            var friction:=fast-slow
            var next:=arm*current-0.8836*last+friction
            wave[i]=friction*0.52+(next-last)*0.22
            last=current
            current=next

    # Sweep the air filter upward as pressure rises, then close it slowly.
    func rush()->void:
        var floor_cut:=1.0-exp(-TAU*85.0*pitch/rate)
        var open_cut:=1.0-exp(-TAU*(1300.0+3100.0*bright)*pitch/rate)
        var air:=0.0
        var body:=0.0
        var low:=0.0
        for i in wave.size():
            var t:=float(i)/wave.size()
            var swell:=smoothstep(0.0,0.18,t)*(1.0-smoothstep(0.21,1.0,t))
            var sweep:=smoothstep(0.0,0.48,t)*(1.0-smoothstep(0.48,1.0,t))
            air+=open_cut*(0.16+0.84*sweep)*(rng.randf()*2.0-1.0-air)
            body+=0.14*(air-body)
            low+=floor_cut*(body-low)
            wave[i]=swell*(body-low+(air-body)*(0.12+0.24*sweep))

    func latch(at:float,tone:float,level:float)->void:
        # A spring impact followed by the smaller return of the escapement.
        noise(at,4900,0.74*level,0.003)
        ring(at,835*tone,level*0.62,0.019)
        ring(at,2360*tone,level*(0.12+bright),0.008)
        ring(at,4100*tone,level*bright*0.45,0.006)
        noise(at+0.017,2300,0.32*level,0.004)
        ring(at+0.017,1470*tone,0.23*level,0.012)

    func strike(name:String,seconds:float)->void:
        match name:
            "impact":
                # Compress the tire, then let the lighter body recoil.
                noise(0,1480,1.3,0.016)
                ring(0,96,0.94,0.052)
                ring(0,194,0.49,0.031)
                ring(0,586,bright*0.36,0.018)
                noise(0.052,650,0.57,0.024)
                ring(0.052,124,0.27,0.036)
            "boost":rush()
            "tick":
                var pairs:=maxi(1,roundi(seconds))
                for i in pairs:
                    latch(i*seconds/pairs,1.08,1.0)
                    latch((i+0.5)*seconds/pairs,0.72,0.83)
            "click":
                latch(0,1.27,1.0)
                ring(0.026,492,0.45,0.021)
            "step":
                noise(0,730,1.5,0.036)
                ring(0,118,0.93,0.052)
                ring(0,293,0.54,0.038)
                ring(0,672,0.45*bright,0.025)
                noise(0.09,1150,0.78,0.04)
                ring(0.09,142,0.36,0.038)
                ring(0.09,364,0.27,0.03)
            "paper":
                # One continuously filtered source. Each fold adds a short
                # excitation instead of another full overlapping noise loop.
                var next:=0
                var amount:=0.0
                var cutoff:=0.0
                var low:=0.0
                var slow:=0.0
                var damping:=exp(-1.0/(0.006*rate))
                for i in wave.size():
                    if i==next:
                        next+=rng.randi_range(roundi(rate*0.002),roundi(rate*0.017))
                        amount+=sin(PI*i/wave.size())*rng.randf_range(0.12,0.54)
                        var hz:=rng.randf_range(1300,5200)*pitch*(0.35+bright*1.3)
                        cutoff=1.0-exp(-TAU*hz/rate)
                    low+=cutoff*(rng.randf()*2.0-1.0-low)
                    slow+=cutoff*0.12*(low-slow)
                    wave[i]+=(low-slow)*amount
                    amount*=damping
                noise(0,500,0.4,0.044)
                noise(0.62*seconds,430,0.5,0.029)
            "bell":
                noise(0,3200,0.51,0.008)
                # Slightly split modes create a slow beat as the metal rings.
                ring(0,262,0.27,0.51)
                ring(0,529,0.62,0.58)
                ring(0,530.8,0.24,0.54)
                ring(0,728,0.19,0.32)
                ring(0,1091,0.18+bright*0.24,0.31)
                ring(0,1467,0.38*bright,0.23)
                ring(0,2340,0.27*bright,0.17)
                ring(0,3114,0.18*bright,0.095)

    func render(sound:Dictionary)->AudioStreamWAV:
        var name:String=sound.preset
        var ambient:=name in ["rain","wind","surf"]
        var continuous:=ambient or name=="engine" or name=="skid"
        var repeat:=looping(sound)
        rate=16000 if continuous else 22050
        var seconds:=clampf(sound.get("duration",PROFILE[name][0]),0.08,8.0)
        pitch=clampf(sound.get("pitch",1.0),0.5,2.0)
        bright=clampf(sound.get("brightness",0.5),0.0,1.0)
        rng.seed=int(sound.get("seed",1))
        var count:=roundi(rate*seconds)
        var blend:=mini(roundi(rate*0.06),count/4) if continuous and repeat else 0
        wave.resize(count+blend)
        wave.fill(0)
        if name=="engine":motor(count)
        elif name=="skid":tire()
        elif ambient:weather(name,count)
        else:strike(name,seconds)
        if blend:
            # Crossfade the extra tail onto the beginning.
            # A short lead-in outside the loop fades up on first playback.
            for i in blend:
                if name=="engine":
                    # Correlated pulses need unity gain through the join.
                    wave[i]=lerpf(wave[count+i],wave[i],smoothstep(0.0,blend-1,i))
                else:
                    var angle:=PI*0.5*i/(blend-1)
                    wave[i]=wave[i]*sin(angle)+wave[count+i]*cos(angle)
        else:
            var attack:=roundi(rate*(0.02 if ambient else 0.001))
            var release:=mini(count/3,roundi(rate*(0.06 if ambient else 0.015)))
            for i in attack:wave[i]*=smoothstep(0,attack,i)
            for i in release:wave[count-i-1]*=smoothstep(0,release,i)
        var lead:=roundi(0.01*rate) if blend else 0
        var peak:=0.001
        for i in count:peak=maxf(peak,absf(wave[i]))
        var gain:float=32766.0*PROFILE[name][1]/peak
        var data:=PackedByteArray()
        data.resize((lead+count)*2)
        for i in lead:
            data.encode_s16(i*2,roundi(wave[count-lead+i]*gain*smoothstep(0,lead,i)))
        for i in count:data.encode_s16((lead+i)*2,roundi(wave[i]*gain))
        var stream:=AudioStreamWAV.new()
        stream.mix_rate=rate
        stream.format=AudioStreamWAV.FORMAT_16_BITS
        stream.data=data
        if repeat:
            stream.loop_mode=AudioStreamWAV.LOOP_FORWARD
            stream.loop_begin=lead
            stream.loop_end=lead+count
        return stream

# Physics controls only pre-rendered voices. The continuous envelopes use
# seconds so the same driving input has the same response at 30 or 120 Hz.
class Drive:
    var engine:=0.0
    var revs:=0.0
    var skid:=0.0
    var wheel:=0.0
    var hit:=0.0
    var rush:=0.0
    var touching:=false
    var boosting:=false

    func step(speed:float,throttle:float,slip:float,boost:float,impact:float,dt:float)->void:
        speed=minf(1.0,absf(speed))
        throttle=minf(1.0,absf(throttle))
        slip=minf(1.0,absf(slip))
        boost=clampf(boost,0.0,1.0)
        impact=clampf(impact,0.0,1.0)
        var load_level:=0.54*sqrt(speed)+0.40*throttle+0.06*boost
        var tire_level:=smoothstep(0.05,0.85,slip)*smoothstep(0.0,0.15,speed)
        engine=lerpf(engine,load_level,1.0-exp(-dt*(19.0 if load_level>engine else 11.0)))
        revs=lerpf(revs,0.72*speed+0.21*throttle+0.07*boost,1.0-exp(-9.0*dt))
        skid=lerpf(skid,tire_level,1.0-exp(-dt*(25.0 if tire_level>skid else 15.0)))
        wheel=lerpf(wheel,speed,1.0-exp(-12.0*dt))
        # Hysteresis keeps a sustained slide along a wall from chattering.
        hit=impact if not touching and impact>=0.04 else 0.0
        rush=boost if not boosting and boost>=0.04 else 0.0
        touching=impact>0.01 if touching else hit>0.0
        boosting=boost>0.01 if boosting else rush>0.0

var container:Node3D
var sounds:Dictionary
var voices:={}
var samples:={}
var pending:={}
var muted:=true
var active:=false
var gain:=1.0
var driven:Dictionary={}
var driving:=false
var vehicle:=Drive.new()

func enter(root:Node3D,library:Dictionary)->void:
    for player in voices.values():
        if is_instance_valid(player):
            player.stop()
            player.queue_free()
    voices.clear()
    # Retain exactly one scene library. On retry the voices start from
    # zero but need not resynthesize the same looping waves on the input frame.
    if not is_same(sounds,library):samples.clear()
    pending.clear()
    driven.clear()
    driving=false
    vehicle=Drive.new()
    container=root
    sounds=library
    var peaks:=0.0
    for id in sounds:
        var sound:Dictionary=sounds[id]
        peaks+=PROFILE[sound.preset][1]*sound.get("volume",1.0)
        if sound.get("autostart",false):pending[id]=true
        elif not sound.has("loop") and sound.preset in ["engine","skid","impact","boost"]:
            if sound.get("volume",1.0)>0.0:driven[id]=sound.preset
    gain=1.0/maxf(1.0,peaks)
    refresh()

func audible()->bool:
    return active and not muted and is_instance_valid(container) and DisplayServer.get_name()!="headless"

func refresh()->void:
    var ready:=audible()
    for player in voices.values():player.stream_paused=not ready
    if ready:
        for id in pending:play(id)
        pending.clear()

func play(id:String)->void:
    start(id,1.0,1.0)

func sample_for(sound:Dictionary)->AudioStreamWAV:
    var key:=[sound.preset,sound.get("duration"),sound.get("seed",1),
        sound.get("pitch",1.0),sound.get("brightness",0.5),Synth.looping(sound)]
    if not samples.has(key):samples[key]=Synth.new().render(sound)
    return samples[key]

# The first gesture unlocks all pending ambience together. Prepare its
# samples during a live load, without creating voices or unmuting the game.
func prepare_ambience()->void:
    if DisplayServer.get_name()=="headless":return
    for id in pending:
        var sound:Dictionary=sounds[id]
        if sound.get("volume",1.0)>0.0 and Synth.looping(sound):
            sample_for(sound)

func start(id:String,level:float,ratio:float)->void:
    if not sounds.has(id):return
    var sound:Dictionary=sounds[id]
    var volume:float=sound.get("volume",1.0)
    if volume==0.0:return
    if not audible():
        if Synth.looping(sound):pending[id]=true
        return
    if not voices.has(id):
        var player:=AudioStreamPlayer.new()
        # SceneTree suspension must not independently resume a muted sound.
        # The host routes its full pause and capture state through running().
        player.process_mode=Node.PROCESS_MODE_ALWAYS
        player.stream=sample_for(sound)
        container.add_child(player)
        voices[id]=player
    var voice:AudioStreamPlayer=voices[id]
    voice.volume_linear=volume*gain*level
    voice.pitch_scale=ratio
    voice.play()

func follow(id:String,level:float,ratio:float)->void:
    var voice:AudioStreamPlayer=voices.get(id)
    if level<0.0005:
        if voice and voice.playing:voice.stop()
    elif not voice or not voice.playing:
        start(id,level,ratio)
    else:
        voice.volume_linear=sounds[id].get("volume",1.0)*gain*level
        voice.pitch_scale=ratio

# Inputs are normalized magnitudes, dt in seconds. Zeroes release the
# continuous voices. Never queue a contact or burst during mute or capture.
func drive(speed:float,throttle:float,slip:float,boost:float,impact:float,dt:float)->void:
    if driven.is_empty() or not active or dt<=0.0:return
    driving=true
    vehicle.step(speed,throttle,slip,boost,impact,dt)
    if not audible():return
    for id in driven:
        match driven[id]:
            "engine":follow(id,vehicle.engine,0.79+1.47*vehicle.revs)
            "skid":follow(id,vehicle.skid,0.82+0.40*vehicle.wheel)
            "impact":
                if vehicle.hit>0.0 and (not voices.has(id) or not voices[id].playing):
                    start(id,sqrt(vehicle.hit),1.08-0.18*vehicle.hit)
            "boost":
                if vehicle.rush>0.0 and (not voices.has(id) or not voices[id].playing):
                    start(id,0.38+0.62*vehicle.rush,0.92+0.18*vehicle.rush)

func stop(id:String)->void:
    pending.erase(id)
    if voices.has(id):voices[id].stop()

func running(value:bool)->void:
    if active==value:return
    active=value
    refresh()

func mute(value:bool)->void:
    if muted==value:return
    muted=value
    if muted:
        for id in voices:
            if (driving and driven.has(id)) or not Synth.looping(sounds[id]):voices[id].stop()
    refresh()
