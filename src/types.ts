import type { Geometry, Modifier, Point3 } from './geometry/types.ts';
import type { LevelRequest } from './levels.ts';
import type { SkinDefinition } from './skin.ts';
import type { CageEdit } from './controlCage.ts';
import type { CageTopologyEdit, CageTransformEdit, QuadOptions } from './geometry/index.ts';
import type { Stroke } from './ink.ts';
import type { Take } from './take.ts';
import type { LocalModelEdit } from './instances.ts';
import type { NurbsEdit } from './geometry/nurbsEdit.ts';
import type { SurfacePull } from './nurbsControl.ts';
import type { PackPaint } from './packPaint.ts';
import type { Finish } from './pbr/index.ts';
import type { Raster } from './pbr/raster/index.ts';
import type { PhotoSource } from './pbr/photoSource.ts';
import type { WrapOptions } from './pbr/wrap/index.ts';
import type { Fabric } from './fabric.ts';
import type { Film } from './film.ts';
import type { Generator } from './generators.ts';
import type { SculptLayerInput } from './geometry/types.ts';

export type Vec3 = Point3;
export type Transform = { position?: Vec3; rotation?: Vec3; scale?: Vec3 };
export type Solid = {
    kind: 'solid';
    operation: 'union' | 'subtract' | 'intersect' | 'hull';
    pieces: Array<Transform & { mesh: string }>;
    simplify?: number;
    crease?: number;
};
export type Material = {
    color: string;
    metallic?: number;
    roughness?: number;
    emission?: string;
    energy?: number;
    opacity?: number;
    /** Coverage mask, useful for printed cut-outs. */
    alphaCutoff?: number;
    castShadow?: boolean;
    /** Fraction of incident light transmitted by the dielectric part. Separate from coverage. */
    transmission?: number;
    /** Index of refraction for a transmitting material. Air is 1. */
    ior?: number;
    unlit?: boolean;
    doubleSided?: boolean;
    texture?: string;
    uvScale?: number;
    normalScale?: number;
    heightScale?: number;
    coat?: number;
    coatRoughness?: number;
    water?: {
        depth: string;
        foam: string;
        amplitude: number;
        frequency: number;
        speed: number;
        /** Optional screen-space reflection strength and maximum world trace distance. */
        reflection?: number;
        reach?: number;
        /** Blend the edges on a UV-mapped surface into a distant seascape. */
        edgeFade?: number;
    };
};
export type Pattern = {
    kind: 'grain' | 'ridges' | 'tiles' | 'marble' | 'clouds';
    frequency?: number;
};
export type Texture = (
    | ((Pattern | { kind: 'finish'; finish: Finish }) & {
          colors: [string, string];
          seed?: number;
          size?: number;
      })
    | import('./image.ts').ImageSource
    | ({ kind: 'raster' } & Raster)
    | ({ kind: 'print' } & import('./print.ts').PrintSource)
    | ({ kind: 'photo' } & PhotoSource)
    | { kind: 'wrap'; mesh: string; source: string; size: number; options?: WrapOptions }
) & { strokes?: Stroke[] };
export type WrapTexture = Extract<Texture, { kind: 'wrap' }>;
export type VectorTrack = {
    node: string;
    property: 'position' | 'rotation' | 'scale' | 'target';
    interpolation?: 'step' | 'linear' | 'smooth' | 'cubic';
    keys: Array<[seconds: number, x: number, y: number, z: number]>;
};
/** One weight per target in the local part's authored order. */
export type WeightTrack = {
    node: string;
    property: 'weights';
    interpolation?: 'step' | 'linear' | 'smooth';
    keys: Array<[seconds: number, ...weights: number[]]>;
};
export type Track = VectorTrack | WeightTrack;
/** Each target is a mesh recipe in the same file. The base keeps the remaining weight. */
export type Morph = { targets: string[]; weights?: number[] };
export type Clip = { duration: number; loop?: boolean; tracks: Track[] };
export type Repeat =
    | { kind: 'line'; count: number; step: Vec3; rotation?: Vec3 }
    | {
          kind: 'radial';
          count: number;
          radius: number;
          start?: number;
          arc?: number;
          orient?: boolean;
      }
    | { kind: 'scatter'; count: number; extent: Vec3; seed: number; scale?: number; yaw?: number };
