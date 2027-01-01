import { check } from './checks.ts';

/** Pack at the player/export boundary. Editing keeps straight alpha separate
 * so painting a label cannot inadvertently fill the transparent area. */
export function rgba(rgb: Uint8Array, alpha: Uint8Array) {
    check(rgb.length === 3 * alpha.length, 'RGB and alpha dimensions');
    const data = new Uint8Array(alpha.length * 4);
    for (let i = 0; i < alpha.length; i++) {
        data[i * 4] = rgb[i * 3];
        data[i * 4 + 1] = rgb[i * 3 + 1];
        data[i * 4 + 2] = rgb[i * 3 + 2];
        data[i * 4 + 3] = alpha[i];
    }
    return data;
}
