import {
    check,
    color,
    dictionary,
    failAt,
    id,
    numbers,
    only,
    reference,
    vector,
} from '../checks.ts';
import { validateRoute } from './route.ts';
import { validateLighting } from '../lighting.ts';
import { isLoop } from '../sound.ts';
import { resolvePart } from '../instances.ts';
import { validateBindings } from './bindings.ts';
import type { Project, Scene } from '../types.ts';
import type {
    Story,
    StoryAction,
    StoryCondition,
    StoryEffect,
    StoryPage,
    StoryView,
    StoryVariable,
} from './types.ts';
export type * from './types.ts';

function integer(value: number, min: number, max: number) {
    numbers(value, min, max, 'story variable range');
    check(Number.isSafeInteger(value), 'story integer');
}
function range(variable: StoryVariable, value: number) {
    integer(value, variable.min ?? 0, variable.max);
}

function view(v: StoryView, portrait = false) {
    only(v, 'position target fov focus fit' + (portrait ? '' : ' portrait'), 'story view');
    vector(v.position);
    vector(v.target);
    check(Math.hypot(...v.position.map((n, i) => n - v.target[i])) >= 0.01, 'shot direction');
    if (v.fov !== undefined) numbers(v.fov, 5, 145, 'shot fov');
    if (v.fit !== undefined) numbers(v.fit, 0.25, 4, 'shot fit');
    if (v.focus !== undefined) numbers(v.focus, 0.01, 10000, 'shot focus');
    if (v.portrait !== undefined) view(v.portrait, true);
}

function sentence(value: string, limit: number) {
    check(
        typeof value === 'string' &&
            !!value.trim() &&
            value.length <= limit &&
            !/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(value),
        'story text'
    );
}

