# From a room to a playable story

The player can move between a walkable level, tighter shots of the same
objects, and a menu. The geometry lives in one scene. A page chooses the
camera, light, caption and available actions. A choice can set a variable,
move an object or change pages. A recorded take can make that same choice
at a known tick.

## Run a small complete example

From the repository root with Node 24, dependencies installed and
`GODOT` pointing to Godot 4.7.2, run

```sh
node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs'
import { signal } from './examples/story.ts'
writeFileSync('signal.simulation', JSON.stringify(signal()), { flag: 'wx' })
JS
node scripts/scene.mjs signal.simulation --play
node scripts/scene.mjs signal.simulation --play --take solve
```

[Signal](story.ts) is a dial with a lamp. Choose Begin and
turn the dial twice. The pointer rotates about its pin. A light comes on, a
bell rings, and the ticking begins. Pause with Escape before completing
the puzzle. Run the solve take without touching the controls. Both routes
make exactly the same choices. Standalone playback has no persistent
account or user storage.

## Choose a camera for the action

Build the room around a few views that show the task clearly. Verify the
composition before adding a game overlay. Use the same model for a small
object on a desk and a close examination. The target controls both the
view direction and, by default, the focus distance.

- Choose `camera.control: 'directed'` for a fixed composition. A game or
  tracking camera should keep its composition when the player drags or
  scrolls. Use `orbit` for free inspection or `look` to rotate in place.
  For look, drag or press I, J, K and L. In a take, `lookX: 1` turns right by
  90 degrees per second, `lookY: 1` turns up. A following camera can use
  `obstacleRadius` to keep clear of solid scenery.
- Put a close shot in `story.views`. A view has a position and target.
  `fov` is vertical in degrees. Use `fit` to widen a shot on a narrow
  screen, or compose a second shot in `portrait`. Set `transition` in
  seconds on the destination page. A world-space `via` point curves
  the move. Check the middle as well as both ends for obstructions.
- On a page with `controller: true`, leave the view unset so the game
  controller can drive the camera. Attach actions to `at` positions or to
  `node` origins. With both, the position is local to the node. Add optional
  `hitMeshes` to make the visible object itself respond. A button or marker
  remains available to people who cannot hit a small mesh.
- Choose `order` explicitly. List each action once. Visible actions keep
  that order even if a storage service sorts object keys. Check keyboard,
  pointer and touch input. Arrows or Tab move between actions, number keys
  choose by index, and Enter activates a choice. On a controller page the
  arrows retain movement. Escape returns or pauses if enabled.

## Reuse geometry and artwork

For a self-contained glTF 2.0 binary, import only the assets the shot needs.
This example deliberately omits texture images for a geometry check. Run it
from the repository root with Node 24 and a local `prop.glb` you may use.

```js
import { readFileSync } from 'node:fs'
import { emptyProject, editProject, compileProject, importGlb } from './src/index.ts'
const prop = await importGlb(readFileSync('prop.glb'), {
    id: 'prop', fit: 0.6, origin: 'floor', maxTriangles: 8000, textures: 'omit'
})
console.log(prop.report)
const project = editProject(emptyProject(), [
    ...prop.edits,
    { op: 'node', scene: 'main', id: 'display', value: { model: prop.model } }
])
await compileProject(project)
```

Check the bounds, input and retained triangle counts, warnings and rig in
several poses. Simplification shares the budget across unique primitives.
A tight error threshold can make a budget impossible. The import supplies
ordinary edits, so a failed import need never modify the original document.

- Pick a scene, top-level `roots`, and an `animation` by index or choose
  `'none'`. Store more clips with `extraAnimations`. Declare looping.
  Use a `clips` binding to transition a rig between clips by index with an
  optional blend time in seconds.
- Self-contained meshes may use meshoptimizer compression. See the
  [import options](../src/import/types.ts) for the subset. To keep embedded
  PNG and JPEG sources, provide a trusted `decodeImage` function returning
  exactly the requested square of top-down RGBA8 pixels and supply credit.
  The importer does not fetch external buffers or execute code from a file.
- A painting or a cutout can be an ordinary texture. Use
  `{ kind: 'print', ...encodePrint({ size, credit, data, alpha }, { colors: 256 }) }`
  with interleaved RGB bytes and an optional separate straight alpha plane.
  Omit the palette option for full color. Sizes are 64, 128, 256, 512 and
  1024. Give the surface UVs. Reuse an atlas across objects with distinct UVs.
  A panorama is a separate equirectangular environment resource.
- Check rights and credit for every asset copied into a file. The example
  does not require an asset library or network account.

## Check light and motion together

A spot light points down local −Z. Its `spot` is the cone half-angle in
degrees. Place a `shaft` at a window with a local XY opening and a direction
vector spanning the room. `endScale` controls the width at the far end. A
shaft draws scatter and dust. A lamp illuminates nearby surfaces. A `halo`
adds a glow when its center is visible. Test it both behind and clear of a
wall. Limit shadows to important lights and set `castShadow: false` on
surfaces such as painted distant scenery.

Start with restrained light and shadow settings. For the live image,
`environment.film` can add contact shading, bloom, focus blur, split tone
and a vignette. Set a small positive `blur` before adjusting the focus
distance in a view. Water reflections use visible opaque geometry. Inspect
the edges of the screen and reflections from a second angle. A GLB export
does not reproduce the player overlay or the screen-space passes.

Use a page lighting preset for a change of time. A preset can adjust
`lights: { 'desk/lamp': { energy: 0.3 } }` when that path identifies one
local lamp. Other instances keep their values. Unspecified overrides revert
to the base scene. Bind movement and visibility separately, for example
`{ node: 'desk/key', visible: { found: 1 } }`. If a condition names several
variables all must match. A list of values for one variable allows any of
those values.

## State, sound and replay

A page can offer a new game, pause, resume, return to menu or continue.
Give a paused page an unconditional resume action. A rule can watch elapsed
time, a cue and variable values together. The first matching rule runs.
Mark brief transitions with `checkpoint: false`. Use a new `save` identifier
when an earlier checkpoint would send a player into the wrong puzzle.
A host can store the page ID and variables for a person who has access to
the game. This cannot rewind arbitrary physics. Tool-driven choices do
not write human progress.

Use a scene sound ID with `sound` or `stopSound` on an action, rule or cue.
Effects are synthesized in the player from seeded presets. Mute with M.
A human input unlocks audio. To resume ticking only while a clock is wound,
use a `tick` sound named `watch` and `story.loops: { watch: { wound: 1 } }`.
Leave autostart and manual triggers off that sound. A condition follows
saved progress and turns the sound off again when it becomes false.

Record actions with `{ choice: 'turn', steps: 30 }`. Each choice occurs
once on the first step, followed by the remaining physics ticks at 60 Hz.
The take in Signal plays the puzzle from the title. Also try a wrong move,
pause, resize, return to a checkpoint and finish by hand. Validate both the
final state and the actual recorded frames. See the [story schema](../src/story/types.ts)
and the [gameplay test](../tests/story.test.mjs).
