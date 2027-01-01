import {
    check,
    color,
    dictionary,
    failAt,
    finiteJson,
    id,
    numbers,
    only,
    reference,
    transform,
    vector,
    without,
} from './checks.ts';
import { estimateMesh, type Geometry } from './geometry/index.ts';
import { IMAGE_PIXEL_LIMIT, validateImage } from './image.ts';
import { INK_BUDGET, validateInk, checkTextureSize } from './ink.ts';
import { validateLevels } from './levels.ts';
import { validateRig } from './rig.ts';
import { validatePanorama } from './panorama.ts';
import { validatePrint } from './print.ts';
import { validateHalo, validateShaft } from './shaft.ts';
import { validateSounds } from './sound.ts';
import { validateStory } from './story/index.ts';
import { validateMorph, validateWeightTrack } from './shapes.ts';
import { skinBoneCount } from './skin.ts';
import { MAX_LINKS, validateSkinDefinition } from './skin/linked.ts';
import { validateTakes } from './take.ts';
import { validateFinish } from './pbr/index.ts';
import { validateRaster } from './pbr/raster/index.ts';
import { validatePhoto } from './pbr/photoSource.ts';
import { validateWrapOptions } from './pbr/wrap/index.ts';
import { validateFabric } from './fabric.ts';
import { validateFilm } from './film.ts';
import { expandGenerators, type GeneratorPass } from './generators.ts';
import type {
    Body,
    Camera,
    Environment,
    Game,
    Material,
    Model,
    Part,
    Project,
    Repeat,
    Scene,
} from './types.ts';

