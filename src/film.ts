import { numbers, only } from './checks.ts';

/** Realtime beauty pass. Effects default to zero, contrast and saturation
 * to one. The contact radius and axial focus distance use scene units.
 * The lens only runs for positive blur. */
export type Film = {
    ao?: number;
    radius?: number;
    bloom?: number;
    vignette?: number;
    contrast?: number;
    saturation?: number;
    focus?: number;
    blur?: number;
    splitTone?: number;
};

export function validateFilm(value: unknown): asserts value is Film {
    only(value, 'ao radius bloom vignette contrast saturation focus blur splitTone', 'film');
    const film = value as Film;
    for (const key of ['ao', 'bloom', 'vignette', 'blur', 'splitTone'] as const)
        if (film[key] !== undefined) numbers(film[key], 0, 1, 'film.' + key);
    for (const key of ['contrast', 'saturation'] as const)
        if (film[key] !== undefined) numbers(film[key], 0, 2, 'film.' + key);
    if (film.radius !== undefined) numbers(film.radius, 0.01, 20, 'film.radius');
    if (film.focus !== undefined) numbers(film.focus, 0.01, 10000, 'film.focus');
}
