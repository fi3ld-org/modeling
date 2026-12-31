import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Both the Web export and the standalone runner package this exact set of
// trusted resources. The project sent to the player is always data.
export const playerFiles = Object.freeze([
    'project.godot',
    'player.tscn',
    'player.gd',
    'stage.gd',
    'controller.gd',
    'mesh.gd',
    'motion.gd',
    'rig.gd',
    'replay.gd',
    'take.gd',
    'skin.gd',
    'skin_surface.gd',
    'fabric.gd',
    'shapes.gd',
    'materials.gd',
    'optics.gd',
    'capture.gd',
    'observation.gd',
    'framing.gd',
]);

export function stagePlayer(dir, project, take) {
    for (const name of playerFiles) {
        copyFileSync(new URL('../godot/' + name, import.meta.url), join(dir, name));
    }
    const data = take === undefined ? project : { ...project, bootTake: take };
    writeFileSync(join(dir, 'project.json'), JSON.stringify(data), { flag: 'wx' });
}
