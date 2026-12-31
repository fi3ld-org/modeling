import type { Geometry, Project, Vec3 } from '../src/index.ts';
import { at, line, radial, studio } from './studio.ts';

/** One curved roof slope. The eave turns up at each end and the tiles rise towards the ridge. */
function roofPoint(u: number, v: number): Vec3 {
    const x = (u - 0.5) * 2;
    const edge = 2.32 - v * 1.22;
    return [edge * x, 0.26 * x ** 4 * (1 - v) + 0.293 * v + 0.541 * v ** 2, edge];
}

function roof(): Geometry {
    const positions: number[] = [],
        indices: number[] = [],
        uvs: number[] = [];
    for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 21; col++) {
            const u = col / 20,
                v = row / 7;
            positions.push(...roofPoint(u, v));
            uvs.push(u, v);
            if (!row || !col) continue;
            const i = row * 21 + col;
            indices.push(i - 22, i - 21, i, i - 22, i, i - 1);
        }
    }
    return { kind: 'mesh', positions, indices, uvs };
}

export function rendering(): Project {
    const p = studio(
        { position: [4.1, 4.28, 12.6], target: [0, 2.77, 0], fov: 38 },
        {
            sky: '#8e3f7d',
            horizon: '#ec936d',
            ground: '#986d91',
            ambient: '#afc6ff',
            fill: 0.64,
            sun: '#ffc084',
            direction: [0.83, -0.47, -0.25],
            energy: 1.28,
            fog: 0.0055,
        }
    );
    p.materials = {
        wood: { color: '#87312c' },
        beam: { color: '#461f30' },
        edge: { color: '#ee993f', metallic: 0.47 },
        screen: { color: '#ffad4a', emission: '#ff8a2c', energy: 0.91 },
        roof: { color: '#252639', roughness: 0.48, doubleSided: true },
        tiles: { color: '#172947' },
        flame: { color: '#fff8b6', emission: '#ffbc4c', energy: 2.33 },
        rock: { color: '#584256' },
        stone: { color: '#927075' },
        cedar: { color: '#163c3d' },
        moss: { color: '#3b634a' },
        shade: { color: '#244e4c' },
        pink: { color: '#f56e69' },
        far: { color: '#633e63' },
        near: { color: '#4a3750' },
        summit: { color: '#ffc38b' },
        sun: { color: '#ffe3a2', emission: '#fff2a1', energy: 0.49 },
        cloud: { color: '#ffb479', unlit: true },
        petal: { color: '#ffb2a1', emission: '#ff6676', energy: 0.43 },
    };
    p.meshes = {
        ...p.meshes,
        roof: roof(),
        line: {
            kind: 'tube',
            segments: 7,
            radius: 0.042,
            path: Array.from({ length: 21 }, (_, i) => roofPoint(i / 20, 0)),
        },
        needle: { kind: 'cylinder', height: 1, radius: 1, topRadius: 0, segments: 9 },
        rock: { kind: 'cylinder', height: 1, radius: 0.65, topRadius: 1, segments: 8 },
        boulder: { kind: 'sphere', segments: 8, rings: 5, radius: 1 },
        peak: {
            kind: 'loft',
            segments: 9,
            sections: [
                [-0.5, 1, 1],
                [0.02, 0.64, 0.59, 0.19],
                [0.24, 0.32, 0.38, 0.07],
                [0.5, 0, 0, 0.146],
            ],
        },
        flare: { kind: 'torus', radius: 1, tube: 0.061, rings: 6, segments: 24 },
    };
    p.models.eave = {
        nodes: {
            slope: at('roof', 'roof', [0, 0, 0]),
            rim: at('line', 'edge', [0, -0.013, 0.018]),
            lower: at('line', 'wood', [0, -0.095, -0.044]),
            top: at('orb', 'edge', [2.327, 0.287, 2.327], 0.084),
        },
    };
    for (let k = 0; k <= 12; k++) {
        const name = 'tile' + k;
        p.meshes[name] = {
            kind: 'tube',
            segments: 6,
            radius: 0.033,
            path: Array.from({ length: 8 }, (_, j) => roofPoint(k / 12, j / 7)),
        };
        p.models.eave.nodes[name] = at(name, 'tiles', [0, 0.019, 0]);
    }
    p.models.facade = {
        nodes: {
            screens: at('block', 'screen', [0, 0.55, 1.421], [2.666, 1.1, 0.051]),
            bars: line(
                at('block', 'wood', [-1.28, 0.573, 1.451], [0.044, 1.124, 0.043]),
                17,
                [0.16, 0, 0]
            ),
            frame: line(
                at('block', 'beam', [0, 0.22, 1.461], [2.65, 0.044, 0.052]),
                3,
                [0, 0.36, 0]
            ),
            pillars: line(
                at('block', 'wood', [-1.4, 0.57, 1.41], [0.146, 1.33, 0.16]),
                5,
                [0.7, 0, 0]
            ),
            gold: line(
                at('block', 'edge', [-1.4, 0.148, 1.41], [0.162, 0.133, 0.172]),
                5,
                [0.7, 0, 0]
            ),
            lanterns: line(
                at('orb', 'screen', [-1.561, 0.69, 1.66], [0.101, 0.182, 0.101]),
                2,
                [3.122, 0, 0]
            ),
            strings: line(
                at('pin', 'beam', [-1.561, 1.006, 1.66], [0.019, 0.31, 0.019]),
                2,
                [3.122, 0, 0]
            ),
        },
    };
    p.models.tier = {
        nodes: {
            floor: at('block', 'beam', [0, 0.027, 0], [3.57, 0.156, 3.57]),
            trim: at('block', 'edge', [0, 0.061, 0], [3.616, 0.035, 3.616]),
            roofline: at('block', 'beam', [0, 1.078, 0], [3.47, 0.16, 3.47]),
            gallery: radial({ model: 'facade' }, 4, 0),
            roof: radial({ model: 'eave', position: [0, 1.194, 0] }, 4, 0),
        },
    };
    p.models.pine = {
        nodes: {
            trunk: at('pin', 'beam', [0, 0.626, 0], [0.097, 1.25, 0.097]),
            low: at('needle', 'cedar', [0, 1.063, 0], [0.801, 1.53, 0.801]),
            middle: at('needle', 'shade', [0, 1.596, 0], [0.609, 1.541, 0.609]),
            high: at('needle', 'cedar', [0, 2.074, 0], [0.47, 1.401, 0.47]),
        },
    };
    p.models.beacon = {
        nodes: {
            stem: at('pin', 'rock', [0, 0.285, 0], [0.084, 0.57, 0.084]),
            base: at('block', 'stone', [0, 0.54, 0], [0.295, 0.062, 0.295]),
            light: at('block', 'flame', [0, 0.677, 0], [0.213, 0.236, 0.213]),
            cap: at('needle', 'roof', [0, 0.888, 0], [0.245, 0.194, 0.245]),
        },
    };
    const s = p.scenes.main,
        n = s.nodes;
    n.cliff = at('rock', 'rock', [0, -3.18, 0], [4.42, 7.44, 2.23]);
    n.grass = at('rock', 'moss', [0, 0.524, 0], [4.379, 0.21, 2.215]);
    n.court = at('block', 'stone', [0, 0.728, 0], [4.15, 0.297, 4.15]);
    n.ground = { model: 'tier', position: [0, 0.877, 0] };
    n.middle = { model: 'tier', position: [0, 2.862, 0], scale: [0.774, 0.76, 0.774] };
    n.high = { model: 'tier', position: [0, 4.361, 0], scale: [0.56, 0.55, 0.56] };
    n.cap = at('needle', 'roof', [0, 5.597, 0], [0.983, 0.45, 0.983], [0, 0.38, 0]);
    n.spire = at('needle', 'edge', [0, 5.98, 0], [0.137, 0.97, 0.137]);
    n.rings = line(at('flare', 'edge', [0, 5.96, 0], 0.168), 3, [0, 0.11, 0]);
    n.tip = at('orb', 'flame', [0, 6.418, 0], 0.102);
    n.approach = line(
        at('block', 'stone', [0, 0.749, 2.151], [1.833, 0.248, 0.42]),
        13,
        [0, -0.163, 0.353]
    );
    for (const sign of [-1, 1]) {
        n['lights' + sign] = line(
            { model: 'beacon', position: [sign * 0.84, 0.866, 2.061] },
            5,
            [0, -0.489, 1.059]
        );
        n['foot' + sign] = line(
            at('rock', 'rock', [sign * 1.14, -2.682, 2.251], [0.626, 6.176, 0.72]),
            5,
            [0, -0.4, 0.8]
        );
        n['bridge' + sign] = line(
            at('block', 'wood', [sign * 1.01, 0.917, 2.149], [0.089, 0.693, 0.112]),
            7,
            [0, -0.326, 0.706]
        );
        n['fence' + sign] = at(
            'block',
            'wood',
            [sign * 1.01, 0.291, 4.268],
            [0.131, 0.11, 4.96],
            [0.433, 0, 0]
        );
        n['trees' + sign] = {
            model: 'pine',
            position: [sign * 3.017, 0.59, 0.15],
            repeat: {
                kind: 'scatter',
                seed: 25 + sign,
                count: 6,
                extent: [1.015, 0.162, 2.37],
                scale: 0.49,
            },
        };
        n['bush' + sign] = {
            ...at('boulder', 'pink', [sign * 2.45, 0.896, 1.576], [0.361, 0.371, 0.36]),
            repeat: {
                kind: 'scatter',
                seed: 67 + sign,
                count: 26,
                extent: [1.49, 0.47, 0.577],
                scale: 0.46,
            },
        };
        n['outcrop' + sign] = at('rock', 'near', [sign * 6.37, -3.58, -0.34], [1.963, 9.277, 2.42]);
        n['cedars' + sign] = {
            model: 'pine',
            position: [sign * 6.357, 0.87, -0.674],
            repeat: {
                kind: 'scatter',
                seed: 35 + sign,
                count: 12,
                extent: [2.11, 0.481, 2.92],
                scale: 0.81,
            },
        };
    }

    n.sun = at('orb', 'sun', [-18.35, 7.12, -25], 3.23);
    for (let i = 0; i < 26; i++) {
        const x = -35 + 3.173 * i;
        const h = 12.831 + 5.73 * Math.sin(1.46 * i);
        const y = -6.813 + Math.min(1, Math.abs(x + 17) / 11) * 4;
        n['peak' + i] = at(
            'peak',
            i % 2 === 0 ? 'far' : 'near',
            [x, y, -14 - 0.83 * (i % 7)],
            [5.381, 4.7, h],
            [-Math.PI / 2, 0.546 * i, 0]
        );
    }
    n.clouds = {
        ...at('orb', 'cloud', [0, 0.81, -21], [4.5, 0.223, 0.879]),
        repeat: {
            kind: 'scatter',
            seed: 186,
            count: 18,
            extent: [60, 4, 8],
            scale: 0.65,
            yaw: 0.134,
        },
    };
    n.flakes = {
        ...at('boulder', 'petal', [0, 2.081, 2.617], [0.046, 0.029, 0.074]),
        repeat: { kind: 'scatter', seed: 33, count: 85, extent: [13, 7.43, 4.385], scale: 0.58 },
        motion: [
            {
                wave: 'sin',
                period: 10,
                property: 'position',
                amount: [1.64, 0.95, 0.329],
                phase: 2.358,
            },
            {
                wave: 'spin',
                property: 'rotation',
                period: 4,
                amount: [0, 0, Math.PI * 2],
                phase: 2.114,
            },
        ],
    };
    n.firelight = {
        position: [0, 2.502, 2.9],
        light: { color: '#ff7738', energy: 1.3, range: 4.892 },
    };
    p.clips.dolly = {
        duration: 22,
        loop: true,
        tracks: [
            {
                node: 'camera',
                property: 'position',
                interpolation: 'smooth',
                keys: [
                    [0, 4.1, 4.28, 12.6],
                    [11, 1.167, 3.35, 12.341],
                    [22, 4.1, 4.28, 12.6],
                ],
            },
        ],
    };
    s.clips = ['dolly'];
    return p;
}
