# GLB interchange

Use `exportGlb(compiled, scene?, options?)` to take one visible scene into a [glTF 2.0](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)
viewer or modeling application. Omitting the scene selects the project's entry. The result is a
self-contained `Uint8Array` with media type `model/gltf-binary`. The save location belongs to
the host application.

```js
import { compileProject, emptyProject, exportGlb } from '@fi3ld-org/modeling';

const project = emptyProject();
project.meshes.drum = { kind: 'cylinder', radius: 1.5, height: 2 };
project.materials.copper = { color: '#b76f47', metallic: 0.9, roughness: 0.4 };
project.scenes.main.nodes.spool = { mesh: 'drum', material: 'copper' };

const compiled = await compileProject(project);
const bytes = exportGlb(compiled, 'main');
```

## Contents

- Visible nodes and their local transforms keep the compiled hierarchy and names. Hidden
  subtrees are omitted. Instances reuse the same geometry attributes and index buffers, even
  when assigned different materials. All triangles are counterclockwise in a Y-up frame.
- Colors are converted from sRGB to linear factors. Each referenced tile embeds its RGB PNGs once,
  including occlusion, roughness and metallic in the packed ORM channels and tangent-space
  normals when present. Tangents split mirrored corners while keeping morph deltas and
  skin influences aligned. Material factors, normal scale, opacity and double-sided settings
  survive export. The relevant extensions are `KHR_materials_clearcoat`, `KHR_texture_transform`,
  `KHR_materials_unlit`, `KHR_materials_emissive_strength`, `KHR_materials_transmission`
  and [`KHR_materials_ior`](https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Khronos/KHR_materials_ior/README.md).
  Opacity controls alpha coverage independently of transmitted light. Without
  a volume extension these are thin surfaces. A viewer may show different
  magnification than the closed mesh in a still. Keep the original texture
  credit with a distribution. Relief from the player's height map stays in the source.
- The camera exports its initial pose and keyed position and target motion. Field of view
  stays fixed. Orthographic cameras use square framing. Sun and point lights use
  `KHR_lights_punctual`. Lighting can differ between viewers.
- By default, the single optional animation plays one pass of the visible nodes' keyed transforms and shape weights. Position
  and scale use stepped, linear or cubic Hermite interpolation with tangents in units per second.
  Part rotation uses quaternions sampled from the YXZ Euler curves. Sampling is bounded at 16
  segments per interval. Add intermediate source keys for very fast turns. Repeated models
  reuse animation samplers. Use a timed export to include looping and independent clock rates.

## Timed motion

Set `motionDuration` to bake a finite shot from time zero. This also works for a scene
animated entirely by procedural motion, without any keyed clips. Choose 0.001–240 seconds
and optionally set the sampling rate in integer Hz from 1 to 240. The default here is 120 Hz.

```js
const shot = exportGlb(compiled, 'main', { motionDuration: 19.8, sampleRate: 120 });
```

```sh
node scripts/scene.mjs input.simulation --scene main --glb shot.glb --motion-duration 19.8 --sample-rate 120
```

The exporter evaluates each clip on its own clock. Keys before and after the animated
range hold the first and last values. A looping clip restarts at each multiple of its
duration, including the final instant if it coincides with a restart. Cameras and morph
weights share the shot clock. The resulting GLB plays once. Choose playback repetition
in the destination viewer.

Local position, scale and YXZ rotation combine the authored track (or the rest pose)
with all time-driven `sin`, `pulse` and `spin` contributions on that property. Delay,
the inherited repeat index and phase follow the player. A scale with motion is clamped
to at least 0.001 on each axis. Identical repeated instances share curves. A different
rest transform, phase or source track can require another sampler.

The exporter preserves original keys inside the shot and adds samples for curves,
delays, loop boundaries and fast movement. Pure stepped channels use STEP. Continuous
channels use LINEAR and rotations use shortest-arc quaternion interpolation. A jump on
a continuous channel holds the left pose through the previous float32 instant.
The exporter also samples the curve one millisecond before a cut when that
time is positive. This keeps the approach to a loop reset or mixed camera cut
in editors that combine nearby keys. For example, Blender 5.3.1 can merge
the last two keys of a loop and flatten the preceding movement. An editor
that merges the keys can still blend the last millisecond across the cut.
Check the result at the destination frame rate.

