import type { Finish } from './index.ts';
import { fields, smooth } from './noise.ts';

type Options = Omit<Required<Finish>, 'relief'>;
type Fields = ReturnType<typeof fields>;
type Sample = {
    broad: number;
    grain: number;
    fine: number;
    dust: number;
    tone: number;
    tint: number;
    height: number;
    cavity: number;
    roughness: number;
    metallic: number;
};
type Draw = (u: number, v: number, p: Sample) => void;

const TAU = Math.PI * 2;

function wood(f: Fields, { wear, detail, roughness }: Options): Draw {
    const bands = f.periods(7, 6),
        knots = f.periods(1, 16);
    const fibres = f.noise(7, 130);
    const shiftU = f.noise(7),
        shiftV = f.noise(9);
    const centers = Array.from({ length: knots * knots }, (_, i) => {
        const x = (i % knots) / knots,
            y = Math.floor(i / knots) / knots;
        return { x: 0.5 + 0.16 * shiftU(x, y), y: 0.5 + 0.24 * shiftV(x, y) };
    });
    return (u, v, p) => {
        const s = (u - Math.floor(u)) * knots,
            t = (v - Math.floor(v)) * knots;
        const col = Math.min(knots - 1, Math.floor(s)),
            row = Math.min(knots - 1, Math.floor(t));
        const c = centers[row * knots + col];
        const x = (s - col - c.x) * 3.3;
        const y = (t - row - c.y) * 5;
        const r2 = x * x + y * y,
            eye = 1 - smooth(0.02, 1, r2);
        // Deflect the latewood and the much narrower pores together.
        const at = v + (0.03 * p.broad + 0.009 * p.grain - 0.093 * y * eye) / knots;
        const fiber = fibres(u, at) * detail;
        const ring = Math.cos(TAU * bands * at);
        const dark = smooth(0.42, 0.98, ring);
        const pore = smooth(0.42, 0.87, -fiber - 0.16 * p.grain);
        const knot = eye * (0.5 + 0.29 * Math.cos(23 * r2 + 0.8 * p.grain) + 0.15 * ring);
        const polish = wear * smooth(-0.4, 0.7, p.broad + 0.24 * fiber);
        p.tone =
            0.68 -
            0.38 * dark +
            0.08 * p.grain +
            0.15 * fiber -
            0.13 * pore -
            0.4 * knot +
            0.18 * polish;
        p.height = 0.55 - 0.095 * dark + 0.046 * fiber - 0.17 * pore - 0.16 * knot + 0.03 * p.broad;
        p.cavity = 0.34 * pore + 0.14 * knot + 0.05 * dark;
        p.roughness = roughness + 0.14 * pore + 0.07 * dark - 0.16 * polish + 0.035 * p.dust;
    };
}

function brushed(f: Fields, { direction, wear, detail, roughness }: Options): Draw {
    const lines = f.noise(4, 165),
        passes = f.noise(5, 38),
        grooves = f.noise(9, 340);
    const rings = f.periods(85, 4);
    return (u, v, p) => {
        const turned = direction === 'radial';
        const s = turned ? p.broad * 0.1 : u;
        const t = turned
            ? Math.sqrt((u - Math.floor(u) - 0.5) ** 2 + (v - Math.floor(v) - 0.5) ** 2 + 1e-6)
            : v;
        // Blend the machined disk into an unturned rim at the repeat seam.
        const mask = turned ? 1 - smooth(0.45, 0.5, t) : 1;
        const line = lines(s, t),
            pass = passes(s, t);
        const fine = detail * (0.65 * grooves(s, t) + 0.35 * Math.cos(TAU * rings * t)) * mask;
        const score = wear * smooth(0.28, 0.65, -line + 0.22 * p.fine) * mask;
        const brush = (0.45 * line + 0.29 * pass) * mask + 0.26 * fine + 0.21 * (1 - mask) * p.fine;
        p.tone = 0.54 + 0.29 * brush + 0.069 * p.broad - 0.22 * score;
        p.height = 0.52 + 0.045 * brush + 0.013 * fine - 0.08 * score;
        p.roughness = roughness + 0.17 * brush + 0.26 * score + 0.04 * p.grain;
        p.cavity = 0.16 * score;
    };
}

