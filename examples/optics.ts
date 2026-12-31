import type { Geometry } from '../src/geometry/types.ts';
import type { Project, Scene, Part } from '../src/types.ts';
import { studio, at, line, radial } from './studio.ts';

// One spherical surface mirrored about the equator. Both lenses have
// 0.068 units of glass at their thinnest point. A positive sag produces
// a converging lens, a negative sag a diverging one.
function lens(sag: number): Geometry {
    const radius = 1.09;
    const R = (radius * radius + sag * sag) / (2 * Math.abs(sag));
    const rings = 23;
    const top: [number, number][] = Array.from({ length: rings + 1 }, (_, i) => {
        const r = (radius * i) / rings;
        return [r, 0.034 + Math.max(0, sag) + Math.sign(sag) * (Math.sqrt(R * R - r * r) - R)];
    });
    const bottom: [number, number][] = top.map(([r, y]) => [r, -y]);
    return {
        kind: 'revolve',
        segments: 112,
        profile: [...bottom, ...top.reverse()],
        creases: [rings, rings + 1],
    };
}

function fixture(p: Project) {
    p.materials.ink = { color: '#020405', unlit: true };
    p.materials.paper = { color: '#ffffff', unlit: true };
    p.models.target = {
        nodes: {
            card: at('block', 'ink', [0, -0.025, 0], [6, 0.03, 5]),
            center: at('block', 'paper', [0, 0, 0], [0.27, 0.004, 3.8]),
            left: line(at('block', 'paper', [-0.458, 0, 0], [0.054, 0.004, 3.8]), 5, [-0.22, 0, 0]),
            right: line(at('block', 'paper', [0.458, 0, 0], [0.054, 0.004, 3.8]), 5, [0.22, 0, 0]),
        },
    };
    function bench(mesh?: string): Scene {
        return {
            camera: { position: [0, 6, 0.01], target: [0, 0, 0], orthographic: 3.1 },
            environment: {
                sky: '#030508',
                horizon: '#030508',
                ground: '#030508',
                ambient: '#ffffff',
                fill: 0.01,
                energy: 0.1,
                tone: 'linear',
                shadowOpacity: 0,
                exposure: 1,
            },
            nodes: {
                pattern: { model: 'target' },
                ...(mesh ? { lens: at(mesh, 'glass', [0, 1.24, 0]) } : {}),
            },
        };
    }
    p.scenes.reference = bench();
    p.scenes.converging = bench('positive');
    p.scenes.diverging = bench('negative');
    p.scenes.plate = bench('flat');
}

// Use the same etched scale and mechanics under both lenses.
function scale(p: Project) {
    p.meshes.circle = { kind: 'torus', radius: 0.55, tube: 0.012, segments: 112, rings: 6 };
    p.meshes.rim = { kind: 'torus', radius: 1.168, tube: 0.026, segments: 112, rings: 8 };
    p.meshes.sleeve = {
        kind: 'revolve',
        segments: 112,
        profile: [
            [1.046, 0.18],
            [1.046, -0.18],
            [1.082, -0.219],
            [1.186, -0.219],
            [1.213, -0.195],
            [1.213, 0.194],
            [1.186, 0.224],
            [1.082, 0.224],
        ],
    };
    const dial: Record<string, Part> = {
        face: at('pin', 'inkBlue', [0, -0.015, 0], [1.14, 0.026, 1.14]),
        track: at('pin', 'deep', [0, -0.037, 0], [1.19, 0.018, 1.19]),
        center: at('pin', 'rose', [0, 0.006, 0], [0.16, 0.007, 0.16]),
        pin: at('pin', 'gold', [0, 0.014, 0], [0.061, 0.012, 0.061]),
        meridians: radial(at('block', 'ice', [0, 0.002, 0], [0.017, 0.003, 0.48]), 32, 0.426),
        indices: radial(at('block', 'sun', [0, 0.003, 0], [0.016, 0.003, 0.136]), 112, 0.943),
        long: radial(at('block', 'sun', [0, 0.004, 0], [0.021, 0.005, 0.258]), 16, 0.914),
        dots: radial(at('pin', 'rose', [0, 0.004, 0], [0.037, 0.005, 0.037]), 8, 0.726),
        orbit: at('circle', 'ice', [0, 0.005, 0]),
        inner: at('circle', 'sun', [0, 0.005, 0], 0.46),
        outer: at('circle', 'ice', [0, 0.005, 0], 1.46),
    };
    p.models.dial = { nodes: dial };
    p.models.holder = {
        nodes: {
            body: at('sleeve', 'lacquer', [0, 0, 0]),
            edge: at('rim', 'gold', [0, 0.223, 0]),
            foot: at('rim', 'bronze', [0, -0.214, 0]),
            line: at('rim', 'gold', [0, 0.127, 0], 1.037),
            band: at('rim', 'bronze', [0, -0.133, 0], 1.037),
            flutes: radial(at('block', 'bronze', [0, 0, 0], [0.016, 0.194, 0.022]), 96, 1.213),
            scale: radial(at('block', 'sun', [0, 0.225, 0], [0.011, 0.004, 0.046]), 72, 1.108),
            feet: radial(at('pin', 'bronze', [0, -0.722, 0], [0.068, 1.03, 0.068]), 3, 1.166, 0.81),
            bolt: radial(at('pin', 'gold', [0, 0.242, 0], [0.058, 0.032, 0.058]), 3, 1.166, 0.81),
        },
    };
}

