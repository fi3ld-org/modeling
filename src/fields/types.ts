import type { Vec3 } from '../types.ts';

type Pair = [number, number];

export type FieldSource =
    | { kind: 'grid'; count: Pair; spacing: Pair; origin?: Vec3 }
    | { kind: 'path'; points: Vec3[]; count: number; closed?: boolean; align?: boolean }
    | { kind: 'points'; points: Vec3[] };

export type FieldPrototype = ({ model: string } | { mesh: string; material: string }) & {
    weight?: number;
    yaw?: number;
    scale?: Vec3;
};

/** All masks intersect. A tile repeats on the source grid with '#' occupied.
 * Disk and box bounds include their edges, in local XZ after jitter. */
export type FieldMask = { exclude?: boolean } & (
    | { kind: 'tile'; rows: string[] }
    | { kind: 'box'; min: Pair; max: Pair }
    | { kind: 'disk'; center: Pair; radius: number }
    | { kind: 'chance'; density: number }
);

/** Additive Y displacement at local XZ. The map's first row starts at origin
 * and its final sample ends at origin + size. Extend edges outside the map. */
export type FieldHeight =
    | { kind: 'noise'; frequency: number; amplitude: number; octaves?: number }
    | { kind: 'map'; origin: Pair; size: Pair; rows: number[][] };

export type Field = {
    source: FieldSource;
    prototypes: FieldPrototype[];
    seed?: number;
    select?: FieldMask[];
    elevation?: FieldHeight;
    /** Symmetric angular and positional bounds, uniform scale factor range. */
    variation?: { yaw?: number; jitter?: Vec3; scale?: Pair };
};

export type FieldDiagnostics = {
    candidates: number;
    selected: number;
    omitted: number;
    /** Instance count in input prototype order, including zeros. */
    counts: number[];
};
