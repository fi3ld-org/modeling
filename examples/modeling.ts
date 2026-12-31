import type { Geometry, Project } from '../src/index.ts';
import { at, face, line, radial, studio } from './studio.ts';

// A curved studio sweep keeps the floor continuous all the way up the frame.
function backdrop(): Geometry {
    const positions: number[] = [],
        indices: number[] = [];
    for (let i = -1; i <= 13; i++) {
        const angle = (Math.max(0, Math.min(12, i)) * Math.PI) / 24;
        const z = i === -1 ? 18 : -7 - 8 * Math.sin(angle);
        const y = i === 13 ? 36 : 8 * (1 - Math.cos(angle));
        positions.push(-50, y, z, 50, y, z);
        if (i >= 0) indices.push(2 * i, 2 * i + 1, 2 * i + 3, 2 * i, 2 * i + 3, 2 * i + 2);
    }
    return { kind: 'mesh', positions, indices };
}

/** A cutaway-ready rangefinder. The leather jacket is a real solid with a circular aperture. */
export function modeling(): Project {
    const p = studio(
        { position: [4.35, 4.2, 9.3], target: [0, 1.61, 0.36], fov: 29 },
        {
            sky: '#f0bf89',
            horizon: '#f6c995',
            ambient: '#f4ece6',
            fill: 0.76,
            sun: '#fff6e3',
            direction: [0.62, -0.85, -0.56],
            energy: 1.23,
        }
    );
    p.textures.hide = { kind: 'grain', colors: ['#13393c', '#357369'], size: 256, seed: 18 };
    p.textures.stone = { kind: 'marble', colors: ['#e8cdb5', '#fcf3dd'], frequency: 3 };
    p.materials = {
        hide: { color: '#ffffff', texture: 'hide', uvScale: 4.7, roughness: 0.82 },
        cream: { color: '#d0beb0', roughness: 0.32, metallic: 0.3 },
        gold: { color: '#ffc36c', roughness: 0.23, metallic: 0.7 },
        dark: { color: '#14202b', roughness: 0.33, metallic: 0.3 },
        metal: { color: '#4c6170', roughness: 0.29, metallic: 0.59 },
        leather: { color: '#813d2e', roughness: 0.69 },
        iris: { color: '#104167', roughness: 0.18, metallic: 0.36 },
        cyan: { color: '#59deee', emission: '#048fdb', energy: 0.24 },
        glass: { color: '#091627', roughness: 0.14 },
        enamel: { color: '#db4925', roughness: 0.22 },
        shine: { color: '#ffffff', emission: '#e0f6ff', energy: 0.38 },
        marble: { color: '#ad987f', texture: 'stone', roughness: 0.7, uvScale: 4 },
        apricot: { color: '#b66751', roughness: 0.8 },
    };
    p.meshes = {
        ...p.meshes,
        studio: backdrop(),
        body: { kind: 'box', size: [4.16, 2.68, 1.44], bevel: 0.22, segments: 5 },
        jacket: { kind: 'box', size: [4.21, 1.88, 1.53], bevel: 0.135 },
        bore: { kind: 'cylinder', radius: 0.89, height: 2.4, segments: 64 },
        wrap: {
            kind: 'solid',
            operation: 'subtract',
            pieces: [
                { mesh: 'jacket' },
                { mesh: 'bore', position: [0.07, 0, 0], rotation: face() },
            ],
        },
        plate: { kind: 'box', size: [4.2, 0.57, 1.49], bevel: 0.11 },
        frame: { kind: 'box', size: [0.8, 0.4, 0.18], bevel: 0.068 },
        slit: { kind: 'box', size: [0.61, 0.278, 0.11], bevel: 0.047 },
        band: { kind: 'box', size: [4.198, 0.064, 1.49], bevel: 0.027 },
        ring: { kind: 'torus', radius: 1, tube: 0.023, segments: 72, rings: 8 },
        barrel: {
            kind: 'lathe',
            segments: 72,
            profile: [
                [0.944, -0.16],
                [1, 0.013],
                [1, 0.18],
                [0.954, 0.195],
                [0.954, 0.3],
                [0.917, 0.322],
                [0.917, 0.55],
                [0.941, 0.58],
                [0.941, 0.64],
                [0.83, 0.682],
            ],
        },
        lug: { kind: 'torus', radius: 0.125, tube: 0.037, segments: 20, rings: 8 },
        strap: {
            kind: 'tube',
            steps: 6,
            segments: 12,
            radius: 0.075,
            path: [
                [2.15, 2.32, 0],
                [2.67, 2.22, 0.13],
                [2.82, 1, 0.43],
                [2.57, 0.48, 1.3],
                [2.13, 0.48, 1.68],
                [1.81, 0.48, 1.45],
                [1.87, 0.57, 1.13],
                [2.29, 1.47, 0.5],
                [2.15, 2.32, 0.08],
            ],
        },
        blade: {
            kind: 'extrude',
            depth: 0.008,
            polygon: [
                [0, 0.111],
                [0.41, 0.2],
                [0.38, 0.276],
                [0.216, 0.38],
                [-0.06, 0.342],
            ],
        },
    };
    p.models.knob = {
        nodes: {
            crown: at('pin', 'dark', [0, 0.13, 0], [0.31, 0.24, 0.31]),
            teeth: radial(at('block', 'gold', [0, 0.14, 0], [0.025, 0.183, 0.028]), 36, 0.313),
            face: at('pin', 'gold', [0, 0.262, 0], [0.31, 0.037, 0.31]),
            core: at('pin', 'metal', [0, 0.287, 0], [0.226, 0.022, 0.226]),
            stripe: at('block', 'cream', [0, 0.305, -0.1], [0.02, 0.023, 0.24]),
        },
    };
    p.models.objective = {
        nodes: {
            barrel: at('barrel', 'dark', [0, 0, 0]),
            baseRing: at('ring', 'gold', [0, 0.025, 0], 1.012),
            edge: at('ring', 'gold', [0, 0.646, 0], 0.923),
            ridge: radial(at('block', 'metal', [0, 0.44, 0], [0.023, 0.211, 0.039]), 96, 0.92),
            ticks: radial(at('block', 'cream', [0, 0.243, 0], [0.022, 0.069, 0.024]), 28, 0.953),
            tick: at('block', 'enamel', [0, 0.231, -0.96], [0.045, 0.086, 0.026]),
            recess: at('pin', 'metal', [0, 0.685, 0], [0.79, 0.02, 0.79]),
            glassRing: at('ring', 'dark', [0, 0.692, 0], 0.749),
            border: radial(at('block', 'dark', [0, 0.704, 0], [0.018, 0.015, 0.075]), 48, 0.697),
            lip: at('ring', 'gold', [0, 0.711, 0], 0.616),
            glass: at('orb', 'iris', [0, 0.71, 0], [0.596, 0.13, 0.596]),
            accent: at('ring', 'cyan', [0, 0.782, 0], 0.49),
            iris: at('pin', 'glass', [0, 0.833, 0], [0.414, 0.027, 0.414]),
            leaves: radial(at('blade', 'iris', [0, 0.851, 0], 0.82, face()), 8, 0),
            pupil: at('orb', 'glass', [0, 0.86, 0], [0.239, 0.039, 0.239]),
            reflection: at(
                'orb',
                'shine',
                [-0.204, 0.872, -0.23],
                [0.105, 0.018, 0.062],
                [0, -0.52, 0]
            ),
            sparkle: at('orb', 'cyan', [-0.079, 0.911, -0.12], [0.037, 0.012, 0.038]),
            gleam: at('orb', 'cyan', [0.24, 0.864, 0.147], [0.078, 0.02, 0.03], [0, 0.79, 0]),
        },
    };
    p.models.rangefinder = {
        nodes: {
            shell: at('body', 'cream', [0, 1.74, 0]),
            wrap: at('wrap', 'hide', [0, 1.56, 0]),
            seam: at('band', 'gold', [0, 0.602, 0]),
            stripe: at('band', 'gold', [0, 2.515, 0]),
            plate: at('plate', 'cream', [0, 2.791, 0]),
            lens: { model: 'objective', position: [0.07, 1.56, 0.792], rotation: face() },
            view: at('frame', 'dark', [1.225, 2.768, 0.766]),
            finder: at('slit', 'iris', [1.225, 2.768, 0.844]),
            shine: at('slit', 'glass', [1.232, 2.764, 0.854], [0.82, 0.81, 1]),
            flash: at('frame', 'gold', [-0.99, 2.767, 0.767], [1.27, 1, 1]),
            cover: at('slit', 'cream', [-0.99, 2.768, 0.837], [1.49, 1, 1]),
            bars: line(
                at('block', 'gold', [-1.373, 2.765, 0.893], [0.015, 0.247, 0.018]),
                14,
                [0.059, 0, 0]
            ),
            shutter: { model: 'knob', position: [-1.42, 3.079, 0] },
            timer: { model: 'knob', position: [1.315, 3.079, 0], scale: [1.17, 0.92, 1.17] },
            socket: at('block', 'metal', [0, 3.101, 0], [0.58, 0.087, 0.69]),
            release: at('pin', 'gold', [-0.799, 3.13, 0.263], [0.154, 0.13, 0.154]),
            red: at('pin', 'enamel', [-0.799, 3.211, 0.263], [0.114, 0.044, 0.114]),
            badge: at('pin', 'gold', [-1.514, 2.1, 0.787], [0.177, 0.08, 0.177], face()),
            enamel: at('pin', 'enamel', [-1.514, 2.1, 0.84], [0.148, 0.043, 0.148], face()),
            dots: line(
                at('orb', 'gold', [1.44, 2.093, 0.78], [0.037, 0.037, 0.028]),
                4,
                [0.115, 0, 0]
            ),
            grip: line(
                at('block', 'dark', [1.517, 1.39, 0.761], [0.045, 1.019, 0.063]),
                5,
                [0.079, 0, 0]
            ),
            hook: at('lug', 'gold', [2.134, 2.344, 0.026]),
            strap: at('strap', 'leather', [0, 0, 0]),
        },
    };
    p.scenes.main.nodes = {
        turntable: {
            model: 'rangefinder',
            motion: [{ property: 'rotation', wave: 'sin', period: 10, amount: [0, 0.23, 0] }],
        },
        plinth: at('pin', 'marble', [0, 0.235, 0.2], [3.32, 0.33, 3.32]),
        foot: at('pin', 'gold', [0, 0.064, 0.2], [3.32, 0.065, 3.32]),
        floor: at('studio', 'apricot', [0, 0.03, 0]),
        fillLight: {
            position: [3.4, 3.5, 2.6],
            light: { color: '#b8e3ff', range: 5, energy: 0.64 },
        },
    };
    return p;
}