function options(
    value: object,
    specs: Record<string, [number, number] | 'integer' | 'boolean' | 'color'>
) {
    for (const [key, spec] of Object.entries(specs)) {
        const v = Reflect.get(value, key);
        if (v === undefined) continue;
        if (spec === 'boolean') check(typeof v === 'boolean', key);
        else if (spec === 'integer') check(Number.isSafeInteger(v), key);
        else if (spec === 'color') color(v);
        else numbers(v, spec[0], spec[1], key);
    }
}
function material(m: Material, p: Project) {
    only(
        m,
        'color metallic roughness emission energy opacity transmission ior unlit doubleSided texture uvScale water normalScale heightScale coat coatRoughness castShadow alphaCutoff',
        'material'
    );
    color(m.color);
    options(m, {
        metallic: [0, 1],
        roughness: [0, 1],
        emission: 'color',
        energy: [0, 16],
        opacity: [0, 1],
        castShadow: 'boolean',
        alphaCutoff: [0, 1],
        transmission: [0, 1],
        ior: [1, 3],
        unlit: 'boolean',
        doubleSided: 'boolean',
        uvScale: [0.001, 1000],
        normalScale: [0, 4],
        heightScale: [0, 8],
        coat: [0, 1],
        coatRoughness: [0, 1],
    });
    const map = m.texture === undefined ? undefined : reference(m.texture, p.textures, 'texture');
    if (m.alphaCutoff !== undefined)
        check(!m.transmission && !m.water, 'coverage requires an opaque or masked surface');
    if (m.castShadow === true) check(!m.water, 'water does not cast shadows');
    const donor = map?.kind === 'wrap' ? p.textures[map.source] : map;
    const physical =
        !!(donor?.kind === 'image' && (donor.normal || donor.orm || donor.ao || donor.height)) ||
        donor?.kind === 'finish' ||
        donor?.kind === 'raster' ||
        donor?.kind === 'photo';
    if (map?.kind === 'wrap')
        check((m.uvScale ?? 1) === 1, 'scale a projection in its wrap options');
    if (m.normalScale !== undefined || m.heightScale !== undefined)
        check(physical, 'normal or height needs a physical map');
    if (donor?.kind === 'image') {
        if (m.normalScale !== undefined) check(donor.normal, 'missing image normal');
        if (m.heightScale !== undefined) check(donor.height, 'missing image height');
    }
    if (m.heightScale !== undefined && donor?.kind === 'raster')
        check(donor.height, 'missing raster height');
    if (m.coatRoughness !== undefined) check(m.coat !== undefined, 'coat roughness needs a coat');
    if (m.ior !== undefined) check(m.transmission !== undefined, 'ior needs transmission');
    if (m.transmission !== undefined || m.coat !== undefined || physical)
        check(!m.unlit && !m.water, 'physical materials require a lit solid surface');
    if (m.water !== undefined) {
        const w = m.water;
        only(w, 'depth foam amplitude frequency speed reflection reach edgeFade', 'water');
        color(w.depth);
        color(w.foam);
        numbers(w.amplitude, 0, 20, 'wave height');
        numbers(w.frequency, 0.001, 50, 'wave frequency');
        numbers(w.speed, -25, 25, 'wave speed');
        if (w.reflection !== undefined) numbers(w.reflection, 0, 1, 'water reflection');
        if (w.reach !== undefined) {
            check(w.reflection, 'reach requires water reflection');
            numbers(w.reach, 0.1, 2000, 'reflection reach');
        }
        if (w.edgeFade !== undefined) numbers(w.edgeFade, 0, 0.5, 'water edge fade');
    }
}
function environment(e: Environment) {
    only(
        e,
        'sky horizon ground ambient fill sun energy direction shadows fog gravity softboxes skyFill exposure tone shadowDistance shadowBias shadowNormalBias shadowOpacity film panorama skyRotation skyEnergy',
        'environment'
    );
    if (e.film !== undefined) validateFilm(e.film);
    options(e, {
        sky: 'color',
        horizon: 'color',
        ground: 'color',
        ambient: 'color',
        fill: [0, 8],
        sun: 'color',
        energy: [0, 16],
        shadows: 'boolean',
        skyFill: [0, 1],
        skyEnergy: [0, 32],
        skyRotation: [-1000, 1000],
        exposure: [0.02, 16],
        shadowDistance: [0.1, 10000],
        shadowBias: [0, 1],
        shadowNormalBias: [0, 10],
        shadowOpacity: [0, 1],
        fog: [0, 1],
        gravity: [0, 100],
    });
    if (e.tone !== undefined)
        check(['linear', 'filmic', 'aces', 'reinhard', 'agx'].includes(e.tone), 'tone');
    if (e.softboxes !== undefined) {
        check(
            Array.isArray(e.softboxes) && e.softboxes.length > 0 && e.softboxes.length <= 6,
            'softboxes'
        );
        for (const box of e.softboxes) {
            only(box, 'direction size color energy roll', 'softbox');
            vector(box.direction);
            check(Math.hypot(...box.direction) > 0.01, 'softbox direction');
            vector(box.size, 2, 2, 150);
            color(box.color);
            numbers(box.energy, 0, 64, 'softbox energy');
            if (box.roll !== undefined) numbers(box.roll, -360, 360, 'softbox roll');
        }
    }
    if (e.direction !== undefined) {
        vector(e.direction);
        check(Math.hypot(...e.direction) > 0.01, 'sun direction');
    }
}
function camera(c: Camera, scene: Scene) {
    only(
        c,
        'position target fov follow chase smoothing orthographic control obstacleRadius near far',
        'camera'
    );
    if (c.control !== undefined)
        check(['orbit', 'directed', 'look'].includes(c.control), 'camera control');
    if (c.obstacleRadius !== undefined)
        check(
            c.follow !== undefined && c.control !== 'look' && c.control !== 'orbit',
            'camera obstacles require a directed follow shot'
        );
    if (c.control === 'look') {
        check(
            c.orthographic === undefined && !c.chase,
            'look camera requires fixed perspective axes'
        );
    }
    vector(c.position);
    vector(c.target);
    check(
        c.position.some((n, i) => n !== c.target[i]),
        'camera position and target must differ'
    );
    if (c.follow !== undefined)
        check(!reference(c.follow, scene.nodes, 'camera subject').repeat, 'single camera subject');
    options(c, {
        fov: [5, 145],
        chase: 'boolean',
        smoothing: [0, 200],
        orthographic: [0.01, 10000],
        obstacleRadius: [0.01, 10],
        near: [0.005, 1],
        far: [2, 20000],
    });
}
function body(b: Body) {
    only(b, 'kind shape size mass bounce friction velocity', 'body');
    check(['static', 'rigid', 'moving'].includes(b.kind), 'body kind');
    check(['box', 'sphere', 'convex', 'capsule'].includes(b.shape), 'body shape');
    if (b.size !== undefined) vector(b.size, 3, 0.001, 1000);
    if (b.velocity !== undefined) vector(b.velocity, 3, -500, 500);
    options(b, { mass: [0.01, 10000], bounce: [0, 1], friction: [0, 1] });
}
function repeat(r: Repeat) {
    check(Number.isInteger(r.count), 'repeat count');
    numbers(r.count, 1, 512, 'repeat count');
    if (r.kind === 'line') {
        only(r, 'kind count step rotation', 'line');
        vector(r.step);
        if (r.rotation !== undefined) vector(r.rotation);
    } else if (r.kind === 'radial') {
        only(r, 'kind count radius start arc orient', 'radial');
        numbers(r.radius, 0, 5000, 'radius');
        options(r, { start: [-100, 100], arc: [-100, 100], orient: 'boolean' });
    } else {
        check(r.kind === 'scatter', 'repeat kind');
        only(r, 'kind count seed scale extent yaw', 'scatter');
        vector(r.extent, 3, 0, 10000);
        check(Number.isSafeInteger(r.seed), 'repeat seed');
        options(r, { scale: [0, 0.99], yaw: [0, 100] });
    }
}
function part(n: Part, p: Project) {
    only(
        n,
        'position rotation scale parent mesh material model repeat body motion light shaft halo hidden aim ik joints morph fabric',
        'part'
    );
    transform(n);
    options(n, { hidden: 'boolean' });
    if (n.mesh !== undefined) reference(n.mesh, p.meshes, 'mesh');
    if (n.halo !== undefined) {
        validateHalo(n.halo);
        check(
            !n.mesh && !n.material && !n.body && !n.model && !n.repeat,
            'use a separate halo node'
        );
    }
    if (n.shaft !== undefined) {
        validateShaft(n.shaft);
        check(
            !n.mesh && !n.material && !n.body && !n.light && !n.model && !n.repeat,
            'use a separate shaft node'
        );
    }
    if (n.material !== undefined) {
        const mat = reference(n.material, p.materials, 'material');
        const map = mat.texture === undefined ? undefined : p.textures[mat.texture];
        if (map?.kind === 'wrap')
            check(map.mesh === n.mesh, 'project material onto the selected mesh');
    }
    if (n.model !== undefined) reference(n.model, p.models, 'model');
    if (n.morph !== undefined) validateMorph(n, p);
    if (n.fabric !== undefined) validateFabric(n, p);
    if (n.joints !== undefined) {
        check(
            n.mesh && !n.repeat && !n.body && !n.model,
            'skin needs a single mesh without a body'
        );
        check(
            Array.isArray(n.joints) && n.joints.length === skinBoneCount(p.skins, n.mesh),
            'skin joint count'
        );
        check(new Set(n.joints).size === n.joints.length, 'duplicate skin joint');
        n.joints.forEach(id);
        check(!n.material || !p.materials[n.material].water, 'water cannot be skinned');
    }
    if (n.body !== undefined) {
        body(n.body);
        if (n.body.shape === 'convex') check(n.mesh, 'convex mesh');
    }
    if (n.repeat !== undefined) repeat(n.repeat);
    if (n.light !== undefined) {
        only(n.light, 'color energy range spot edge shadows bias attenuation', 'light');
        color(n.light.color);
        numbers(n.light.energy, 0, 32, 'light energy');
        numbers(n.light.range, 0.01, 1000, 'light range');
        options(n.light, {
            spot: [1, 89],
            edge: [0.01, 16],
            shadows: 'boolean',
            bias: [0, 5],
            attenuation: [0, 16],
        });
        check(
            n.light.edge === undefined || n.light.spot !== undefined,
            'edge requires a spot cone'
        );
        check(n.light.bias === undefined || n.light.shadows, 'bias requires shadows');
    }
    if (n.motion !== undefined) {
        check(Array.isArray(n.motion) && n.motion.length <= 8, 'motion tracks');
        for (const m of n.motion) {
            only(
                m,
                m?.wave === 'pose'
                    ? 'property wave amount driver'
                    : 'property wave amount period phase delay driver',
                'motion'
            );
            check(['position', 'scale', 'rotation'].includes(m.property), 'motion channel');
            vector(m.amount);
            if (m.wave === 'pose') {
                check(
                    ['airborne', 'steer', 'speed', 'slide', 'boost', 'impact', 'brake'].includes(
                        m.driver
                    ),
                    'pose input'
                );
                continue;
            }
            check(['sin', 'spin', 'pulse'].includes(m.wave), 'motion channel');
            check(m.wave !== 'spin' || m.property === 'rotation', 'spin channel');
            if (m.driver === 'odometer') check(m.wave === 'spin', 'wheel spin');
            if (m.driver !== undefined)
                check(
                    m.driver === 'travel' || m.driver === 'stride' || m.driver === 'odometer',
                    'motion input'
                );
            numbers(m.period, 0.01, 10000, 'period');
            options(m, { phase: [-10000, 10000], delay: [0, 10000] });
        }
    }
}
function game(g: Game, scene: Scene, project: Project) {
    only(
        g,
        'player mode speed turn acceleration jump bounds floor ceiling respawn cameraRelative water drive',
        'controller'
    );
    check(['walk', 'sail', 'fly', 'drive'].includes(g.mode), 'controller mode');
    if (g.drive !== undefined) {
        check(g.mode === 'drive', 'vehicle settings require drive mode');
        only(g.drive, 'wheelbase steerAngle grip brake coast bank radius height boost', 'vehicle');
        options(g.drive, {
            wheelbase: [0.05, 20],
            steerAngle: [0.02, 1.3],
            grip: [0.1, 100],
            brake: [0.01, 1000],
            coast: [0, 1000],
            bank: [0, 1.2],
            radius: [0.05, 10],
            height: [0.1, 40],
            boost: [0, 1],
        });
        check(
            (g.drive.height ?? 1.55) >= 2 * (g.drive.radius ?? 0.32),
            'vehicle collision capsule'
        );
    }
    const player = reference(g.player, scene.nodes, 'player');
    check(
        !player.parent && !player.repeat && !player.body,
        'player must be a single root without a body'
    );
    if (g.mode === 'drive') {
        check(
            !player.motion &&
                !scene.clips?.some((id) =>
                    project.clips[id].tracks.some((t) => t.node === g.player)
                ),
            'drive root must not be animated'
        );
        check(
            g.cameraRelative === undefined && g.jump === undefined,
            'steer a vehicle with its own heading'
        );
    }
    if (g.water !== undefined) {
        const surface = reference(g.water, scene.nodes, 'water surface');
        check(
            g.mode === 'sail' &&
                g.water !== g.player &&
                !surface.parent &&
                !surface.repeat &&
                !surface.body &&
                !surface.motion &&
                !surface.rotation?.some((a) => a !== 0) &&
                (surface.scale?.[1] ?? 1) === 1 &&
                surface.material &&
                project.materials[surface.material]?.water &&
                surface.mesh &&
                project.meshes[surface.mesh]?.kind === 'plane' &&
                !scene.clips?.some((id) =>
                    project.clips[id].tracks.some((t) => t.node === g.water)
                ),
            'use a horizontal plane with a water material for sailing'
        );
    }
    numbers(g.speed, 0.01, 1000, 'speed');
    options(g, {
        turn: [0.01, 50],
        acceleration: [0.01, 1000],
        jump: [0, 200],
        floor: [-10000, 10000],
        ceiling: [-10000, 10000],
        respawn: [-10000, 10000],
        cameraRelative: 'boolean',
    });
    if (g.ceiling !== undefined) {
        check(g.mode === 'fly' && (g.floor === undefined || g.floor < g.ceiling), 'flight range');
        const start = player.position?.[1] ?? 0;
        check(start <= g.ceiling && (g.floor === undefined || start >= g.floor), 'flight origin');
    }
    if (g.bounds !== undefined) {
        vector(g.bounds, 4);
        const [x, z, X, Z] = g.bounds;
        check(x < X && z < Z, 'controller bounds');
    }
}
function model(m: Model, p: Project, scene: boolean) {
    const names = dictionary(m.nodes, scene ? 512 : 2048, 'nodes');
    check(!names.includes('camera'), 'reserved node camera');
    for (const name of names) {
        const n = m.nodes[name];
        part(n, p);
        let at = n;
        for (let i = 0; at.parent !== undefined; i++) {
            check(i < 32, 'parent cycle or depth');
            at = reference(at.parent, m.nodes, 'parent');
            check(!at.repeat, 'repeated parents must use a model');
        }
    }
    if (m.clips !== undefined) {
        check(Array.isArray(m.clips) && m.clips.length <= 32, 'clip list');
        const channels = new Set<string>();
        for (const cid of m.clips) {
            for (const t of reference(cid, p.clips, 'clip').tracks) {
                if (t.node === 'camera')
                    check(scene && ['position', 'target'].includes(t.property), 'camera track');
                else {
                    const target = reference(t.node, m.nodes, 'clip target');
                    check(!target.repeat && t.property !== 'target', 'clip target');
                    if (t.property === 'weights')
                        check(
                            target.morph && target.morph.targets.length === t.keys[0].length - 1,
                            'weight track must match the target shapes'
                        );
                }
                const channel = t.node + '.' + t.property;
                check(!channels.has(channel), 'overlapping tracks');
                channels.add(channel);
            }
        }
    }
}
function sceneData(s: Scene, p: Project) {
    only(s, 'nodes clips camera environment game cues sounds story', 'scene');
    if (s.sounds !== undefined) validateSounds(s.sounds);
    model(s, p, true);
    camera(s.camera, s);
    if (s.environment !== undefined) {
        const e = s.environment;
        environment(e);
        if (e.panorama !== undefined) {
            reference(e.panorama, p.panoramas ?? {}, 'environment panorama');
            check(!e.softboxes, 'choose either a panorama or softboxes');
        } else
            check(
                e.skyRotation === undefined && e.skyEnergy === undefined,
                'sky rotation or energy needs a panorama'
            );
    }
    if (s.game !== undefined) game(s.game, s, p);
    if (s.story !== undefined) validateStory(s.story, s, p);
    const cues = s.cues ?? {};
    for (const name of dictionary(cues, 256, 'cues')) {
        const cue = cues[name];
        only(
            cue,
            'at near radius key after delay show hide activate next finish toggle repeat visible until sound stopSound',
            'cue'
        );
        if (cue.sound !== undefined) reference(cue.sound, s.sounds ?? {}, 'cue sound');
        if (cue.stopSound !== undefined) reference(cue.stopSound, s.sounds ?? {}, 'cue stopSound');
        for (const key of [cue.sound, cue.stopSound]) {
            if (key !== undefined)
                check(!Object.hasOwn(s.story?.loops ?? {}, key), 'sound driven by a story loop');
        }
        check(
            !cue.sound || (!cue.next && cue.sound !== cue.stopSound),
            'play a sound in the active scene'
        );
        check(
            cue.at !== undefined ||
                cue.near !== undefined ||
                cue.key !== undefined ||
                cue.visible?.length ||
                cue.after?.length,
            'cue condition'
        );
        if (cue.near !== undefined) {
            check(s.game, 'proximity controller');
            check(!reference(cue.near, s.nodes, 'trigger').repeat, 'single trigger');
        }
        if (cue.key !== undefined) check(['action', 'jump'].includes(cue.key), 'cue input');
        if (cue.next !== undefined) reference(cue.next, p.scenes, 'scene');
        if (cue.delay !== undefined) check(cue.after?.length, 'delay requires a previous cue');
        options(cue, {
            at: [0, 86400],
            delay: [0, 86400],
            radius: [0, 1000],
            finish: 'boolean',
            repeat: 'boolean',
        });
        if (cue.repeat)
            check(
                cue.key && !cue.next && !cue.finish,
                'repeat requires an input without a transition'
            );
        if (cue.until !== undefined) {
            check(cue.repeat && cue.until !== name, 'until requires another cue and repeat');
            reference(cue.until, cues, 'stop cue');
        }
        for (const key of ['show', 'hide', 'activate', 'after', 'visible', 'toggle'] as const) {
            const ids = cue[key];
            if (ids === undefined) continue;
            check(Array.isArray(ids) && ids.length <= 128, 'cue list');
            if (key === 'toggle') {
                check(ids.length && new Set(ids).size === ids.length, 'toggle targets');
                check(
                    ids.every((item) => !cue.show?.includes(item) && !cue.hide?.includes(item)),
                    'ambiguous toggle'
                );
            }
            if (key === 'visible') check(ids.length, 'empty visibility condition');
            for (const item of ids) {
                if (key === 'after') reference(item, cues, 'cue');
                else check(!reference(item, s.nodes, 'cue target').repeat, 'single target');
            }
        }
    }
    const done = new Set<string>();
    const visit = (name: string, path: Set<string>) => {
        if (done.has(name)) return;
        check(!path.has(name), 'cue cycle');
        path.add(name);
        for (const key of cues[name].after ?? []) visit(key, path);
        path.delete(name);
        done.add(name);
    };
    for (const name of Object.keys(cues)) visit(name, new Set());
}

