import { check, dictionary, numbers, only, reference, vector } from '../checks.ts';
import { isLoop } from '../sound.ts';
import { resolvePart } from '../instances.ts';
import type { Part, Project, Scene } from '../types.ts';
import type { Story, StoryRoute } from './types.ts';

export function validateRoute(
    route: StoryRoute,
    scene: Scene,
    story: Story,
    sentence: (text: string, length: number) => void,
    project: Project
) {
    only(
        route,
        'stops finish seconds timeout impactSeconds pickups completed remaining collected roads slow startAt express transfer',
        'route'
    );
    const destination = (page: string) => {
        reference(page, story.pages, 'route destination');
        check(page !== story.pause, 'route destination cannot be a pause');
    };
    destination(route.finish);
    const timed = route.seconds !== undefined;
    if (timed) numbers(route.seconds!, 0.1, 86400, 'route time');
    if (route.timeout !== undefined) destination(route.timeout);
    check(timed === (route.timeout !== undefined), 'timed routes require a timeout page');
    if (route.slow !== undefined) sentence(route.slow, 36);
    if (route.impactSeconds !== undefined) {
        check(timed && scene.game?.mode === 'drive', 'impact penalty needs a timed drive');
        numbers(route.impactSeconds, 0, 60, 'impact penalty');
    }
    const outputs = new Set<string>();
    for (const key of [route.collected, route.completed, route.remaining, route.express?.result]) {
        if (key === undefined) continue;
        const v = reference(key, story.variables ?? {}, 'route variable');
        check(
            (v.min ?? 0) <= 0 && v.max >= 0 && !outputs.has(key),
            'use distinct nonnegative route counters'
        );
        outputs.add(key);
    }
    check(
        (route.collected === undefined || route.pickups !== undefined) &&
            (route.remaining === undefined || timed),
        'route result without its source'
    );
    const resolve = (node: string) => {
        const part = reference(node, scene.nodes, 'route node');
        check(node !== scene.game?.player && !part.repeat, 'a stop needs an individual target');
        return part;
    };
    const controlled = (nodes: Set<string>) =>
        scene.clips?.some((clip) => project.clips[clip].tracks.some((t) => nodes.has(t.node))) ||
        (Array.isArray(story.bindings) &&
            story.bindings.some(
                (b) => typeof b?.node === 'string' && nodes.has(b.node.split('/')[0])
            ));
    if (route.startAt !== undefined) {
        const part = resolve(route.startAt);
        check(
            !part.parent &&
                !part.body &&
                !part.motion &&
                !part.aim &&
                !part.ik &&
                !controlled(new Set([route.startAt])),
            'use a fixed root route start'
        );
    }
    const effect = (e: { sound?: string; seconds?: number; radius?: number }) => {
        if (e.sound !== undefined) {
            const sound = reference(e.sound, scene.sounds ?? {}, 'route sound');
            check(!isLoop(sound) && !sound.autostart, 'use a one-shot route sound');
        }
        if (e.radius !== undefined) numbers(e.radius, 0.05, 1000, 'zone radius');
        if (e.seconds !== undefined) {
            check(timed, 'time bonus needs a timer');
            numbers(e.seconds, 0, 3600, 'time bonus');
        }
    };
    if (route.express !== undefined) {
        const e = route.express;
        only(e, 'label radius seconds sound result', 'express');
        sentence(e.label, 36);
        check(!e.label.includes('\n') && e.radius !== undefined, 'express label and radius');
        effect(e);
    }
    const prop = new Set<string>();
    const anchor = (path: string) => {
        resolvePart(scene, project, path);
        check(!prop.has(path.split('/')[0]), 'transfer anchor on moving prop');
    };
    if (route.transfer !== undefined) {
        const t = route.transfer;
        only(t, 'node from duration height', 'transfer');
        check(!resolve(t.node).parent, 'use a root transfer prop');
        numbers(t.duration, 0.01, 10, 'transfer duration');
        numbers(t.height, 0, 1000, 'transfer height');
        // The route owns the root pose. Children can move locally (wings,
        // ribbons) but even hidden descendants must not carry colliders.
        const models = new Set<string>();
        const visual = (part: Part) => {
            check(
                !part.body && !part.aim && !part.ik && !part.fabric,
                'use a transfer prop without physics or constraints'
            );
            if (part.model) models.add(part.model);
        };
        for (const [id, part] of Object.entries(scene.nodes)) {
            let root = id;
            while (scene.nodes[root].parent) root = scene.nodes[root].parent!;
            if (root !== t.node) continue;
            prop.add(id);
            if (id === t.node) check(!part.motion, 'use a stationary transfer root');
            visual(part);
        }
        for (const name of models) {
            const model = project.models[name];
            check(!model.clips?.length, 'animated transfer prop');
            for (const part of Object.values(model.nodes)) visual(part);
        }
        check(!controlled(prop) && !prop.has(route.startAt ?? ''), 'conflicting transfer prop');
        anchor(t.from);
    }
    check(
        Array.isArray(route.stops) && route.stops.length >= 1 && route.stops.length <= 64,
        'route stop count'
    );
    const targets = new Set<string>();
    for (const stop of route.stops) {
        only(
            stop,
            'node label radius maxSpeed hold sound seconds recipient set setOnArrival',
            'route stop'
        );
        resolve(stop.node);
        check(!prop.has(stop.node), 'transfer prop cannot be a stop');
        targets.add(stop.node);
        if (stop.recipient !== undefined) {
            check(route.transfer, 'recipient needs a transfer');
            anchor(stop.recipient);
        }
        check(
            stop.setOnArrival === undefined || stop.recipient !== undefined,
            'arrival needs a recipient'
        );
        for (const values of [stop.set, stop.setOnArrival]) {
            if (values === undefined) continue;
            for (const name of dictionary(values, 64, 'stop set')) {
                const v = reference(name, story.variables ?? {}, 'stop variable');
                check(!outputs.has(name), 'stop cannot overwrite a route result');
                numbers(values[name], v.min ?? 0, v.max, 'stop variable range');
                check(Number.isSafeInteger(values[name]), 'stop integer');
            }
        }
        sentence(stop.label, 56);
        check(!stop.label.includes('\n'), 'one-line destination');
        if (stop.maxSpeed !== undefined) numbers(stop.maxSpeed, 0.01, 1000, 'stop speed');
        if (stop.hold !== undefined) numbers(stop.hold, 0, 60, 'stop time');
        effect(stop);
    }
    check(
        !route.transfer || route.stops.some((stop) => stop.recipient),
        'transfer needs a recipient'
    );
    const p = route.pickups;
    if (p !== undefined) {
        only(p, 'nodes radius seconds sound onMap', 'pickups');
        if (p.onMap !== undefined)
            check(
                typeof p.onMap === 'boolean' && (!p.onMap || route.roads !== undefined),
                'pickup map requires roads'
            );
        check(
            Array.isArray(p.nodes) && p.nodes.length >= 1 && p.nodes.length <= 128,
            'pickup count'
        );
        for (const id of p.nodes) {
            const part = resolve(id);
            check(
                !targets.has(id) && !prop.has(id) && !part.body,
                'use distinct pickups without a body'
            );
            targets.add(id);
        }
        effect(p);
    }
    if (route.roads !== undefined) {
        check(
            Array.isArray(route.roads) && route.roads.length >= 1 && route.roads.length <= 64,
            'road count'
        );
        let points = 0;
        for (const road of route.roads) {
            check(Array.isArray(road) && road.length >= 2, 'roads have two or more points');
            points += road.length;
            check(points <= 512, 'map point budget');
            for (const position of road) vector(position, 2);
        }
    }
}
