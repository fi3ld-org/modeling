import { emptyProject } from '../src/project.ts';
import type { Camera, Environment, Part, Project, Vec3 } from '../src/types.ts';

export const turn = 2 * Math.PI;
export function face(): Vec3 {
    return [Math.PI / 2, 0, 0];
}

/** Shared unit meshes keep repeated forms cheap. Body meshes use their actual dimensions. */
export function studio(camera: Camera, environment: Environment): Project {
    const p = emptyProject();
    p.scenes.main = { camera, nodes: {}, environment };
    p.meshes = {
        block: { kind: 'box', size: [1, 1, 1] },
        orb: { kind: 'sphere', radius: 1, segments: 24, rings: 14 },
        pin: { kind: 'cylinder', height: 1, radius: 1, segments: 32 },
    };
    return p;
}

export function at(
    mesh: string,
    material: string,
    position: Vec3,
    scale: number | Vec3 = 1,
    rotation?: Vec3
): Part {
    const dimensions: Vec3 = typeof scale === 'number' ? [scale, scale, scale] : scale;
    return {
        mesh,
        material,
        position,
        ...(scale === 1 ? {} : { scale: dimensions }),
        ...(rotation ? { rotation } : {}),
    };
}

export function line(part: Part, count: number, step: Vec3): Part {
    return { ...part, repeat: { kind: 'line', count, step } };
}

export function radial(part: Part, count: number, radius: number, start = 0): Part {
    return { ...part, repeat: { kind: 'radial', count, radius, start } };
}
