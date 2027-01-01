import { png } from '../../src/gltf/binary.ts';
import { rgb } from '../../src/ink.ts';

export function scalar(n) {
    if (!Number.isFinite(n)) throw new Error('Expected finite numeric data for the renderer');
    return String(n);
}

export function vector(values) {
    return Array.from(values, scalar).join(' ');
}

function linear(b) {
    const n = b / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

export function lightColor(hex, power = 1) {
    return vector(Array.from(rgb(hex), (byte) => linear(byte) * power));
}

// Tint at texture resolution in linear space. This also keeps the material graph
// simple enough to round-trip through the standalone XML reader.
function tinted(values, hex) {
    if (hex.toLowerCase() === '#ffffff') return values;
    const gain = Array.from(rgb(hex), linear);
    return values.map((value, i) => {
        const v = linear(value) * gain[i % 3];
        return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    });
}
function connect(from, to) {
    return '<connect from="' + from + '" to="' + to + '"/>';
}

export function surface(id, material, texture, asset) {
    const m = material;
    let shader = '<shader name="m' + scalar(id) + '">';
    const color = lightColor(m.color);
    const metallic = m.metallic ?? (texture?.orm ? 1 : 0);
    const roughness = m.roughness ?? (texture?.orm ? 1 : 0.7);
    let links = '';
    if (texture) {
        const { size, data, orm, normal } = texture;
        shader += '<texture_coordinate name="uv"/>';
        const image = (name, bytes) => {
            // File names are local ordinals. No authored strings enter the XML.
            asset(
                't' + id + name + '.png',
                png({ size, data: bytes, alpha: name === 'base' ? texture.alpha : undefined })
            );
            shader +=
                '<image_texture name="' +
                name +
                '" filename="t' +
                id +
                name +
                '.png" colorspace="' +
                (name === 'base' ? '__builtin_srgb' : 'data') +
                '"/>' +
                connect('uv uv', name + ' vector');
        };
        image('base', tinted(data, m.color));
        if (texture.alpha) {
            shader +=
                '<math name="coverage" math_type="multiply" value2="' +
                scalar(m.opacity ?? 1) +
                '"/>' +
                connect('base alpha', 'coverage value1');
            let coverage = 'coverage value';
            if (m.alphaCutoff !== undefined) {
                shader +=
                    '<math name="clip" math_type="greater_than" value2="' +
                    scalar(m.alphaCutoff - 0.000001) +
                    '"/>' +
                    connect(coverage, 'clip value1');
                coverage = 'clip value';
            }
            links += connect(coverage, m.unlit ? 'fade fac' : 's alpha');
        }
        links += connect('base color', m.unlit ? 's color' : 's base_color');
        if (!m.unlit && orm) {
            const scaled = orm.map((v, i) => Math.round(v * [1, roughness, metallic][i % 3]));
            image('orm', scaled);
            shader += '<separate_color name="channels"/>' + connect('orm color', 'channels color');
            links += connect('channels g', 's roughness') + connect('channels b', 's metallic');
        }
        if (!m.unlit && normal) {
            image('norm', normal);
            shader +=
                '<normal_map name="n" strength="' +
                scalar(m.normalScale ?? 1) +
                '"/>' +
                connect('norm color', 'n color');
            links += connect('n normal', 's normal');
            if (m.coat) links += connect('n normal', 's coat_normal');
        }
    }
    if (m.unlit) {
        shader += '<emission name="s" color="' + color + '" strength="1"/>';
        if ((m.opacity ?? 1) < 1 || texture?.alpha) {
            shader +=
                '<transparent_bsdf name="pass"/><mix_closure name="fade" fac="' +
                scalar(m.opacity ?? 1) +
                '"/>';
            links +=
                connect('pass BSDF', 'fade closure1') +
                connect('s emission', 'fade closure2') +
                connect('fade closure', 'output surface');
        } else links += connect('s emission', 'output surface');
    } else {
        // Transmission bends rays at a dielectric interface. Alpha still controls
        // coverage independently, including on coated and textured surfaces.
        const optics =
            m.transmission === undefined
                ? ''
                : ` transmission_weight="${scalar(m.transmission)}" ior="${scalar(m.ior ?? 1.5)}"`;
        shader +=
            '<principled_bsdf name="s" base_color="' +
            color +
            '" roughness="' +
            scalar(roughness) +
            '" metallic="' +
            scalar(metallic) +
            '" coat_weight="' +
            scalar(m.coat ?? 0) +
            '" coat_roughness="' +
            scalar(m.coatRoughness ?? 0.16) +
            '"' +
            optics +
            ' alpha="' +
            scalar(m.opacity ?? 1) +
            '" emission_color="' +
            lightColor(m.emission ?? '#000000') +
            '" emission_strength="' +
            scalar(m.emission ? (m.energy ?? 1) : 0) +
            '"/>';
        links += connect('s BSDF', 'output surface');
    }
    return shader + links + '</shader>';
}
