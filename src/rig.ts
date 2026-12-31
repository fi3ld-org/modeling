import { check, only, reference } from './checks.ts';
import type { Model, Project, Scene } from './types.ts';

/** References are local to a model. Only its inherited transform and the
 * presence of physics descendants need checking across instance boundaries.
 * Run after hierarchy, clips and the model expansion budget are validated. */
export function validateRig(model: Model, project: Project) {
    const { nodes } = model;
    const entries = Object.entries(nodes);
    if (!entries.some(([, n]) => n.aim !== undefined || n.ik !== undefined || n.model || n.joints))
        return;

    const animation = new Set<string>();
    for (const clip of model.clips ?? [])
        for (const track of project.clips[clip].tracks)
            animation.add(track.node + '.' + track.property);
    for (const [name, node] of entries)
        for (const motion of node.motion ?? []) animation.add(name + '.' + motion.property);

    function conformal(name: string) {
        const scale = nodes[name].scale;
        check(
            !animation.has(name + '.scale') &&
                (!scale || (scale[0] === scale[1] && scale[0] === scale[2])),
            'rig needs constant uniform parent scale'
        );
    }

    const game = (model as Scene).game;
    const writers = new Map<string, string>();
    const controls = new Map<string, string[]>();

    function single(name: string) {
        const n = reference(name, nodes, 'rig node');
        check(!n.repeat, 'rig references a repeated node');
        return n;
    }

    function rotate(name: string, owner: string) {
        check(
            !writers.has(name) &&
                name !== game?.player &&
                name !== game?.water &&
                !animation.has(name + '.rotation') &&
                !animation.has(name + '.scale'),
            'conflicting rig rotation or scale on ' + name
        );
        writers.set(name, owner);
    }

    function link(name: string, parent: string) {
        const part = single(name);
        check(
            part.parent === parent &&
                part.position &&
                Math.hypot(...part.position) > 1e-6 &&
                !animation.has(name + '.position'),
            'IK requires nonzero fixed links and direct children'
        );
    }

    for (const [name, part] of entries) {
        const { aim, ik } = part;
        if (aim === undefined && ik === undefined) continue;
        check(!part.repeat && !(aim !== undefined && ik !== undefined), 'conflicting rig owner');
        rotate(name, name);
        if (aim !== undefined) {
            only(aim, 'target yawOnly', 'aim');
            check(aim.yawOnly === undefined || typeof aim.yawOnly === 'boolean', 'aim yawOnly');
            single(aim.target);
            controls.set(name, [aim.target]);
        } else if (ik !== undefined) {
            only(ik, 'joint tip target pole', 'ik');
            link(ik.joint, name);
            link(ik.tip, ik.joint);
            single(ik.target);
            single(ik.pole);
            check(ik.pole !== ik.target, 'IK needs a separate pole');
            conformal(name);
            conformal(ik.joint);
            rotate(ik.joint, name);
            controls.set(name, [ik.target, ik.pole]);
        }
    }

    // A repeated model is fine: each copy has independent local references.
    // Its instance transform, however, becomes the parent of its inner rigs.
    const summaries = new Map<Model, { rig: boolean; body: boolean }>();
    function summary(child: Model) {
        const known = summaries.get(child);
        if (known) return known;
        const flags = { rig: false, body: false };
        summaries.set(child, flags);
        for (const item of Object.values(child.nodes)) {
            const nested = item.model ? summary(project.models[item.model]) : undefined;
            flags.rig ||= !!(item.aim || item.ik || item.joints || nested?.rig);
            flags.body ||= !!(item.body || nested?.body);
            if (flags.rig && flags.body) break;
        }
        return flags;
    }

    for (const [name, part] of entries) {
        const child = part.model ? summary(project.models[part.model]) : undefined;
        if (child?.rig) conformal(name);
        if (part.joints) {
            // A joint may exist only to influence the skin. Invisible leaves
            // are omitted by the GLB exporter, so keep its chain explicit.
            conformal(name);
            const first = part.joints[0];
            const root = single(first);
            check(
                first !== name && (root.parent === name || root.parent === part.parent),
                'skin root must be a child or sibling'
            );
            if (root.parent !== name)
                check(
                    !animation.has(name + '.position') &&
                        !animation.has(name + '.rotation') &&
                        !writers.has(name) &&
                        game?.player !== name,
                    'a separately animated skin must parent its root joint'
                );
            for (const joint of part.joints) {
                for (let at = joint; ; ) {
                    const bone = single(at);
                    check(
                        !bone.hidden && !bone.body && at !== name,
                        'skin joint must be visible and body-free'
                    );
                    conformal(at);
                    if (at === first) break;
                    check(bone.parent, 'skin joints need one root');
                    at = bone.parent;
                }
            }
        }
        if (controls.has(name) || child?.rig || part.joints)
            for (let at = part.parent; at; at = nodes[at].parent) conformal(at);
        if (writers.size && (part.body || child?.body))
            for (let at: string | undefined = name; at; at = nodes[at].parent)
                check(!writers.has(at), 'rig cannot drive a physics body');
    }

    // The nearest writer on each input path must run first. Its own parents
    // are dependencies in turn. This also catches aiming at a descendant.
    const active = new Set<string>();
    const done = new Set<string>();
    function visit(name: string) {
        if (done.has(name)) return;
        check(!active.has(name), 'rig dependency cycle');
        active.add(name);
        for (const input of [nodes[name].parent, ...controls.get(name)!]) {
            for (let at = input; at; at = nodes[at].parent) {
                const owner = writers.get(at);
                if (owner) {
                    visit(owner);
                    break;
                }
            }
        }
        active.delete(name);
        done.add(name);
    }
    for (const name of controls.keys()) visit(name);
}
