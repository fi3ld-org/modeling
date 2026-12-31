import { check, dictionary, id, numbers, only, record, reference } from './checks.ts';

export type ControllerInput = {
    steps: number;
    forward?: number;
    right?: number;
    lift?: number;
    jump?: boolean;
    action?: boolean;
};
export type Take = { scene: string; sequence: ControllerInput[] };

/** Duration in fixed physics ticks, independent of playback speed. Only a
 * saved take can exceed the limits of an interactive input request. */
export function sequenceSteps(sequence: unknown, saved = false): number {
    check(typeof saved === 'boolean', 'input mode');
    check(
        Array.isArray(sequence) && sequence.length > 0 && sequence.length <= (saved ? 512 : 64),
        'step sequence'
    );
    let total = 0;
    for (const input of sequence) {
        only(input, 'steps forward right lift jump action', 'input');
        numbers(input.steps, 1, 600, 'steps');
        check(Number.isInteger(input.steps), 'steps');
        for (const key of ['forward', 'right', 'lift'])
            if (key in input) numbers(input[key], -1, 1, key);
        for (const key of ['jump', 'action'])
            if (key in input) check(typeof input[key] === 'boolean', key);
        total += input.steps;
    }
    check(total <= (saved ? 14_400 : 1800), 'sequence length');
    return total;
}

function takeSteps(take: Take, scenes?: Record<string, unknown>) {
    only(take, 'scene sequence', 'take');
    if (scenes) reference(take.scene, scenes, 'scene');
    else id(take.scene);
    return sequenceSteps(take.sequence, true);
}

export function validateTakes(takes: Record<string, Take>, scenes: Record<string, unknown>): void {
    record(scenes, 'take scenes');
    for (const name of dictionary(takes, 32, 'takes')) takeSteps(takes[name], scenes);
}

export function takeSummaries(takes: Record<string, Take>) {
    return dictionary(takes, 32, 'takes').map((id) => {
        const take = takes[id];
        const steps = takeSteps(take);
        return { id, scene: take.scene, steps, segments: take.sequence.length };
    });
}
