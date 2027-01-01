import { check, numbers, only, reference, vector } from '../checks.ts';
import type { Channel } from '../compile.ts';
import { resolvePart } from '../instances.ts';
import type { Project, Scene } from '../types.ts';
import type { Story, StoryCondition } from './types.ts';

export function validateBindings(
    story: Story,
    scene: Scene,
    project: Project,
    condition: (values: StoryCondition) => void
) {
    if (story.bindings === undefined) return;
    check(Array.isArray(story.bindings) && story.bindings.length <= 256, 'story bindings');
    const properties = new Set<string>();
    const unique = (key: string) => {
        check(!properties.has(key), 'conflicting story bindings');
        properties.add(key);
    };
    let keys = 0,
        tracks = 0;
    for (const binding of story.bindings) {
        only(binding, 'node variable visible property step seconds clips', 'story binding');
        const { part, model, name } = resolvePart(scene, project, binding.node);
        const target = binding.node + '.';
        if ('visible' in binding) {
            only(binding, 'node visible', 'visibility binding');
            unique(target + 'visible');
            condition(binding.visible);
            continue;
        }
        const v = reference(binding.variable, story.variables ?? {}, 'binding variable');
        if (binding.seconds !== undefined) numbers(binding.seconds, 0, 60, 'binding time');
        if ('clips' in binding) {
            only(binding, 'node variable clips seconds', 'motion binding');
            unique(target + 'clips');
            check(part.model, 'clip binding needs a model instance');
            const source = project.models[part.model];
            const clips = binding.clips;
            check(
                Array.isArray(clips) &&
                    clips.length >= 1 &&
                    clips.length <= 13 &&
                    (v.min ?? 0) === 0 &&
                    v.max === clips.length - 1,
                'clip variable must index the clip list'
            );
            const union = new Set<string>();
            for (const clipId of clips) {
                const channels = new Set<string>();
                const clip = reference(clipId, project.clips, 'story clip');
                check(clip.tracks.length, 'empty story clip');
                for (const t of clip.tracks) {
                    const node = reference(t.node, source.nodes, 'clip target');
                    check(
                        !node.repeat && !node.body && t.property !== 'target',
                        'story track target'
                    );
                    if (t.property === 'weights')
                        check(
                            node.morph && node.morph.targets.length === t.keys[0].length - 1,
                            'story shape weights'
                        );
                    const key = binding.node + '/' + t.node + '.' + t.property;
                    check(!channels.has(key), 'overlapping story tracks');
                    channels.add(key);
                    union.add(key);
                    tracks++;
                    keys += t.keys.length;
                    check(tracks <= 4096 && keys <= 65536, 'story animation budget');
                }
            }
            for (const key of union) unique(key);
        } else {
            only(binding, 'node variable property step seconds', 'transform binding');
            check(
                binding.property === 'position' || binding.property === 'rotation',
                'binding property'
            );
            unique(target + binding.property);
            vector(binding.step);
            const limit = Math.max(Math.abs(v.min ?? 0), Math.abs(v.max));
            check(
                binding.step.every((d: number) => Math.abs(d) * limit <= 10000),
                'binding travel'
            );
            check(
                !part.body &&
                    !part.ik &&
                    !(part.aim && binding.property === 'rotation') &&
                    binding.node !== scene.game?.player &&
                    !model.clips?.some((cid) =>
                        project.clips[cid].tracks.some(
                            (t) => t.node === name && t.property === binding.property
                        )
                    ),
                'binding conflicts with controller or track'
            );
        }
    }
}

/** Build only selected libraries. Each mixer owns its channels instead of
 * layering a second animation on top of the model's default one. */
export function compileMixers(story: Story | undefined, project: Project, channels: Channel[]) {
    const mixers: Record<string, Channel[][]> = {};
    const owned = new Set<string>();
    let keys = 0;
    for (const b of story?.bindings ?? []) {
        if (!('clips' in b)) continue;
        mixers[b.node] = b.clips.map((id) => {
            const clip = project.clips[id];
            return clip.tracks.map((track) => {
                const node = b.node + '/' + track.node;
                owned.add(node + '.' + track.property);
                keys += track.keys.length;
                return { ...track, node, duration: clip.duration, loop: clip.loop ?? false };
            });
        });
    }
    if (!owned.size) return { channels };
    const rest = channels.filter((t) => !owned.has(t.node + '.' + t.property));
    for (const t of rest) keys += t.keys.length;
    check(keys <= 65536, 'expanded clip budget');
    return { mixers, channels: rest };
}
