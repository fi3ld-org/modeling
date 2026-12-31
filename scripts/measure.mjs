import assert from 'node:assert/strict';
import { example, labs } from '../examples/index.ts';
import { ProjectCompiler, packProject } from '../src/index.ts';

const wireBytes = (value) => Buffer.byteLength(JSON.stringify(value));
function restored(update, previous) {
    const current = structuredClone(update);
    for (const table of ['meshes', 'textures']) {
        for (const id of Object.keys(current[table])) current[table][id] ??= previous[table][id];
    }
    for (const [id, scene] of Object.entries(current.scenes)) {
        for (const key of ['nodes', 'channels']) scene[key] ??= previous.scenes[id][key];
    }
    return current;
}

// A deterministic edit across every lab. These are UTF-8 bytes between the
// compiler and the player. They do not measure RPC latency or model tokens.
let full = 0,
    delta = 0;
for (const name of labs) {
    const compiler = new ProjectCompiler();
    const p = example(name);
    const original = await compiler.compile(p);
    p.scenes.main.camera.position[0] += 0.125;
    const moved = await compiler.compile(p);
    const baseline = packProject(moved);
    const changed = packProject(moved, original);
    assert.deepEqual(restored(changed, packProject(original)), baseline);
    const a = wireBytes(baseline),
        b = wireBytes(changed);
    console.log(JSON.stringify({ name, full: a, delta: b }));
    full += a;
    delta += b;
}
console.log(JSON.stringify({ full, delta, savedPercent: +((1 - delta / full) * 100).toFixed(2) }));
