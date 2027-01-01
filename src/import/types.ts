import type { Edit, Vec3 } from '../types.ts';

export type GlbImage = {
    index: number;
    bytes: Uint8Array;
    mimeType: 'image/png' | 'image/jpeg';
    /** Return exactly size × size RGBA8 pixels, top row first. */
    size: number;
};
export type ImportGlbOptions = {
    id: string;
    scene?: number;
    /** Subset of top-level node indices to include, in source scene order. */
    roots?: number[];
    animation?: number | 'none';
    /** Additional takes saved as independent clip resources, never autoplayed. */
    extraAnimations?: number[];
    /** glTF has no standard loop bit. Set it explicitly for cyclic clips. */
    loop?: boolean;
    /** Scale the longest world-space dimension to this length. */
    fit?: number;
    origin?: 'source' | 'center' | 'floor';
    /** Opt in to attribute-aware simplification over unique mesh primitives. */
    maxTriangles?: number;
    maxError?: number;
    textures?: 'require' | 'omit';
    /** 1024 and above keep original PNG/JPEG bytes and cap the player's longest edge. */
    size?: import('../image.ts').ImageSize;
    credit?: string;
    decodeImage?: (image: GlbImage) => Uint8Array | Promise<Uint8Array>;
};
export type ImportGlbReport = {
    scene: number;
    clip?: string;
    extraClips?: string[];
    nodes: number;
    meshes: number;
    materials: number;
    textures: number;
    vertices: number;
    triangles: number;
    sourceTriangles: number;
    bounds: { min: Vec3; max: Vec3 };
    scale: number;
    bytes: number;
    warnings: string[];
};
export type ImportedGlb = { edits: Edit[]; model: string; report: ImportGlbReport };
export type Warn = (warning: string) => void;
