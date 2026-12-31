import type { Geometry, Part, Point2, Project, Track, Vec3 } from '../src/index.ts';
import { at, face, line, radial, studio } from './studio.ts';

/** Enamel butterfly with mirrored wing hinges and three clocks for wings, hover and pollen. */
export function animation(): Project {
    const p = studio(
        { position: [0, 0.54, 8.35], target: [0, 0.11, 0], fov: 36 },
        {
            sky: '#130f34',
            horizon: '#422549',
            ambient: '#e3cbff',
            fill: 0.74,
            sun: '#ffdbac',
            direction: [0.66, -0.37, -1],
            energy: 1.33,
        }
    );
    p.materials = {
        night: { color: '#15142e', unlit: true },
        dusk: { color: '#362553', unlit: true },
        outline: { color: '#101530', roughness: 0.28 },
        gold: { color: '#ffd379', metallic: 0.57, roughness: 0.304 },
        indigo: { color: '#283581', roughness: 0.32 },
        blue: { color: '#198dc6', roughness: 0.24 },
        cyan: { color: '#50f7ed', roughness: 0.26, emission: '#179c9c', energy: 0.48 },
        ember: { color: '#fb654f', roughness: 0.31 },
        rose: { color: '#b63e81', roughness: 0.35 },
        pearl: { color: '#fff4ce', emission: '#fff1ad', energy: 1.31 },
        stars: { color: '#ffc98d', emission: '#ffb353', energy: 0.86 },
        foliage: { color: '#123752' },
        plant: { color: '#1e5869' },
    };
    p.meshes = {
        ...p.meshes,
        moon: { kind: 'torus', radius: 2.724, tube: 0.019, segments: 112, rings: 6 },
        speck: { kind: 'sphere', radius: 1, segments: 8, rings: 5 },
        leaf: {
            kind: 'loft',
            segments: 9,
            steps: 4,
            sections: [
                [0, 0, 0],
                [0.5, 0.143, 0.064, 0, 0.053],
                [1.12, 0.226, 0.069, 0, 0.168],
                [1.73, 0.178, 0.057, 0, 0.31],
                [2.52, 0, 0, 0, 0.33],
            ],
        },
    };
    const wing: Point2[] = [
        [0.04, 0.015],
        [0.439, 0.811],
        [0.977, 1.266],
        [1.821, 1.586],
        [2.113, 1.576],
        [2.198, 1.403],
        [2.105, 0.845],
        [1.872, 0.379],
        [1.542, 0.061],
        [0.724, -0.121],
        [0.287, -0.109],
    ];
    const fan: Point2[] = [
        [0.08, 0.015],
        [0.623, 0.027],
        [1.452, 0.117],
        [1.78, -0.235],
        [1.727, -0.634],
        [1.421, -0.956],
        [1.277, -1.471],
        [1.147, -1.197],
        [0.887, -1.247],
        [0.549, -1.04],
        [0.319, -0.704],
    ];
    const traces: Point2[][] = [
        [
            [0.13, 0.14],
            [0.812, 0.653],
            [1.42, 0.984],
            [2, 1.437],
        ],
        [
            [0.09, 0.086],
            [0.816, 0.39],
            [1.472, 0.499],
            [2.036, 0.805],
        ],
        [
            [0.147, 0.016],
            [0.758, 0.148],
            [1.527, 0.226],
            [1.843, 0.352],
        ],
        [
            [0.159, 0.032],
            [0.676, 0.715],
            [1.118, 1.241],
        ],
        [
            [0.151, -0.123],
            [0.477, -0.391],
            [0.597, -0.896],
        ],
        [
            [0.156, -0.099],
            [0.881, -0.351],
            [1.529, -0.599],
        ],
        [
            [0.159, -0.12],
            [0.726, -0.577],
            [1.153, -1.115],
        ],
    ];
    const insect: Record<string, Part> = {};
    const tracks: Track[] = [];
    for (const sign of [-1, 1]) {
        const label = sign > 0 ? 'right' : 'left';
        const mirror = (points: Point2[]) => points.map(([x, y]): Point2 => [sign * x, y]);
        const leaf = (polygon: Point2[]): Geometry => ({
            kind: 'extrude',
            polygon: mirror(polygon),
            depth: 0.046,
        });
        p.meshes[label + 'Wing'] = leaf(wing);
        p.meshes[label + 'Fan'] = leaf(fan);
        const parts: Record<string, Part> = {
            top: at(label + 'Wing', 'outline', [0, 0, 0]),
            lower: at(label + 'Fan', 'outline', [0, 0, -0.068]),
            stripe: at(label + 'Wing', 'indigo', [0.055 * sign, 0.03, 0.044], [0.935, 0.925, 0.6]),
            pool: at(label + 'Wing', 'blue', [0.02 * sign, 0.025, 0.069], [0.782, 0.831, 0.46]),
            scale: at(label + 'Wing', 'cyan', [0.024 * sign, 0.012, 0.09], [0.596, 0.627, 0.345]),
            border: at(label + 'Fan', 'rose', [0.052 * sign, -0.036, -0.03], [0.9, 0.88, 0.53]),
            tail: at(label + 'Fan', 'ember', [0.053 * sign, -0.023, -0.006], [0.77, 0.69, 0.32]),
            shadow: at('orb', 'outline', [1.066 * sign, -0.575, 0.035], [0.327, 0.339, 0.036]),
            iris: at('orb', 'gold', [1.066 * sign, -0.575, 0.081], [0.236, 0.248, 0.029]),
            pupil: at('orb', 'indigo', [1.066 * sign, -0.575, 0.114], [0.154, 0.154, 0.019]),
            spark: at('orb', 'pearl', [1.028 * sign, -0.523, 0.136], [0.053, 0.053, 0.011]),
        };
        traces.forEach((path, i) => {
            const key = label + 'Vein' + i;
            p.meshes[key] = {
                kind: 'tube',
                path: mirror(path).map(([x, y]) => [x, y, i < 4 ? 0.103 : 0.012]),
                radius: path.map((_, j) => 0.023 - j * 0.004),
                steps: 4,
                segments: 7,
            };
            parts['trace' + i] = at(key, i === 0 || i === 5 ? 'gold' : 'outline', [0, 0, 0]);
        });
        const dots: Point2[] = [
            [1.443, 1.233],
            [1.716, 1.378],
            [1.923, 1.231],
            [1.944, 0.983],
            [1.757, 0.689],
            [1.562, 0.435],
            [0.75, -0.923],
            [0.953, -1.013],
            [1.343, -0.793],
        ];
        dots.forEach(([x, y], i) => {
            const size = i < 3 ? 0.087 : 0.057;
            parts['spot' + i] = at(
                'orb',
                i % 3 === 0 ? 'pearl' : 'gold',
                [x * sign, y, 0.081],
                [size, size, 0.027]
            );
        });
        p.models[label] = { nodes: parts };
        insect[label] = { model: label };
        const amplitude = (v: number) => sign * v;
        tracks.push({
            node: label,
            property: 'rotation',
            interpolation: 'smooth',
            keys: [
                [0, 0, amplitude(-0.165), 0],
                [0.936, 0, amplitude(-1.16), sign * 0.118],
                [1.75, 0, amplitude(0.156), -sign * 0.04],
                [2.41, 0, amplitude(-0.745), sign * 0.068],
                [3.2, 0, amplitude(-0.165), 0],
            ],
        });
        const antenna = label + 'Feeler';
        p.meshes[antenna] = {
            kind: 'tube',
            segments: 6,
            radius: 0.018,
            steps: 5,
            path: [
                [0.036 * sign, 0.348, 0.217],
                [0.165 * sign, 0.652, 0.269],
                [0.384 * sign, 0.879, 0.3],
                [0.471 * sign, 0.946, 0.331],
            ],
        };
        insect[antenna] = at(antenna, 'gold', [0, 0, 0]);
        insect[label + 'Tip'] = at(
            'orb',
            'stars',
            [0.471 * sign, 0.946, 0.331],
            [0.037, 0.075, 0.039],
            [0, 0, -0.6 * sign]
        );
    }
    insect.body = at('orb', 'outline', [0, -0.123, 0.191], [0.142, 0.59, 0.131]);
    insect.chest = at('orb', 'gold', [0, 0.115, 0.259], [0.126, 0.238, 0.101]);
    insect.head = at('orb', 'outline', [0, 0.36, 0.226], 0.144);
    insect.rings = line(
        at('pin', 'gold', [0, -0.223, 0.191], [0.141, 0.037, 0.14]),
        4,
        [0, -0.088, 0]
    );
    insect.tip = at('orb', 'gold', [0, -0.703, 0.191], 0.047);
    p.clips.wings = { duration: 3.2, tracks, loop: true };
    p.models.moth = { nodes: insect, clips: ['wings'] };
    p.clips.hover = {
        duration: 8,
        loop: true,
        tracks: [
            {
                node: 'moth',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0, 0, 0, 0],
                    [2, -0.25, 0.236, -0.23],
                    [4, 0.13, -0.08, 0.24],
                    [6, 0.22, 0.11, 0.14],
                    [8, 0, 0, 0],
                ],
            },
        ],
    };
    const s = p.scenes.main;
    s.clips = ['hover'];
    const n = s.nodes;
    n.moth = { model: 'moth' };
    n.sky = at('block', 'night', [0, 0, -7], [50, 32, 1]);
    n.eclipse = at('pin', 'dusk', [0, 0, -3.9], [2.73, 0.083, 2.73], face());
    n.halo = at('moon', 'stars', [0, 0, -3.79], 1, face());
    n.rim = at('moon', 'gold', [0, 0, -3.8], 1.062, face());
    n.pivot = { position: [0, 0, -3.74], rotation: face() };
    n.ticks = radial(
        { ...at('block', 'gold', [0, 0, 0], [0.031, 0.06, 0.147]), parent: 'pivot' },
        40,
        2.807
    );
    n.stars = {
        ...at('speck', 'pearl', [0, 0, -4.43], 0.024),
        repeat: { kind: 'scatter', seed: 991, count: 230, extent: [18, 11, 0.33], scale: 0.81 },
    };
    n.dust = {
        ...at('speck', 'stars', [0, -1, -1.42], 0.031),
        repeat: { kind: 'scatter', seed: 391, count: 82, extent: [11, 5, 1.67], scale: 0.76 },
        motion: [
            {
                wave: 'sin',
                period: 6.25,
                property: 'position',
                amount: [0.14, 0.381, 0],
                phase: 1.82,
            },
        ],
    };
    for (let i = 0; i < 34; i++) {
        const sign = i % 2 === 0 ? 1 : -1;
        const x = sign * (1.9 + ((i * 19) % 23) * 0.113);
        const z = 0 - ((i * 13) % 9) * 0.26;
        const rot: Vec3 = [
            -1.11 + (i % 4) * 0.08,
            ((i * 0.36) % 1) - 0.5,
            0.82 * Math.sin(i * 3.71),
        ];
        n['fern' + i] = at(
            'leaf',
            i % 3 === 0 ? 'plant' : 'foliage',
            [x, -3.54, z],
            0.734 + 0.547 * Math.cos(i * 0.986) ** 2,
            rot
        );
    }
    return p;
}
