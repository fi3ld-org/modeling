export type RasterMaps = {
    size: number;
    credit: string;
    base: Uint8Array;
    orm: Uint8Array;
    normal: Uint8Array;
    height?: Uint8Array;
};

/** Unpadded base64url chunks of either raw planes or fixed 4×4 blocks. */
export type Raster = {
    size: number;
    credit: string;
    mode: 'lossless' | 'compact';
    height: boolean;
    data: string[];
};

export type RasterOptions = { mode?: Raster['mode'] | 'auto'; maxBytes?: number };