export function optics(): Project {
    const p = studio(
        { position: [0, 7, 0.4], target: [0, 0.64, 0], orthographic: 4.18 },
        {
            sky: '#364958',
            ground: '#2b1624',
            ambient: '#ffebcd',
            horizon: '#94716b',
            fill: 0.93,
            energy: 1.54,
            direction: [0.52, -0.87, 0.4],
            skyFill: 0.28,
            tone: 'aces',
            exposure: 1.14,
            shadowOpacity: 0.62,
            shadowDistance: 15,
            softboxes: [
                {
                    direction: [-0.8, 0.46, 0.56],
                    size: [29, 62],
                    energy: 4,
                    color: '#fff5da',
                    roll: 21,
                },
                { direction: [0.44, 0.38, -0.68], size: [34, 17], energy: 3, color: '#b3f2ff' },
            ],
        }
    );
    p.meshes.positive = lens(0.136);
    p.meshes.negative = lens(-0.136);
    p.meshes.flat = { kind: 'cylinder', radius: 1.09, height: 0.24, segments: 112 };
    p.materials = {
        glass: { color: '#f9ffff', transmission: 1, roughness: 0.018, ior: 1.55 },
        ice: { color: '#4ee6f5', emission: '#44ccda', energy: 0.72 },
        sun: { color: '#ffdc94', emission: '#ffd56e', energy: 0.6 },
        rose: { color: '#fb5128', emission: '#f4401b', energy: 0.62 },
        gold: { color: '#ffd178', metallic: 0.87, roughness: 0.204, coat: 0.45 },
        bronze: { color: '#c27342', metallic: 0.82, roughness: 0.34 },
        lacquer: { color: '#194053', metallic: 0.53, roughness: 0.23, coat: 0.75 },
        deep: { color: '#122635', roughness: 0.64 },
        inkBlue: { color: '#132e43', roughness: 0.58, metallic: 0.31 },
    };
    scale(p);
    const n = p.scenes.main.nodes;
    n.table = at('block', 'deep', [0, -0.32, 0], [24, 0.36, 20]);
    p.meshes.board = { kind: 'box', size: [5.968, 0.116, 3.362], bevel: 0.052, segments: 4 };
    n.mount = at('board', 'lacquer', [0, -0.088, 0]);
    n.top = line(
        at('block', 'bronze', [-2.8, -0.028, -1.47], [0.017, 0.008, 0.102]),
        81,
        [0.07, 0, 0]
    );
    n.bottom = line(
        at('block', 'bronze', [-2.8, -0.028, 1.47], [0.017, 0.008, 0.102]),
        81,
        [0.07, 0, 0]
    );
    for (const index of [0, 1]) {
        const x = index ? 1.363 : -1.363;
        const name = index ? 'negative' : 'positive';
        n[name + 'Dial'] = { model: 'dial', position: [x, 0, 0] };
        n[name + 'Scope'] = { model: 'holder', position: [x, 1.24, 0] };
        n[name] = at(name, 'glass', [x, 1.24, 0]);
    }
    // The survey moves the sightline. Measurement scenes keep a fixed camera.
    p.clips.survey = {
        duration: 12,
        loop: true,
        tracks: [
            {
                node: 'camera',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0, 0, 7, 0.4],
                    [3, 0.57, 7, 1.05],
                    [6, 0, 7, 1.65],
                    [9, -0.57, 7, 1.05],
                    [12, 0, 7, 0.4],
                ],
            },
        ],
    };
    p.scenes.main.clips = ['survey'];
    fixture(p);
    return p;
}
