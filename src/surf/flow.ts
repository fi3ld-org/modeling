import { check } from '../checks.ts';
import { CFL, GRAVITY, type Grid } from './grid.ts';

// Conserved variables are water column height and the two depth-integrated
// horizontal momenta. Reuse typed buffers throughout the simulation.
function fields(n: number) {
    return { h: new Float64Array(n), x: new Float64Array(n), z: new Float64Array(n) };
}
export type Fields = ReturnType<typeof fields>;

// Half the monotonized central slope. Reconstruction stays inside adjacent
// extrema and returns to a constant state at walls and sharp crests.
function slope(q: Float64Array, i: number, k: number) {
    const a = q[i] - q[i - k],
        b = q[i + k] - q[i];
    if (a * b <= 0) return 0;
    const middle = (a + b) * 0.25;
    return a > 0 ? Math.min(middle, a, b) : Math.max(middle, a, b);
}

/** Second-order finite volume shallow water, with a reflective ghost state
 * at every wall and one Rusanov flux per shared face. The same flux enters
 * its two neighbours with opposite signs, including at a clipped shoreline. */
export class Flow {
    readonly g: Grid;
    readonly state: Fields;
    private readonly trial: Fields;
    private readonly change: Fields;
    private readonly slopes: Fields;
    readonly stats;

    constructor(g: Grid) {
        this.g = g;
        this.state = fields(g.count);
        this.trial = fields(g.count);
        this.change = fields(g.count);
        this.slopes = fields(g.count);
        for (const i of g.active) this.state.h[i] = g.depth;
        const volumeStart = g.active.length * g.dx * g.dz * g.depth;
        this.stats = {
            steps: 0,
            maxCfl: 0,
            minDepth: g.depth,
            minHeight: 0,
            maxHeight: 0,
            volumeStart,
            volumeEnd: volumeStart,
            maxVolumeError: 0,
        };
    }

    measure() {
        const { g, state, stats } = this;
        let excess = 0;
        for (const i of g.active) {
            const h = state.h[i];
            check(
                h >= 0.02 * g.depth &&
                    Number.isFinite(h) &&
                    Number.isFinite(state.x[i]) &&
                    Number.isFinite(state.z[i]),
                'surf unstable or dry cell'
            );
            excess += h - g.depth;
            stats.minDepth = Math.min(stats.minDepth, h);
            stats.minHeight = Math.min(stats.minHeight, h - g.depth);
            stats.maxHeight = Math.max(stats.maxHeight, h - g.depth);
        }
        const error = excess * g.dx * g.dz;
        stats.volumeEnd = stats.volumeStart + error;
        stats.maxVolumeError = Math.max(stats.maxVolumeError, Math.abs(error));
        check(stats.maxVolumeError <= stats.volumeStart * 1e-9, 'surf volume drift');
    }

    private axis(input: Fields, alongX: boolean) {
        const { g, change, slopes } = this;
        const k = alongX ? 1 : g.stride,
            inv = 1 / (alongX ? g.dx : g.dz);
        const h = input.h,
            n = alongX ? input.x : input.z,
            t = alongX ? input.z : input.x;
        const dh = change.h,
            dn = alongX ? change.x : change.z,
            dt = alongX ? change.z : change.x;
        const { h: sh, x: sn, z: st } = slopes;
        const { active, wet, depth } = g;
        for (const i of active) {
            if (wet[i - k] && wet[i + k]) {
                sh[i] = slope(h, i, k);
                sn[i] = slope(n, i, k);
                st[i] = slope(t, i, k);
            } else sh[i] = sn[i] = st[i] = 0;
        }
        let fastest = 0;
        for (const i of active) {
            const j = i + k;
            if (!wet[i - k] || !wet[j]) {
                // Mirror normal momentum only. Mass and tangential flux
                // cancel exactly. Subtract the same rest pressure everywhere.
                const u = n[i] / h[i],
                    speed = Math.abs(u) + Math.sqrt(GRAVITY * h[i]);
                const p = n[i] * u + 0.5 * GRAVITY * (h[i] - depth) * (h[i] + depth);
                if (!wet[i - k]) dn[i] += (p - speed * n[i]) * inv;
                if (!wet[j]) dn[i] -= (p + speed * n[i]) * inv;
                fastest = Math.max(fastest, speed);
            }
            if (!wet[j]) continue;
            const a = h[i] + sh[i],
                b = h[j] - sh[j];
            const an = n[i] + sn[i],
                bn = n[j] - sn[j];
            const at = t[i] + st[i],
                bt = t[j] - st[j];
            const u = an / a,
                v = bn / b;
            const speed = Math.max(
                Math.abs(u) + Math.sqrt(GRAVITY * a),
                Math.abs(v) + Math.sqrt(GRAVITY * b)
            );
            const pressure =
                0.5 * GRAVITY * ((a - depth) * (a + depth) + (b - depth) * (b + depth));
            const fluxH = 0.5 * inv * (an + bn - speed * (b - a));
            const fluxN = 0.5 * inv * (an * u + bn * v + pressure - speed * (bn - an));
            const fluxT = 0.5 * inv * (at * u + bt * v - speed * (bt - at));
            dh[i] -= fluxH;
            dh[j] += fluxH;
            dn[i] -= fluxN;
            dn[j] += fluxN;
            dt[i] -= fluxT;
            dt[j] += fluxT;
            fastest = Math.max(fastest, speed);
        }
        return fastest * inv;
    }

    private rate(state: Fields) {
        this.change.h.fill(0);
        this.change.x.fill(0);
        this.change.z.fill(0);
        return this.axis(state, true) + this.axis(state, false);
    }

    // SSP Runge-Kutta with an adaptive two-dimensional Courant bound.
    // A faster predictor retries from the original state before committing.
    step(remaining: number) {
        const { g, state, stats, trial, change } = this;
        check(
            ++stats.steps <= 768 && stats.steps * g.nx * g.nz <= 1_000_000,
            'surf time step budget'
        );
        let dt = remaining;
        for (let attempt = 0; attempt < 3; attempt++) {
            const rate = this.rate(state);
            dt = Math.min(dt, CFL / rate);
            check(Number.isFinite(dt) && dt > 0, 'surf invalid time step');
            for (const i of g.active) {
                trial.h[i] = state.h[i] + dt * change.h[i];
                trial.x[i] = state.x[i] + dt * change.x[i];
                trial.z[i] = state.z[i] + dt * change.z[i];
                check(trial.h[i] > 0, 'surf dry predictor');
            }
            const peak = Math.max(rate, this.rate(trial));
            if (dt * peak > 0.45) {
                dt = CFL / peak;
                continue;
            }
            stats.maxCfl = Math.max(stats.maxCfl, dt * peak);
            const drag = Math.exp(-g.damping * dt);
            for (const i of g.active) {
                state.h[i] = 0.5 * (state.h[i] + trial.h[i] + dt * change.h[i]);
                state.x[i] = 0.5 * drag * (state.x[i] + trial.x[i] + dt * change.x[i]);
                state.z[i] = 0.5 * drag * (state.z[i] + trial.z[i] + dt * change.z[i]);
            }
            this.measure();
            return dt;
        }
        throw new RangeError('Unstable surf Courant number. Reduce the impulse height.');
    }
}