export function validateStory(story: Story, scene: Scene, project: Project) {
    only(story, 'start pause save accent variables pages views lighting loops bindings', 'story');
    const pages = story.pages;
    const variables = story.variables ?? {};
    const names = dictionary(pages, 128, 'story pages');
    reference(story.start, pages, 'start page');
    if (story.pause !== undefined) {
        reference(story.pause, pages, 'pause page');
        check(story.start !== story.pause, 'separate pause page');
    }
    if (story.save !== undefined) id(story.save);
    if (story.accent !== undefined) color(story.accent);
    for (const key of dictionary(variables, 64, 'story variables')) {
        const v = variables[key];
        only(v, 'min max initial wrap', 'variable');
        integer(v.min ?? 0, -999999, 999999);
        range(v, v.max);
        range(v, v.initial ?? 0);
        if (v.wrap !== undefined) check(typeof v.wrap === 'boolean', 'variable wrap');
    }
    for (const key of dictionary(story.views ?? {}, 128, 'story views')) {
        view(story.views![key]);
        check(scene.camera.orthographic === undefined, 'shot requires a perspective camera');
    }
    for (const key of dictionary(story.lighting ?? {}, 32, 'lighting'))
        validateLighting(story.lighting![key], scene, project);

    function condition(values: StoryCondition) {
        const keys = dictionary(values, 64, 'condition');
        check(keys.length > 0, 'empty condition');
        for (const v of keys) {
            const variable = reference(v, variables, 'variable');
            const value = values[v];
            if (!Array.isArray(value)) range(variable, value);
            else {
                check(value.length >= 1 && value.length <= 64, 'variable choices');
                for (const n of value) range(variable, n);
            }
        }
    }

    const loops = story.loops === undefined ? {} : story.loops;
    for (const key of dictionary(loops, 16, 'story loops')) {
        const sound = reference(key, scene.sounds ?? {}, 'story loop');
        check(isLoop(sound) && !sound.autostart, 'a story loop cannot be one-shot or autostart');
        condition(loops[key]);
    }

    function effect(e: StoryEffect) {
        if (e.when !== undefined) condition(e.when);
        if (e.next !== undefined) {
            reference(e.next, pages, 'next page');
            check(e.next !== story.pause, 'open pause with the pause command');
        }
        if (e.sound !== undefined) reference(e.sound, scene.sounds ?? {}, 'sound');
        if (e.stopSound !== undefined) {
            reference(e.stopSound, scene.sounds ?? {}, 'sound');
            check(e.sound !== e.stopSound, 'conflicting sound');
        }
        for (const key of [e.sound, e.stopSound]) {
            if (key !== undefined)
                check(!Object.hasOwn(loops, key), 'sound driven by a story loop');
        }
        for (const name of dictionary(e.set ?? {}, 64, 'set'))
            range(reference(name, variables, 'variable'), e.set![name]);
        for (const name of dictionary(e.add ?? {}, 64, 'add')) {
            reference(name, variables, 'variable');
            check(!Object.hasOwn(e.set ?? {}, name), 'cannot set and add the same variable');
            integer(e.add![name], -999999, 999999);
        }
    }
    const fields = 'next set add when sound stopSound';
    function action(a: StoryAction, paused: boolean) {
        only(a, 'label at node hitMeshes radius dock command mutedLabel ' + fields, 'story action');
        sentence(a.label, 80);
        if (a.mutedLabel !== undefined) {
            check(a.command === 'mute', 'mute label');
            sentence(a.mutedLabel, 80);
        }
        if (a.node !== undefined) resolvePart(scene, project, a.node);
        if (a.hitMeshes !== undefined) {
            check(
                Array.isArray(a.hitMeshes) &&
                    a.hitMeshes.length > 0 &&
                    a.hitMeshes.length <= 8 &&
                    new Set(a.hitMeshes).size === a.hitMeshes.length,
                'touch targets'
            );
            for (const key of a.hitMeshes)
                check(
                    resolvePart(scene, project, key).part.mesh,
                    'mesh required for a touch target'
                );
        }
        if (a.at !== undefined) vector(a.at);
        if (a.at || a.node) check(!a.dock, 'world action must not be docked');
        else check(a.radius === undefined, 'radius without point');
        if (a.radius !== undefined) numbers(a.radius, 0.005, 0.5, 'action radius');
        if (a.dock !== undefined) check(['back', 'side', 'menu'].includes(a.dock), 'dock');
        if (paused)
            check(
                a.command && ['new', 'resume', 'menu', 'mute'].includes(a.command),
                'pause action'
            );
        if (a.command !== undefined) {
            check(
                ['new', 'continue', 'pause', 'resume', 'menu', 'mute'].includes(a.command),
                'story command'
            );
            if (a.command === 'new') check(a.next, 'new game destination');
            else check(!a.next && !a.add && !a.set, 'command has its own effect');
            if (a.command === 'resume') check(paused, 'resume on pause page');
            if (a.command === 'pause') check(story.pause, 'pause page required');
            if (a.command === 'continue') check(story.save, 'continue requires save');
        }
        effect(a);
    }
    function page(page: StoryPage, paused: boolean) {
        only(
            page,
            'layout align kicker title titleArt text hint view lighting transition via controller route checkpoint actions order rules',
            'story page'
        );
        if (page.layout !== undefined)
            check(['title', 'play', 'caption', 'dialog', 'end'].includes(page.layout), 'layout');
        if (page.align !== undefined)
            check(['left', 'center', 'right'].includes(page.align), 'alignment');
        for (const key of ['kicker', 'title', 'text', 'hint'] as const) {
            const value = page[key];
            if (value !== undefined)
                sentence(value, { kicker: 100, title: 140, text: 1024, hint: 240 }[key]);
        }
        if (page.titleArt !== undefined) {
            check(
                page.title && ['title', 'dialog', 'end'].includes(page.layout ?? ''),
                'title art requires a menu and title text'
            );
            reference(page.titleArt, project.textures, 'title art');
        }
        if (page.controller !== undefined) {
            check(typeof page.controller === 'boolean', 'controller flag');
            if (page.controller)
                check(scene.game && !page.view && !paused, 'controller needs a game camera');
        }
        if (page.checkpoint !== undefined)
            check(typeof page.checkpoint === 'boolean', 'checkpoint flag');
        if (page.view !== undefined) reference(page.view, story.views ?? {}, 'shot');
        if (page.lighting !== undefined) reference(page.lighting, story.lighting ?? {}, 'lighting');
        if (page.transition !== undefined) numbers(page.transition, 0, 60, 'transition');
        if (page.via !== undefined) {
            check(page.view && page.transition !== 0, 'dolly requires a view and a transition');
            vector(page.via);
        }
        const keys = dictionary(page.actions ?? {}, 24, 'actions');
        if (page.order !== undefined) {
            check(
                Array.isArray(page.order) &&
                    page.order.length === keys.length &&
                    new Set(page.order).size === keys.length &&
                    keys.every((key) => page.order!.includes(key)),
                'complete action order'
            );
        }
        for (const key of keys) {
            try {
                action(page.actions![key], paused);
            } catch (reason) {
                failAt('action.' + key, reason);
            }
        }
        if (page.route !== undefined) {
            check(
                page.controller && !page.rules && (!page.layout || page.layout === 'play'),
                'a route needs a play page with controller and no other rules'
            );
            validateRoute(page.route, scene, story, sentence, project);
        }
        if (page.rules !== undefined) {
            check(!paused && Array.isArray(page.rules) && page.rules.length <= 32, 'story rules');
            for (const r of page.rules) {
                only(r, fields + ' after cue', 'rule');
                check(
                    r.next && (r.after !== undefined || r.when || r.cue),
                    'rule needs a condition and destination'
                );
                if (r.cue !== undefined) reference(r.cue, scene.cues ?? {}, 'cue');
                if (r.after !== undefined) numbers(r.after, 0.05, 86400, 'rule time');
                effect(r);
            }
        }
        if (paused)
            check(
                !page.view &&
                    !page.lighting &&
                    Object.values(page.actions ?? {}).some(
                        (a) => a.command === 'resume' && !a.when
                    ),
                'pause needs a resume action and inherits the active view'
            );
    }
    for (const key of names) {
        try {
            page(pages[key], key === story.pause);
        } catch (reason) {
            failAt('page.' + key, reason);
        }
    }
    validateBindings(story, scene, project, condition);
}
