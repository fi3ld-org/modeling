import type { Lettering, OutlineIsland } from '../types.ts';
import { count, fields, finite, positive, requireValue } from '../validation.ts';
import { capitals } from './capitals.ts';
import { figures } from './figures.ts';
import { diamond, glyph, oval, pieces, polygon, transform, type Glyph } from './forms.ts';
import { signs } from './signs.ts';

// Marks use their own centerline and a visible air gap above the cap.
const marks: Record<string, Glyph> = {
    '\u0301': glyph(0, polygon(-8, 108, 2, 125, 16, 125, 0, 108)),
    '\u0300': glyph(0, polygon(8, 108, -2, 125, -16, 125, 0, 108)),
    '\u0302': glyph(0, polygon(-19, 108, -6, 125, 6, 125, 19, 108, 9, 108, 0, 117, -9, 108)),
    '\u0308': pieces(0, diamond(-11, 115, 6), diamond(11, 115, 6)),
    '\u030a': glyph(0, oval(0, 116, 9, 9), oval(0, 116, 4, 4)),
    '\u0303': glyph(0, [
        [-21, 109],
        [-18, 118, -12, 122, -6, 122],
        [-1, 122, 4, 116, 8, 116],
        [12, 116, 14, 119, 17, 123],
        [21, 121],
        [18, 111, 13, 108, 7, 108],
        [1, 108, -3, 114, -7, 114],
        [-11, 114, -13, 112, -16, 107],
    ]),
    '\u0327': glyph(0, [
        [0, -4],
        [9, -4],
        [6, -8],
        [13, -11, 11, -16, 7, -18],
        [4, -20, 0, -20, -9, -20],
        [-9, -15],
        [0, -15, 2, -14, 2, -12],
        [2, -10, 0, -10, -3, -9],
    ]),
};

const alphabet: Record<string, Glyph> = {
    ...capitals,
    ...figures,
    ...signs,
    ' ': { width: 38, islands: [] },
};
for (const char of 'ÁÉÍÓÚÝÀÈÌÒÙÂÊÎÔÛÄËÏÖÜŸÃÑÕÅÇ') {
    const [base, mark] = char.normalize('NFD');
    const { width, islands } = capitals[base];
    const accent = transform(marks[mark].islands, base === 'I' ? 0.65 : 1, 0, 1, width / 2, 0);
    alphabet[char] = { width, islands: [...islands, ...accent] };
}

// Optical gaps are measured before tracking and the affine transform.
// Only pairs with clear space under an overhang can overlap their boxes.
const tight = new Set('AV VA AT TA AY YA LT LV LY T. V. Y. T, V, Y,'.split(' '));
const wide = new Set(['AW', 'WA', 'LW']);
const open = new Set(['FA', 'PA', 'P.', 'P,', 'F.', 'F,']);
function gap(a: string, b: string) {
    if (a === ' ' || b === ' ') return 0;
    if (a in figures && b in figures) return 12;
    const pair = a + b;
    if (tight.has(pair)) return -13;
    if (wide.has(pair)) return -9;
    if (open.has(pair)) return -5;
    const round = 'CGOQ03689';
    if (round.includes(a) && round.includes(b)) return 8;
    if (round.includes(a) || round.includes(b) || 'ABDIVWXY'.includes(a) || 'AIVWXY'.includes(b))
        return 10;
    return 13;
}

/** One line, Y up. Height is cap height. Width scales the complete measure
 * including em tracking. A positive slant shears the tops to the right. */
export function letterOutlines(recipe: Lettering): OutlineIsland[] {
    fields(recipe, 'kind text height depth steps tracking align width slant modifiers');
    const {
        kind,
        text,
        height,
        depth,
        steps = 6,
        tracking = 0,
        align = 'center',
        width = 1,
        slant = 0,
    } = recipe;
    requireValue(kind === 'lettering', 'Expected lettering');
    positive(height);
    positive(depth);
    count(steps, 1, 32);
    finite(tracking, -0.05, 2);
    finite(width, 0.25, 4);
    finite(slant, -1, 1);
    requireValue(
        align === 'left' || align === 'center' || align === 'right',
        'Expected left, center or right alignment'
    );
    requireValue(typeof text === 'string' && text.length <= 128, 'Expected one line of lettering');
    const chars = Array.from(text.normalize('NFC'));
    requireValue(
        chars.length <= 64 && chars.some((c) => c !== ' '),
        'Expected 1..64 characters including at least one visible glyph'
    );
    let advance = 0,
        prev = '';
    const run = chars.map((c) => {
        const capital = c.toUpperCase();
        requireValue(
            capital.length === 1 && Object.hasOwn(alphabet, capital),
            'Unsupported lettering character U+' + c.codePointAt(0)!.toString(16).toUpperCase()
        );
        const glyph = alphabet[capital];
        const base = capital.normalize('NFD')[0];
        if (prev) advance += gap(prev, base) + 100 * tracking;
        const x = advance;
        advance += glyph.width;
        prev = base;
        return { x, glyph };
    });
    const origin = align === 'left' ? 0 : align === 'center' ? advance / 2 : advance;
    const scale = height / 100;
    return run.flatMap(({ x, glyph }) =>
        transform(
            glyph.islands,
            scale * width,
            scale * slant,
            scale,
            (x - origin) * scale * width,
            0
        )
    );
}
