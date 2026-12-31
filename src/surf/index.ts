import { check } from '../checks.ts';
import type { Geometry, Point2 } from '../geometry/types.ts';
import type { Clip, Part, WeightTrack } from '../types.ts';
import { Flow } from './flow.ts';
import { Foam } from './foam.ts';
import { footprint, grid, type Surf } from './grid.ts';
import { Surface } from './surface.ts';

export { validateSurf, type Surf } from './grid.ts';

// Keep both endpoints and spend interior samples on impulses where possible.
// In particular, do not miss the crest of a short splash between two keys.
function samples(g: ReturnType<typeof grid>, pulses: Surf['impulses']) {
    const last = g.frames - 1,
        span = g.duration / last;
    const times = Array.from({ length: g.frames }, (_, i) => g.duration * (i / last));
    const used = new Set<number>();
    for (const pulse of pulses.slice().sort((a, b) => Math.abs(b.height) - Math.abs(a.height))) {
        const t = pulse.time ?? 0;
        const i = Math.round(t / span);
        if (
            i > 0 &&
            i < last &&
            !used.has(i) &&
            t - times[i - 1] > span * 0.1 &&
            times[i + 1] - t > span * 0.1
        ) {
            times[i] = t;
            used.add(i);
        }
    }
    return times;
}

/** Bake a bounded, non-looping clip. The returned mesh and node records are
 * ordinary editable project data, with no simulation or file dependencies. */
export function bakeSurf(recipe: Surf) {
    const g = grid(recipe);
    const flow = new Flow(g);
    const surface = new Surface(g);
    const foam = new Foam(g, recipe);
    const pulses = recipe.impulses.slice().sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
    const times = samples(g, pulses);
    const meshes: Record<string, Geometry> = {};
    const nodes: Record<string, Part> = {};
    const { id } = recipe;
    const targets = Array.from({ length: g.frames - 1 }, (_, i) => id + '_wave' + (i + 1));
    nodes[id] = {
        mesh: id,
        morph: { targets },
        ...(recipe.material && { material: recipe.material }),
    };
    const weights: WeightTrack = {
        node: id,
        property: 'weights',
        interpolation: 'linear',
        keys: [],
    };
    const clip: Clip = { duration: g.duration, loop: false, tracks: [weights] };
    let time = 0;
    function advance(until: number) {
        while (until - time > 1e-12) {
            const dt = flow.step(until - time);
            foam.advance(flow.state, dt, time);
            time += dt;
        }
        time = until;
    }

    // Sample particles more often than shapes. Keep integration times
    // unchanged when markers are disabled or their seed changes.
    const sub = Math.max(1, Math.ceil(Math.min(32, 12 * g.duration) / targets.length));
    const intervals = targets.length * sub;
    let next = 0;
    for (let i = 0; i <= intervals; i++) {
        const phase = i / sub;
        const frame = Math.floor(phase);
        const t =
            i % sub === 0
                ? times[frame]
                : times[frame] + (times[frame + 1] - times[frame]) * (phase - frame);
        while (next < pulses.length && (pulses[next].time ?? 0) <= t) {
            const event = pulses[next++];
            advance(event.time ?? 0);
            const { cells, delta } = footprint(g, event);
            for (let j = 0; j < cells.length; j++) flow.state.h[cells[j]] += delta[j];
            flow.measure();
        }
        advance(t);
        foam.sample(flow.state, t, phase);
        if (i % sub !== 0) continue;
        meshes[phase === 0 ? id : targets[phase - 1]] = surface.frame(flow.state.h);
        const values = targets.map((_, j) => Number(j + 1 === phase));
        weights.keys.push([t, values[0], ...values.slice(1)]);
    }
    const particles = foam.attach(recipe, surface, meshes, nodes, clip);
    // Names are ASCII identifiers and all remaining fields are numeric or
    // fixed ASCII literals. Leave space for the surrounding project.
    const bytes = JSON.stringify({ meshes, nodes, clip }).length;
    check(bytes <= 1_900_000, 'surf output byte budget');
    const diagnostics = {
        cells: [g.nx, g.nz] as Point2,
        wetCells: g.active.length,
        frames: g.frames,
        ...flow.stats,
        particles,
        bytes,
    };
    return { meshes, nodes, clip, diagnostics };
}
