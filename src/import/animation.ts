import { check } from '../checks.ts';
import { keys } from './curves.ts';
import { array, at, index, object, optional } from './reader.ts';
import type { Clip, Track } from '../types.ts';
import type { Glb } from './reader.ts';
import type { Streams } from './accessors.ts';
import type { Graph } from './transforms.ts';
import type { Defaults } from './rest.ts';
import type { ImportGlbOptions, Warn } from './types.ts';

type Charge = (n: number) => void;

/** glTF takes share the rig and the converted-key budget. Applying all
 * of them to the model at once would create conflicting writers. */
export function animations(
    doc: Glb,
    graph: Graph,
    streams: Streams,
    options: ImportGlbOptions,
    warn: Warn,
    defaults: Defaults
) {
    const table = doc.list('animations', 128);
    let budget = 250000;
    function charge(n: number) {
        check((budget -= n) >= 0, 'GLB animation key budget across all selected takes');
    }
    function load(index: number | 'none', alternate = false) {
        const value: Clip =
            index === 'none'
                ? { tracks: [], duration: 1 }
                : selectedAnimation(
                      doc,
                      graph,
                      streams,
                      at(table, index, 'animation'),
                      warn,
                      defaults,
                      charge
                  );
        const poseOnly = !alternate && !value.tracks.length;
        if (poseOnly) value.duration = 1;
        if (defaults.size) applyDefaults(value, defaults, warn, charge);
        if (!value.tracks.length) return;
        return { name: options.id + (poseOnly ? '_pose' : '_clip' + index), value };
    }
    const selected = options.animation ?? (table.length ? 0 : 'none');
    if (selected === 'none' && table.length)
        warn(
            options.extraAnimations?.length
                ? 'No take was selected for autoplay.'
                : 'Animations were omitted by request.'
        );
    else if (table.length > 1)
        warn('Selected animation ' + selected + ' of ' + table.length + ' (zero-based).');
    const clip = load(selected);
    const extras = (options.extraAnimations ?? []).map((index) => {
        const extra = load(index, true);
        check(extra, 'GLB extra animation has no playable channels');
        return extra;
    });
    return { clip, extras };
}

function applyDefaults(value: Clip, defaults: Defaults, warn: Warn, charge: Charge) {
    const active = new Set(value.tracks.map((t) => t.node + '.' + t.property));
    // At playback glTF only replaces channels named by a take. The
    // other components must still show the author's presentation pose.
    for (const [node, pose] of defaults)
        for (const property of ['position', 'rotation'] as const) {
            const v = pose[property];
            if (v && !active.has(node + '.' + property)) {
                check(value.tracks.length < 256, 'GLB pose and clip exceed 256 tracks');
                charge(5);
                value.tracks.push({ node, property, interpolation: 'step', keys: [[0, ...v]] });
            }
        }
    if (value.tracks.length > active.size)
        warn('Unanimated joint transforms from the initial pose were retained as constant keys.');
}

function selectedAnimation(
    doc: Glb,
    graph: Graph,
    streams: Streams,
    clip: Record<string, unknown>,
    warn: Warn,
    defaults: Defaults,
    charge: Charge
): Clip {
    const samplers = array(clip.samplers, 256, 'animation samplers');
    const channels = array(clip.channels, 256, 'animation channels');
    const nodes = doc.list('nodes', 4096);
    const value: Clip = { tracks: [], duration: 0.001 };
    const bindings = new Set<string>();
    for (const entry of channels) {
        const c = object(entry, 'animation channel');
        const target = object(c.target, 'animation target');
        const visit = graph.visits.get(index(nodes, target.node, 'animation node'));
        if (!visit) {
            warn('Animation channels outside the selected scene were skipped.');
            continue;
        }
        const path = target.path;
        check(
            path === 'rotation' || path === 'scale' || path === 'translation' || path === 'weights',
            'GLB unsupported animation path'
        );
        check(
            path === 'weights' || visit.source.matrix === undefined,
            'GLB animation cannot target a matrix transform'
        );
        const sampler = at(samplers, c.sampler, 'animation sampler');
        const method = optional(sampler.interpolation, 'LINEAR');
        check(
            method === 'LINEAR' || method === 'STEP' || method === 'CUBICSPLINE',
            'GLB animation interpolation'
        );
        const count = streams.count(sampler.input);
        check(count <= 2048, 'GLB animation exceeds 2048 source keys');
        const times = streams.values(sampler.input, 'SCALAR');
        check(
            times.every((t, i) => t >= 0 && t <= 86400 && (i === 0 || t > times[i - 1])),
            'GLB animation times must increase over 0..86400 seconds'
        );
        value.duration = Math.max(value.duration, times[times.length - 1]);
        const property = path === 'translation' ? 'position' : path;
        const names = property === 'weights' ? visit.draws : [visit.name];
        const width =
            property === 'weights'
                ? graph.nodes[names[0]]?.morph?.targets.length
                : property === 'rotation'
                  ? 4
                  : 3;
        check(width && names.length, 'GLB shape animation needs a mesh with morph targets');
        const records = count * (method === 'CUBICSPLINE' ? 3 : 1);
        const values =
            property === 'weights'
                ? streams.values(sampler.output, 'SCALAR', 'float', records * width)
                : streams.values(
                      sampler.output,
                      property === 'rotation' ? 'VEC4' : 'VEC3',
                      property === 'rotation' ? 'quaternion' : 'float',
                      records
                  );
        const frames = keys({ visit, property, times, values, width, method }, (n) => {
            charge(n * names.length);
        });
        if (method === 'CUBICSPLINE' || (method === 'LINEAR' && property === 'rotation'))
            warn('Quaternion and cubic channels were sampled into editable linear keys.');
        for (const node of names) {
            const key = node + '.' + property;
            check(
                !bindings.has(key) && bindings.size < 256,
                'GLB duplicate or excessive animation channels'
            );
            bindings.add(key);
            if (property === 'scale') {
                const bind = visit.part.scale ?? [1, 1, 1];
                const tolerance = defaults.has(node) ? 0.0001 : 0.00001;
                // A static exporter often writes three unit scales on every
                // joint every frame. Do not turn roundoff into animated scale.
                if (
                    frames.every((row) =>
                        bind.every((s, i) => Math.abs(row[i + 1] - s) < tolerance * s)
                    ) &&
                    (method !== 'CUBICSPLINE' ||
                        values.every((x, i) => Math.floor(i / 3) % 3 === 1 || x === 0))
                ) {
                    warn(
                        'Constant scale channels matching the bind pose were folded into the node transforms.'
                    );
                    continue;
                }
            }
            value.tracks.push({
                node,
                property,
                keys: frames,
                interpolation: method === 'STEP' ? 'step' : 'linear',
            } as Track);
        }
    }
    check(
        bindings.size,
        'GLB no animation channels apply to the selected scene. Choose another animation or animation: none'
    );
    return value;
}
