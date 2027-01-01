import type { Lighting } from '../lighting.ts';
import type { Vec3 } from '../types.ts';

/** Small, bounded integer facts shared by pages in a scene. */
export type StoryVariable = { min?: number; max: number; initial?: number; wrap?: boolean };
/** Keys must all match. Each list means any one of these values. */
export type StoryCondition = Record<string, number | number[]>;
export type StoryShot = { position: Vec3; target: Vec3; fov?: number; focus?: number };
export type StoryView = StoryShot & {
    /** Minimum visible aspect. Widen the lens on narrower screens. */
    fit?: number;
    portrait?: StoryShot & { fit?: number };
};
export type StoryBinding =
    | { node: string; visible: StoryCondition }
    | {
          node: string;
          variable: string;
          property: 'rotation' | 'position';
          /** Per unit, relative to the authored local pose. Angles in radians. */
          step: Vec3;
          seconds?: number;
      }
    | {
          /** An instance of a model. Index 0 is the first clip. */
          node: string;
          variable: string;
          clips: string[];
          seconds?: number;
      };
export type StoryEffect = {
    next?: string;
    set?: Record<string, number>;
    add?: Record<string, number>;
    sound?: string;
    stopSound?: string;
    when?: StoryCondition;
};
export type StoryRule = StoryEffect & { next: string; after?: number; cue?: string };
export type StoryAction = StoryEffect & {
    label: string;
    /** A point in world space, or local to the node when both are given. */
    at?: Vec3;
    node?: string;
    /** Extra touch surfaces in the scene. The regular button or marker remains accessible. */
    hitMeshes?: string[];
    /** Hit radius as a fraction of viewport height. */
    radius?: number;
    dock?: 'back' | 'side' | 'menu';
    command?: 'new' | 'continue' | 'pause' | 'resume' | 'menu' | 'mute';
    mutedLabel?: string;
};
export type StoryPage = {
    layout?: 'title' | 'play' | 'caption' | 'dialog' | 'end';
    align?: 'left' | 'center' | 'right';
    kicker?: string;
    title?: string;
    text?: string;
    hint?: string;
    view?: string;
    lighting?: string;
    /** Time to blend into this page's camera and lighting. */
    transition?: number;
    /** World-space control point for a quadratic dolly into this page's view. */
    via?: Vec3;
    /** Forward non-UI input to the live walk, fly or sail controller. */
    controller?: boolean;
    /** Opt transient cutaways out of human save points. */
    checkpoint?: boolean;
    actions?: Record<string, StoryAction>;
    /** All action IDs in display and keyboard order. Object keys may be reordered on save. */
    order?: string[];
    rules?: StoryRule[];
};
/** Authored game presentation and interaction, independent of editor UI. */
export type Story = {
    start: string;
    pause?: string;
    /** Optional local checkpoint compatibility key. Change it for a new puzzle. */
    save?: string;
    accent?: string;
    variables?: Record<string, StoryVariable>;
    pages: Record<string, StoryPage>;
    views?: Record<string, StoryView>;
    lighting?: Record<string, Lighting>;
    /** One condition per looping sound. Recomputed on continue and menu. */
    loops?: Record<string, StoryCondition>;
    bindings?: StoryBinding[];
};
