import type { Project } from '../src/types.ts';
import { at, line, radial, studio } from './studio.ts';

/** A tabletop study of glazed clay, brass, woven cloth, soft foliage and dimpled fruit. */
export function materials(): Project {
    const p = studio(
        { position: [3.35, 4.14, 8.9], target: [0, 1.85, 0], fov: 35 },
        {
            sky: '#fccd98',
            horizon: '#f0c1a6',
            ambient: '#fff5ed',
            fill: 0.73,
            sun: '#fff0df',
            direction: [0.66, -0.81, -0.43],
            energy: 1.22,
        }
    );
    p.textures = {
        glaze: { kind: 'ridges', colors: ['#185554', '#3c9889'], size: 256, frequency: 36 },
        citrus: { kind: 'grain', colors: ['#ef651e', '#ffbd32'], size: 128, seed: 10 },
        linen: { kind: 'tiles', colors: ['#e7c787', '#37577c'], frequency: 49, size: 512 },
        clay: { kind: 'clouds', colors: ['#bd4224', '#ff8966'], seed: 73, size: 128 },
        grain: {
            kind: 'marble',
            colors: ['#e5bfab', '#fff2d6'],
            frequency: 5,
            size: 256,
            seed: 762,
        },
    };
    p.materials = {
        wall: { color: '#29465a' },
        ivory: { color: '#f4dac2', roughness: 0.48 },
        stone: { color: '#af947f', texture: 'grain', uvScale: 3, roughness: 0.49 },
        linen: { color: '#ffffff', texture: 'linen', roughness: 1 },
        jade: { color: '#ffffff', texture: 'glaze', doubleSided: true, roughness: 0.18 },
        fruit: { color: '#ffffff', texture: 'citrus', roughness: 0.6, uvScale: 2 },
        clay: { color: '#ffffff', texture: 'clay', doubleSided: true, roughness: 0.73 },
        brass: { color: '#ffd588', roughness: 0.215, metallic: 0.73 },
        stalk: { color: '#5c7139', roughness: 0.94 },
        mint: { color: '#7eb96a', roughness: 0.78 },
        tea: { color: '#361b1a', roughness: 0.14 },
        pink: { color: '#ffaaba', roughness: 0.56 },
        cream: { color: '#e8cca8', roughness: 0.39, doubleSided: true },
    };
    p.meshes = {
        ...p.meshes,
        jug: {
            kind: 'lathe',
            segments: 96,
            capped: false,
            profile: [
                [0.42, 0],
                [0.44, 0.08],
                [0.57, 0.14],
                [0.71, 0.32],
                [0.812, 0.59],
                [0.85, 0.85],
                [0.813, 1.16],
                [0.723, 1.42],
                [0.53, 1.68],
                [0.34, 1.89],
                [0.28, 2.1],
                [0.27, 2.38],
                [0.298, 2.51],
                [0.334, 2.56],
            ],
        },
        bowl: {
            kind: 'lathe',
            segments: 64,
            capped: false,
            profile: [
                [0.48, 0],
                [0.48, 0.08],
                [0.69, 0.13],
                [0.846, 0.23],
                [0.96, 0.367],
                [1.04, 0.55],
                [1.066, 0.69],
            ],
        },
        mug: {
            kind: 'lathe',
            segments: 48,
            capped: false,
            profile: [
                [0.316, 0],
                [0.353, 0.04],
                [0.409, 0.11],
                [0.421, 0.21],
                [0.429, 0.68],
                [0.412, 0.79],
                [0.391, 0.828],
            ],
        },
        handle: {
            kind: 'tube',
            radius: 0.066,
            segments: 10,
            steps: 5,
            path: [
                [0.35, 0.681, 0],
                [0.557, 0.718, 0],
                [0.699, 0.626, 0],
                [0.712, 0.427, 0],
                [0.571, 0.25, 0],
                [0.376, 0.224, 0],
            ],
        },
        rim: { kind: 'torus', radius: 1, tube: 0.025, segments: 80, rings: 8 },
        stem: {
            kind: 'tube',
            radius: [0.031, 0.02, 0.018, 0.009],
            steps: 6,
            segments: 9,
            path: [
                [0, 0, 0],
                [0.1, 0.53, 0],
                [0.023, 1.16, 0],
                [0.226, 1.73, 0.02],
            ],
        },
        petal: {
            kind: 'loft',
            segments: 12,
            steps: 3,
            sections: [
                [0, 0, 0],
                [0.15, 0.095, 0.044, 0, 0.03],
                [0.284, 0.116, 0.046, 0, 0.088],
                [0.382, 0, 0, 0, 0.19],
            ],
        },
        leaf: {
            kind: 'loft',
            segments: 10,
            steps: 3,
            sections: [
                [0, 0, 0],
                [0.176, 0.126, 0.041, 0, 0.039],
                [0.395, 0.118, 0.032, 0, 0.095],
                [0.641, 0, 0, 0, 0.077],
            ],
        },
    };
    p.models.flower = {
        nodes: {
            petals: radial(at('petal', 'ivory', [0, 0, 0]), 9, 0.021),
            inside: radial(at('petal', 'pink', [0, 0.023, 0], 0.72, [-0.39, 0, 0]), 8, 0.023, 0.24),
            center: at('orb', 'brass', [0, 0.128, 0], [0.118, 0.078, 0.118]),
        },
    };
    p.models.branch = {
        nodes: {
            stem: at('stem', 'stalk', [0, 0, 0]),
            top: { model: 'flower', position: [0.226, 1.73, 0.02], rotation: [0.74, 0.44, 0.03] },
            left: at('leaf', 'stalk', [0.06, 0.83, 0], 1.2, [-0.37, -1.47, 0.45]),
            right: at('leaf', 'mint', [0.05, 1.34, 0], 0.91, [-0.41, 1.62, -0.13]),
            front: at('leaf', 'mint', [0.077, 0.593, 0.025], 0.89, [-0.38, 0.26, -0.77]),
        },
    };
    p.models.orange = {
        nodes: {
            flesh: at('orb', 'fruit', [0, 0, 0], [0.373, 0.351, 0.373]),
            bud: at('pin', 'stalk', [0, 0.346, 0], [0.028, 0.105, 0.029]),
            leaf: at('leaf', 'stalk', [0, 0.358, 0], 0.58, [0.22, 1.39, 0.17]),
        },
    };
    const n = p.scenes.main.nodes;
    n.wall = at('block', 'wall', [0, 3, -4.7], [70, 32, 0.5]);
    n.counter = at('block', 'stone', [0, -0.17, 0], [32, 0.34, 10]);
    n.cloth = at('block', 'linen', [1.61, 0.024, 0.15], [2.86, 0.048, 4.79]);
    for (const side of [-1, 1]) {
        n['seam' + side] = at(
            'block',
            'ivory',
            [1.61 + side * 1.32, 0.055, 0.15],
            [0.043, 0.014, 4.78]
        );
    }
    n.fringe = line(
        at('pin', 'cream', [0.21, 0.026, 2.65], [0.016, 0.26, 0.016], [Math.PI / 2, 0, 0]),
        48,
        [0.059, 0, 0]
    );
    n.vase = at('jug', 'jade', [-1.12, 0, -0.455]);
    n.lip = at('rim', 'brass', [-1.12, 2.555, -0.455], 0.334);
    n.band = at('rim', 'brass', [-1.12, 0.315, -0.455], 0.716);
    n.shoulder = at('rim', 'brass', [-1.12, 1.422, -0.455], 0.723);
    n.foliage = {
        position: [-1.12, 2.364, -0.455],
        motion: [{ wave: 'sin', period: 9, property: 'rotation', amount: [0.03, 0, 0.053] }],
    };
    n.center = {
        model: 'branch',
        parent: 'foliage',
        rotation: [-0.09, 0.06, 0.05],
        scale: [0.93, 0.93, 0.93],
    };
    n.left = {
        model: 'branch',
        parent: 'foliage',
        rotation: [0.11, -0.72, 0.784],
        scale: [0.85, 0.84, 0.85],
    };
    n.right = {
        model: 'branch',
        parent: 'foliage',
        rotation: [-0.18, 0.43, -0.613],
        scale: [0.82, 0.81, 0.82],
    };
    n.bowl = at('bowl', 'cream', [1.42, 0.05, 0.09]);
    n.waterline = at('rim', 'brass', [1.42, 0.741, 0.09], 1.068);
    n.foot = at('pin', 'clay', [1.42, 0.111, 0.09], [0.49, 0.117, 0.49]);
    n.inside = at('pin', 'cream', [1.42, 0.33, 0.09], [0.815, 0.088, 0.815]);
    n.oranges = {
        model: 'orange',
        position: [1.42, 0.701, 0.09],
        repeat: { kind: 'radial', count: 5, radius: 0.635 },
    };
    n.lastFruit = {
        model: 'orange',
        position: [1.42, 1.071, 0.09],
        rotation: [0.025, 0.742, 0.21],
    };
    n.loose = { model: 'orange', position: [1.99, 0.406, 1.594], rotation: [0.78, -0.31, -0.125] };
    n.cup = at('mug', 'clay', [-0.275, 0, 1.371]);
    n.cupHandle = at('handle', 'clay', [-0.275, 0, 1.371], 1, [0, Math.PI, 0]);
    n.cupRim = at('rim', 'cream', [-0.275, 0.821, 1.371], [0.394, 0.76, 0.394]);
    n.coffee = at('pin', 'tea', [-0.275, 0.731, 1.371], [0.405, 0.044, 0.405]);
    n.inlay = at('rim', 'brass', [-0.275, 0.141, 1.371], [0.416, 0.76, 0.416]);
    return p;
}
