import type { Project } from '../src/types.ts';
import { studio, turn } from './studio.ts';

/** A short playable reference for authored menus, a world-space target,
 * progress, animated parts and a recorded solution. */
export function signal(): Project {
    const p = studio(
        { position: [3.8, 2.4, 6], target: [0, 0, 0], fov: 42 },
        { sky: '#566980', horizon: '#f8c085', ambient: '#7199c9', energy: 3, shadows: true }
    );
    p.materials = {
        brass: { color: '#e4ae54', metallic: 0.65, roughness: 0.28 },
        enamel: { color: '#18314a', metallic: 0.25, roughness: 0.3 },
        lamp: { color: '#ffe5a7', emission: '#e69b44' },
    };
    p.meshes.ring = { kind: 'torus', radius: 1.04, tube: 0.025, segments: 64, rings: 8 };
    p.models.dial = {
        nodes: {
            rim: { mesh: 'ring', material: 'brass' },
            plate: {
                mesh: 'pin',
                material: 'enamel',
                position: [0, -0.1, 0],
                scale: [1.2, 0.2, 1.2],
            },
            pivot: { position: [0, 0.055, 0] },
            pointer: {
                parent: 'pivot',
                mesh: 'block',
                material: 'brass',
                scale: [0.07, 0.05, 0.88],
                position: [0, 0, 0.44],
            },
            spindle: {
                mesh: 'pin',
                material: 'brass',
                scale: [0.12, 0.17, 0.12],
                position: [0, 0.1, 0],
            },
            top: {
                mesh: 'orb',
                material: 'brass',
                scale: [0.071, 0.071, 0.071],
                position: [0, 0, -1.04],
            },
        },
    };
    const s = p.scenes.main;
    s.nodes = {
        disk: { model: 'dial', rotation: [Math.PI / 2, 0, 0] },
        light: {
            mesh: 'orb',
            material: 'lamp',
            position: [0, 1.04, 0.12],
            scale: [0.13, 0.13, 0.13],
        },
        shelf: { mesh: 'block', material: 'enamel', position: [0, -1.3, 0], scale: [22, 0.2, 22] },
    };
    s.sounds = {
        click: { preset: 'click' },
        chime: { preset: 'bell' },
        tick: { preset: 'tick', volume: 0.35 },
    };
    s.story = {
        start: 'cover',
        pause: 'paused',
        save: 'edition1',
        accent: '#f2bc65',
        variables: { angle: { max: 3, wrap: true }, lit: { max: 1 } },
        loops: { tick: { lit: 1 } },
        views: {
            wide: {
                position: [3.8, 1.9, 5],
                target: [-0.8, 0, 0.42],
                fov: 38,
                portrait: {
                    position: [2.8, 1.8, 5.5],
                    target: [0, -1.65, 0],
                    fov: 55,
                    fit: 0.5,
                },
            },
            front: { position: [0, 0, 4], target: [0, 0, 0], fov: 48, fit: 1 },
        },
        lighting: { evening: { sun: '#e98546', energy: 1.6, ambient: '#588cde', fill: 0.5 } },
        bindings: [
            { node: 'disk/pivot', property: 'rotation', variable: 'angle', step: [0, turn / 4, 0] },
            { node: 'light', visible: { lit: 1 } },
        ],
        pages: {
            cover: {
                layout: 'title',
                kicker: 'A clockwork puzzle',
                title: 'Signal',
                view: 'wide',
                order: ['load', 'start'],
                actions: {
                    load: { label: 'Continue', command: 'continue' },
                    start: { label: 'Begin', command: 'new', next: 'play' },
                },
            },
            play: {
                title: 'Point north',
                hint: 'Tap the dial twice.',
                view: 'front',
                via: [3, 2, 6],
                order: ['turn', 'pause'],
                actions: {
                    turn: {
                        label: 'Turn dial',
                        node: 'disk/pivot',
                        hitMeshes: ['disk/plate', 'disk/rim', 'disk/pointer'],
                        add: { angle: 1 },
                        sound: 'click',
                        radius: 0.24,
                    },
                    pause: { label: 'Pause', command: 'pause', dock: 'menu' },
                },
                rules: [{ when: { angle: 2 }, next: 'on', set: { lit: 1 }, sound: 'chime' }],
            },
            on: { view: 'front', checkpoint: false, rules: [{ after: 1, next: 'done' }] },
            done: {
                layout: 'end',
                view: 'wide',
                lighting: 'evening',
                title: 'Light restored',
                actions: { menu: { label: 'Menu', command: 'menu' } },
            },
            paused: {
                layout: 'dialog',
                title: 'Paused',
                order: ['resume', 'audio', 'home'],
                actions: {
                    resume: { label: 'Resume', command: 'resume' },
                    audio: { label: 'Mute', mutedLabel: 'Sound on', command: 'mute' },
                    home: { label: 'Main menu', command: 'menu' },
                },
            },
        },
    };
    p.takes = {
        solve: {
            scene: 'main',
            sequence: [
                { steps: 60, choice: 'start' },
                { steps: 30, choice: 'turn' },
                { steps: 120, choice: 'turn' },
            ],
        },
    };
    return p;
}