// Reserve at most a second base project's worth of index data. A requested
// reduction can stop early when it reaches the author's error threshold.
export const MAX_EXTRA_TRIANGLES = 600000;
export const MAX_SHAPE_VERTICES = 1_000_000;

/** Validate the whole document, including inactive assets, before accepting any edit. */
export function validateProject(input: unknown): asserts input is Project {
    checkedProject(input);
}

/** Project with generated models resolved. Callers must snapshot live input before an await. */
export function checkedProject(input: unknown): Project {
    return checkedCompilation(input);
}

function meshCost(name: string, recipe: Geometry) {
    try {
        return estimateMesh(recipe);
    } catch (reason) {
        failAt('meshes.' + name, reason);
    }
}

/** Internal compiler entry. Public validation always expands independently. */
export function checkedCompilation(input: unknown, pass?: GeneratorPass): Project {
    finiteJson(input);
    only(
        input,
        'format version entry meshes materials textures models clips scenes levels skins takes panoramas',
        'document'
    );
    const source = input as Project;
    check(source.format === 'fi3ld.simulation' && source.version === 1, 'file version');
    const p = expandGenerators(source, pass);
    const meshes = dictionary(p.meshes, 256, 'meshes');
    const facesById = new Map<string, number>();
    const levelBounds = new Map<string, number>();
    const vertexBounds = new Map<string, number>();
    function estimate(name: string) {
        const mesh = reference(name, p.meshes, 'operand');
        check(mesh.kind !== 'solid', 'nested solid');
        if (!facesById.has(name)) facesById.set(name, meshCost(name, mesh).triangles);
        return facesById.get(name)!;
    }
    let vertices = 0,
        triangles = 0;
    for (const name of meshes) {
        const m = p.meshes[name];
        check(m && typeof m === 'object', 'mesh');
        if (m.kind !== 'solid') {
            // Only private generator output can keep its identity. Never
            // trust an authored recipe by reference, even on an unchanged ID.
            const generated = pass && !Object.hasOwn(source.meshes, name) ? pass : undefined;
            const seen = generated?.previous.meshes.get(m);
            const cost = seen?.cost ?? meshCost(name, m);
            generated?.next.meshes.set(m, seen ?? { key: JSON.stringify(m), cost });
            vertexBounds.set(name, cost.vertices);
            facesById.set(name, cost.triangles);
            levelBounds.set(name, cost.triangles);
            vertices += cost.vertices;
            triangles += cost.triangles;
        } else {
            only(m, 'kind operation pieces simplify crease', 'solid');
            check(
                ['union', 'subtract', 'intersect', 'hull'].includes(m.operation),
                'solid operation'
            );
            check(
                Array.isArray(m.pieces) && m.pieces.length >= 2 && m.pieces.length <= 24,
                'solid operands'
            );
            options(m, { simplify: [0, 1], crease: [0, 180] });
            let inputFaces = 0;
            for (const item of m.pieces) {
                only(item, 'mesh position rotation scale', 'solid operand');
                transform(item);
                inputFaces += estimate(item.mesh);
            }
            check(inputFaces <= 40000, 'solid operand budget');
            levelBounds.set(name, inputFaces);
            vertexBounds.set(name, inputFaces);
            triangles += inputFaces;
            vertices += inputFaces;
        }
        check(vertices <= 350000 && triangles <= 600000, 'geometry budget');
    }
    if (p.levels !== undefined) {
        let extra = 0;
        for (const name of dictionary(p.levels, 256, 'detail settings')) {
            reference(name, p.meshes, 'detail mesh');
            const requests = p.levels[name];
            validateLevels(requests);
            extra += requests.length * levelBounds.get(name)!;
            check(extra <= MAX_EXTRA_TRIANGLES, 'detail triangle budget');
        }
    }
    if (p.skins !== undefined) {
        let pairs = 0,
            links = 0;
        for (const name of dictionary(p.skins, 256, 'skin settings')) {
            reference(name, p.meshes, 'skin mesh');
            check(!p.levels?.[name], 'remove detail levels before binding a skin');
            validateSkinDefinition(p.skins, name);
            if ('from' in p.skins[name]) check(++links <= MAX_LINKS, 'linked skin count');
            pairs += vertexBounds.get(name)! * skinBoneCount(p.skins, name)!;
            check(pairs <= 8_000_000, 'skin envelope budget');
        }
    }
    let imagePixels = 0,
        texels = 0,
        printPixels = 0,
        wraps = 0;
    let ink = 0;
    for (const name of dictionary(p.textures, 64, 'textures')) {
        const t = p.textures[name];
        if (t?.kind === 'image') {
            imagePixels += validateImage(t);
            check(imagePixels <= IMAGE_PIXEL_LIMIT, 'image pixel budget');
            continue;
        }
        if (t?.kind === 'raster') {
            validateRaster(without(t, 'kind', 'strokes'));
        } else if (t?.kind === 'print') {
            validatePrint(without(t, 'kind', 'strokes'));
        } else if (t?.kind === 'photo') {
            validatePhoto(without(t, 'kind', 'strokes'));
        } else if (t?.kind === 'wrap') {
            only(t, 'kind mesh source options size strokes', 'wrap texture');
            reference(t.mesh, p.meshes, 'wrap mesh');
            const donor = reference(t.source, p.textures, 'wrap source');
            check(donor && donor.kind !== 'wrap', 'a projection needs a direct texture');
            check(donor.kind !== 'image', 'use UVs for a compressed image');
            check(donor.kind !== 'print' || !donor.alpha, 'use UVs for a printed cut-out');
            checkTextureSize(t.size);
            if ('options' in t) validateWrapOptions(t.options);
            check(++wraps <= 16, 'texture projection count');
        } else {
            if (t?.kind === 'finish') {
                only(t, 'kind colors seed size strokes finish', 'finish texture');
                validateFinish(t.finish);
            } else {
                only(t, 'kind colors seed frequency size strokes', 'texture');
                check(
                    ['grain', 'ridges', 'tiles', 'marble', 'clouds'].includes(t.kind),
                    'texture generator'
                );
            }
            check(Array.isArray(t.colors) && t.colors.length === 2, 'palette');
            t.colors.forEach(color);
            options(t, { seed: 'integer', frequency: [0.01, 64], size: 'integer' });
        }
        checkTextureSize(t.size ?? 128);
        if (t.kind === 'print') printPixels += t.size ** 2;
        else texels += (t.size ?? 128) ** 2;
        check(printPixels <= 2_097_152, 'print pixel budget');
        check(texels <= 2097152, 'texture budget');
        if (t.strokes !== undefined) {
            ink += validateInk(t.strokes, t.size ?? 128);
            check(ink <= INK_BUDGET, 'texture stroke budget');
        }
    }
    for (const name of dictionary(p.materials, 256, 'materials')) material(p.materials[name], p);
    for (const name of dictionary(p.clips, 128, 'clips')) {
        const clip = p.clips[name];
        only(clip, 'duration loop tracks', 'clip');
        numbers(clip.duration, 0.001, 86400, 'duration');
        options(clip, { loop: 'boolean' });
        check(Array.isArray(clip.tracks) && clip.tracks.length <= 256, 'tracks');
        for (const t of clip.tracks) {
            only(t, 'node property keys interpolation', 'track');
            id(t.node);
            check(
                ['position', 'rotation', 'scale', 'target', 'weights'].includes(t.property),
                'channel'
            );
            check(
                ['step', 'linear', 'smooth', 'cubic'].includes(t.interpolation ?? 'linear'),
                'interpolation'
            );
            check(Array.isArray(t.keys) && t.keys.length > 0 && t.keys.length <= 2048, 'keyframes');
            if (t.property === 'weights') validateWeightTrack(t);
            let before = -1;
            for (const key of t.keys) {
                if (t.property !== 'weights') vector(key, 4, -86400, 86400);
                check(
                    key[0] >= 0 &&
                        Math.fround(key[0]) > Math.fround(before) &&
                        key[0] <= clip.duration,
                    'keyframe order'
                );
                before = key[0];
            }
        }
    }
    for (const name of dictionary(p.models, 128, 'models')) {
        only(p.models[name], 'nodes clips', 'model');
        model(p.models[name], p, false);
    }
    for (const name of dictionary(p.scenes, 32, 'scenes')) sceneData(p.scenes[name], p);
    reference(p.entry, p.scenes, 'entry scene');
    if (p.takes !== undefined) validateTakes(p.takes, p.scenes);
    if (p.panoramas !== undefined) {
        let pixels = 0;
        for (const id of dictionary(p.panoramas, 8, 'panoramas')) {
            const image = p.panoramas[id];
            validatePanorama(image);
            pixels += (image.width * image.width) / 2;
        }
        check(pixels <= 2_097_152, 'panorama budget');
    }
    const costs = new Map<string, number[]>();
    const count = (m: Model, depth: number): number[] => {
        check(depth < 13, 'model cycle or depth');
        // Additive counts followed by maximum depth across nested models.
        const totals = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
        for (const name of m.clips ?? []) totals[4] += p.clips[name].tracks.length;
        for (const n of Object.values(m.nodes)) {
            const copies = n.repeat?.count ?? 1;
            let faces = 0;
            if (n.mesh) {
                const mesh = p.meshes[n.mesh];
                faces = mesh.kind === 'solid' ? 1000 : estimate(n.mesh);
            }
            const cost = [
                1,
                n.light ? 1 : 0,
                n.body ? 1 : 0,
                faces,
                n.motion?.length ?? 0,
                n.joints?.length ?? 0,
                n.joints && n.mesh ? vertexBounds.get(n.mesh)! : 0,
                n.morph && n.mesh ? vertexBounds.get(n.mesh)! * n.morph.targets.length : 0,
                n.light?.shadows ? 1 : 0,
                n.shaft ? 1 : 0,
                n.halo ? 1 : 0,
            ];
            if (n.model) {
                const child = costs.get(n.model) ?? count(p.models[n.model], depth + 1);
                costs.set(n.model, child);
                for (let i = 0; i < cost.length; i++) cost[i] += child[i];
                totals[cost.length] = Math.max(totals[cost.length], 1 + child[cost.length]);
            }
            for (let i = 0; i < cost.length; i++) totals[i] += copies * cost[i];
        }
        const [
            nodes,
            lights,
            bodies,
            faces,
            motions,
            joints,
            skinned,
            shaped,
            shadows,
            shafts,
            halos,
            levels,
        ] = totals;
        check(halos <= 32, 'expanded halo budget');
        check(shafts <= 8, 'expanded shaft budget');
        check(shadows <= 4, 'expanded local shadow budget');
        check(shaped <= MAX_SHAPE_VERTICES, 'expanded shape budget');
        check(
            levels <= 13 &&
                joints <= 4096 &&
                skinned <= 350000 &&
                nodes <= 8192 &&
                lights <= 32 &&
                bodies <= 512 &&
                faces <= 2500000 &&
                motions <= 4096,
            'scene budget'
        );
        return totals;
    };
    for (const m of Object.values(p.models)) count(m, 0);
    for (const s of Object.values(p.scenes)) count(s, 0);
    for (const m of Object.values(p.models)) validateRig(m, p);
    for (const s of Object.values(p.scenes)) validateRig(s, p);
    return p;
}
