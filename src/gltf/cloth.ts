import { check, failAt, only } from '../checks.ts';
import type { CompiledMesh, Stage } from '../compile.ts';
import type { Binary } from './binary.ts';
import { clothBasis } from './clothBasis.ts';
import { MAX_CLOTH_TRACKS, MAX_CLOTH_FRAMES, MAX_CLOTH_SAMPLES } from './clothLimits.ts';
import { shapeAttributes } from './shapes.ts';

export type ClothTrack = {
    id: string;
    positions: Float32Array;
    normals: Float32Array;
    tangents?: Float32Array;
    signChanges?: number;
};

/** Absolute local XYZ in the compiled draw order, concatenated frame by frame. */
export type ClothFrames = { ticks: number[]; tracks: ClothTrack[] };
type Binding = { node: number; weights?: number[][] };

function checkedTrack(track: ClothTrack, base: CompiledMesh, count: number) {
    only(track, 'id positions normals tangents signChanges', 'glTF cloth track');
    const size = base.positions.length * count;
    for (const data of [track.positions, track.normals])
        check(data instanceof Float32Array && data.length === size, 'glTF cloth channel size');
    if (!base.tangents) {
        check(
            track.tangents === undefined && track.signChanges === undefined,
            'glTF unexpected cloth tangents'
        );
        return;
    }
    const { tangents, signChanges = 0 } = track;
    check(
        tangents instanceof Float32Array && tangents.length === size,
        'glTF cloth needs tangent XYZ'
    );
    check(
        Number.isInteger(signChanges) && signChanges >= 0 && signChanges <= size / 3,
        'glTF cloth tangent sign count'
    );
    for (let i = 0; i < size; i += 3) {
        const x = tangents[i],
            y = tangents[i + 1],
            z = tangents[i + 2];
        check(
            Math.abs(x * x + y * y + z * z - 1) < 0.001 &&
                Math.abs(
                    x * track.normals[i] + y * track.normals[i + 1] + z * track.normals[i + 2]
                ) < 0.001,
            'glTF invalid cloth tangent frame'
        );
    }
}

// Use the existing shape writer. Tangent-space materials carry an independent
// moving frame, so keep every pose instead of approximating their tangents.
function writeTrack(base: CompiledMesh, track: ClothTrack, ticks: number[], bin: Binary) {
    const basis = clothBasis(base, track, track.tangents !== undefined);
    if (basis)
        return {
            names: basis.targets.map((_, i) => 'mode_' + i),
            targets: basis.targets.map((pose) => shapeAttributes(base, pose, bin)),
            weights: basis.weights,
        };
    const width = base.positions.length;
    return {
        names: ticks.map((t) => 'tick_' + t),
        targets: ticks.map((_, i) => {
            const a = i * width,
                b = a + width;
            return shapeAttributes(
                base,
                {
                    positions: track.positions.subarray(a, b),
                    normals: track.normals.subarray(a, b),
                    tangents: track.tangents?.subarray(a, b),
                },
                bin,
                3
            );
        }),
    };
}

/** Keep transient animation buffers out of the authored document and compilation
 * caches. Multiple instances may share a rest mesh but deform independently. */
export function clothWriter(
    stage: Stage,
    meshes: Record<string, CompiledMesh>,
    data: ClothFrames,
    duration: number | undefined,
    bin: Binary
) {
    only(data, 'ticks tracks', 'glTF cloth recording');
    const { ticks, tracks } = data;
    check(
        Array.isArray(ticks) &&
            ticks.length >= 2 &&
            ticks.length <= MAX_CLOTH_FRAMES &&
            ticks[0] === 0,
        'glTF cloth ticks'
    );
    for (let i = 1; i < ticks.length; i++)
        check(
            Number.isInteger(ticks[i]) && ticks[i] > ticks[i - 1] && ticks[i] <= 14400,
            'glTF cloth tick order'
        );
    check(
        duration !== undefined && Math.abs(ticks.at(-1)! / 60 - duration) < 1e-9,
        'glTF cloth must end at motionDuration'
    );
    const parts = stage.nodes.filter((p) => p.fabric);
    check(
        Array.isArray(tracks) &&
            tracks.length === parts.length &&
            parts.length > 0 &&
            parts.length <= MAX_CLOTH_TRACKS,
        'glTF cloth track count'
    );
    const byId = new Map<string, ClothTrack>();
    let samples = 0;
    for (const [i, p] of parts.entries()) {
        const track = tracks[i];
        check(track?.id === p.id && p.mesh && !p.morph && !p.joints, 'glTF cloth instance order');
        const base = meshes[p.mesh];
        samples += ticks.length * (base.positions.length / 3);
        check(samples <= MAX_CLOTH_SAMPLES, 'glTF cloth capture budget');
        checkedTrack(track, base, ticks.length);
        byId.set(p.id, track);
    }
    const pending = new Set(byId.keys());
    const bindings: Binding[] = [];
    let expanded = 0;
    return {
        has: (id: string) => byId.has(id),
        draw(id: string, base: CompiledMesh, node: number) {
            const track = byId.get(id);
            if (!track) return;
            try {
                const { names, targets, weights } = writeTrack(base, track, ticks, bin);
                // Importers may materialize one dense copy per animated object
                // even when the file contains just a single sparse accessor.
                expanded += ticks.length * targets.length;
                check(expanded <= 4_194_304, 'glTF cloth weight budget, shorten the recording');
                pending.delete(id);
                bindings.push({ node, weights });
                return {
                    names,
                    targets,
                    initial: weights?.[0] ?? ticks.map((_, i) => (i === 0 ? 1 : 0)),
                };
            } catch (reason) {
                failAt('cloth.' + id, reason);
            }
        },
        animate(samplers: object[], channels: object[]) {
            check(bindings.length, 'glTF cloth recording has no visible fabric');
            // Hidden subtrees have no draw call, but their channels must still
            // satisfy the recording contract. Skip the search for a smaller basis.
            for (const part of parts)
                if (pending.has(part.id)) clothBasis(meshes[part.mesh!], byId.get(part.id)!, true);
            const times = ticks.map((t) => t / 60);
            const input = bin.accessor(times, 'SCALAR', undefined, {
                min: [0],
                max: [Math.fround(times.at(-1)!)],
            });
            let diagonal: number | undefined;
            for (const { node, weights } of bindings) {
                let sampler = diagonal;
                if (weights || sampler === undefined) {
                    const output = weights
                        ? bin.accessor(weights.flat(), 'SCALAR')
                        : bin.identityWeights(times.length);
                    sampler = samplers.push({ input, output, interpolation: 'LINEAR' }) - 1;
                    if (!weights) diagonal = sampler;
                }
                channels.push({ sampler, target: { node, path: 'weights' } });
            }
        },
    };
}

export type ClothWriter = ReturnType<typeof clothWriter>;
export type ClothDraw = NonNullable<ReturnType<ClothWriter['draw']>>;
