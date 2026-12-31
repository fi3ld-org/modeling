import { check } from '../checks.ts';
import type { Geometry } from '../geometry/types.ts';
import { randomSource } from '../texture.ts';
import type { Clip, Part, Vec3 } from '../types.ts';
import { launch, trajectory } from './flight.ts';
import { settings, type Particles } from './recipe.ts';
import { sizes, track } from './tracks.ts';

export { validateParticles, type Particles } from './recipe.ts';

/** An emitter becomes a local parent, reusable geometry and ordinary editable
 * position and scale curves. No random state or collision logic runs at playback. */
export function bakeParticles(recipe: Particles) {
    const s = settings(recipe);
    const random = randomSource(s.seed);
    const meshes: Record<string, Geometry> = {};
    const nodes: Record<string, Part> = { [recipe.id]: {} };
    const clip: Clip = { duration: s.duration, loop: s.loop, tracks: [] };
    const unit = recipe.id + '_drop';
    const builtIn = !recipe.mesh && !recipe.model;
    if (builtIn) meshes[unit] = { kind: 'sphere', radius: 1, segments: 8, rings: 5 };
    let impacts = 0,
        settled = 0,
        keys = 0;
    // Low-discrepancy phases avoid bursts of simultaneous births. Increasing the
    // count appends particles without disturbing any earlier trajectory.
    const phase = 0.22 + random() * 0.22;
    for (let i = 0; i < s.count; i++) {
        const node = recipe.id + '_p' + i;
        const drop = launch(s, random);
        const flight = trajectory(s, drop);
        const age = s.loop ? s.duration * ((phase + i * 0.6180339887498949) % 1) : 0;
        const position = track(s, node, 'position', flight.keys, age);
        const scale = track(s, node, 'scale', sizes(s, drop), age);
        const part: Part = {
            parent: recipe.id,
            position: position.keys[0].slice(1) as Vec3,
            scale: scale.keys[0].slice(1) as Vec3,
            ...(recipe.model ? { model: recipe.model } : { mesh: recipe.mesh ?? unit }),
            ...(recipe.material && { material: recipe.material }),
        };
        // Only orient the generated elongated sphere. Referenced models retain their axes.
        if (builtIn && s.stretch[0] === s.stretch[2] && s.stretch[1] !== s.stretch[0]) {
            const [x, y, z] = drop.velocity;
            const radial = Math.hypot(x, z);
            if (radial > 0) part.rotation = [Math.atan2(radial, y), Math.atan2(x, z), 0];
        }
        nodes[node] = part;
        clip.tracks.push(position, scale);
        keys += position.keys.length + scale.keys.length;
        impacts += flight.impacts;
        if (flight.settled) settled++;
    }
    check(keys <= 20000, 'particle key budget');
    // Identifiers are ASCII. Reserve document space for the scene, camera and assets.
    const bytes = JSON.stringify({ meshes, nodes, clip }).length;
    check(bytes <= 1_750_000, 'particle byte budget');
    const diagnostics = {
        particles: s.count,
        tracks: clip.tracks.length,
        keys,
        impacts,
        settled,
        bytes,
    };
    return { meshes, nodes, clip, diagnostics };
}
