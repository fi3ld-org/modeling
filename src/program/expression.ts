import { check } from '../checks.ts';

type Token = { text: string; at: string };

// Sticky, disjoint token prefixes. No property access, implicit calls or
// evaluation of input as host code. Track the location even inside comments.
export function scan(source: string) {
    const pattern =
        /[ \t\r\n]+|\/\/[^\n]*|[A-Za-z][A-Za-z0-9_]*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[-+*/%^(),;={}]/y;
    const tokens: Token[] = [];
    let line = 1,
        start = 0,
        index = 0;
    while (index < source.length) {
        const match = pattern.exec(source);
        const at = line + ':' + (index - start + 1);
        check(match, 'program ' + at + ' unexpected character');
        const text = match[0];
        if (!/\s/.test(text[0]) && !text.startsWith('//')) {
            check(text.length <= 63 && tokens.length < 4096, 'program ' + at + ' token budget');
            tokens.push({ text, at });
        }
        for (; index < pattern.lastIndex; index++)
            if (source[index] === '\n') {
                check(++line <= 256, 'program source lines');
                start = index + 1;
            }
    }
    tokens.push({ text: '', at: line + ':' + (index - start + 1) });
    return tokens;
}

type Calculate = (a: number, b: number, c: number) => number;
function clamp(x: number, low: number, high: number) {
    return low <= high ? Math.min(high, Math.max(low, x)) : NaN;
}
const functions = new Map<string, [number, Calculate]>([
    ['sin', [1, Math.sin]],
    ['cos', [1, Math.cos]],
    ['tan', [1, Math.tan]],
    ['asin', [1, Math.asin]],
    ['acos', [1, Math.acos]],
    ['atan', [1, Math.atan]],
    ['atan2', [2, Math.atan2]],
    ['sqrt', [1, Math.sqrt]],
    ['abs', [1, Math.abs]],
    ['sign', [1, Math.sign]],
    ['exp', [1, Math.exp]],
    ['log', [1, Math.log]],
    ['floor', [1, Math.floor]],
    ['ceil', [1, Math.ceil]],
    ['round', [1, Math.round]],
    ['min', [2, (a, b) => Math.min(a, b)]],
    ['max', [2, (a, b) => Math.max(a, b)]],
    ['pow', [2, Math.pow]],
    ['hypot', [2, (a, b) => Math.hypot(a, b)]],
    ['clamp', [3, clamp]],
    ['mix', [3, (a, b, t) => a + (b - a) * t]],
    [
        'smoothstep',
        [
            3,
            (lo, hi, x) => {
                const t = clamp((x - lo) / (hi - lo), 0, 1);
                return lo === hi ? NaN : t * t * (3 - 2 * t);
            },
        ],
    ],
    [
        'gaussian',
        [3, (x, center, width) => (width > 0 ? Math.exp(-0.5 * ((x - center) / width) ** 2) : NaN)],
    ],
]);
const operators = new Map<string, [number, Calculate]>([
    ['+', [1, (a, b) => a + b]],
    ['-', [1, (a, b) => a - b]],
    ['*', [2, (a, b) => a * b]],
    ['/', [2, (a, b) => a / b]],
    ['%', [2, (a, b) => a % b]],
    ['^', [4, Math.pow]],
]);
const reserved = new Set([
    'let',
    'point',
    'patch',
    'wrapU',
    'wrapV',
    'material',
    'flip',
    'repeat',
    'pi',
    'tau',
    'u',
    'v',
    'i',
    'n',
]);
export function identifier(text: string) {
    return /^[A-Za-z][A-Za-z0-9_]*$/.test(text) && !(text in Object.prototype);
}
export function variable(text: string) {
    return identifier(text) && !reserved.has(text) && !functions.has(text);
}
type Instruction = {
    calculate: Calculate;
    a: number;
    b: number;
    c: number;
    out: number;
    at: string;
};
function bounded(x: number) {
    return Math.abs(x) <= 1e12;
}

