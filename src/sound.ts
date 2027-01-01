import { check, dictionary, numbers, only } from './checks.ts';

const presets = [
    'rain',
    'wind',
    'surf',
    'tick',
    'click',
    'paper',
    'step',
    'bell',
    'engine',
    'skid',
    'impact',
    'boost',
] as const;

/** A local sound effect. Pitch scales the resonances, not the clock or duration.
 * Engine and skid are continuous driving voices. Impact and boost respond
 * once per contact or burst. Leave loop and autostart unset for automatic
 * physics control. Explicit loop settings keep a preset under cue control. */
export type Sound = {
    preset: (typeof presets)[number];
    seed?: number;
    volume?: number;
    pitch?: number;
    brightness?: number;
    duration?: number;
    loop?: boolean;
    autostart?: boolean;
};

/** Same defaults as the player's sound bank. */
export function isLoop(sound: Sound) {
    return sound.loop ?? ['rain', 'wind', 'surf', 'tick', 'engine', 'skid'].includes(sound.preset);
}

export function validateSounds(value: unknown): asserts value is Record<string, Sound> {
    const sounds = value as Record<string, Sound>;
    for (const id of dictionary(sounds, 16, 'sounds')) {
        const sound = sounds[id];
        const path = 'sounds.' + id;
        only(sound, 'preset seed volume pitch brightness duration loop autostart', path);
        check(presets.includes(sound.preset), path + '.preset');
        if (sound.seed !== undefined) {
            numbers(sound.seed, 0, 0xffffffff, path + '.seed');
            check(Number.isInteger(sound.seed), path + '.seed');
        }
        if (sound.volume !== undefined) numbers(sound.volume, 0, 1, path + '.volume');
        if (sound.pitch !== undefined) numbers(sound.pitch, 0.5, 2, path + '.pitch');
        if (sound.brightness !== undefined) numbers(sound.brightness, 0, 1, path + '.brightness');
        if (sound.duration !== undefined) numbers(sound.duration, 0.08, 8, path + '.duration');
        for (const key of ['loop', 'autostart'] as const)
            if (sound[key] !== undefined) check(typeof sound[key] === 'boolean', path + '.' + key);
    }
}
