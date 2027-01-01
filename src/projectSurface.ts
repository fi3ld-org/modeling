import type { Project, Edit } from './types.ts';
import { check, finiteJson, id, only, reference } from './checks.ts';
import { checkedProject } from './validate.ts';
import { editProject, emptyProject } from './project.ts';
import { compileProject, type CompileOptions } from './compile.ts';
import { texturePixels } from './texture.ts';
import { wrappedPixels } from './projectTextures.ts';
import { localOverrides, skinDonor } from './skin/linked.ts';
import { checkAnchors } from './skin/resolve.ts';
import type { SkinBinding } from './skin.ts';
import {
    transferSkin,
    validateTransferSkinOptions,
    type TransferSkinOptions,
    type TransferSkinReport,
} from './skin/transfer.ts';
import {
    bakeSurface,
    validateBakeOptions,
    type BakeDiagnostics,
    type BakeOptions,
} from './pbr/bake/index.ts';
import { encodeRaster, type RasterMaps, type RasterOptions } from './pbr/raster/index.ts';
import { photoMaps, validatePhotoOptions, type PhotoOptions } from './pbr/photo/index.ts';
import {
    conformMesh,
    conformRecipe,
    validateConformOptions,
    type ConformOptions,
    type ConformReport,
} from './geometry/conform.ts';

export type SurfaceEdit =
    | {
          op: 'transferSkin';
          from: string;
          to: string;
          preserve?: boolean;
          linked?: boolean;
          options?: TransferSkinOptions;
      }
    | {
          op: 'bakeSurface';
          id: string;
          from: string;
          to: string;
          options: BakeOptions;
          base?: string;
          mode?: RasterOptions['mode'];
      }
    | {
          op: 'photoMaps';
          id: string;
          from: string;
          options?: PhotoOptions;
          mode?: RasterOptions['mode'];
      }
    | { op: 'conform'; id: string; from: string; to: string; options?: ConformOptions };

export type EditStep = Edit | SurfaceEdit;
export type SurfaceResult =
    | { op: 'transferSkin'; id: string; diagnostics: TransferSkinReport }
    | { op: 'conform'; id: string; diagnostics: ConformReport }
    | {
          op: 'photoMaps' | 'bakeSurface';
          id: string;
          mode: string;
          size: number;
          bytes: number;
          credit: string;
          diagnostics?: BakeDiagnostics;
      };

function isSurface(edit: EditStep): edit is SurfaceEdit {
    return (
        edit?.op === 'bakeSurface' ||
        edit?.op === 'conform' ||
        edit?.op === 'photoMaps' ||
        edit?.op === 'transferSkin'
    );
}

// Build only the two rest surfaces and their operands. A measurement should
// not need levels, poses or materials from unrelated parts of the scene.
async function meshPair(p: Project, from: string, to: string, options: CompileOptions) {
    const input = emptyProject();
    input.meshes = {};
    for (const key of [from, to]) {
        const recipe = reference(key, p.meshes, 'mesh');
        input.meshes[key] = recipe;
        if (recipe.kind === 'solid')
            for (const piece of recipe.pieces)
                input.meshes[piece.mesh] = reference(piece.mesh, p.meshes, 'mesh');
    }
    const { meshes } = await compileProject(input, options);
    return { source: meshes[from], target: meshes[to] };
}

async function substrate(p: Project, key: string, options: CompileOptions) {
    const t = reference(key, p.textures, 'texture');
    const donor = t.kind === 'wrap' ? reference(t.source, p.textures, 'wrap source') : t;
    check(donor.kind !== 'wrap', 'a projection needs a direct texture');
    check(donor.kind !== 'image', 'surface edits need decoded pixels');
    const base = texturePixels(donor);
    const { size, data, orm } =
        t.kind === 'wrap'
            ? await wrappedPixels(
                  t,
                  (await meshPair(p, t.mesh, t.mesh, options)).source,
                  base,
                  options.signal
              )
            : base;
    return {
        size,
        base: data,
        credit:
            donor.kind === 'raster' || donor.kind === 'photo'
                ? donor.credit
                : 'Simulation · ' + key,
        orm: orm ?? new Uint8Array(data.length).fill(255),
    };
}

