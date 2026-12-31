import type { Project, Part } from '../src/types.ts';
import { at, face, line, radial, studio, turn } from './studio.ts';

/** The same launch vehicle visits the apricot range, a ringed planet and an ice outpost. */
export function simulation(): Project {
    const p = studio(
        { position: [4.11, 1.66, 11.58], target: [0, 0.13, 0], follow: 'ship', fov: 32 },
        {
            sky: '#194e8f',
            horizon: '#daa085',
            ambient: '#c1ccf6',
            fill: 0.61,
            sun: '#fff3df',
            direction: [0.67, -0.93, -0.62],
            energy: 1.08,
            fog: 0.0035,
        }
    );
    p.textures.bands = {
        kind: 'marble',
        colors: ['#6941ab', '#fe9b96'],
        frequency: 6,
        size: 256,
        seed: 8,
    };
    p.materials = {
        chalk: { color: '#dabfa6', roughness: 0.36 },
        scarlet: { color: '#ef3f32', roughness: 0.26 },
        navy: { color: '#1c2a43', roughness: 0.36, metallic: 0.28 },
        steel: { color: '#607187', roughness: 0.3, metallic: 0.55 },
        gold: { color: '#fdac4b', roughness: 0.275, metallic: 0.67 },
        window: { color: '#1171a3', roughness: 0.17, metallic: 0.19 },
        blue: { color: '#50e3ff', emission: '#22c6cc', energy: 0.72 },
        engine: { color: '#ff6e1d', emission: '#ff4f15', energy: 1 },
        light: { color: '#fffacd', emission: '#ffde66', energy: 1.76 },
        steam: { color: '#b79ea1' },
        sand: { color: '#9b4e39' },
        ore: { color: '#793042' },
        planet: { color: '#fff8fc', texture: 'bands', roughness: 0.81 },
        ring: { color: '#edbafa', emission: '#9652b6', energy: 0.35 },
        pink: { color: '#ff86b1' },
        purple: { color: '#543a88' },
        night: { color: '#0d1034', unlit: true },
        stars: { color: '#d7f0ff', emission: '#e1fdff', energy: 0.76 },
        ice: { color: '#73bdd2' },
        snow: { color: '#e4ffff' },
        rock: { color: '#375771' },
    };
    p.meshes = {
        ...p.meshes,
        hull: {
            kind: 'lathe',
            segments: 64,
            profile: [
                [0.444, -1.263],
                [0.513, -1.16],
                [0.722, -0.867],
                [0.843, -0.282],
                [0.856, 0.13],
                [0.79, 0.578],
                [0.612, 1.173],
                [0.377, 1.691],
                [0.147, 2.053],
                [0, 2.181],
            ],
        },
        cone: {
            kind: 'lathe',
            segments: 48,
            profile: [
                [0.39, 1.675],
                [0.159, 2.043],
                [0, 2.218],
            ],
        },
        fin: {
            kind: 'extrude',
            depth: 0.143,
            polygon: [
                [0.571, -0.934],
                [0.748, 0.093],
                [1.113, -0.292],
                [1.296, -0.922],
                [1.251, -1.855],
                [1.034, -1.855],
                [0.937, -1.237],
            ],
        },
        ring: { kind: 'torus', radius: 1, tube: 0.064, segments: 64, rings: 8 },
        disk: { kind: 'torus', radius: 1, tube: 0.025, segments: 96, rings: 6 },
        nozzle: { kind: 'cylinder', height: 0.385, radius: 0.485, topRadius: 0.311 },
        plume: {
            kind: 'lathe',
            segments: 24,
            profile: [
                [0, -1.53],
                [0.318, -0.73],
                [0.41, -0.299],
                [0.337, 0],
            ],
        },
        rock: { kind: 'cylinder', radius: 1, height: 1, topRadius: 0.628, segments: 9 },
        dust: { kind: 'sphere', radius: 1, segments: 9, rings: 6 },
        giant: { kind: 'sphere', radius: 1, segments: 60, rings: 36 },
        star: { kind: 'sphere', radius: 1, segments: 6, rings: 4 },
        parcel: { kind: 'box', size: [0.54, 0.56, 0.54], bevel: 0.053 },
    };
    p.models.pane = {
        nodes: {
            rim: at('pin', 'navy', [0, 0, 0], [0.422, 0.183, 0.422], face()),
            trim: at('ring', 'gold', [0, 0, 0.088], 0.399, face()),
            glass: at('orb', 'window', [0, 0, 0.093], [0.346, 0.346, 0.086]),
            reflection: at(
                'orb',
                'blue',
                [-0.118, 0.154, 0.157],
                [0.115, 0.039, 0.037],
                [0, 0, 0.654]
            ),
            glint: at('orb', 'stars', [0.023, 0.211, 0.157], 0.026),
            pivot: { position: [0, 0, 0.117], rotation: face() },
            bolts: radial({ ...at('orb', 'gold', [0, 0, 0], 0.021), parent: 'pivot' }, 10, 0.373),
        },
    };
    p.models.ship = {
        nodes: {
            body: at('hull', 'chalk', [0, 0, 0]),
            nose: at('cone', 'scarlet', [0, 0, 0]),
            stripe: at('pin', 'scarlet', [0, -0.294, 0], [0.85, 0.161, 0.85]),
            seam: at('ring', 'gold', [0, -0.411, 0], [0.826, 0.389, 0.826]),
            belt: at('ring', 'scarlet', [0, 1.313, 0], [0.563, 0.593, 0.563]),
            skirt: at('ring', 'navy', [0, -1.18, 0], 0.496),
            legs: radial(at('fin', 'scarlet', [0, 0, 0]), 4, 0),
            feet: radial(at('pin', 'navy', [0, -1.865, 0], [0.157, 0.101, 0.157]), 4, 1.153),
            hatch: { model: 'pane', position: [0, 0.423, 0.765], rotation: [-0.197, 0, 0] },
            engine: at('nozzle', 'steel', [0, -1.393, 0]),
            throat: at('ring', 'engine', [0, -1.58, 0], 0.467),
            studs: radial(at('orb', 'gold', [0, -0.294, 0], 0.03), 24, 0.85),
        },
    };
    p.models.jet = {
        nodes: {
            glow: {
                ...at('plume', 'engine', [0, 0, 0]),
                motion: [
                    { property: 'scale', wave: 'sin', period: 0.251, amount: [0.065, 0.12, 0.065] },
                ],
            },
            flame: {
                ...at('plume', 'light', [0, -0.223, 0.232], [0.672, 0.972, 0.672]),
                motion: [
                    { property: 'scale', wave: 'sin', period: 0.17, amount: [0.062, 0.148, 0.062] },
                ],
            },
            flash: {
                position: [0, -0.267, 0.1],
                light: { color: '#ff7449', energy: 1.4, range: 4.2 },
            },
        },
    };
    p.models.pad = {
        nodes: {
            base: at('pin', 'navy', [0, 0.143, 0], [2.358, 0.294, 2.358]),
            stripe: at('pin', 'gold', [0, 0.24, 0], [2.38, 0.096, 2.38]),
            top: at('pin', 'steel', [0, 0.365, 0], [2.246, 0.183, 2.246]),
            target: at('ring', 'chalk', [0, 0.46, 0], [1.727, 0.211, 1.727]),
            lamps: radial(at('orb', 'light', [0, 0.469, 0], [0.069, 0.029, 0.069]), 24, 2.052),
        },
    };
    p.models.tower = {
        nodes: {
            left: at('block', 'navy', [-0.446, 2.418, 0], [0.11, 4.836, 0.213]),
            right: at('block', 'navy', [0.446, 2.418, 0], [0.11, 4.836, 0.213]),
            bars: line(at('block', 'steel', [0, 0.344, 0], [1, 0.077, 0.14]), 6, [0, 0.861, 0]),
            truss: line(
                at('block', 'steel', [0, 0.741, 0], [1.189, 0.071, 0.11], [0, 0, 0.775]),
                5,
                [0, 0.861, 0]
            ),
            mast: at('pin', 'scarlet', [0, 5.216, 0], [0.037, 0.818, 0.037]),
            beacon: {
                ...at('orb', 'engine', [0, 5.667, 0], 0.1),
                motion: [
                    {
                        wave: 'pulse',
                        property: 'scale',
                        amount: [0.067, 0.067, 0.067],
                        period: 1.4,
                    },
                ],
            },
        },
    };
    const ship: Part = { model: 'ship', position: [0, 2.37, 0] };
    const jet: Part = { model: 'jet', position: [0, -1.58, 0], parent: 'ship' };
    const range = p.scenes.main;
    range.nodes = {
        ship,
        jet: { ...structuredClone(jet), hidden: true },
        pad: { model: 'pad' },
        surface: at('block', 'sand', [0, -0.126, 0], [220, 0.25, 220]),
        mesas: {
            ...at('rock', 'ore', [0, 1.46, -18], [4, 4.87, 4]),
            repeat: { kind: 'scatter', seed: 25, count: 23, extent: [62, 3.54, 16], scale: 0.58 },
        },
        tower: { model: 'tower', position: [-2.833, 0, -0.761] },
        arm: at('block', 'scarlet', [-1.85, 3.36, -0.713], [2.381, 0.141, 0.201]),
        ducts: line(
            at('pin', 'chalk', [3.498, 0.711, -2.16], [0.417, 1.461, 0.417]),
            3,
            [-0.021, 0, -1.146]
        ),
        bands: line(
            at('pin', 'steel', [3.498, 0.391, -2.16], [0.435, 0.179, 0.435]),
            3,
            [-0.021, 0, -1.146]
        ),
        rim: line(
            at('pin', 'navy', [3.498, 1.383, -2.16], [0.444, 0.089, 0.444]),
            3,
            [-0.021, 0, -1.146]
        ),
        gravel: {
            ...at('dust', 'ore', [0, 0.051, -7.2], [0.259, 0.141, 0.201]),
            repeat: { kind: 'scatter', seed: 211, count: 103, extent: [30, 0.109, 8], scale: 0.81 },
        },
        pipes: line(
            at('orb', 'scarlet', [3.498, 1.42, -2.16], [0.415, 0.271, 0.415]),
            3,
            [-0.021, 0, -1.146]
        ),
        clouds: {
            ...at('orb', 'steam', [0, 10, -10], [2.623, 0.595, 0.989]),
            repeat: { kind: 'scatter', seed: 6, count: 53, extent: [57, 10.3, 14], scale: 0.721 },
        },
        smoke: { hidden: true },
        plume: {
            ...at('dust', 'steam', [0, 0.37, 0], [0.593, 0.41, 0.553]),
            parent: 'smoke',
            repeat: { kind: 'radial', count: 28, radius: 1.7 },
            motion: [
                {
                    property: 'position',
                    wave: 'sin',
                    phase: 2.55,
                    period: 0.912,
                    amount: [0.35, 0.27, 0.25],
                },
            ],
        },
    };
    p.clips.launch = {
        duration: 5.7,
        tracks: [
            {
                node: 'ship',
                property: 'position',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 2.37, 0],
                    [1.65, 0, 2.37, 0],
                    [5.7, 0, 18.3, 0],
                ],
            },
            {
                node: 'arm',
                property: 'position',
                interpolation: 'smooth',
                keys: [
                    [0, -1.85, 3.36, -0.713],
                    [0.6, -1.85, 3.36, -0.713],
                    [1.6, -3.847, 3.36, -0.713],
                ],
            },
        ],
    };
    range.clips = ['launch'];
    range.cues = {
        ignite: { at: 1.63, show: ['jet', 'smoke'] },
        depart: { at: 5.46, next: 'orbit' },
    };

    const stars: Part = {
        ...at('star', 'stars', [0, 2, -14], 0.039),
        repeat: { kind: 'scatter', count: 420, seed: 517, scale: 0.831, extent: [32, 21, 5] },
    };
    p.clips.flyby = {
        duration: 7.7,
        tracks: [
            {
                node: 'ship',
                property: 'position',
                interpolation: 'cubic',
                keys: [
                    [0, -3.86, -1.1, -0.614],
                    [2.46, -1.234, -0.336, 0.883],
                    [5.265, 0.742, 0.33, 1.113],
                    [7.7, 3.59, 1.036, -1.36],
                ],
            },
            {
                node: 'ship',
                property: 'rotation',
                interpolation: 'smooth',
                keys: [
                    [0, 0.163, -0.369, -1.42],
                    [3.62, -0.54, -0.093, -1.284],
                    [7.7, -0.071, 0.538, -1.427],
                ],
            },
        ],
    };
    p.scenes.orbit = {
        camera: { position: [0, 0.27, 13.4], target: [0, 0.175, 0], fov: 34 },
        environment: {
            sky: '#151737',
            horizon: '#2b184d',
            ambient: '#d9c8fe',
            fill: 0.54,
            sun: '#ffe2cb',
            direction: [0.886, -0.415, -0.23],
            energy: 1.35,
        },
        nodes: {
            ship: { model: 'ship', scale: [0.85, 0.85, 0.85] },
            jet,
            sky: at('block', 'night', [0, 0, -19], [56, 47, 0.1]),
            stars,
            world: { position: [3.28, 1.35, -7.941], rotation: [0.322, 0, 0.327] },
            giant: {
                ...at('giant', 'planet', [0, 0, 0], 3.981),
                parent: 'world',
                motion: [{ property: 'rotation', wave: 'spin', amount: [0, turn, 0], period: 42 }],
            },
            halos: radial({ ...at('dust', 'pink', [0, 0, 0], 0.053), parent: 'world' }, 163, 5.873),
            moon: at('orb', 'ring', [-6.515, 3.232, -5.854], 1.281),
            asteroid: {
                ...at('dust', 'purple', [-4, -3.962, -4.176], [0.24, 0.32, 0.346]),
                repeat: {
                    kind: 'scatter',
                    seed: 5,
                    count: 33,
                    scale: 0.84,
                    extent: [11, 2.4, 2.1],
                },
            },
        },
        clips: ['flyby'],
        cues: { approach: { at: 7.7, next: 'outpost' } },
    };
    for (let i = 0; i < 6; i++) {
        const radius = 4.541 + i * 0.207;
        p.scenes.orbit.nodes['band' + i] = {
            ...at('disk', i % 3 === 0 ? 'ring' : 'pink', [0, 0, 0], [radius, 0.8, radius]),
            parent: 'world',
        };
    }
    p.clips.land = {
        duration: 4,
        tracks: [
            {
                node: 'ship',
                property: 'position',
                interpolation: 'smooth',
                keys: [
                    [0, 0, 7.22, 0],
                    [3.28, 0, 2.37, 0],
                ],
            },
        ],
    };
    p.scenes.outpost = {
        camera: { position: [-4.1, 3.6, 13], target: [0, 3.082, 0], fov: 34 },
        environment: {
            sky: '#26376e',
            horizon: '#9bbbff',
            ambient: '#afdbff',
            fill: 0.735,
            sun: '#fff2d6',
            direction: [-0.816, -0.714, -0.52],
            energy: 1.15,
            fog: 0.0036,
        },
        nodes: {
            ship: { model: 'ship' },
            jet: structuredClone(jet),
            pad: { model: 'pad' },
            stars: structuredClone(stars),
            floor: { ...at('block', 'ice', [0, -0.144, 0], [125, 0.285, 125]) },
            surface: {
                position: [0, -0.151, 0],
                body: { kind: 'static', shape: 'box', size: [48, 0.302, 48] },
            },
            parcel: {
                mesh: 'parcel',
                material: 'gold',
                position: [-3.116, 5.184, -0.584],
                body: { kind: 'rigid', shape: 'box', bounce: 0.446 },
            },
            ridges: {
                ...at('rock', 'rock', [0, 0.42, -14], [4.35, 4.67, 3.18]),
                repeat: {
                    kind: 'scatter',
                    seed: 19,
                    count: 28,
                    extent: [52, 3.25, 12],
                    scale: 0.72,
                },
            },
            dome: at('giant', 'snow', [4.322, 0.023, -3.2], [2.057, 2.154, 2.057]),
            windows: radial(
                at('block', 'blue', [4.322, 0.743, -3.2], [0.367, 0.449, 0.201]),
                18,
                1.881
            ),
            apex: at('pin', 'navy', [4.322, 2.112, -3.2], [0.552, 0.123, 0.552]),
            antenna: at('pin', 'gold', [4.322, 2.697, -3.2], [0.037, 1.174, 0.037]),
            beacon: at('orb', 'blue', [4.322, 3.29, -3.2], 0.109),
            snow: {
                ...at('star', 'snow', [0, 3, -0.48], 0.035),
                repeat: { kind: 'scatter', seed: 9, count: 120, extent: [11, 8, 7], scale: 0.56 },
                motion: [
                    {
                        property: 'position',
                        wave: 'sin',
                        amount: [0.41, 1.275, 0],
                        phase: 2.16,
                        period: 13,
                    },
                ],
            },
        },
        clips: ['land'],
        cues: { touchdown: { at: 3.275, hide: ['jet'] }, reset: { at: 6.42, next: 'main' } },
    };
    return p;
}
