export const labs = [
    'modeling',
    'materials',
    'optics',
    'animation',
    'physics',
    'rendering',
    'game',
    'simulation',
] as const;
export type Lab = (typeof labs)[number];
