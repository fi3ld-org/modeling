import { check, dictionary, id, numbers, only, record, reference } from './checks.ts';

export type ControllerInput = {
    steps: number;
    forward?: number;
    right?: number;
    lift?: number;
    /** Turn right or up at 90 degrees per second on a look camera. */
    lookX?: number;
    lookY?: number;
    jump?: boolean;
    action?: boolean;
    /** A visible story action, activated just once at the start of this segment. */
    choice?: string;
};
export type Take = { scene: string; sequence: ControllerInput[] };

/** Duration in fixed physics ticks, independent of playback speed. Only a
 * saved take can exceed the limits of an interactive input request. */
export function sequenceSteps(sequence: unknown, saved = false): number {
    check(typeof saved === 'boolean', 'input mode');
    return countSteps(sequence, saved, 'sequence');
}

function countSteps(sequence: unknown, saved: boolean, path: string): number {
    const segments = saved ? 512 : 64;
    check(
        Array.isArray(sequence) && sequence.length > 0 && sequence.length <= segments,
        `step sequence at ${path}. Expected 1..${segments} inputs.`
    );
    let total = 0;
    for (const [index, input] of sequence.entries()) {
        only(input, 'steps forward right lift lookX lookY jump action choice', 'input');
        if ('choice' in input) id(input.choice);
        const steps = input.steps;
        if (!Number.isInteger(steps) || steps < 1 || steps > 600) {
            const value = Number.isFinite(steps) ? ` Got ${steps}.` : '';
            const hint =
                Number.isFinite(steps) && steps > 600
                    ? ' Split longer spans into inputs of at most 600 steps.'
                    : '';
            throw new Error(
                `Invalid simulation steps at ${path}[${index}].steps. Expected an integer in 1..600.${value}${hint}`
            );
        }
        for (const key of ['forward', 'right', 'lift', 'lookX', 'lookY'])
            if (key in input) numbers(input[key], -1, 1, key);
        for (const key of ['jump', 'action'])
            if (key in input) check(typeof input[key] === 'boolean', key);
        total += steps;
    }
    const limit = saved ? 14_400 : 1800;
    check(
        total <= limit,
        `sequence length at ${path}. Expected at most ${limit} steps. Got ${total}.`
    );
    return total;
}

function takeSteps(take: Take, name: string, scenes?: Record<string, unknown>) {
    only(take, 'scene sequence', 'take');
    if (scenes) reference(take.scene, scenes, 'scene');
    else id(take.scene);
    return countSteps(take.sequence, true, 'takes.' + name + '.sequence');
}

export function validateTakes(takes: Record<string, Take>, scenes: Record<string, unknown>): void {
    record(scenes, 'take scenes');
    for (const name of dictionary(takes, 32, 'takes')) takeSteps(takes[name], name, scenes);
}

export function takeSummaries(takes: Record<string, Take>) {
    return dictionary(takes, 32, 'takes').map((id) => {
        const take = takes[id];
        const steps = takeSteps(take, id);
        return { id, scene: take.scene, steps, segments: take.sequence.length };
    });
}
