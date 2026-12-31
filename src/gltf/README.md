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
  `KHR_materials_unlit` and `KHR_materials_emissive_strength`. Keep the original texture
  credit with a distribution. Relief from the player's height map stays in the source.
- The camera exports its initial pose and keyed position and target motion. Field of view
  stays fixed. Orthographic cameras use square framing. Sun and point lights use
  `KHR_lights_punctual`. Lighting can differ between viewers.
- The single optional animation plays one pass of the visible nodes' keyed transforms and shape weights. Position
  and scale use stepped, linear or cubic Hermite interpolation with tangents in units per second.
  Part rotation uses quaternions sampled from the YXZ Euler curves. Sampling is bounded at 16
  segments per interval. Add intermediate source keys for very fast turns. Repeated models
  reuse animation samplers. Looping and independent clock rates belong to the player.

## Importers that recalculate tangents

The default keeps authored curves as compact glTF `CUBICSPLINE` samplers. An editor that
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

Each track plays once and holds its final pose, even for a looping clip. The last key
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
[camera tests](../../tests/gltf-camera.test.mjs),
[skin tests](../../tests/gltf-skin.test.mjs) and [shape tests](../../tests/gltf-shapes.test.mjs)
with `node --test tests/gltf*.test.mjs`
from the package root. They use built-in Node modules to
inspect chunk alignment, index widths, winding, sampler reuse, materials and CRC-checked PNGs.
The skin and shape tests reconstruct vertices from the binary at rest and in the first pose.
The camera tests decode the exported samplers and compare the resulting eye and complete
orientation basis with an independent evaluation of the player curves.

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