The sampling rate is a starting grid. Oscillations receive at least 16 samples per
period. The exporter subdivides continuous turns above 45 degrees of combined Euler
travel and probes midpoints for orientation error above 0.005 degrees. The midpoint
threshold for position, scale or weights is 0.0001 plus one part per million of the
component magnitude. These checks guide sampling. They do not guarantee a maximum
error at every instant. Inspect extreme speeds and changes close to an Euler pole
in the destination editor.

The timed mode reserves up to 4 MiB of float32 samples across unique curves, counting
times, values and camera target samples. Camera orientation has its own budget below.
Split the shot or lower the rate if the grid exceeds the budget. The exporter also
rejects unresolvable time collisions or turns and limits subdivision to 32 levels.
Keep the editable project for retiming and changing the procedural controls.

Timed export rejects game controllers, cues, follow or smoothed cameras, and visible
parts using input drivers, aiming, inverse kinematics, dynamic or moving bodies, unrecorded fabric
or water shaders. Static collision shapes do not export. Hidden subtrees are omitted,
including their motion. Bone and shape channels retain the normal GLB binding rules.

## Recorded fabric

Set `GODOT` to the native executable and choose a duration of 1 to 1,440
whole physics ticks at 60 Hz. For example, record four seconds with

```sh
node scripts/scene.mjs flag.simulation --scene main --glb flag.glb --motion-duration 4 --bake-cloth
```

The CLI starts the project's player headlessly and records each fabric
instance from tick zero through the last tick, inclusive. The transform
sample rate is independent of the physics clock. A shared mesh can deform
differently on two objects. Ordinary GLB export never starts a process.

To supply a recording directly, pass `cloth: { ticks, tracks }` alongside
`motionDuration` to `exportGlb`. Use increasing whole ticks from zero to
`60 * motionDuration`. Follow compiled fabric node order, including hidden
parts. Each track has the instance `id`, local `positions` and unit `normals`,
plus unit `tangents` for tangent-space materials. Pack each channel as
Float32 XYZ triples in draw vertex order, one whole frame after another.
Only recorded poses are checked. Intermediate weights interpolate linearly.

The exporter tries a reduced set of morph targets and checks every recorded
vertex after float32 encoding against limits of 0.001 position units and 1°
of normal direction. If that fails, or the material requires tangents, it
keeps all poses with sparse one-hot weights. A pose outside tolerance even
at full resolution fails the export. glTF morphs can change tangent XYZ
but keep the rest handedness. The CLI reports the number of sign changes.
Check the result in your target viewer, especially for strong folds and
long recordings. Some viewers limit the number of morph targets.

One recording admits up to 16 fabric parts, 1,441 poses and 1.6 million
vertex samples across all parts. Expanded animation weights are limited
to 4,194,304 scalars across visible parts, even for sparse data. Shorten
the shot or simplify the grids if needed. Keep the simulation to change
the wind, pins or timing and record again.

## Importers that recalculate tangents

Without `motionDuration`, the default keeps authored curves as compact glTF `CUBICSPLINE` samplers. An editor that
recalculates Bézier handles on import can move a shot between the original keys. If this
happens, choose an integer `sampleRate` from 1 to 240 Hz. For a 24 fps scene, 120 Hz
gives five samples per frame.

```js
const bytes = exportGlb(compiled, 'main', { sampleRate: 120 });
```

In this mode, curved positions (including the camera), scales and smooth shape weights
use LINEAR interpolation between samples. The exporter keeps all authored keys and
adds samples at multiples of `1 / sampleRate` seconds between the first and last key
of each curve. It holds the final value through the clip's end. STEP and LINEAR tracks
and quaternion rotation sampling remain unchanged. The result approximates the curve
between samples. Increase the rate for faster changes. The destination editor may also
quantize time or recompute rotations.

The budget for added samples is 4 MiB of float32 data per export. It counts the time
and all components of every grid point inside each visible curve, once per shared
sampler. When float32 seconds coincide, the original key takes priority. Lower the
rate or shorten a clip if the exporter rejects an oversized grid.

## Camera motion

The initial camera transform uses the first position and target keys when present, including
before a delayed first key. A missing track uses the scene setting. Position keys retain
their interpolation. The exporter evaluates the eye and target on their own time grids and
writes the resulting orientation as quaternions. The optical axis is local −Z. World +Y
sets the up direction, switching to +Z when the absolute vertical component of the unit
view direction exceeds 0.999, as in the player. There is no separate roll or zoom track.
Perspective `yfov` is the authored vertical angle, converted to radians. The viewport
supplies the aspect ratio.

