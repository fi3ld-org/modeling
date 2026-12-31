import { check } from '../checks.ts';
import type { BuiltPart, Channel, CompiledProject, Stage } from '../compile.ts';
import type { Motion, Vec3 } from '../types.ts';
import { motionKeys, type Wave } from './motionKeys.ts';
import type { ClothWriter } from './cloth.ts';

// Geometry.create installs a Basis. Node3D reads its YXZ Euler decomposition
// once when binding motion. An authored rotation channel instead sets Euler
// angles directly each frame and bypasses this decomposition.
function restRotation([x, y, z]: Vec3): Vec3 {
    if (y === 0 && z === 0) return [x, 0, 0];
    const s = Math.sin(Math.fround(x));
    if (Math.abs(Math.fround(s)) === 1)
        return [(Math.sign(s) * Math.PI) / 2, y - Math.sign(s) * z, 0];
    const flip = Math.cos(Math.fround(x)) < 0 ? Math.PI : 0;
    return [Math.asin(s), y + flip, z + flip];
}

function rest(node: BuiltPart, property: Motion['property']): Vec3 {
    if (property === 'scale') return node.scale ?? [1, 1, 1];
    if (property === 'rotation') return restRotation(node.rotation ?? [0, 0, 0]);
    return node.position ?? [0, 0, 0];
}

/** Combine every visible local property on the same clock before converting
 * Euler samples to quaternions. The original bind transforms are untouched. */
export function bakeMotion(
    stage: Stage,
    ids: Map<string, number>,
    materials: CompiledProject['materials'],
    duration: number,
    rate: number,
    cloth?: ClothWriter
): Stage {
    check(!stage.game, 'glTF motion cannot bake a game controller');
    check(!Object.keys(stage.cues ?? {}).length, 'glTF motion cannot bake cues');
    const { follow, chase, smoothing } = stage.camera;
    check(!follow && !chase && !smoothing, 'glTF motion needs an independent unsmoothed camera');
    const sources = new Map<string, Map<Channel['property'], Channel>>();
    for (const track of stage.channels) {
        const tracks = sources.get(track.node) ?? new Map<Channel['property'], Channel>();
        tracks.set(track.property, track);
        sources.set(track.node, tracks);
    }

    // Count each unique float32 sampler once. The existing camera rotation
    // sampler has its own cap. Never expand one curve per repeated model.
    let remaining = 1_048_576;
    function reserve(count: number) {
        remaining -= count;
        check(remaining >= 0, 'glTF motion sample budget, lower sampleRate or motionDuration');
    }
    const curves = new Map<Channel['keys'], number>();
    const cache = new Map<string, Channel>();
    const channels: Channel[] = [];
    function add(node: BuiltPart, property: Channel['property'], waves: Wave[]) {
        const source = sources.get(node.id)?.get(property);
        if (source && !curves.has(source.keys)) curves.set(source.keys, curves.size);
        const phase = waves.some((m) => m.phase) ? (node.phaseIndex ?? 0) : 0;
        const base =
            !source && property !== 'target' && property !== 'weights'
                ? rest(node, property)
                : undefined;
        const key = JSON.stringify([
            property,
            base,
            phase,
            waves,
            source && [curves.get(source.keys), source.duration, source.loop, source.interpolation],
        ]);
        let track = cache.get(key);
        if (!track) {
            track = motionKeys(
                { node: node.id, property, source, rest: base, waves, phase },
                { duration, rate, reserve }
            );
            cache.set(key, track);
        }
        channels.push({ ...track, node: node.id });
    }
    for (const node of stage.nodes) {
        if (!ids.has(node.id)) continue;
        check(!node.aim && !node.ik, 'glTF motion cannot bake aim or IK on ' + node.id);
        check(
            (!node.fabric || cloth?.has(node.id)) && (!node.body || node.body.kind === 'static'),
            'glTF motion cannot bake fabric or physics on ' +
                node.id +
                (node.fabric && !cloth?.has(node.id)
                    ? '. Supply recorded cloth or use --bake-cloth with Godot.'
                    : '')
        );
        check(
            !node.material || !materials[node.material].water,
            'glTF motion cannot bake shader water on ' + node.id
        );
        const properties = new Map<Channel['property'], Wave[]>();
        for (const property of sources.get(node.id)?.keys() ?? []) properties.set(property, []);
        for (const m of node.motion ?? []) {
            check(
                m.wave !== 'pose' && !m.driver,
                'glTF motion cannot bake controller input on ' + node.id
            );
            const waves = properties.get(m.property) ?? [];
            waves.push(m);
            properties.set(m.property, waves);
        }
        for (const [property, waves] of properties) add(node, property, waves);
    }
    for (const property of sources.get('camera')?.keys() ?? []) add({ id: 'camera' }, property, []);
    return { ...stage, channels };
}
