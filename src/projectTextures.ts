import { checkImageSize, type ImageSource, type ImageSize } from './image.ts';
import { check } from './checks.ts';
import type { Mesh } from './geometry/types.ts';
import { type PixelMaps, texturePixels } from './texture.ts';
import type { Texture, WrapTexture } from './types.ts';
import { wrapTexture } from './pbr/wrap/index.ts';
import { prepareInk } from './ink.ts';

type Entry = { key: string; value: PixelMaps | ImageSource; base?: Mesh; source?: PixelMaps };
export type TextureCache = Map<string, Entry>;

// Painting the donor changes every projection. Painting a projection
// belongs in its own chart, independent of all the other surfaces.
export async function wrappedPixels(
    t: WrapTexture,
    base: Mesh,
    source: PixelMaps,
    signal?: AbortSignal
): Promise<PixelMaps> {
    const { pixels, report } = await wrapTexture(base, source, t.size, t.options, signal);
    const data = t.strokes ? prepareInk(t.strokes, t.size).paint(pixels.data) : pixels.data;
    return { ...pixels, data, wrap: report };
}

export async function compileTextures(
    recipes: Record<string, Texture>,
    meshes: Map<string, { base: Mesh }>,
    previous: TextureCache,
    signal?: AbortSignal,
    imageSizeLimit: ImageSize = 4096
) {
    checkImageSize(imageSizeLimit);
    const maps: TextureCache = new Map();
    const textures: Record<string, PixelMaps | ImageSource> = {};
    for (const [name, recipe] of Object.entries(recipes)) {
        if (recipe.kind === 'wrap') continue;
        const t =
            recipe.kind === 'image' && recipe.size > imageSizeLimit
                ? { ...recipe, size: imageSizeLimit }
                : recipe;
        const old = previous.get(name),
            key = JSON.stringify(t);
        const value = old?.key === key ? old.value : t.kind === 'image' ? t : texturePixels(t);
        maps.set(name, { key, value });
    }
    // Project in source order but always after direct inputs. Mesh identity
    // includes operands of a boolean and the final authored UVs. Skin, LOD,
    // pose and camera changes cannot affect the rest-space projection.
    for (const [name, t] of Object.entries(recipes)) {
        if (t.kind === 'wrap') {
            const base = meshes.get(t.mesh)!.base,
                source = maps.get(t.source)!.value;
            check(!('kind' in source), 'projection needs decoded pixels');
            const old = previous.get(name),
                key = JSON.stringify(t);
            const value =
                old?.key === key && old.base === base && old.source === source
                    ? old.value
                    : await wrappedPixels(t, base, source, signal);
            signal?.throwIfAborted();
            maps.set(name, { key, value, base, source });
        }
        textures[name] = maps.get(name)!.value;
    }
    return { maps, textures };
}
