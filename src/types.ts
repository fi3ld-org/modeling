import type { Geometry, Modifier, Point3 } from './geometry/types.ts';
import type { LevelRequest } from './levels.ts';
import type { SkinBinding } from './skin.ts';
import type { CageEdit } from './controlCage.ts';
import type { CageTopologyEdit, CageTransformEdit } from './geometry/index.ts';
import type { Stroke } from './ink.ts';
import type { Take } from './take.ts';
import type { LocalModelEdit } from './instances.ts';
import type { NurbsEdit } from './geometry/nurbsEdit.ts';
import type { SurfacePull } from './nurbsControl.ts';
import type { PackPaint } from './packPaint.ts';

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
    unlit?: boolean;
    doubleSided?: boolean;
    texture?: string;
    uvScale?: number;
    water?: { depth: string; foam: string; amplitude: number; frequency: number; speed: number };
};
export type Texture = {
    kind: 'grain' | 'ridges' | 'tiles' | 'marble' | 'clouds';
    colors: [string, string];
    strokes?: Stroke[];
    seed?: number;
    frequency?: number;
    size?: number;
};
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
          driver?: 'travel' | 'stride';
          period: number;
          phase?: number;
          delay?: number;
      }
    | { wave: 'pose'; driver: 'airborne' | 'steer' | 'speed' }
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
    light?: { color: string; energy: number; range: number };
    hidden?: boolean;
};
export type Model = { nodes: Record<string, Part>; clips?: string[] };
export type Camera = {
    position: Vec3;
    target: Vec3;
    fov?: number;
    follow?: string;
    chase?: boolean;
    smoothing?: number;
    orthographic?: number;
};
export type Environment = {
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
export type Game = {
    player: string;
    mode: 'sail' | 'walk' | 'fly';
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
export type Scene = Model & {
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
    skins?: Record<string, SkinBinding>;
    takes?: Record<string, Take>;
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
    | { op: 'removeStroke'; id: string; index: number }
    | { op: 'put' | 'remove'; collection: Collection; id: string; value?: unknown }
    | {
          op: 'scene';
          id: string;
          value?: Partial<SceneSettings>;
          remove?: Exclude<keyof SceneSettings, 'camera'>[];
      }
    | { op: 'model'; id: string; value?: Pick<Model, 'clips'>; remove?: 'clips'[] }
    | { op: 'cue'; scene: string; id: string; value: Cue }
    | { op: 'removeCue'; scene: string; id: string }
    | { op: 'node' | 'removeNode'; scene?: string; model?: string; id: string; value?: Part }
    | { op: 'copyMesh'; id: string; from: string }
    | { op: 'morph'; scene?: string; model?: string; id: string; value: Morph }
    | { op: 'removeMorph'; scene?: string; model?: string; id: string }
    | { op: 'transform'; scene?: string; model?: string; id: string; value: Transform }
    | { op: 'modifier'; id: string; index?: number; value: Modifier }
    | { op: 'removeModifier'; id: string; index: number }
    | { op: 'levels'; id: string; value: LevelRequest[] }
    | { op: 'removeLevels'; id: string }
    | { op: 'skin'; id: string; value: SkinBinding }
    | { op: 'removeSkin'; id: string }
    | { op: 'paint'; id: string; vertices: number[]; weights?: [number, number][] }
    | { op: 'enter'; id: string };
