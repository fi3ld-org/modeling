import { check } from '../checks.ts';
import { encodeImage } from '../image.ts';
import { png } from '../gltf/binary.ts';
import { encodePrint } from '../print.ts';
import { encodePhoto } from '../pbr/photoSource.ts';
import { encodeRaster } from '../pbr/raster/index.ts';
import { images } from './images.ts';
import { at, extensions, index, integer, object, optional, scalar, vector } from './reader.ts';
import type { Data, Glb } from './reader.ts';
import type { ImportGlbOptions, Warn } from './types.ts';
import type { Material, Texture } from '../types.ts';

export type UV = { channel: number; x: number; y: number; sx: number; sy: number; angle: number };
export type Style = { material: string; uv?: UV };
const unit = (n: unknown) => scalar(n, 0, 1, 'material factor');
function color(rgb: number[]) {
    return (
        '#' +
        rgb
            .slice(0, 3)
            .map((v) => {
                const s = unit(v) <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
                return Math.round(255 * s)
                    .toString(16)
                    .padStart(2, '0');
            })
            .join('')
    );
}
function mapping(info: Data): UV {
    const t = object(optional(extensions(info).KHR_texture_transform, {}), 'texture transform');
    const channel = integer(
        optional(t.texCoord, optional(info.texCoord, 0)),
        0,
        7,
        'texture coordinates'
    );
    const [x, y] = vector(optional(t.offset, [0, 0]), 2, 'texture offset');
    const [sx, sy] = vector(optional(t.scale, [1, 1]), 2, 'texture scale');
    return {
        channel,
        x,
        y,
        sx,
        sy,
        angle: scalar(optional(t.rotation, 0), -10000, 10000, 'texture rotation'),
    };
}

function factors(m: Data, omit: boolean): Material {
    const p = object(optional(m.pbrMetallicRoughness, {}), 'metallic roughness');
    const rgba = vector(optional(p.baseColorFactor, [1, 1, 1, 1]), 4, 'base color');
    const value: Material = {
        color: color(rgba),
        metallic: unit(optional(p.metallicFactor, 1)),
        roughness: unit(optional(p.roughnessFactor, 1)),
    };
    const mode = optional(m.alphaMode, 'OPAQUE');
    check(mode === 'OPAQUE' || mode === 'BLEND' || mode === 'MASK', 'GLB alpha mode');
    const opacity = unit(rgba[3]);
    if (mode !== 'OPAQUE') value.opacity = opacity;
    if (mode === 'MASK') value.alphaCutoff = unit(optional(m.alphaCutoff, 0.5));
    if (m.doubleSided !== undefined) {
        check(typeof m.doubleSided === 'boolean', 'GLB double-sided flag');
        value.doubleSided = m.doubleSided;
    }
    const ext = extensions(m);
    if (ext.KHR_materials_unlit !== undefined) value.unlit = true;
    if (ext.KHR_materials_transmission !== undefined) {
        const transmission = object(ext.KHR_materials_transmission, 'transmission');
        check(
            omit || transmission.transmissionTexture === undefined,
            'GLB transmission map unsupported'
        );
        value.transmission = unit(optional(transmission.transmissionFactor, 0));
    }
    if (ext.KHR_materials_ior !== undefined) {
        const ior = object(ext.KHR_materials_ior, 'IOR');
        value.transmission ??= 0;
        value.ior = scalar(optional(ior.ior, 1.5), 1, 3, 'IOR');
    }
    if (ext.KHR_materials_clearcoat !== undefined) {
        const coat = object(ext.KHR_materials_clearcoat, 'clear coat');
        check(
            omit ||
                (coat.clearcoatTexture === undefined &&
                    coat.clearcoatRoughnessTexture === undefined &&
                    coat.clearcoatNormalTexture === undefined),
            'GLB clear coat maps unsupported'
        );
        value.coat = unit(optional(coat.clearcoatFactor, 0));
        value.coatRoughness = unit(optional(coat.clearcoatRoughnessFactor, 0));
    }
    if (m.emissiveFactor !== undefined) {
        value.emission = color(vector(m.emissiveFactor, 3, 'emission'));
        if (ext.KHR_materials_emissive_strength !== undefined) {
            const strength = object(ext.KHR_materials_emissive_strength, 'emission strength');
            value.energy = scalar(
                optional(strength.emissiveStrength, 1),
                0,
                16,
                'emissive strength'
            );
        }
    }
    check(omit || m.emissiveTexture === undefined, 'GLB emissive textures unsupported');
    check(
        !value.unlit || (value.transmission === undefined && value.coat === undefined),
        'GLB mixed unlit and physical shading'
    );
    return value;
}