async function makeAsset(
    p: Project,
    step: SurfaceEdit,
    options: CompileOptions
): Promise<{ put: Edit; result: SurfaceResult }> {
    if (step.op === 'transferSkin') {
        only(step, 'op from to preserve linked options', 'skin transfer');
        const { from, to, preserve = false, linked = false } = step;
        id(from);
        id(to);
        check(from !== to, 'choose a different skin recipient');
        check(typeof preserve === 'boolean', 'skin transfer preservation');
        check(typeof linked === 'boolean', 'skin transfer link');
        if ('options' in step) validateTransferSkinOptions(step.options);
        const skins = p.skins ?? {};
        const donor = skinDonor(skins, from);
        const previous = skins[to];
        check(!previous || preserve, 'use preserve:true to keep existing skin paint');
        // A linked recipient owns only its local strokes. Do not freeze
        // generated values into the protected paint on a repeat transfer.
        let current: SkinBinding | undefined;
        let settings = step.options;
        if (previous && 'from' in previous) {
            const old = skinDonor(skins, previous.from);
            checkAnchors(old, donor);
            settings ??= previous.options;
            current = localOverrides({ ...previous, options: settings }, old);
        } else current = previous;
        const { source, target } = await meshPair(p, from, to, options);
        options.signal?.throwIfAborted();
        const { binding, report } = transferSkin(source, target, donor, settings, current);
        return {
            put: {
                op: 'skin',
                id: to,
                value: linked
                    ? {
                          from,
                          ...(settings && { options: settings }),
                          ...(previous?.paint && { paint: previous.paint }),
                          ...(previous?.surface && { surface: previous.surface }),
                      }
                    : binding,
            },
            result: { op: step.op, id: to, diagnostics: report },
        };
    }
    const { op, id: key, from } = step;
    id(key);
    id(from);
    if (op === 'conform') {
        only(step, 'op id from to options', 'conform');
        check(!Object.hasOwn(p.meshes, key), 'choose a new mesh id');
        if ('options' in step) validateConformOptions(step.options);
        const { source, target } = await meshPair(p, from, step.to, options);
        const { mesh, report } = conformMesh(source, target, step.options);
        return {
            put: { op: 'put', collection: 'meshes', id: key, value: conformRecipe(mesh) },
            result: { op, id: key, diagnostics: report },
        };
    }
    check(!Object.hasOwn(p.textures, key), 'choose a new texture id');
    let maps: RasterMaps, diagnostics: BakeDiagnostics | undefined;
    if (op === 'photoMaps') {
        only(step, 'op id from options mode', 'photo maps');
        if ('options' in step) validatePhotoOptions(step.options);
        const { base, size, credit } = await substrate(p, from, options);
        maps = photoMaps({ base, size, credit }, step.options);
    } else {
        only(step, 'op id from to options base mode', 'surface bake');
        validateBakeOptions(step.options);
        const base = 'base' in step ? await substrate(p, step.base!, options) : undefined;
        if (base) check(!step.options.credit, 'underlay credit is preserved');
        const { source, target } = await meshPair(p, from, step.to, options);
        const settings = base
            ? { size: base.size as BakeOptions['size'], ...step.options, credit: base.credit }
            : step.options;
        const baked = await bakeSurface(target, source, settings, base, options.signal);
        diagnostics = baked.diagnostics;
        check(diagnostics.hits > 0, 'no compatible surface hits, check UVs, winding and distance');
        maps = baked.maps;
    }
    const raster = encodeRaster(maps, { mode: step.mode ?? 'auto' });
    const value = { kind: 'raster', ...raster };
    return {
        put: { op: 'put', collection: 'textures', id: key, value },
        result: {
            op,
            id: key,
            credit: raster.credit,
            size: raster.size,
            mode: raster.mode,
            bytes: new TextEncoder().encode(JSON.stringify(value)).length,
            ...(diagnostics && { diagnostics }),
        },
    };
}

/** Derive at most one new asset from the current revision, then atomically
 * apply regular edits, including forward references to the new asset. No
 * mutable object is borrowed across an asynchronous computation. */
export async function applyProjectEdits(
    project: Project,
    steps: readonly EditStep[],
    options: CompileOptions = {}
): Promise<{ project: Project; generated?: SurfaceResult }> {
    options.signal?.throwIfAborted();
    check(Array.isArray(steps) && steps.length > 0 && steps.length <= 512, 'batch');
    if (!isSurface(steps[0])) {
        check(!steps.some(isSurface), 'surface operation must be first');
        return { project: editProject(project, steps as readonly Edit[]) };
    }
    finiteJson(steps);
    check(!steps.slice(1).some(isSurface), 'one surface operation per batch');
    const next = structuredClone(project);
    const expanded = checkedProject(next);
    const [step, ...rest] = structuredClone(steps);
    const { put, result } = await makeAsset(expanded, step as SurfaceEdit, options);
    options.signal?.throwIfAborted();
    return { project: editProject(next, [put, ...(rest as Edit[])]), generated: result };
}