function fabric(f: Fields, { wear, detail, roughness }: Options): Draw {
    // An even number of strands preserves the over/under order at the seam.
    const threads = 2 * f.periods(14, 12);
    const nap = f.noise(20, 198);
    return (u, v, p) => {
        const x = Math.sin(Math.PI * (u * threads + 0.11 * p.broad + 0.024 * p.fine));
        const y = Math.sin(Math.PI * (v * threads + 0.087 * p.grain + 0.024 * p.dust));
        const crossing = x * y;
        // Round yarn undersides and crossings so their slope also joins
        // at the seam (absolute values would make a sharp line there).
        const warp = Math.sqrt(x * x + 0.004) * (0.63 + 0.37 * crossing);
        const weft = Math.sqrt(y * y + 0.004) * (0.63 - 0.37 * crossing);
        const top = 0.5 * (warp + weft + Math.sqrt((warp - weft) ** 2 + 0.002));
        const vertical = smooth(-0.22, 0.22, warp - weft);
        const gaps = 1 - smooth(0.08, 0.47, top);
        const thread = detail * nap(u, v);
        const fray = wear * smooth(0.1, 0.76, p.grain + 0.33 * p.fine + 0.34 * thread);
        p.tone = 0.23 + 0.51 * vertical + 0.1 * thread + 0.07 * p.broad - 0.12 * gaps + 0.27 * fray;
        p.height = 0.26 + 0.46 * top - 0.12 * gaps + 0.025 * thread + 0.04 * fray;
        p.cavity = 0.42 * gaps + 0.09 * (1 - top);
        p.roughness = roughness + 0.09 * thread - 0.06 * top + 0.13 * fray;
    };
}

function hammered(f: Fields, { scale, wear, roughness }: Options): Draw {
    const dents = f.cells(11);
    return (u, v, p) => {
        const { distance, gap, tint } = dents(
            u + (0.048 * p.broad + 0.012 * p.grain) / scale,
            v + (0.028 * p.grain - 0.035 * p.broad) / scale
        );
        const rim = 1 - smooth(0, 0.28, gap);
        const center = 1 - smooth(0, 0.52, distance * distance - 0.059 * rim);
        const mark = tint * (1 - rim);
        const stain = wear * smooth(-0.14, 0.7, p.grain + 0.27 * p.fine + 0.15 * p.dust);
        p.tone = 0.56 + 0.12 * mark + 0.11 * p.broad + 0.05 * p.fine - 0.24 * stain;
        p.height = 0.61 - center * (0.29 + 0.045 * mark) + 0.018 * p.dust + 0.058 * p.broad;
        p.cavity = 0.12 * center + 0.15 * stain;
        p.roughness = roughness + 0.067 * mark - 0.1 * rim + 0.21 * stain + 0.046 * p.dust;
    };
}

function patina({ wear, roughness, metallic }: Options): Draw {
    return (_u, _v, p) => {
        const clouds = 0.5 * p.broad + 0.24 * p.grain + 0.16 * p.fine + 0.1 * p.dust;
        const oxide = smooth(-0.1, 0.1, clouds + (wear - 0.5) * 2.2);
        const pits = oxide * smooth(0.28, 0.92, p.dust + 0.29 * p.fine);
        const border = 4 * oxide * (1 - oxide);
        p.tone = oxide * (0.91 + 0.065 * p.grain + 0.06 * p.fine) + 0.024 * (1 - oxide);
        p.tint = 1 + 0.09 * oxide * p.grain - 0.12 * pits - 0.075 * border;
        p.height =
            0.41 +
            0.18 * oxide +
            0.058 * p.fine * oxide +
            0.018 * p.dust -
            0.21 * pits +
            0.046 * border;
        p.cavity = 0.43 * pits + 0.09 * border;
        p.roughness = roughness + (0.78 - roughness) * oxide + 0.05 * p.fine + 0.03 * p.dust;
        p.metallic = metallic * (1 - oxide);
    };
}

function enamel(f: Fields, { scale, wear, roughness, metallic }: Options): Draw {
    const cracks = f.cells(8);
    return (u, v, p) => {
        const { gap } = cracks(u + (0.027 * p.grain) / scale, v + (0.018 * p.broad) / scale);
        const hairline = (1 - smooth(0, 0.046, gap)) * smooth(0.08, 0.84, wear + 0.25 * p.grain);
        const mask = 0.45 * p.broad + 0.29 * p.grain + 0.16 * p.fine + 0.1 * p.dust;
        const exposed = wear === 0 ? 0 : smooth(0.68, 0.81, mask + 0.98 * wear + 0.22 * hairline);
        const chip = 4 * exposed * (1 - exposed);
        p.tone = exposed + 0.45 * hairline;
        p.tint = 1 + 0.015 * p.fine + 0.015 * p.broad - 0.13 * chip;
        p.height = 0.63 - 0.32 * exposed - 0.08 * hairline + 0.016 * p.grain + 0.019 * p.fine;
        p.cavity = 0.13 * exposed + 0.22 * chip + 0.21 * hairline;
        p.roughness = roughness + (0.4 - roughness) * exposed + 0.14 * hairline + 0.028 * p.fine;
        p.metallic = metallic + (1 - metallic) * exposed;
    };
}

