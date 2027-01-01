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
/** A route is active only on its controller page. Stops can be moving.
 * A player must stay below maxSpeed inside a stop for its hold time. */
export type RouteStop = {
    node: string;
    label: string;
    radius?: number;
    maxSpeed?: number;
    hold?: number;
    /** Destination anchor for this stop's transfer. */
    recipient?: string;
    /** Assign existing story facts immediately on delivery. */
    set?: Record<string, number>;
    /** Assign recipient reactions once the prop lands, including on recovery. */
    setOnArrival?: Record<string, number>;
    sound?: string;
    seconds?: number;
};
export type StoryRoute = {
    stops: RouteStop[];
    /** Root anchor for the player's position and heading on route entry. */
    startAt?: string;
    /** Press action within this radius to skip the speed and dwell requirements. */
    express?: { label: string; radius: number; seconds?: number; sound?: string; result?: string };
    /** One reusable prop flies from an anchor to each authored recipient. */
    transfer?: { node: string; from: string; duration: number; height: number };
    finish: string;
    seconds?: number;
    timeout?: string;
    impactSeconds?: number;
    /** World X,Z center lines to display on the driving map. */
    roads?: [number, number][][];
    /** Set onMap to show remaining pickups on the optional road map. */
    pickups?: {
        nodes: string[];
        radius?: number;
        sound?: string;
        seconds?: number;
        onMap?: boolean;
    };
    /** Integer results written to existing story variables, only on exit. */
    collected?: string;
    remaining?: string;
    completed?: string;
    /** Optional localized label shown while approaching too quickly. */
    slow?: string;
};
export type StoryPage = {
    layout?: 'title' | 'play' | 'caption' | 'dialog' | 'end';
    align?: 'left' | 'center' | 'right';
    kicker?: string;
    title?: string;
    /** Optional texture for a menu heading. Title stays available to nonvisual clients. */
    titleArt?: string;
    text?: string;
    hint?: string;
    view?: string;
    lighting?: string;
    /** Time to blend into this page's camera and lighting. */
    transition?: number;
    /** World-space control point for a quadratic dolly into this page's view. */
    via?: Vec3;
    /** Forward non-UI input to the live walk, drive, fly or sail controller. */
    controller?: boolean;
    route?: StoryRoute;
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
