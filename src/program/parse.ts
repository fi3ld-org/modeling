import { check, dictionary, id, numbers, only } from '../checks.ts';
import { Cursor, Expressions, identifier, scan, variable } from './expression.ts';

export type Program = {
    id: string;
    source: string | string[];
    params?: Record<string, number>;
    material?: string;
};

export type Patch = {
    name: string;
    columns: number;
    rows: number;
    wrapU: boolean;
    wrapV: boolean;
    flip: boolean;
    material?: string;
    repeat?: number;
} & ReturnType<Expressions['compile']>;

function count(value: number, limit: number, detail: string) {
    check(
        Number.isInteger(value) && value >= 1 && value <= limit,
        'program ' + detail + ' must be an integer from 1 to ' + limit
    );
    return value;
}

function patch(
    input: Cursor,
    globals: Record<string, number>,
    constants: Expressions,
    material?: string
): Patch {
    input.expect('patch');
    const { text: name, at } = input.next();
    check(identifier(name), 'program ' + at + ' patch name');
    input.expect('(');
    const columns = count(constants.constant(input), 256, name + ' columns');
    input.expect(',');
    const rows = count(constants.constant(input), 256, name + ' rows');
    input.expect(')');
    const flags = new Set<string>();
    let repeat: number | undefined;
    while (!input.accept('{')) {
        const key = input.next();
        check(!flags.has(key.text), 'program ' + key.at + ' duplicate patch option ' + key.text);
        flags.add(key.text);
        switch (key.text) {
            case 'wrapU':
            case 'wrapV':
            case 'flip':
                break;
            case 'material':
                material = input.next().text;
                while (input.accept('-')) material += '-' + input.next().text;
                id(material);
                break;
            case 'repeat':
                input.expect('(');
                repeat = count(constants.constant(input), 64, name + ' repeat count');
                input.expect(')');
                break;
            default:
                throw new Error(
                    'Invalid simulation program ' + key.at + ' patch option ' + key.text
                );
        }
    }
    const wrapU = flags.has('wrapU'),
        wrapV = flags.has('wrapV');
    check(
        (!wrapU || columns >= 3) && (!wrapV || rows >= 3),
        'program ' + name + ' needs at least three intervals to wrap'
    );
    const local = new Expressions(globals, true);
    while (input.accept('let')) {
        const key = input.next();
        input.expect('=');
        local.define(key.text, local.expression(input), key.at);
        input.expect(';');
    }
    input.expect('point');
    input.expect('(');
    const x = local.expression(input);
    input.expect(',');
    const y = local.expression(input);
    input.expect(',');
    const z = local.expression(input);
    input.expect(')');
    input.expect(';');
    input.expect('}');
    return {
        name,
        columns,
        rows,
        wrapU,
        wrapV,
        flip: flags.has('flip'),
        material,
        repeat,
        ...local.compile([x, y, z]),
    };
}

export function parseProgram(recipe: Program) {
    only(recipe, 'id source params material', 'program');
    id(recipe.id);
    if ('material' in recipe) id(recipe.material);
    const globals: Record<string, number> = { pi: Math.PI, tau: 2 * Math.PI };
    if ('params' in recipe) {
        for (const key of dictionary(recipe.params!, 64, 'program parameters')) {
            check(variable(key), 'program reserved parameter ' + key);
            const value = recipe.params![key];
            numbers(value, -100000, 100000, 'program parameter ' + key);
            // JSON round-trips signed zero as zero, which matters for atan2.
            globals[key] = value === 0 ? 0 : value;
        }
    }
    const lines = Array.isArray(recipe.source) ? recipe.source : [recipe.source];
    check(lines.length >= 1 && lines.length <= 256, 'program source lines');
    for (const line of lines)
        check(
            typeof line === 'string' && line.length <= 1024,
            'program source line (max 1024 characters)'
        );
    const source = lines.join('\n');
    check(source.length <= 16384, 'program source length');
    const input = new Cursor(scan(source));
    const constants = new Expressions(globals);
    while (input.accept('let')) {
        const { text, at } = input.next();
        check(
            variable(text) && !Object.hasOwn(globals, text),
            'program ' + at + ' reserved or duplicate variable ' + text
        );
        input.expect('=');
        const value = constants.constant(input);
        input.expect(';');
        globals[text] = value;
        constants.bind(text, value);
    }
    const patches: Patch[] = [];
    let vertices = 0,
        operations = 0,
        parts = 0;
    while (input.peek().text) {
        const p = patch(input, globals, constants, recipe.material);
        const count = p.repeat ?? 1;
        const samples = (p.columns + 1) * (p.rows + 1) * count;
        // Reserve every point and arithmetic operation before sampling any
        // patch. Wrapped seams and shared poles only reduce the final cost.
        check((parts += count) <= 64, 'program part budget');
        check((vertices += samples) <= 16384, 'program vertex budget');
        check((operations += samples * p.cost) <= 4_000_000, 'program operation budget');
        patches.push(p);
    }
    check(patches.length, 'program needs a patch');
    return { patches, operations };
}