export type Body = {
    kind: 'static' | 'rigid' | 'moving';
    shape: 'box' | 'sphere' | 'capsule' | 'convex';
    size?: Vec3;
    mass?: number;
    bounce?: number;
    friction?: number;
    velocity?: Vec3;
};
export type Motion = {
    property: 'position' | 'rotation' | 'scale';
    amount: Vec3;
} & (
    | {
          wave: 'sin' | 'spin' | 'pulse';
          driver?: 'travel' | 'stride' | 'odometer';
          period: number;
          phase?: number;
          delay?: number;
      }
    | {
          wave: 'pose';
          driver: 'airborne' | 'steer' | 'speed' | 'slide' | 'boost' | 'impact' | 'brake';
      }
);
export type Part = Transform & {
    parent?: string;
    mesh?: string;
    material?: string;
    model?: string;
    repeat?: Repeat;
    body?: Body;
    motion?: Motion[];
    aim?: { target: string; yawOnly?: boolean };
    ik?: { joint: string; tip: string; target: string; pole: string };
    /** One local node per influence, in the order of the mesh's binding. */
    joints?: string[];
    morph?: Morph;
    fabric?: Fabric;
    shaft?: import('./shaft.ts').Shaft;
    halo?: import('./shaft.ts').Halo;
    /** A spotlight points down local -Z. spot is the cone half-angle in degrees. */
    light?: {
        color: string;
        energy: number;
        range: number;
        spot?: number;
        edge?: number;
        shadows?: boolean;
        bias?: number;
        attenuation?: number;
    };
    hidden?: boolean;
};
export type Model = { nodes: Record<string, Part>; clips?: string[]; generator?: Generator };
export type Camera = {
    /** Games follow the authored shot by default. Look rotates at the eye. */
    control?: 'orbit' | 'directed' | 'look';
    obstacleRadius?: number;
    near?: number;
    far?: number;
    position: Vec3;
    target: Vec3;
    fov?: number;
    follow?: string;
    chase?: boolean;
    smoothing?: number;
    orthographic?: number;
};
export type Environment = {
    /** Shared equirectangular image, horizontal rotation in radians. */
    panorama?: string;
    skyRotation?: number;
    skyEnergy?: number;
    film?: Film;
    /** Window reflections in the sky, independent of the visible backdrop. */
    softboxes?: Array<{
        direction: Vec3;
        size: [number, number];
        color: string;
        energy: number;
        roll?: number;
    }>;
    skyFill?: number;
    exposure?: number;
    tone?: 'linear' | 'filmic' | 'aces' | 'reinhard' | 'agx';
    shadowDistance?: number;
    shadowBias?: number;
    shadowNormalBias?: number;
    shadowOpacity?: number;
    sky?: string;
    horizon?: string;
    ground?: string;
    ambient?: string;
    fill?: number;
    sun?: string;
    energy?: number;
    direction?: Vec3;
    shadows?: boolean;
    fog?: number;
    gravity?: number;
};
export type Cue = {
    sound?: string;
    stopSound?: string;
    at?: number;
    near?: string;
    radius?: number;
    key?: 'action' | 'jump';
    after?: string[];
    visible?: string[];
    repeat?: boolean;
    until?: string;
    toggle?: string[];
    delay?: number;
    show?: string[];
    hide?: string[];
    activate?: string[];
    next?: string;
    finish?: boolean;
};
/** Ground vehicle. Distances are world units and times are seconds. */
export type Drive = {
    /** Wheel separation, full steering angle in radians, lateral tire response per second. */
    wheelbase?: number;
    steerAngle?: number;
    grip?: number;
    brake?: number;
    coast?: number;
    /** Maximum inward bank in radians. A value of zero keeps the chassis upright. */
    bank?: number;
    /** Radius and height of the ground-aligned collision capsule. */
    radius?: number;
    height?: number;
    /** Extra fraction of top speed released on exiting a sustained controlled slide. */
    boost?: number;
};
export type Game = {
    player: string;
    mode: 'sail' | 'walk' | 'fly' | 'drive';
    drive?: Drive;
    speed: number;
    turn?: number;
    acceleration?: number;
    jump?: number;
    bounds?: [number, number, number, number];
    floor?: number;
    ceiling?: number;
    respawn?: number;
    cameraRelative?: boolean;
    water?: string;
};
export type Scene = Omit<Model, 'generator'> & {
    story?: import('./story/index.ts').Story;
    sounds?: Record<string, import('./sound.ts').Sound>;
    camera: Camera;
    environment?: Environment;
    game?: Game;
    cues?: Record<string, Cue>;
};
export type Project = {
    format: 'fi3ld.simulation';
    version: 1;
    entry: string;
    meshes: Record<string, Geometry | Solid>;
    levels?: Record<string, LevelRequest[]>;
    skins?: Record<string, SkinDefinition>;
    takes?: Record<string, Take>;
    panoramas?: Record<string, import('./panorama.ts').Panorama>;
    materials: Record<string, Material>;
    textures: Record<string, Texture>;
    models: Record<string, Model>;
    clips: Record<string, Clip>;
    scenes: Record<string, Scene>;
};
export type Collection = Exclude<
    keyof Project,
    'format' | 'version' | 'entry' | 'levels' | 'skins'