// Compile directly to fixed numeric slots. A let simply names an existing
// slot, so a sequence like let b=a+a; let c=b+b; never expands into a tree.
export class Expressions {
    private readonly slots = new Map<string, number>();
    private readonly constants = new Set<number>();
    private readonly code: Instruction[] = [];
    private readonly data: number[] = [];
    constructor(params: Record<string, number>, local = false) {
        for (const [name, value] of Object.entries(params)) this.bind(name, value);
        if (local)
            for (const key of ['u', 'v', 'i', 'n']) this.slots.set(key, this.data.push(0) - 1);
    }
    bind(name: string, value: number) {
        this.slots.set(name, this.literal(value));
    }
    define(name: string, slot: number, at: string) {
        check(
            variable(name) && !this.slots.has(name),
            'program ' + at + ' reserved or duplicate variable ' + name
        );
        this.slots.set(name, slot);
    }
    private literal(value: number) {
        const slot = this.data.push(value) - 1;
        this.constants.add(slot);
        return slot;
    }
    private emit(at: string, calculate: Calculate, a: number, b = a, c = a) {
        if (this.constants.has(a) && this.constants.has(b) && this.constants.has(c)) {
            const value = calculate(this.data[a], this.data[b], this.data[c]);
            check(bounded(value), 'program ' + at + ' invalid constant arithmetic');
            return this.literal(value);
        }
        const out = this.data.push(0) - 1;
        this.code.push({ calculate, a, b, c, out, at });
        return out;
    }
    expression(input: Cursor, priority = 0, depth = 0): number {
        const { text, at } = input.next();
        check(depth < 32, 'program ' + at + ' expression depth');
        const recurse = (p = 0) => this.expression(input, p, depth + 1);
        let left: number;
        if (text === '(') {
            left = recurse();
            input.expect(')');
        } else if (text === '-' || text === '+') {
            const arg = recurse(3);
            left = text === '-' ? this.emit(at, (x) => -x, arg) : arg;
        } else if (/^[\d.]/.test(text)) {
            const value = Number(text);
            check(bounded(value), 'program ' + at + ' number out of range');
            left = this.literal(value);
        } else if (functions.has(text)) {
            const [arity, calculate] = functions.get(text)!;
            input.expect('(');
            const args = [recurse()];
            while (args.length < arity) {
                input.expect(',');
                args.push(recurse());
            }
            input.expect(')');
            left = this.emit(at, calculate, args[0], args[1], args[2]);
        } else {
            const slot = this.slots.get(text);
            check(slot !== undefined, 'program ' + at + ' unknown name ' + text);
            left = slot;
        }
        for (;;) {
            const next = input.peek();
            const op = operators.get(next.text);
            if (!op || op[0] < priority) return left;
            input.next();
            const right = recurse(op[0] + (next.text === '^' ? 0 : 1));
            left = this.emit(next.at, op[1], left, right);
        }
    }
    constant(input: Cursor) {
        return this.data[this.expression(input)];
    }
    compile(output: [number, number, number]) {
        const [u, v, i, n] = ['u', 'v', 'i', 'n'].map((k) => this.slots.get(k)!);
        const slots = Float64Array.from(this.data),
            code = this.code;
        const [x, y, z] = output;
        return {
            cost: code.length,
            point(s: number, t: number, copy: number, count: number): [number, number, number] {
                slots[u] = s;
                slots[v] = t;
                slots[i] = copy;
                slots[n] = count;
                for (let j = 0; j < code.length; j++) {
                    const op = code[j];
                    const value = op.calculate(slots[op.a], slots[op.b], slots[op.c]);
                    if (!bounded(value))
                        throw new RangeError(
                            `program ${op.at} invalid arithmetic at u=${s}, v=${t}, i=${copy}`
                        );
                    slots[op.out] = value;
                }
                return [slots[x], slots[y], slots[z]];
            },
        };
    }
}

export class Cursor {
    private index = 0;
    private readonly tokens: Token[];
    constructor(tokens: Token[]) {
        this.tokens = tokens;
    }
    peek() {
        return this.tokens[this.index];
    }
    next() {
        const token = this.peek();
        check(token.text, 'program ' + token.at + ' unexpected end');
        this.index++;
        return token;
    }
    accept(text: string) {
        if (this.peek().text !== text) return false;
        this.index++;
        return true;
    }
    expect(text: string) {
        check(this.accept(text), 'program ' + this.peek().at + ' expected ' + text);
    }
}
