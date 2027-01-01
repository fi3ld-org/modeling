import { numbers, reference } from '../../src/checks.ts';
import { decodePanorama } from '../../src/panorama.ts';
import { scalar, vector } from './materials.mjs';

// Cycles reads linear Radiance directly. Encode literal 128-byte packets so
// that even arbitrary RGBE pixels can never be parsed as run instructions.
// Every validated width is a multiple of 128. No project text enters the file.
function radiance(image) {
    const { width, height, rgbe } = decodePanorama(image);
    const header = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ' + height + ' +X ' + width + '\n';
    const bytes = Buffer.alloc(header.length + height * (4 + 4 * (width + width / 128)));
    let out = bytes.write(header);
    // Cap outliers near Godot's RGB9E5 ceiling to avoid infinities in
    // lighting. Ordinary HDR mantissas and exponents round-trip exactly.
    for (let i = 3; i < rgbe.length; i += 4) {
        const e = rgbe[i];
        if (e > 144) {
            const gain = 2 ** (e - 144);
            for (let c = i - 3; c < i; c++) rgbe[c] = Math.min(255, rgbe[c] * gain);
            rgbe[i] = 144;
        }
    }
    for (let y = 0; y < height; y++) {
        bytes.writeUInt16BE(0x0202, out);
        bytes.writeUInt16BE(width, out + 2);
        out += 4;
        for (let c = 0; c < 4; c++) {
            let at = 4 * width * y + c;
            for (let x = 0; x < width; x += 128) {
                bytes[out++] = 128;
                for (let i = 0; i < 128; i++, at += 4) bytes[out++] = rgbe[at];
            }
        }
    }
    return bytes;
}

export function panorama(env, panoramas, asset) {
    const { skyEnergy = 1, skyRotation = 0 } = env;
    numbers(skyEnergy, 0, 32, 'skyEnergy');
    numbers(skyRotation, -1000, 1000, 'skyRotation');
    const image = reference(env.panorama, panoramas ?? {}, 'panorama');
    asset('sky.hdr', radiance(image));
    // Godot measures longitude from -Z toward +X. Cycles uses +X toward
    // -Y with +Z up. Rx(pi/2), Rz(pi/2) maps (x,y,z) to (z,x,y), then
    // undo the authored sky orientation when looking up the incoming ray.
    const rotation = vector([Math.PI / 2, 0, Math.PI / 2 - (skyRotation % (2 * Math.PI))]);
    const energy = scalar(skyEnergy);
    return {
        nodes: `<mapping name="orient" mapping_type="vector" rotation="${rotation}"/>
<environment_texture name="probe" filename="sky.hdr" projection="equirectangular" colorspace="data"/>
<mix name="gradient" mix_type="multiply" color2="${energy} ${energy} ${energy}" fac="1"/>`,
        links: `<connect from="ray position" to="orient vector"/>
<connect from="orient vector" to="probe vector"/>
<connect from="probe color" to="gradient color1"/>`,
    };
}