>;
type SceneSettings = Omit<Scene, 'nodes'>;
export type Edit =
    | PackPaint
    | LocalModelEdit
    | NurbsEdit
    | SurfacePull
    | CageEdit
    | CageTopologyEdit
    | CageTransformEdit
    | { op: 'stroke'; id: string; index?: number; value: Stroke }
    | { op: 'finish'; id: string; value: Finish }
    | { op: 'developPhoto'; id: string; options: PhotoSource['options'] }
    | { op: 'generate'; id: string; value: Generator }
    | { op: 'realize'; id: string }
    | { op: 'sculptLayer'; id: string; value: SculptLayerInput }
    | { op: 'sculptLevel'; id: string; level: number }
    | { op: 'sculptStrength'; id: string; index: number; strength: number }
    | { op: 'removeSculptLayer'; id: string; index: number }
    | { op: 'removeStroke'; id: string; index: number }
    | { op: 'put'; collection: Collection; id: string; value?: unknown; createOnly?: boolean }
    | { op: 'remove'; collection: Collection; id: string }
    | {
          op: 'scene';
          id: string;
          value?: Partial<SceneSettings>;
          remove?: Exclude<keyof SceneSettings, 'camera'>[];
      }
    | { op: 'model'; id: string; value?: Pick<Model, 'clips'>; remove?: 'clips'[] }
    | { op: 'cue'; scene: string; id: string; value: Cue }
    | { op: 'removeCue'; scene: string; id: string }
    | { op: 'node'; scene?: string; model?: string; id: string; value?: Part; createOnly?: boolean }
    | { op: 'removeNode'; scene?: string; model?: string; id: string }
    | { op: 'copyMesh'; id: string; from: string }
    | { op: 'packMesh'; id: string }
    | { op: 'quadCage'; id: string; from: string; options?: QuadOptions }
    | { op: 'morph'; scene?: string; model?: string; id: string; value: Morph }
    | { op: 'removeMorph'; scene?: string; model?: string; id: string }
    | { op: 'transform'; scene?: string; model?: string; id: string; value: Transform }
    | { op: 'modifier'; id: string; index?: number; value: Modifier }
    | { op: 'removeModifier'; id: string; index: number }
    | { op: 'levels'; id: string; value: LevelRequest[] }
    | { op: 'removeLevels'; id: string }
    | { op: 'skin'; id: string; value: SkinDefinition }
    | { op: 'removeSkin'; id: string }
    | { op: 'paint'; id: string; vertices: number[]; weights?: [number, number][] }
    | { op: 'enter'; id: string };
