import type { Project } from '../src/types.ts';
import { at, face, line, radial, studio, turn } from './studio.ts';

/** Three lanterns, one elevated path and a portal to a floating prize. */
export function game(): Project {
    const p = studio(
        {
            position: [0, 3.15, 5.1],
            target: [0, 1.1, -1.9],
            follow: 'player',
            smoothing: 12,
            fov: 55,
        },
        {
            sky: '#294378',
            horizon: '#83649b',
            ground: '#374674',
            ambient: '#a8c0ff',
            fill: 0.59,
            sun: '#ffc48d',
            direction: [0.8, -1, -0.38],
            energy: 1.08,
            fog: 0.0036,
        }
    );
    p.materials = {
        shell: { color: '#e6c6ab', roughness: 0.48 },
        blue: { color: '#13777e' },
        black: { color: '#192438', roughness: 0.21 },
        boot: { color: '#32294b' },
        scarf: { color: '#f64239' },
        copper: { color: '#e88936', metallic: 0.37 },
        sun: { color: '#ffdd58', emission: '#ffb03d', energy: 0.75 },
        white: { color: '#fffcd9', emission: '#fff3c9', energy: 1.1 },
        mint: { color: '#74ffda', emission: '#12d9ca', energy: 0.5 },
        berry: { color: '#ff4d86', emission: '#ff2975', energy: 0.4 },
        cedar: { color: '#733043' },
        paint: { color: '#febb72' },
        plank: { color: '#504155' },
        emerald: { color: '#088773' },
        grass: { color: '#38975f' },
        cliff: { color: '#27415f' },
        mist: { color: '#bea8d1', unlit: true },
    };
    p.meshes.visor = { kind: 'box', size: [0.75, 0.39, 0.39], bevel: 0.16 };
    p.meshes.pack = { kind: 'box', size: [0.47, 0.5, 0.24], bevel: 0.075 };
    p.meshes.ring = { kind: 'torus', radius: 1.38, tube: 0.075, segments: 56, rings: 8 };
    p.meshes.shard = {
        kind: 'lathe',
        profile: [
            [0, -0.55],
            [0.31, -0.06],
            [0.24, 0.15],
            [0, 0.54],
        ],
        segments: 6,
    };
    p.meshes.peak = { kind: 'cylinder', radius: 1, height: 1, topRadius: 0.5, segments: 8 };
    p.meshes.spruce = { kind: 'cylinder', radius: 1, height: 1, topRadius: 0, segments: 7 };
    p.meshes.tail = {
        kind: 'loft',
        segments: 12,
        steps: 4,
        sections: [
            [0, 0.16, 0.048],
            [0.3, 0.12, 0.038, 0.06],
            [0.66, 0.15, 0.035, 0.28, -0.11],
            [0.96, 0.14, 0.03, 0.35, 0.01],
        ],
    };
    p.meshes.star = {
        kind: 'extrude',
        depth: 0.22,
        polygon: Array.from({ length: 10 }, (_, i) => {
            const radius = i % 2 ? 0.46 : 0.93;
            return [Math.sin((turn * i) / 10) * radius, Math.cos((turn * i) / 10) * radius];
        }),
    };

    p.models.courier = {
        nodes: {
            coat: at('orb', 'blue', [0, 0.58, 0], [0.34, 0.4, 0.27]),
            head: at('orb', 'shell', [0, 1.15, 0], [0.49, 0.445, 0.425]),
            strap: at('pin', 'boot', [0, 1.157, 0], [0.496, 0.07, 0.431]),
            badge: at('star', 'sun', [0, 1.154, 0.44], 0.09),
            window: at('visor', 'black', [0, 1.14, -0.25]),
            band: at('pin', 'scarf', [0, 0.842, 0], [0.376, 0.145, 0.32]),
            rucksack: at('pack', 'copper', [0, 0.59, 0.25]),
            flap: at('pack', 'paint', [0, 0.686, 0.334], [0.99, 0.5, 0.63]),
            latch: at('orb', 'shell', [0, 0.61, 0.42], 0.053),
            scarf: {
                ...at('tail', 'scarf', [0.1, 0.895, 0.26]),
                motion: [
                    { wave: 'sin', period: 1.2, property: 'rotation', amount: [0.14, 0.136, 0] },
                ],
            },
        },
    };
    for (const sign of [-1, 1]) {
        const a = p.models.courier.nodes;
        a['crest' + sign] = at(
            'spruce',
            'copper',
            [0.286 * sign, 1.527, 0.043],
            [0.149, 0.365, 0.129],
            [0, 0, -0.247 * sign]
        );
        a['ear' + sign] = at('orb', 'copper', [0.462 * sign, 1.145, 0], [0.071, 0.177, 0.155]);
        a['eye' + sign] = at('orb', 'mint', [0.15 * sign, 1.154, -0.445], [0.035, 0.069, 0.025]);
        a['foot' + sign] = at('orb', 'boot', [0.17 * sign, 0.14, -0.023], [0.13, 0.14, 0.197]);
        a['arm' + sign] = at(
            'orb',
            'shell',
            [0.358 * sign, 0.589, 0],
            [0.11, 0.22, 0.123],
            [0, 0, sign * 0.28]
        );
        a['mitt' + sign] = at('orb', 'boot', [0.416 * sign, 0.412, 0], 0.112);
    }
    p.models.pine = {
        nodes: {
            lower: at('spruce', 'emerald', [0, 0.77, 0], [0.72, 1.55, 0.72]),
            upper: at('spruce', 'grass', [0, 1.38, 0], [0.55, 1.53, 0.55]),
        },
    };
    p.models.lamp = {
        nodes: {
            post: at('block', 'cedar', [0, 0.43, 0], [0.155, 0.86, 0.155]),
            socket: at('block', 'copper', [0, 0.85, 0], [0.29, 0.17, 0.29]),
            lantern: at('orb', 'sun', [0, 1.1, 0], [0.19, 0.25, 0.19]),
            cap: at('pin', 'cedar', [0, 1.36, 0], [0.17, 0.085, 0.17]),
        },
    };
    p.models.halo = {
        nodes: {
            rim: at('ring', 'copper', [0, 1.46, 0], 1, face()),
            strip: at('ring', 'sun', [0, 1.46, 0.032], [0.91, 0.54, 0.91], face()),
            pivot: { position: [0, 1.46, 0], rotation: face() },
            lights: radial({ ...at('orb', 'white', [0, 0, 0], 0.054), parent: 'pivot' }, 15, 1.383),
        },
    };
    p.models.cloud = {
        nodes: {
            base: at('orb', 'mist', [0, 0, 0], [2.25, 0.62, 0.9]),
            crown: at('orb', 'mist', [-0.7, 0.48, 0], [0.98, 0.83, 0.72]),
            bump: at('orb', 'mist', [0.52, 0.23, 0], [0.82, 0.74, 0.72]),
        },
    };
    p.models.ridge = {
        nodes: {
            mountain: at('peak', 'cliff', [0, 0, 0], [2.28, 5.86, 2.28]),
            moss: at('peak', 'grass', [0, 2.98, 0], [1.23, 0.38, 1.23]),
            tree: { model: 'pine', position: [-0.26, 3.04, 0.02] },
        },
    };
    p.models.valley = {
        nodes: {
            summits: {
                model: 'ridge',
                position: [0, -5, -34],
                repeat: { kind: 'scatter', seed: 14, count: 28, extent: [80, 10, 26], scale: 0.58 },
            },
            banks: {
                model: 'cloud',
                position: [0, 1, -36],
                repeat: { kind: 'scatter', seed: 72, count: 22, extent: [75, 13, 22], scale: 0.71 },
            },
        },
    };
    const crossing = p.scenes.main;
    const n = crossing.nodes;
    n.player = { model: 'courier', position: [0, 0.02, 4] };
    n.landscape = { model: 'valley' };
    n.path = {
        position: [0, -0.16, -5],
        body: { kind: 'static', shape: 'box', size: [5.6, 0.32, 23] },
    };
    n.steps = line(at('block', 'plank', [0, -0.13, 6.1], [5.58, 0.26, 0.778]), 29, [0, 0, -0.8]);
    n.stripe = line(at('block', 'mint', [0, 0.001, 4.76], [0.136, 0.008, 0.53]), 18, [0, 0, -1.15]);
    for (const sign of [-1, 1]) {
        n['beam' + sign] = at('block', 'cedar', [2.63 * sign, -0.31, -5], [0.32, 0.53, 23.2]);
        n['edge' + sign] = at('block', 'copper', [2.47 * sign, 0.015, -5], [0.06, 0.062, 23.2]);
        n['lamps' + sign] = line({ model: 'lamp', position: [2.56 * sign, 0, 5] }, 8, [0, 0, -3]);
        n['rail' + sign] = at('block', 'cedar', [2.56 * sign, 0.55, -5], [0.06, 0.088, 21]);
        n['hills' + sign] = {
            model: 'ridge',
            position: [sign * 8, -4, -7],
            repeat: {
                kind: 'scatter',
                count: 10,
                extent: [6, 5, 21],
                scale: 0.58,
                seed: 34 + sign,
            },
        };
        n['clouds' + sign] = {
            model: 'cloud',
            position: [sign * 6, -2, -7],
            repeat: {
                kind: 'scatter',
                count: 10,
                extent: [6, 3, 28],
                scale: 0.45,
                seed: 55 + sign,
            },
        };
    }

    crossing.game = {
        mode: 'walk',
        player: 'player',
        speed: 4.5,
        acceleration: 18,
        jump: 5.2,
        bounds: [-2.23, -15.65, 2.23, 5.45],
    };
    const cues: NonNullable<typeof crossing.cues> = {};
    for (let i = 0; i < 3; i++) {
        const z = 0 - i * 5;
        const color = ['mint', 'berry', 'sun'][i];
        n['gate' + i] = { model: 'halo', position: [0, 0, z] };
        n['gem' + i] = {
            ...at('shard', color, [0, 1.27, z]),
            motion: [
                { wave: 'spin', property: 'rotation', amount: [0, turn, 0], period: 2.4 },
                { wave: 'sin', property: 'position', amount: [0, 0.18, 0], period: 1.5 },
            ],
        };
        n['collected' + i] = {
            ...at('orb', color, [(i - 1) * 0.142, 1.81, 0], 0.057),
            parent: 'player',
            hidden: true,
        };
        cues['lantern' + i] = {
            near: 'gate' + i,
            radius: 1.22,
            hide: ['gem' + i],
            show: ['collected' + i],
        };
    }
    n.finish = { model: 'halo', position: [0, 0, -15], scale: [1.5, 1.5, 1.5] };
    n.open = { ...at('pin', 'mint', [0, 2.2, -15.1], [1.91, 0.09, 1.91], face()), hidden: true };
    cues.open = { after: ['lantern0', 'lantern1', 'lantern2'], show: ['open'] };
    cues.arrive = { after: ['open'], near: 'finish', radius: 1.36, next: 'summit' };
    crossing.cues = cues;

    p.scenes.summit = {
        environment: structuredClone(crossing.environment),
        camera: { position: [0, 2.25, 5.1], target: [0, 1.57, 0], fov: 43 },
        nodes: {
            player: { model: 'courier', rotation: [0, Math.PI, 0] },
            island: at('pin', 'grass', [0, -0.23, 0], [2.11, 0.46, 2.11]),
            sky: { model: 'valley' },
            halo: { model: 'halo', position: [0, -0.2, -1], scale: [1.4, 1.4, 1.4] },
            prize: {
                ...at('star', 'sun', [0, 2.53, 0], 0.68),
                motion: [
                    { wave: 'sin', property: 'rotation', amount: [0, 0.55, 0], period: 2 },
                    { wave: 'sin', property: 'position', amount: [0, 0.12, 0], period: 2 },
                ],
            },
            confetti: {
                ...at('shard', 'white', [0, 1.6, -1.42], 0.144),
                repeat: { kind: 'scatter', seed: 28, count: 72, extent: [8, 5, 0.65] },
                motion: [
                    {
                        wave: 'sin',
                        amount: [0, 0.35, 0],
                        phase: 1.8,
                        property: 'position',
                        period: 2.7,
                    },
                ],
            },
        },
        cues: { complete: { at: 0.6, finish: true } },
    };
    return p;
}
