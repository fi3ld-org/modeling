import { randomSource } from '../texture.ts';
import type { Geometry } from '../geometry/types.ts';
import type { Clip, Part, VectorTrack } from '../types.ts';
import { GRAVITY, type Grid, type Surf } from './grid.ts';
import type { Fields } from './flow.ts';
import { compact, type Surface } from './surface.ts';

type Marker = {
    x: number;
    z: number;
    birth: number;
    radius: number;
    vx: number;
    vz: number;
    lift: number;
    path: { time: number; phase: number; x: number; z: number }[];
};

/** Passive, seeded markers. Spray follows a ballistic arc relative to the
 * animated surface and settles into a wider patch of advected foam. No
 * marker changes the flux or consumes mass from the shallow-water grid. */
export class Foam {
    private readonly g: Grid;
    private readonly random: () => number;
    private readonly capacity: number;
    private readonly drops: Marker[] = [];

    constructor(g: Grid, recipe: Surf) {
        this.g = g;
        this.random = randomSource(recipe.seed ?? 1);
        this.capacity = recipe.foam ?? 0;
    }

    private emit(state: Fields, time: number, wanted: number) {
        const { g, drops, random } = this;
        const { h, x, z } = state;
        // Sample by wave energy. A motionless basin emits nothing.
        const weights = new Float64Array(g.active.length);
        let sum = 0;
        for (let n = 0; n < weights.length; n++) {
            const i = g.active[n];
            sum += GRAVITY * (h[i] - g.depth) ** 2 + (x[i] * x[i] + z[i] * z[i]) / h[i];
            weights[n] = sum;
        }
        if (sum <= 1e-16) return;
        while (drops.length < wanted) {
            const sample = random() * sum;
            let n = 0;
            while (n + 1 < weights.length && sample >= weights[n]) n++;
            const i = g.active[n];
            const speed = Math.hypot(x[i], z[i]) / h[i];
            const scale = Math.min(g.dx, g.dz);
            const burst = Math.sqrt(2 * GRAVITY * Math.abs(h[i] - g.depth) + speed * speed);
            const lift = random() < 0.45 ? burst * (0.6 + 0.4 * random()) : 0;
            drops.push({
                birth: time,
                lift,
                x: g.x(i) + (random() - 0.5) * 0.8 * g.dx,
                z: g.z(i) + (random() - 0.5) * 0.8 * g.dz,
                vx: (random() - 0.5) * lift,
                vz: (random() - 0.5) * lift,
                radius: scale * (0.06 + 0.12 * random()),
                path: [],
            });
        }
    }

    advance(state: Fields, dt: number, time: number) {
        const { g } = this;
        for (const m of this.drops) {
            const i = g.cell(m.x, m.z);
            const air = (time - m.birth) * GRAVITY < 2 * m.lift;
            const vx = state.x[i] / state.h[i] + (air ? m.vx : 0);
            const vz = state.z[i] / state.h[i] + (air ? m.vz : 0);
            // Limit each move to a fraction of a cell so even a fast marker
            // must visit a wet neighbour. Slide along solid faces.
            const x = m.x + Math.max(-0.45 * g.dx, Math.min(0.45 * g.dx, dt * vx));
            const z = m.z + Math.max(-0.45 * g.dz, Math.min(0.45 * g.dz, dt * vz));
            if (Math.abs(x) < (g.nx * g.dx) / 2 && g.wet[g.cell(x, m.z)]) m.x = x;
            if (Math.abs(z) < (g.nz * g.dz) / 2 && g.wet[g.cell(m.x, z)]) m.z = z;
        }
    }

    sample(state: Fields, time: number, phase: number) {
        const wanted = Math.ceil(this.capacity * Math.min(1, 0.25 + time / this.g.duration));
        if (time < this.g.duration && this.drops.length < wanted) this.emit(state, time, wanted);
        for (const m of this.drops) m.path.push({ time, phase, x: m.x, z: m.z });
    }

    attach(
        recipe: Surf,
        surface: Surface,
        meshes: Record<string, Geometry>,
        nodes: Record<string, Part>,
        clip: Clip
    ) {
        if (!this.drops.length) return 0;
        const mesh = recipe.id + '_drop';
        meshes[mesh] = { kind: 'sphere', radius: 1, segments: 8, rings: 5 };
        for (const [i, m] of this.drops.entries()) {
            const node = recipe.id + '_foam' + i;
            const position: VectorTrack = { node, property: 'position', keys: [] };
            const scale: VectorTrack = { node, property: 'scale', keys: [] };
            if (m.birth > 0)
                scale.keys.push(
                    [0, 0.0001, 0.0001, 0.0001],
                    [m.birth * 0.98, 0.0001, 0.0001, 0.0001]
                );
            for (const { time, phase, x, z } of m.path) {
                const age = time - m.birth;
                const leap = Math.max(0, age * (m.lift - 0.5 * GRAVITY * age));
                const y = surface.height(x, z, phase) + leap + m.radius * 0.08;
                const r = Math.max(0.0001, m.radius * Math.exp(-0.55 * age));
                const air = leap > 0 || (age === 0 && m.lift > 0);
                position.keys.push([time, compact(x), compact(y), compact(z)]);
                scale.keys.push([
                    time,
                    compact(air ? r : r * 1.6),
                    compact(Math.max(0.0001, air ? r : r * 0.32)),
                    compact(r),
                ]);
            }
            const [, x, y, z] = position.keys[0];
            const [, sx, sy, sz] = scale.keys[0];
            nodes[node] = {
                mesh,
                parent: recipe.id,
                position: [x, y, z],
                scale: [sx, sy, sz],
                ...(recipe.foamMaterial && { material: recipe.foamMaterial }),
            };
            clip.tracks.push(position, scale);
        }
        return this.drops.length;
    }
}