Discrete shots use STEP rotation. Continuous shots use shortest-arc LINEAR rotation with
adaptive subdivision. The exporter checks the orientation at quarter, midpoint and
three-quarter samples against a target of 0.003 degrees. This is a sampling tolerance.
Keys use float32 seconds, so very close cuts on long timelines may render differently
in editors that quantize to frames. Mixed stepped and continuous motion keeps the previous
pose until the preceding representable float32 time. The exporter rejects a shot if the
eye and target approach within the player's hold threshold (squared distance below
0.00001), if subdivision exceeds 64 levels, or if rotation needs more than 32,768 keys
(640 KiB for times and quaternions). Split an overly complex shot into scenes.

Without timed export, each track plays once and holds its final pose, even for a looping clip. The last key
is the end of the pass, before any reset. Follow and chase offsets export in their authored
coordinates. Runtime tracking, smoothing, interactive orbit and cue timing remain in
the player. Retain the source for those behaviors and for the editable target curves.

## Shape keys

A part with `morph` exports one glTF morph target per target mesh, in authored order.
The mesh's `extras.targetNames` preserves their names for editors that read this convention.
Positions and normals are local offsets from the base. The base keeps its UVs and triangles.
Instances with the same base and targets share these offsets, even across material changes.
Each instance carries its own rest weights, defaulting to zero.

The `weights` animation channel plays stepped, linear or smooth changes. Smooth curves use
zero-tangent cubic Hermite interpolation. On a skinned part the drawing node receives these
weights and the pivot receives transform keys. Shape changes apply before joint motion.

## Skinned meshes

A part with `joints` exports a [glTF skin](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html#skins)
in the order of its joint names. Each vertex carries up to four influences. `JOINTS_0` stores
local indices as unsigned bytes and `WEIGHTS_0` stores normalized float32 weights. Rigid
copies of the same mesh share the base geometry and omit both attributes.

The authored node transforms define the bind pose, even when the first keyframe changes it.
Each instance refers to its own joint nodes. Repeated instances share identical inverse bind
matrices. The original part remains a pivot for its children and animation. A separate scene
root named `<part>#skin` draws its mesh because glTF derives the pose from the joints alone.
With a sibling skeleton and no attachments the pivot can produce an informational empty-node
notice. The pivot preserves the part's name and local transform.

The exporter uses the original full-resolution mesh. Keep the editable project
for detail requests, geometry recipes, weight painting and envelopes, hidden objects, physics,
controller and event logic, procedural motion, aiming and inverse kinematics,
live fabric, animated water and atmosphere. Generated parts and baked clips use the same
export rules as ordinary parts and clips. The procedural recipe remains in the source.
The file embeds no scripts, file paths or external references.

## Verification

Run the [binary and animation tests](../../tests/gltf.test.mjs),
[sampled export tests](../../tests/gltf-sampled.test.mjs),
[timed motion tests](../../tests/gltf-motion.test.mjs),
[camera tests](../../tests/gltf-camera.test.mjs),
[skin tests](../../tests/gltf-skin.test.mjs) and [shape tests](../../tests/gltf-shapes.test.mjs)
with `node --test tests/gltf*.test.mjs`
from the package root. They use built-in Node modules to
inspect chunk alignment, index widths, winding, sampler reuse, materials and CRC-checked PNGs.
The skin and shape tests reconstruct vertices from the binary at rest and in the first pose.
The camera tests decode the exported samplers and compare the resulting eye and complete
orientation basis with an independent evaluation of the player curves.
Set `GODOT` to the Godot executable to compare the timed GLB's world transforms
against the headless player's poses at sampled and intermediate times.

For an independent check, run the [Khronos glTF Validator](https://github.com/KhronosGroup/glTF-Validator)
on a generated file. The optional validator package can also consume bytes in memory, without
sending the file to a service.

```js
import validator from 'gltf-validator';

const { issues } = await validator.validateBytes(bytes);
console.log(issues.numErrors, issues.numWarnings, issues.messages);
```

Retained UV coordinates on untextured meshes can produce an informational unused-attribute
notice. Editors can reuse these UVs when a texture is assigned later.
