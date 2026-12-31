import type { Part, Project, Vec3 } from '../src/types.ts';
import { at, face, line, studio } from './studio.ts';

/** A tabletop drop board. The collision channel is only a little wider than a marble. */
export function physics(): Project {
    const p = studio(
        { position: [1.35, 4.4, 13.8], target: [0, 3.76, 0], fov: 36 },
        {
            sky: '#141e38',
            horizon: '#524575',
            ambient: '#c5d4ff',
            fill: 0.64,
            sun: '#fff3df',
            direction: [0.52, -0.65, -0.7],
            energy: 1.31,
        }
    );
    p.textures.grain = { kind: 'grain', colors: ['#352634', '#986f61'], seed: 73 };
    p.materials = {
        wood: { color: '#ffddbb', texture: 'grain', uvScale: 3 },
        panel: { color: '#163c53', roughness: 0.72 },
        ink: { color: '#0b2132' },
        edge: { color: '#feb15c', metallic: 0.62, roughness: 0.29 },
        white: { color: '#eed5c0', roughness: 0.24 },
        coral: { color: '#ff4744', roughness: 0.21 },
        lemon: { color: '#ffbc27', roughness: 0.18 },
        lagoon: { color: '#29dddd', roughness: 0.2 },
        violet: { color: '#b797f2', roughness: 0.24 },
        lamp: { color: '#ffdda5', emission: '#ffb95a', energy: 1.16 },
    };
    p.meshes.case = { kind: 'box', size: [7.86, 7.86, 0.52], bevel: 0.22 };
    p.meshes.faceplate = { kind: 'box', size: [7.5, 7.52, 0.11], bevel: 0.05 };
    p.meshes.stud = { kind: 'cylinder', radius: 0.119, height: 0.56, segments: 20 };
    p.meshes.marble = { kind: 'sphere', radius: 0.175, segments: 32 };
    p.meshes.bumper = { kind: 'box', size: [0.09, 0.92, 0.4], bevel: 0.032 };
    const board = p.scenes.main;
    const n = board.nodes;
    n.wall = at('block', 'ink', [0, 4, -2], [60, 32, 1]);
    n.table = at('block', 'wood', [0, -0.52, 0], [40, 0.4, 20]);
    n.frame = at('case', 'wood', [0, 3.67, -0.56]);
    n.trim = at('faceplate', 'edge', [0, 3.67, -0.27]);
    n.field = at('faceplate', 'panel', [0, 3.67, -0.205], [0.982, 0.982, 1]);
    n.front = at('block', 'ink', [0, 0.015, 0.05], [7.34, 0.32, 0.6]);
    n.sill = at('block', 'edge', [0, 0.19, 0.3], [7.33, 0.052, 0.08]);
    const staticBox = (position: Vec3, size: Vec3): Part => ({
        position,
        body: { kind: 'static', shape: 'box', size },
    });
    n.floor = staticBox([0, 0, 0], [7.3, 0.44, 1]);
    n.cover = staticBox([0, 3.7, 0.245], [7.4, 8, 0.1]);
    n.back = staticBox([0, 3.7, -0.245], [7.4, 8, 0.1]);
    for (const side of [-1, 1]) {
        const x = 3.62 * side;
        n['side' + side] = staticBox([x, 3.75, 0], [0.22, 7.8, 1]);
        n['rail' + side] = at('block', 'edge', [x, 3.7, 0.025], [0.21, 7.3, 0.57]);
        n['inset' + side] = at('block', 'ink', [x, 3.7, 0.32], [0.125, 7.3, 0.04]);
        n['bulb' + side] = line(
            at('orb', 'lamp', [x, 0.44, 0.36], [0.053, 0.053, 0.04]),
            18,
            [0, 0.385, 0]
        );
        n['foot' + side] = at('pin', 'edge', [side * 3, -0.24, -0.05], [0.3, 0.15, 0.3]);
    }
    // One static sphere per pin. The post and its highlights share the same center line.
    for (let i = 0; i < 6; i++) {
        const odd = i % 2 !== 0;
        const x = odd ? -2.8 : -3.2;
        const y = 5.75 - i * 0.765;
        const count = odd ? 8 : 9;
        n['stud' + i] = line(
            {
                mesh: 'stud',
                material: 'edge',
                position: [x, y, 0],
                rotation: face(),
                body: {
                    kind: 'static',
                    shape: 'sphere',
                    size: [0.238, 0.238, 0.238],
                    bounce: 0.57,
                    friction: 0.15,
                },
            },
            count,
            [0.8, 0, 0]
        );
        n['cap' + i] = line(
            at('pin', 'white', [x, y, 0.288], [0.085, 0.024, 0.085], face()),
            count,
            [0.8, 0, 0]
        );
        n['mark' + i] = line(
            at('pin', 'ink', [x, y, 0.303], [0.031, 0.02, 0.031], face()),
            count,
            [0.8, 0, 0]
        );
    }

    const colors = ['coral', 'lemon', 'lagoon', 'violet'];
    for (let i = 0; i < 9; i++) {
        const x = (i - 4) * 0.78;
        n['score' + i] = at('block', colors[i % 4], [x, 0.695, -0.128], [0.69, 0.89, 0.035]);
        n['dot' + i] = at(
            'pin',
            'white',
            [x, 0.765, -0.094],
            [i === 4 ? 0.125 : 0.07, 0.03, i === 4 ? 0.125 : 0.07],
            face()
        );
    }
    n.dividers = line(
        {
            mesh: 'bumper',
            material: 'edge',
            position: [-2.73, 0.67, 0],
            body: { kind: 'static', shape: 'box' },
        },
        8,
        [0.78, 0, 0]
    );
    for (let i = -7; i <= 7; i++) {
        const id = i === 0 ? 'pearl' : 'ball' + i;
        const x = 0.14 + i * 0.438;
        n[id] = {
            mesh: 'marble',
            material: i === 0 ? 'white' : colors[(i + 8) % 4],
            position: [x, 6.65 + 0.175 * (Math.abs(i) % 4), 0],
            body: { kind: 'rigid', shape: 'sphere', mass: 0.16, bounce: 0.32, friction: 0.23 },
        };
    }
    n.bezel = at('block', 'edge', [0, 7.48, 0.06], [7.28, 0.07, 0.37]);
    n.trackLamp = {
        position: [0, 6.35, 1.35],
        light: { color: '#ffba78', range: 5, energy: 0.72 },
    };
    board.cues = { refill: { at: 11, next: 'main' } };
    return p;
}