function stone(f: Fields, { scale, wear, roughness }: Options): Draw {
    const faults = f.cells(5);
    return (u, v, p) => {
        const { gap, tint } = faults(
            u + (0.048 * p.broad + 0.016 * p.fine) / scale,
            v + (0.06 * p.grain + 0.01 * p.dust) / scale
        );
        const split = (1 - smooth(0, 0.083, gap)) * smooth(-0.56, 0.66, p.broad + 0.22 * p.fine);
        const mineral =
            1 - smooth(0, 0.114, Math.abs(0.63 * p.broad + 0.32 * p.grain + 0.13 * p.fine));
        const pits = wear * smooth(0.16, 0.76, -p.fine + 0.55 * p.dust);
        const strata = 0.25 * p.broad + 0.18 * p.grain + 0.14 * p.fine + 0.062 * p.dust;
        const vein = split * (0.39 + 0.61 * wear);
        p.tone =
            0.5 +
            strata +
            0.23 * mineral +
            0.075 * tint * smooth(0, 0.1, gap) -
            0.45 * vein -
            0.31 * pits;
        p.height = 0.56 + 0.43 * strata + 0.04 * mineral - 0.34 * vein - 0.23 * pits;
        p.cavity = 0.43 * vein + 0.35 * pits;
        p.roughness = roughness + 0.1 * p.fine - 0.13 * mineral + 0.15 * pits;
    };
}

function leather(f: Fields, { scale, wear, roughness }: Options): Draw {
    const pores = f.cells(25);
    return (u, v, p) => {
        const { gap, distance, tint } = pores(
            u + (0.033 * p.broad + 0.014 * p.grain + 0.008 * p.fine) / scale,
            v + (0.022 * p.grain - 0.023 * p.broad + 0.003 * p.dust) / scale
        );
        const tuft = smooth(0, 0.31, gap);
        const crease =
            1 - smooth(0, 0.11, Math.abs(0.68 * p.broad + 0.24 * p.grain + 0.06 * p.fine));
        const scuff = wear * smooth(-0.18, 0.69, p.grain + 0.3 * p.dust + 0.3 * tuft);
        const pebble = 0.32 * tuft + 0.68 * (1 - distance * distance);
        p.tone =
            0.21 +
            0.31 * pebble +
            0.17 * p.broad +
            0.054 * tint * tuft +
            0.05 * p.fine -
            0.18 * crease +
            0.36 * scuff;
        p.height = 0.31 + 0.23 * pebble + 0.065 * p.grain - 0.1 * crease + 0.025 * p.dust;
        p.cavity = 0.17 * (1 - tuft) + 0.27 * crease;
        p.roughness = roughness + 0.12 * (1 - pebble) - 0.21 * scuff + 0.053 * p.dust;
    };
}

function shader(f: Fields, o: Options): Draw {
    switch (o.kind) {
        case 'wood':
            return wood(f, o);
        case 'brushed':
            return brushed(f, o);
        case 'hammered':
            return hammered(f, o);
        case 'enamel':
            return enamel(f, o);
        case 'patina':
            return patina(o);
        case 'fabric':
            return fabric(f, o);
        case 'stone':
            return stone(f, o);
        case 'leather':
            return leather(f, o);
    }
}

/** Reuse one sample per generator. Read it before evaluating the next point. */
export function surface(size: number, seed: number, options: Options) {
    const f = fields(size, options.scale, seed);
    const broad = f.waves(4),
        grain = f.waves(10),
        fine = f.waves(37),
        dust = f.noise(153, 144);
    const draw = shader(f, options);
    const p: Sample = {
        broad: 0,
        grain: 0,
        fine: 0,
        dust: 0,
        tone: 0,
        height: 0,
        tint: 1,
        cavity: 0,
        roughness: 0,
        metallic: options.metallic,
    };
    const swap = options.direction === 'v';
    return (x: number, y: number) => {
        const u = swap ? y : x,
            v = swap ? x : y;
        p.broad = broad(u, v);
        p.grain = grain(u, v);
        p.fine = fine(u, v) * options.detail;
        p.dust = dust(u, v) * options.detail;
        draw(u, v, p);
        return p;
    };
}