/** All channels in a Simulation raster share a UV mapping. Keep sRGB
 * color separate from linear normal, occlusion, roughness and metalness. */
export function materials(doc: Glb, options: ImportGlbOptions, warn: Warn) {
    const table = doc.list('materials', 1024),
        maps = doc.list('textures', 1024),
        samplers = doc.list('samplers', 1024);
    const source = images(doc, options),
        size = options.size ?? 128;
    const cache = new Map<number, Style>(),
        rasterIds = new Map<string, string>();
    const definitions: Record<string, Material> = {},
        textures: Record<string, Texture> = {};
    const credit = options.credit ?? 'Embedded GLB texture';
    let remaining = 2_097_152;
    async function add(ref: unknown) {
        const i = ref === undefined ? -1 : index(table, ref, 'material');
        const prior = cache.get(i);
        if (prior) return prior;
        check(cache.size < 256, 'GLB material budget');
        const m = i < 0 ? {} : at(table, i, 'material');
        const omit = options.textures === 'omit';
        const value = factors(m, omit);
        const style: Style = { material: options.id + '_mat' + cache.size };
        definitions[style.material] = value;
        cache.set(i, style);
        const p = object(optional(m.pbrMetallicRoughness, {}), 'metallic roughness');
        const inputs = [
            p.baseColorTexture,
            p.metallicRoughnessTexture,
            m.normalTexture,
            m.occlusionTexture,
        ];
        if (omit) {
            if (inputs.some((info) => info !== undefined) || m.emissiveTexture !== undefined)
                warn('Textures were omitted by request. Scalar material factors were retained.');
            return style;
        }
        if (!inputs.some((info) => info !== undefined)) return style;
        const references = inputs.map((item) => {
            if (item === undefined) return;
            const info = object(item, 'texture reference');
            const map = at(maps, info.index, 'texture');
            if (map.sampler !== undefined) {
                const sampler = at(samplers, map.sampler, 'sampler');
                check(
                    optional(sampler.wrapS, 10497) === 10497 &&
                        optional(sampler.wrapT, 10497) === 10497,
                    'GLB requires repeating textures'
                );
                if (sampler.magFilter === 9728 || sampler.minFilter === 9728)
                    warn('Nearest-neighbor samplers use the renderer’s default filtering.');
            }
            const uv = mapping(info);
            if (style.uv)
                check(
                    JSON.stringify(style.uv) === JSON.stringify(uv),
                    'GLB material maps use different UV transforms'
                );
            style.uv = uv;
            return source.resolve(map.source);
        });
        const uv = style.uv!;
        if (!uv.angle && !uv.x && !uv.y && uv.sx === uv.sy && uv.sx >= 0.001 && uv.sx <= 1000) {
            if (uv.sx !== 1) value.uvScale = uv.sx;
            uv.sx = uv.sy = 1;
        }
        const normal =
            m.normalTexture === undefined ? undefined : object(m.normalTexture, 'normal texture');
        if (normal) value.normalScale = scalar(optional(normal.scale, 1), 0, 4, 'normal scale');
        const ao =
            m.occlusionTexture === undefined
                ? 1
                : unit(optional(object(m.occlusionTexture, 'occlusion').strength, 1));
        if (size >= 1024) {
            const [base, orm, normal, occlusion] = references;
            const alpha = m.alphaMode === 'BLEND' || m.alphaMode === 'MASK';
            const key = JSON.stringify([references.map((r) => r?.view), ao, alpha]);
            const existing = rasterIds.get(key);
            if (existing) {
                value.texture = existing;
                return style;
            }
            check(rasterIds.size < 64, 'GLB texture budget');
            const id = options.id + '_tex' + rasterIds.size;
            textures[id] = encodeImage({
                size,
                credit,
                alpha,
                base: base
                    ? source.original(base)
                    : png({ size: 1, data: Uint8Array.of(255, 255, 255) }),
                ...(normal && { normal: source.original(normal) }),
                ...(orm && { orm: source.original(orm) }),
                ...(occlusion &&
                    occlusion.view !== orm?.view && { ao: source.original(occlusion) }),
                ...((orm || occlusion) && { occlusion: occlusion ? ao : 0 }),
            });
            rasterIds.set(key, id);
            value.texture = id;
            return style;
        }
        const albedo = references[0] ? await source.read(references[0]) : undefined;
        let alpha: Uint8Array | undefined;
        if (albedo && (m.alphaMode === 'BLEND' || m.alphaMode === 'MASK')) {
            const first = albedo[3];
            for (let j = 7; j < albedo.length; j += 4)
                if (first !== albedo[j]) {
                    alpha = new Uint8Array(size * size);
                    for (let i = 0; i < alpha.length; i++) alpha[i] = albedo[4 * i + 3];
                    break;
                }
            if (!alpha) value.opacity = (value.opacity! * first) / 255;
        }
        const print = !!value.unlit || !!alpha;
        check(
            !print || !references.slice(1).some(Boolean),
            'GLB unlit or variable-alpha maps cannot share a texture with physical maps'
        );
        const key = JSON.stringify([references.map((r) => r?.view), ao, print, !!alpha]);
        const existing = rasterIds.get(key);
        if (existing) {
            value.texture = existing;
            return style;
        }
        check(
            rasterIds.size < 64 && (remaining -= size * size) >= 0,
            'GLB texture budget. Reduce size'
        );
        const count = size * size,
            base = new Uint8Array(3 * count).fill(255);
        if (albedo)
            for (let i = 0; i < count; i++)
                for (let k = 0; k < 3; k++) base[3 * i + k] = albedo[4 * i + k];
        const id = options.id + '_tex' + rasterIds.size;
        rasterIds.set(key, id);
        value.texture = id;
        if (print) {
            textures[id] = {
                kind: 'print',
                ...encodePrint({ size, credit, data: base, ...(alpha && { alpha }) }),
            };
        } else if (!references.slice(1).some(Boolean)) {
            textures[id] = {
                kind: 'photo',
                ...encodePhoto(
                    { size, base, credit },
                    {
                        seam: 0,
                        occlusion: 0,
                        relief: 0,
                        roughness: 1,
                        metallic: 1,
                    }
                ),
            };
        } else {
            const mr = references[1] ? await source.read(references[1]) : undefined;
            const map = references[2] ? await source.read(references[2]) : undefined;
            const oc = references[3] ? await source.read(references[3]) : undefined;
            const orm = new Uint8Array(3 * count),
                normals = new Uint8Array(3 * count);
            for (let i = 0; i < count; i++) {
                orm[3 * i] = oc ? Math.round(255 + (oc[4 * i] - 255) * ao) : 255;
                orm[3 * i + 1] = mr?.[4 * i + 1] ?? 255;
                orm[3 * i + 2] = mr?.[4 * i + 2] ?? 255;
                normals[3 * i] = map?.[4 * i] ?? 128;
                normals[3 * i + 1] = map?.[4 * i + 1] ?? 128;
                normals[3 * i + 2] = map?.[4 * i + 2] ?? 255;
            }
            if (size === 512) warn('512 px maps use compact raster storage.');
            textures[id] = {
                kind: 'raster',
                ...encodeRaster(
                    { size, credit, base, normal: normals, orm },
                    { mode: size === 512 ? 'compact' : 'lossless' }
                ),
            };
        }
        warn('Embedded images decoded to ' + size + ' × ' + size + ' texels.');
        return style;
    }
    return { definitions, textures, add };
}
