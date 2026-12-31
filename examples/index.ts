import type { Project } from '../src/types.ts';
import { modeling } from './modeling.ts';
import { materials } from './materials.ts';
import { animation } from './animation.ts';
import { physics } from './physics.ts';
import { rendering } from './rendering.ts';
import { game } from './game.ts';
import { simulation } from './simulation.ts';

export const labs = [
    'modeling',
    'materials',
    'animation',
    'physics',
    'rendering',
    'game',
    'simulation',
] as const;
export type Lab = (typeof labs)[number];

function make(lab: Lab): Project {
    switch (lab) {
        case 'modeling':
            return modeling();
        case 'materials':
            return materials();
        case 'animation':
            return animation();
        case 'physics':
            return physics();
        case 'rendering':
            return rendering();
        case 'game':
            return game();
        case 'simulation':
            return simulation();
        default:
            throw new RangeError('Unknown lab');
    }
}

// Trigonometric functions can differ by one ULP between JavaScript runtimes.
// Only the bundled fixtures are rounded. User documents keep full precision.
export function example(lab: Lab): Project {
    const source = JSON.stringify(make(lab), (_key, value) =>
        typeof value === 'number' ? Math.round(value * 1e9) / 1e9 : value
    );
    return JSON.parse(source);
}
