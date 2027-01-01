# Modeling

Build a model once, animate it and play a scene that uses the same parts. A
`.simulation` file holds the recipes, materials, animation tracks, models, scenes
and game rules in a single JSON document. The compiler builds indexed meshes and
textures. A small Godot 4 player owns rendering, interaction and physics.

The package runs independently and supplies the same source to FI3LD. No account,
language model, backend or embedded user script is required.

## Try it

Use Node.js 24 and pnpm 10.24.0. Clone this repository and run the following
commands in its root.

```sh
pnpm install --frozen-lockfile
pnpm test
node scripts/measure.mjs
node scripts/scene.mjs modeling --file camera.simulation --glb camera.glb
node scripts/scene.mjs simulation --scene orbit --glb orbit.glb
```

The measurement script moves one camera in each example, checks that the incremental
message restores the exact full project and reports the byte counts.

Files are written only to new paths. Open the GLB with a glTF 2.0 viewer. Keep the
Simulation file for editing. To see the live examples, put Godot 4.7.2 on PATH as
`godot` or set `GODOT` to its executable. The launcher stages a temporary copy of
the trusted player. It accepts a lab name or a saved Simulation file.

```sh
node scripts/scene.mjs camera.simulation --play
node scripts/scene.mjs animation --play
node scripts/scene.mjs game --play
node scripts/scene.mjs simulation --play
```

In an orbit view, drag to orbit, scroll to zoom and right-click to restore
the authored camera. Press R to restart. A game can direct its own camera. In the courier example, follow the path with W or the up
arrow. A and D steer. Space jumps and E activates actions where defined. Set
`GODOT` before running `pnpm test` to include the headless physics test.

[Make a playable story](examples/interactive.md) · [Explore the labs](examples/README.md) · [Geometry recipes](src/geometry/README.md)
· [GLB export and its limits](src/gltf/README.md) · [Document types](src/types.ts)

## Author a file

```js
import { writeFileSync } from 'node:fs';
import { emptyProject, editProject, compileProject, inspectMesh, exportGlb } from './dist/index.js';

const project = editProject(emptyProject(), [
    { op: 'put', collection: 'meshes', id: 'hoop', createOnly: true,
      value: { kind: 'torus', radius: 1, tube: 0.14, segments: 72, rings: 18 } },
    { op: 'put', collection: 'materials', id: 'brass',
      value: { color: '#e6a14e', metallic: 0.72, roughness: 0.26 } },
    { op: 'node', scene: 'main', id: 'orrery', createOnly: true,
      value: { mesh: 'hoop', material: 'brass', motion: [
          { property: 'rotation', wave: 'spin', amount: [6.283185, 0, 0], period: 10 }
      ] } }
]);
const compiled = await compileProject(project);
console.log(inspectMesh(compiled.meshes.hoop).closed);
writeFileSync('orrery.simulation', JSON.stringify(project), { flag: 'wx' });
writeFileSync('orrery.glb', exportGlb(compiled), { flag: 'wx' });
```

`editProject` validates the whole batch and leaves its input untouched. Use
`readProject` for serialized documents and reuse one `ProjectCompiler` during
interactive editing. Units are meters, seconds and radians. Y points up. The
default forward direction is negative Z. Instances and clip targets use stable
names. Repeated parts use zero-based suffixes such as `petal@3`. Slashes separate
instances from their children in the compiled scene.

Use `createOnly: true` on a `put` or `node` when adding a new resource or
part. A name already in use in that collection, scene or model, even from
an earlier operation in the same batch, rejects the batch. Omit the flag for
an intentional replacement. Check who uses a shared resource first.

Recipe errors in a project identify the mesh, even when it is first
visited as an operand of a solid. For example, a box 0.109 units thick
needs a bevel strictly below 0.0545. Correct the named recipe and retry
the batch against the unchanged source.

Change settings without copying the scene's nodes. For example,
`{op: "scene", id: "main", value: {environment: {shadows: true}}}` replaces the
environment. Omitted settings are preserved. Supply `remove: ["environment"]`
to return to the default. A `model` edit can change the list of clips. Use
`{op: "cue", scene: "main", id: "done", value: {at: 4, finish: true}}` to
replace a single cue. Use `removeCue` with the same IDs to delete it.
All edits in a batch share one validation boundary for the resulting document.

### Change one occurrence of a shared part

Use `inspectUsage(project,{collection:'materials',id:'red'})` on a validated
project to find the affected parts. The same query works for meshes, models,
clips and textures. `total` counts paths expanded in scenes, including hidden
parts and repetitions. `scenes` breaks that count down by scene. `authored`
counts explicit references, even in unused definitions. Both lists use the
same `offset` and `limit` (1 to 12, default 6). Follow `nextOffset` until absent.
`hidden` describes the initial hierarchy before cue changes.

Suppose the path `ship/mast/flag` in scene `night` uses the models `boat` and
`rig`. To recolor only that flag while preserving its path, copy the two
models that lead to it and change the new definition in one edit.

```js
const next = editProject(project, [
    {op:'localModel',id:'night',path:'ship/mast',
        copies:[['boat','nightBoat'],['rig','nightRig']]},
    {op:'node',model:'nightRig',id:'flag',
        value:{...project.models.rig.nodes.flag,material:'green'}}
])
```

The path ends at the part that instances the innermost model. Supply one
pair of expected source and fresh destination IDs per hop, up to 12.
A repeated part on this path would change all copies, so the edit rejects
it. Clips, geometry and materials keep their IDs. To sculpt just that flag,
also copy its mesh and point the new part at the copy.

Inspect the [modeling recipes and modifiers](src/geometry/README.md) to choose
a tool. `pickMesh(mesh, origin, direction)` returns a local hit or null. Use
`{op: "modifier", id: "hull", value: {kind: "loop", levels: 1}}` in an edit batch
to append a modifier. Supply `index` to replace an existing one. Remove a step
with `{op: "removeModifier", id: "hull", index: 0}`. All indices start at zero.

For a selected triangle, use
`inspectTopology(mesh, {kind: 'edge', around: {kind: 'face', id: hit.triangle}})`.
The result names adjacent elements on the full mesh and distinguishes welded
vertices from copies along material, UV and normal seams. Each modifier addresses
the result of the preceding step. Inspect again after changing topology.
For several questions about the same mesh, use `const query = prepareTopology(mesh)`
and pass each selector to `query`. Rebuild the index when the mesh changes.

For soft surfaces, keep the original quadrilaterals in a control cage. At each
Catmull–Clark level every quad becomes four. Each group of resulting triangles
retains the parent quad's identity. This lets a client select a finished surface
and edit a handful of control points instead of rewriting its whole mesh.

```ts
const panel = {
    kind: 'cage' as const, levels: 2 as const,
    positions: [-1,-1,0, 1,-1,0, 1,1,0, -1,1,0],
    quads: [0,1,2,3]
}
const project = editProject(emptyProject(), [
    {op:'put', collection:'meshes', id:'panel', value:panel}
])
const hit = pickMesh(buildMesh(panel), [0,0,3], [0,0,-1])
const quad = hit && cageAtTriangle(panel, hit.triangle)
if (quad) {
    const vertex = quad.points[2]
    const next = editProject(project, [
        {op:'cage', id:'panel', points:[[vertex.id,1,1,0.3]], uv:[[quad.id,2,0.8,1]]}
    ])
    console.log(next.meshes.panel)
}
```

Use the named exports from this package. In a cage edit, `points` specifies
absolute XYZ positions in local space. The first two fields of a UV edit
are the quad ID and corner (0 to 3). Mark a crease with `crease:[[a,b]]` using
the two ends of an edge. Use `smooth:[[a,b]]` to remove that mark. Choose levels
0 to 4. Remove painted weights before changing resolution and repaint afterwards.
When a modifier can reorder faces, `cageAtTriangle` leaves the mapping undefined.
Read the authored net directly with `inspectCage(panel, {kind:'point',ids:[2,3]})`.

Cut through a strip of panels with
`{op:'cutLoop',id:'panel',edge:[0,1],fractions:[0.2,0.8]}`. The distance
fractions run from point 0 to point 1 in this example. The section at
the first corner retains the original quad ID. Form a raised section
with `{op:'extendQuads',id:'panel',quads:[0],distance:0.2,inset:0.04,sharp:true}`.
The original panel becomes the cap. A positive inset needs a planar,
convex outline. Use `inspectCage` to identify the new side walls and points.
Remove paint and modifiers that select derived surface elements before a
change to topology. Reapply them against the resulting mesh.

Use `{op:'shapeCage',id:'panel',points:[2,3],move:[0,0.12,0],radius:0.6}`
to change a region proportionally. Influence follows the shortest paths
along the edges. Without a radius only the selected controls move. A
batch of shape, cut and extension operations can visit up to one million
input quad corners. See [control cages](src/geometry/README.md#control-cages)
for pivot, scale, rotation and falloff.

To let Godot draw a simpler mesh at a distance, apply
`{op: 'levels', id: 'hoop', value: [{ratio: 0.5, error: 0.01}, {ratio: 0.25, error: 0.03}]}`.
Supply one to four decreasing triangle fractions and nondecreasing relative
error limits. The compiler builds each candidate from the original mesh, locks
seams and borders and rejects reductions that damage face or UV orientation.
Check the actual counts, estimated errors and local distance thresholds in
`compiled.meshes.hoop.levels`, and the reasons for any `skippedLevels`.
Picking, editing, physics and GLB export keep the full mesh. `removeLevels`
clears the requests for that mesh.

## Parametric mesh programs

A `program` generator keeps a small mathematical surface editable. For
example, after declaring a material called `enamel`, use this edit and
place the resulting model on a node.

```js
const edit = {
    op: 'generate', id: 'bell',
    value: {
        kind: 'program', material: 'enamel', params: { width: 0.4 },
        source: [
            'patch sleeve(48,24) wrapU {',
            '  let angle = u*tau;',
            '  let radius = width*(0.6 + 0.4*sin(v*pi));',
            '  point(radius*sin(angle), v, radius*cos(angle));',
            '}',
        ],
    },
};
```

The [parser](src/program/parse.ts) accepts math expressions and local
bindings. Each named patch samples a rectangular grid, including its
boundary, with `u` and `v` in [0,1]. Optional `wrapU`, `wrapV`, `flip`,
`material` and `repeat` describe the seam, orientation, slots and copies.
Use `i` and `n` for repeat index and count. The evaluator bounds input,
samples and arithmetic. It has no host scripting, file or network access.
Inspect seams and orientation before realizing the generator.

For a large explicit mesh, `{op: 'packMesh', id: 'panel'}` converts inline
arrays to a float32 vertex buffer and index data. This reduces the number of
structured values. Serialized bytes can grow. A packed buffer retains separate
hard edges. Existing buffers are unchanged. Only whole-mesh planar UV
projection modifiers are supported, and incompatible smooth seams are rejected.
See the [round-trip tests](tests/pack-mesh.test.mjs).

## Curved sheets

For a sail or a hull panel, use a [NURBS patch](src/geometry/README.md#nurbs-patches).
Refine it without changing the form, pull a picked point or edit individual
control weights. Use the same grid on several shapes to animate a flexible
sheet. The player and GLB use the resulting triangles. Keep the original file
to edit the control surface.

## Transfer and measure surfaces

Use the same rest coordinate system for the donor and recipient meshes.
Transforming a scene node only moves that instance in the scene. The
`SurfaceIndex` snapshot supports closest points, normalized rays, early-out
occlusion and minimum surface distance. `inspectSurface` returns the closest
triangles, positions, normals and barycentric coordinates. Missing hits are
null. Neither the sign of a local normal dot product nor an unsigned gap
classifies the interior of a closed solid.

```js
import { emptyProject, editProject, applyProjectEdits, compileProject, inspectSurface } from './dist/index.js';

const project = emptyProject();
project.meshes.coarse = { kind: 'plane', size: [2, 2] };
project.meshes.master = {
    kind: 'plane', size: [2, 2], segments: 32,
    modifiers: [{ kind: 'multires', levels: 1, scheme: 'linear' }]
};
const sculpt = editProject(project, [
    { op: 'sculptLayer', id: 'master', value: { level: 1, strokes: [
        { mode: 'inflate', center: [0, 0, 0], radius: 0.6, amount: 0.09 }
    ] } }
]);
const { project: painted, generated } = await applyProjectEdits(sculpt, [
    { op: 'bakeSurface', id: 'raised', from: 'master', to: 'coarse',
      options: { size: 128, maxDistance: 0.2, color: '#b89576', ao: { samples: 4, radius: 0.2 } } },
    { op: 'put', collection: 'materials', id: 'stone',
      value: { color: '#ffffff', texture: 'raised', roughness: 0.72 } },
    { op: 'node', scene: 'main', id: 'tile', value: { mesh: 'coarse', material: 'stone' } }
]);
console.log(generated.diagnostics.coverage);
const { meshes } = await compileProject(painted);
console.log(inspectSurface(meshes, 'master', { points: [[0, 0.5, 0]], other: 'coarse' }));
```

`editProject` remains synchronous for ordinary edits. `applyProjectEdits`
accepts the same steps or a surface operation followed by ordinary edits.
The operation uses the input snapshot. Its destination must be new. A bad
reference or an empty bake aborts the batch. The output is ordinary editable
data. Keep the donor to repeat a bake. Once satisfied, remove unused
resources if their original detail is no longer needed.

- `conform` fits selected welded vertices of `from` to `to` with a signed
  normal gap. Use `options.mode:"push"` to move points below that gap,
  `pinned` for fixed vertices and `maxDistance` to ignore remote surfaces.
  Coincident slots with smooth normals can stay smooth across UV seams.
  The report is vertex based. Measure face clearance separately and check
  tight folds, posed pieces and possible self-intersection.
- `bakeSurface` projects a detailed source onto an unwrapped target. Inspect
  overlap, coverage, flipped samples and misses. Optional `base` reuses a
  same-sized color and ORM tile with its credit. The resulting tangent
  normal texture can disguise detail but leaves the silhouette unchanged.
  Choose 64, 128 or 256 pixels. The combined projection and ambient
  occlusion budget is 262,144 rays. Reduce sample count or size if needed.
- `photoMaps` estimates local relief and occlusion from an existing texture.
  Use `options.seam:0` with `delight:0` to keep original colors, adjust `direction` between
  `light` and `dark` and set `roughness` and `metallic` for a known material.
  Lighting, reflectivity and actual depth are ambiguous in a single photo.
  Prefer measured maps when available.

### Revisit a photographic material

Use `encodePhoto` to embed the original square RGB8 sample in a project.
Input rows run from top to bottom. Choose 64, 128, 256 or 512 pixels per
side. Keep the creator and license in `credit`. An original procedural tile
or an image from a texture generator can supply the same base colors.

```ts
const source = encodePhoto(
    { size: 128, base: rgbBytes, credit: 'Blue leaf · studio sample' },
    { delight: 0.4, relief: 0.25, roughness: 0.36 }
)
const preview = developPhoto(source)
const put = { op: 'put', collection: 'textures', id: 'leaf',
    value: { kind: 'photo', ...source } }
const change = { op: 'developPhoto', id: 'leaf',
    options: { delight: 0.5, relief: 0.18, roughness: 0.31 } }
```

Attach the texture to a material and inspect it under moving light. Each
`developPhoto` edit replaces the entire set of estimation options. An
empty object restores the defaults. The original sample, credit and
subsequent brush strokes survive every adjustment. Use `delight` from 0
(default) to 1 to reduce broad shading in the base color. It limits local
corrections to two stops in either direction and can also remove intended
color gradients. `detail` controls broad shading in the height estimate
independently. `seam` blends opposing borders for a repeating tile.
For grain or fabric with a visible stripe at each repeat, try
`periodic: true` instead. It takes precedence over `seam` and can overlap
up to a quarter of each axis to match the pattern and its slope. Check
the framing afterwards. Leave it off for unique motifs or precise scales.

### Letter a sign

Give a mesh the recipe
`{kind:'lettering', text:'MIRAMAR', height:0.6, depth:0.08}`.
Position its baseline in XY facing +Z. Changing one word updates all parts
that share it. The [inscription guide](src/geometry/README.md#set-an-inscription)
explains spacing and glyphs. To draw your own mark with curves and cutouts,
use an [outline](src/geometry/README.md#extrude-curves-and-holes).

### Model a lens

A revolved contour can carry both polished faces and a hard rim. The
[radius, axial position] pairs trace the cross section once. The closing
edge is implicit. Use two adjacent zero radii for a solid reaching the
axis, or positive radii throughout for a hollow barrel. A partial turn
gets two flat end caps. See the [geometry guide](src/geometry/README.md)
for winding, normals, axis choices and profile limits.

```ts
const lens = {
    kind: 'revolve', axis: 'z', segments: 96, creases: [3, 4],
    profile: [[0,-0.23],[0.4,-0.20],[0.8,-0.12],[1,-0.05],
              [1,0.05],[0.8,0.12],[0.4,0.20],[0,0.23]]
}
const glass = { color: '#fcffff', metallic: 0, roughness: 0.035,
    transmission: 1, ior: 1.52 }
```

On a lit solid, `transmission` (0 to 1, default 0) lets light through
the dielectric portion. Keep `opacity` at 1 for full coverage. Set
`ior` (1 to 3, default 1.5) together with transmission. Use a closed mesh,
outward normals and distinct interfaces for the ray-traced still. The
player can trace both interfaces of a smooth, closed solid of revolution.
Use a full turn around X, Y or Z, at most 64 profile edges and plain glass
with full coverage. The [profile extractor](src/geometry/optics.ts) also
supports spheres, cylinders and closed lathes. Scale, rotate or move the
part to change its optical effect. A modifier, deformation or layered material
can invalidate this shortcut. These cases keep the simpler displacement.

The [player shader](godot/optics.gd) follows a transmitted ray to the exit
surface and intersects it with the [visible opaque background](https://docs.godotengine.org/en/stable/tutorials/shaders/screen-reading_shaders.html).
It cannot recover hidden or off-screen detail, combine stacked transparent
objects or trace repeated internal reflections. Compare the
[calibration scenes](examples/optics.ts) with a still before judging a lens.
The [GLB](src/gltf/README.md) carries surface parameters without a volume.

### Follow the surface across UV cuts

Use a `wrap` texture for a curved or rounded part. This recipe bakes a
triplanar projection into its final UV atlas. A single tile can feed several
parts. The object-space sample stays in place as the part moves, bends or
changes scene. Godot and GLB see ordinary textures.

```js
import { compileProject, emptyProject } from './src/index.ts'

const p = emptyProject()
p.meshes.case = {
    kind: 'box', size: [2, 1.4, 1],
    modifiers: [
        { kind: 'bevel', edges: 'sharp', width: 0.09, segments: 4 },
        { kind: 'packUV', source: 'conformal', padding: 0.008 }
    ]
}
p.textures.oak = {
    kind: 'finish', size: 128, colors: ['#a14018', '#dfb063'],
    finish: { kind: 'wood', scale: 2 }
}
p.textures.grain = {
    kind: 'wrap', mesh: 'case', source: 'oak', size: 512,
    options: { scale: 0.72, sharpness: 4 }
}
p.materials.shell = { color: '#ffffff', texture: 'grain', roughness: 0.55 }
p.scenes.main.nodes.body = { mesh: 'case', material: 'shell' }
const result = await compileProject(p)
console.log(result.textures.grain.wrap)
```

- Start with a seamless, periodic tile. Tune scale in repetitions per local
  unit, offset in tiles on the three local axes and normal weight sharpness
  from 1 to 16. A higher sharpness narrows the blend between directions.
  A nonperiodic photo needs edge balancing before wrapping.
- Keep material UV scale at 1. A projection belongs to one rest mesh. It
  resamples color, occlusion, roughness, metallic and optional height,
  rotating normal vectors into the final triangle frames. Use a fixed UV
  layout when painting details. Painting the donor reaches every projection.
  Painting the projection changes just that atlas, including its instances.
- Inspect `occupied`, `occupancy` and `dilated`. Leave at least one texel
  on each side for bilinear filtering. Widen it for distance views. Set
  `dilation` from 0 to 16 texels (default 4). Filtering uses a common
  average texel density. Extreme stretching and very small islands still
  need care. Prefer local strokes or decals for legible lettering.
- Each projection accepts a direct source and a non-overlapping atlas in
  0..1. Limits are 32,768 triangles per projected mesh, 16 projections per
  project and the usual shared limit of 2,097,152 texels. ProjectCompiler
  reuses unchanged maps across camera and pose edits.

## Use an encoded texture

Pass `encodeImage({size: 2048, credit, base: pngBytes, alpha: true})` a PNG
or JPEG Uint8Array. Add optional normal, ORM, height and occlusion image
planes. The player decodes them at their aspect ratio, caps the longest
edge at `size` and builds mipmaps. Use the compiler option `imageSizeLimit`
to try a lower ceiling without rewriting the source. Keep all dimensions
within 4096 and the original planes within 64 Mi pixels combined.
The serialized project still has its own byte limit. Use a paintable raster
or photo source for strokes. Encoded planes preserve the imported images.
See [validation and round trips](tests/image-source.test.mjs).

## Paint a texture

Set a material's `texture` to the name of a procedural map. A map with two
equal colors gives a plain base. For a point selected on the model, use
`surfaceAtHit(compiled, hit)` with a Godot hit containing `mesh`, `triangle`,
`localPoint` and the material name. A posed hit supplies the triangle weights
from the deformed surface. The lookup uses that exact triangle, even on a
UV seam. It returns mesh UVs and, on a textured surface, `textureUV` after
the material scale and repeat. The unfiltered `texel.color` is the stored
color before lighting or multiplication by the material.

```ts
const marked = editProject(project, [
    {op:'put',collection:'textures',id:'cloth',value:{
        kind:'grain',colors:['#122036','#182942'], size:256
    }},
    {op:'stroke',id:'cloth',value:{
        points:[[0.24,0.60],[0.44,0.51],[0.65,0.60]],
        radius:0.022,color:'#f1875a',softness:0.2
    }}
])
const original = editProject(marked, [{op:'removeStroke',id:'cloth',index:0}])
```

Coordinates run from zero to one, with the origin at top left. A single
point draws a dot. To close a line repeat its first point. Set `wrap:true`
for a short path across a repeat boundary. Overlapping charts and shared
instances show the same paint. A stroke applies once even at a crossing.
Give it a color or use `erase:true` to recover the original procedural map.
Supply an `index` to replace a stroke. Removing the last one restores the
unpainted map. The model file stores paths. Godot and GLB use the same
compiled pixels.

The radius is positive and at most 0.5 UV units. Opacity and softness
range from zero to one, with defaults of one and zero. Use up to 256 points
per path, 128 strokes and 2,048 segments per texture. The compiler budgets
four million texel visits per document across the raster and blend passes.

### Check where paint will appear

Before painting, call `inspectUV` on a compiled mesh. To check a picked
texture coordinate, pass `point: hit.textureUV` and `repeat: hit.uvScale ?? 1`.
Omit `repeat` for raw unwrapped mesh UVs. The result gives triangle IDs,
local positions in the rest pose and barycentric weights. Two triangles at
the same point may just share an edge. Positions on opposite sides of a
model reveal that both sides sample the same paint.

```js
const mesh = compiled.meshes.flap
const places = inspectUV(mesh, {point: [0.31, 0.45], repeat: 1})
const samples = inspectUV(mesh, {points: [[0.31, 0.45], [0.58, 0.62]], repeat: 1})
```

The single-point query returns up to eight hits by default. Use `limit`
from 1 to 32 and continue with `offset` from `nextOffset`. The batch
returns counts in order for up to 64 points. Both forms count and skip
triangles with zero UV area. They check exact point locations, excluding
brush radius and texture filtering. The four million candidate limit
includes repeated tiles across the entire query.

For new paint, end the mesh modifier stack with
[`packUV`](src/geometry/README.md#pack-a-texture-atlas). To move **existing**
art onto just one side of an object, pick a triangle on that side and use
the following edit on the mesh and its texture.

```js
const painted = editProject(project, [
    {op:'packPaint', id:'flap', texture:'leather', triangle:1, size:1024}
])
```

This appends a `packUV` with `source:'uv'` and transforms every path and
radius in the texture to the chosen island. The individual paths remain
editable. Optional `padding` and `rotate` have the same meaning as in
`packUV`. The image size is unchanged unless supplied. Allowed sizes are
powers of two from 32 to 1,024 within 2,097,152 total texels per project.
The procedural background is resampled at the new coordinates.

Use an untiled surface with a dedicated texture and unwrapped strokes.
The edit rejects other meshes using that texture, paths that cross the
island boundary, and brush tips extending into holes. It checks geometric
coverage before rasterization. Leave room for filtering and inspect both
sides. A batch reserves 65,536 triangles for these edits, charging at least
4,096 per operation. Simplify a complex path if the boundary check exceeds
2,097,152 segment and endpoint tests against boundary edges.

## Shape keys

Use the same vertex slots to draw a new pose. For a cloth panel with four
controls, copy its recipe, lift the upper edge and animate the result.
The existing material, texture coordinates and painted influences stay on
the base. This example starts with an empty file.

```js
import { emptyProject, editProject, compileProject } from './dist/index.js'

const waving = editProject(emptyProject(), [
    {op:'put',collection:'meshes',id:'panel',value:{
        kind:'cage', levels:2, positions:[-1,-1,0,1,-1,0,1,1,0,-1,1,0],
        quads:[0,1,2,3]
    }},
    {op:'node',scene:'main',id:'flag',value:{mesh:'panel'}},
    {op:'copyMesh',from:'panel',id:'raised'},
    {op:'shapeCage',id:'raised',points:[2,3],move:[0,0,0.6]},
    {op:'morph',scene:'main',id:'flag',value:{targets:['raised']}},
    {op:'put',collection:'clips',id:'gust',value:{
        duration:2,loop:true,tracks:[{
            node:'flag',property:'weights',interpolation:'smooth',
            keys:[[0,0],[1,1],[2,0]]
        }]
    }},
    {op:'scene',id:'main',value:{clips:['gust']}}
])
const compiled = await compileProject(waving)
```

`copyMesh` needs a fresh ID. It copies the local recipe and modifier stack.
The two recipes can then change independently. A solid keeps its operand
references. Each batch can copy up to two million bytes of recipes.

On a mesh part, `morph.targets` names one to eight distinct local meshes.
Each must preserve the order of render vertices, triangle indices and seam
copies. Use `weights` inside `morph` for the resting pose. Each animated key
contains the time in seconds followed by one weight per target. Use weights in
the range 0 to 1 with a sum of at most 1. The base takes the remaining weight.
The default pose uses the base alone. Choose linear (default), step or smooth
interpolation. The blend affects positions and normals before skinning.
The GLB exporter writes mesh deltas and each instance's weights.

Keep the shape part free of detail levels, water, a body or a direct repeat.
Repeat its parent model to share a shape. One scene supports up to one million
vertex and target pairs after expansion. Use `removeMorph` with the part ID
and its scene or model after removing its weight channels in the same batch.
Matching indices cannot guarantee a good transition between poses. Check
intermediate silhouettes and folds from more than one angle.

## Repeated models, water and cloth

Use an editable generator for layouts that would otherwise need hundreds of
very similar nodes. This example leaves a passage through a grid and varies
the thickness and orientation of the posts.

```js
import { emptyProject, editProject, inspectGenerator } from './dist/index.js';

const project = editProject(emptyProject(), [
    { op: 'put', collection: 'meshes', id: 'post',
      value: { kind: 'box', size: [0.12, 1, 0.12] } },
    { op: 'put', collection: 'materials', id: 'oak', value: { color: '#79482c' } },
    { op: 'generate', id: 'wharf', value: {
        kind: 'field', seed: 94,
        source: { kind: 'grid', count: [7, 9], spacing: [1, 1] },
        prototypes: [{ mesh: 'post', material: 'oak' }],
        select: [{ kind: 'tile', rows: ['###.###'] }],
        variation: { yaw: 0.2, scale: [0.9, 1.1] }
    } },
    { op: 'node', scene: 'main', id: 'pier', value: { model: 'wharf' } }
]);
const page = inspectGenerator(project, 'wharf', 0, 3);
console.log(page.total, page.nodes.map(n => n.id));
const editable = editProject(project, [{ op: 'realize', id: 'wharf' }]);
console.log(Object.keys(editable.models.wharf.nodes).length);
```

[Fields](src/fields/types.ts) also accept paths, points, weighted models,
height maps and spatial masks. Override individual generated IDs in the
model's `nodes` or use `realize` to replace the recipe with its current
parts. The latter ends the procedural relationship. Keep the compact project
as the master. `inspectGenerator` returns diagnostics and up to 32 entries.

Use [surf](src/surf/grid.ts) for shallow water in a closed basin with
obstacles, scheduled impulses and foam. Inspect its volume, depth and
Courant number. [Particles](src/particles/index.ts) generate motion for
spray, rain and other effects with an optional bouncing floor. These recipes
produce local parts and baked clips. Use the model ID as the clip ID.
The basin assumes one height per cell and cannot simulate overturning waves.

[Fabric](src/fabric.ts) instead runs on the player's fixed physics clock.
Bind `fabric` on a part with an unmodified plane or NURBS patch. Pin the
row-major indices that should follow the moving frame. Wind uses world
coordinates, while collision spheres follow the part. Keep the combined
active cloth grids within 2,048 vertices per scene. For a character, the
[skin binding](src/skin.ts) can use `surface: { smooth: 4 }` to propagate
bone influence over neighboring triangles. Explicit seeds help separate
nearby fingers or folded surfaces. Painted weights retain priority.

## Animation and play

Use `delay` in seconds to stagger a single part's `motion`. Its clock holds
at zero until then. For repeated parts, `phase` gives a shift in radians
per copy. It has no effect on a part with a zero repeat index.

A model can instance another model. A scene adds a camera, lights, optional
environment, a controller and named cues. A cue can combine time, proximity,
an input and dependencies on earlier cues. It can reveal a hidden part, start
a motion, mark the scene complete or change scenes. Use `after` with `delay` for relative timing. The
`activate` list holds named tracks at their first pose until the cue fires.
For a reversible switch, set `key: 'action'`, `repeat: true`, `toggle: ['lamp']`
and `until: 'aligned'`. A second cue named `aligned` can test
`visible: ['lamp', 'lens']` and reveal an exit. Replay from the entry to
reproduce the sequence of inputs and scene transitions.

In the player, send a `frame` request with a `sequence` of inputs and optional
`ticks`. For example, `sequence:[{steps:60,jump:true}], ticks:[0,1,30,60]`
produces four views of one jump from a single physics run. Positions in
`sheet.poses` correspond to the same fixed steps as the trajectory. The clock
uses 60 ticks per second even in accelerated playback. Supply two to twelve
increasing ticks from zero to the last step, including the last step. A cue
can change the scene and reset its local time. Each pose reports both the
input tick and local time. The player pauses on the last pose.

Use `aim: {target: 'beacon'}` to aim the local negative Z axis. Set
`yawOnly: true` inside `aim` to turn about the parent's Y axis. An arm root
can have `ik: {joint: 'elbow', tip: 'hand', target: 'handle', pole: 'side'}`.
Parent the elbow to the root and the hand to the elbow. The solver bends
toward the pole and clamps unreachable targets to the two links' reach.
Use uniform constant scales through the chain and its ancestors. Animate
the target independently and leave link lengths and driven rotations to
the solver. Reference unique names in one model or scene. Repeating the
whole model gives each copy an independent mechanism.

To bend a surface, define [skin weights](src/skin/README.md) once per mesh.
List joint names in anchor order on each part that should deform. For example,
the following model gives the tip of a sail a pivot along its length.

```ts
const sail = {
    nodes: {
        cloth: { mesh: 'sheet', joints: ['mast', 'tip'] },
        mast: { parent: 'cloth' },
        tip: { parent: 'mast', position: [1, 0, 0] },
    },
};
const anchorEdit = {
    op: 'skin', id: 'sheet',
    value: { bones: [
        { start: [0, 0, 0], end: [0.8, 0, 0], radius: 0.6 },
        { start: [1.2, 0, 0], end: [2, 0, 0], radius: 0.6 },
    ] },
};
```

Attach the first joint under the mesh or beside a stationary mesh. Each
remaining joint descends from the first. Keep scales uniform and constant,
and keep physics bodies off the skin and joints. Animate the joints with
tracks, motion or constraints. A part without `joints` stays rigid. To adjust
the weights after binding, use an edit like
`{op: 'paint', id: 'sheet', vertices: [3, 5], weights: [[0, 1], [1, 3]]}`.
Omit `weights` to restore automatic binding at those points. Remove the part
references and the binding with `removeSkin` in one batch. The [GLB exporter](src/gltf/README.md)
keeps skins and keyed transforms. Verify procedural motion in Godot.

### Dress a rigged model

Fit a recipient to a donor in the same rest coordinates. Then use
`applyProjectEdits` on the saved project with
`{op:'transferSkin',from:'body',to:'coat',options:{maxDistance:0.03}}`
as the first edit. Follow it with ordinary node edits to list the body's
joints on each coat instance in the same order. Distances use project units.
Test an extreme bend before accepting the fit. A static clearance test alone
cannot measure the animated gap.

The closest aligned donor triangle supplies interpolated weights, including
manual corrections. Nearby layers with the same orientation can be ambiguous.
Use the appropriate donor mesh, a distance cutoff or a `vertices` mask.
Existing target weights require `preserve:true` and matching anchors.
This protects painted vertices. `tolerance` limits per-bone error when the
automatic binding already follows the donor. A miss or more than 4,096
required corrections normally aborts the transaction. Choose
`fallback:'surface'` or `fallback:'anchors'` to explicitly allow automatic
substitution. Review the counts and errors in `generated.diagnostics`
and inspect the [transfer tests](tests/transfer-skin-pose.test.mjs).

Add `linked:true` to `transferSkin` to save a live recipe in the same project.
The recipient's binding stores `from`, optional settings and explicitly painted
overrides. Editing the donor shape, weights, anchors or recipient rest mesh
recomputes the result. Inspect `compiled.meshes.coat.transfer` for current
diagnostics. Changing only a pose or camera reuses the fitted mesh. Up to
eight garments may reference direct donors. A link cannot be used as a
donor. To detach a fitted mesh, repeat the transfer from its source with
`preserve:true` and omit `linked`. This writes the current corrections as
ordinary paint. A saved file always contains all its donors.

Motion on player descendants can follow movement. For a walking cycle,
use `{property: 'rotation', wave: 'sin', driver: 'stride', period: 1.8, amount: [0.4,0,0]}`.
The period and delay use distance traveled. The stride fades at rest.
Use `driver: 'travel'` to include vehicle motion, or `wave: 'pose'` with
`driver: 'airborne'`, `'speed'` or `'steer'` and no period. A reused model
outside the player hierarchy keeps its rest pose on these channels.

For a boat, give `game.water` the ID of an unrotated water plane. Start the
boat at its waterline. The controller samples the displaced waves at four points.
Flight supports a lower `floor` and upper `ceiling`. Both steering and
throttle have their full range at the same time. Walk speed remains constant
along diagonals. In games, drag to move and tap to jump or interact. Drag on the
right to change altitude in flight. Keyboard controls use WASD, Space for jump
or ascent, Shift for descent, E for interaction and R to restart from the entry.
Every reference stays in the document. Rigid bodies, procedural effects, controller state and transitions
are evaluated in Godot. A GLB preserves the supported scene and keyed animation
subset. Pass `--motion-duration 10 --sample-rate 120` to the scene CLI for
[ten seconds of supported procedural animation](src/gltf/README.md#timed-motion).
For fabric, add [`--bake-cloth`](src/gltf/README.md#recorded-fabric) to a timed
GLB export and set `GODOT` to a native executable. This records the actual
player poses, including pinned fabric attached to a moving parent.
Use the player to check actual collisions, timing and gameplay.

### Drive and deliver

Use a `game` with `mode: 'drive'`, a player node, speed and optional
acceleration, turn rate and `drive` settings. Start with a chase camera
behind the vehicle. The fixed-step controller handles steering, grip, slope,
braking, reverse, inertia and jump landings. Set `drive.boost` to reward
a slide. Hold Space in a fast turn and release while moving. On a
touchscreen, steer with one finger and brake with a second. Use
`driver: 'odometer'` on a wheel spin with its circumference as period.
Pose channels include slide, brake, boost and impact. Scale amounts are
additive. Engine, skid, boost and impact sounds can follow the controller.

A story page with `layout: 'play'` and `controller: true` can include a
[route](src/story/route.ts). Give it ordered stops and a finish page.
Use an optional `startAt` marker to share one world across routes. Each stop
has a scene node, label and optional radius, maxSpeed and hold. Time, timeout,
collision penalties, a road map, pickup nodes and result variables are
independent options. R recovers at the last delivery. For a fast handoff,
set `express` with a label and radius. Trigger it with E, the touch action
or a single `action: true` step. A `transfer` with a prop, source part,
duration and height animates a throw to a recipient node at each stop.
The route owns the prop's root pose. Children can move locally, for example
to flap a pair of wings. Use `set` at a stop for an immediate change and
`setOnArrival` for a reaction when the recipient gets the prop. The final
throw completes even when the remaining time expires during its arc.
Set `pickups.onMap` to show remaining collectibles on authored roads.
See [delivery checks](tests/delivery.test.mjs).

The [route canvas](godot/route_canvas.gd) retains draw commands for the map,
gauges and labels. It reuses one child per position in the drawing order,
so moving a marker can update its transform without creating new geometry.
Changes to a shape, style or label redraw that item. Hidden entries are
available to the next layout and all entries leave with the story overlay.

A title, dialogue or ending can use a texture ID for `titleArt`. Keep the
title text too. A named lighting look can animate direction, fog, sky,
horizon and ground in addition to lamp and material changes. Use compatible
backgrounds when changing the sky. In web playback, changes to a procedural
sky finish the small reflection map on the same frame so accelerated takes
can stop at the same lighting as an ordinary run.

On a drive title with a chase camera the player prepares the opening street
offscreen. If all local lights start hidden and have no shadows, it can also
prepare the lit materials and headlight passes. This trades startup time for
fewer shader compilations on the first turn or change of lighting. The player
never needs to move the vehicle or advance the story to do this.

### Save and replay a take

A take is a starting scene and a sequence of controller inputs. It lets
someone reproduce a playthrough after a change to the model. The player
computes the collisions and scene changes again on each run.

```js
import { writeFileSync } from 'node:fs'
import { example } from './examples/index.ts'
import { editProject } from './src/index.ts'

const game = example('game')
const withDemo = editProject(game, [{
    op: 'put', collection: 'takes', id: 'demo',
    value: { scene: game.entry, sequence: [
        {steps: 90, forward: 1},
        {steps: 30, jump: true, forward: 1},
        {steps: 60, right: -0.5}
    ]}
}])
writeFileSync('demo.simulation', JSON.stringify(withDemo), {flag: 'wx'})
```

Run `node scripts/scene.mjs demo.simulation --play --take demo`. Remove
`--take demo` to open normally. Input on a game control takes over from
the recorded player. Restart with R. A take holds 1 to 512 segments and
at most 14,400 fixed 1/60 s steps. Each segment has 1 to 600 steps.
`forward`, `right` and `lift` accept values from −1 to 1. `jump` and `action`
only fire at the first step of their segment. Store up to 32 takes per file.

For a long continuous movement repeat the axes across segments. For
example, use `[{steps:600,forward:1,action:true},{steps:408,forward:1}]`
to advance for 16.8 seconds and act once. Invalid step counts identify the
exact segment, e.g. `takes.demo.sequence[1].steps` for the second input.

To compare movement across revisions, replay the same inputs with headless
Godot and read a JSON trace from standard output.

```sh
node scripts/scene.mjs demo.simulation --take demo --trace --every 2 --track player
```

The player advances at a fixed 60 Hz. Each sample records the physics tick,
scene, scene time and player position when present. Repeat `--track` for up
to eight distinct part paths. The trace includes their world positions
while they exist in the active scene. A path must exist in the project.
`--every` accepts 1 to 1800 ticks and defaults to 1. The last tick is
always included. Use `completed` to check a finish cue, independently of
whether all the inputs ran. Use a rendered session to measure frame rates.

For inspection, the player's frame command accepts
`fit:{node:'boat/sail',from:[1,0.3,1],padding:0.08}`. It frames the current
pose and visible descendants from the given direction, then restores
the camera. A `turntable` of 2 to 8 samples uses the same scale for every
angle. In a single frame, `pixels:[[0.4,0.6],[0.8,0.2]]` returns the ordered
nearest triangle hits on the same pose.

Compare two to eight authored views with
`shots:[{scene:'morning',fit:{node:'boat'}},{scene:'night',time:4,pixel:[0.5,0.5]}]`.
Specify a scene in every view. Time defaults to zero. A view can include
a fit or camera position and target, a pixel and up to eight named nodes.
The sheet shares one pass (beauty, clay, normals or depth), encoding and
width. Read `sheet.poses` in row order. Playback stays paused at the last
requested scene and time with its original camera.

Set `width` to cap the longer edge. The maximum is 1600 pixels for one
frame and 2560 for an entire sheet. Encoded images must fit 1.5 MiB. For
busy JPEG sheets, the player tries a lower quality before resizing tiles.
PNG keeps lossless compression. Check `sheet.tile` for the actual resolution.

The public compiler rejects unknown keys, non-finite numbers, dangling references,
cycles, unsafe dimensions and excessive expanded geometry. Keep geometry recipes
small. `packProject` produces derived buffers for the player, with winding adjusted
to Godot. With a second argument, the exact previously acknowledged compiled
project, unchanged meshes, textures, expanded node lists and animation tracks can be
null to reuse the player's resources. Treat compiled buffers as read-only.
Each compiler retains at most one valid generation of procedural assets.
A camera or material edit can reuse unchanged water and particle recipes.
It still checks references and charges the total budget. A changed recipe
invalidates its result. The compiler also reuses verified pairs of base
and target meshes after changes to poses, cameras or weights. A dropped key deletes a resource. Use complete buffers after any
unconfirmed delivery or player restart. Feed it compiled data from a validated project. Never treat arbitrary
archives, Godot scripts or packed renderer data as editable documents.

The Godot player batches nearby opaque parts with the same mesh, style and
moving ancestor. It preserves their IDs for selection and masks. The 4.7.2
Compatibility path can also group instances with different positive stretches
and rotations under a stable anchor. It uses the composite inverse transpose
for correct normals. Other renderers and unverified versions keep shared
stretch, a stretched copy or individual draws where needed. The original mesh remains available for precise picks.
When a scene exceeds the per-object light limit, a lit group can still
batch if the whole swept group stays within the limit. The check includes
hidden lights, turns and the range of positions reachable from story choices.
A light on an unknown path counts everywhere. In Godot 4.7.2 Compatibility,
spotlights that fit their own list leave all point-light slots available.
Compare the actual frame and viewport draws (including shadows) when
evaluating a scene. Fewer draws can also mean more visible triangles.

## Render a film or a still

These optional local commands accept the same saved document. Set `GODOT` to
a local Godot 4 executable. The movie exporter needs a graphics context. It
runs a separate viewport and may briefly open a small window. Each output
sample requests a [synchronous draw](https://docs.godotengine.org/en/stable/classes/class_renderingserver.html#class-renderingserver-method-force-draw)
so a covered window cannot skip frames. Set `GODOT_MOVIE=1` with `GODOT`
to include the graphical replay, trim and lens calibration tests. An installed
[standalone Cycles](https://www.cycles-renderer.org/) executable in `CYCLES`
enables a path-traced still. Neither command needs a running editor.

```sh
node scripts/movie.mjs camera.simulation --out reel --width 960 --height 720 --length 4 --fps 24
node scripts/still.mjs camera.simulation studio.png --time 2 --width 960 --height 720 --samples 24 --denoise
```

- **Movie.** Use `--scene ID` with neutral input, or `--take ID` to replay
  a recording. Each PNG has a matching entry in `manifest.json` with its
  output time, nearest physics tick, scene and camera. Simulation always
  starts at tick zero, including after `--start SECONDS`. The output range
  excludes its end. At 30 fps the first ten seconds end at tick 598 and
  the next ten start at tick 600. Split a long film on frame boundaries.
  Use a new directory for each segment. Only the main thread advances the
  player and reads the viewport. The offline recorder encodes independent
  images in parallel with [Godot's worker pool](https://docs.godotengine.org/en/stable/classes/class_workerthreadpool.html).
  It keeps at most five readbacks and at most 4096 × 2160 pixels in flight.
  At full resolution or with few CPUs it writes one frame at a time.
  A failed write aborts the export. Every job must succeed before the
  manifest is written. The exporter limits each
  segment to 1.2 billion pixels, 240 seconds and 60 fps. A `--camera` JSON
  track can reframe a film while keeping the simulation intact. See the
  [camera key format](scripts/movie.mjs) and [sampling rules](scripts/moviePlan.mjs).
- **Still.** Use `--scene ID --time SECONDS` or `--take ID --tick N` to
  capture the active camera, part transforms and deformed surfaces, including
  fabric. Check `poseSource` in the CLI report. For a static transform tree
  with a fixed camera, `static` computes the pose from the compiled data
  at single precision. This avoids launching a player for a still. Replays,
  animated or deforming parts, physical bodies, game logic, water, tracking
  or near-vertical cameras and unknown fields use `godot`. The reference
  function `capturePose` always uses headless Godot. The player
  receives the selected scene or the scenes reachable from the take,
  all their transforms, collision shapes and deformation inputs. It can
  skip static display meshes and texture pixels in this step because the
  adapter reads the full render geometry and maps from the compiled project.
  It writes bounded, transient XML and image maps from validated attributes.
  Only the host chooses local executables and output paths. The report
  separates compilation, pose capture, preparation and rendering. Choose
  `--threads N` and `--samples N` for the CPU budget. Denoising needs
  Open Image Denoise in the standalone build. To opt into physical depth
  of field add `--aperture 0.045 --focus 3.81`. These are a lens radius
  and a distance down the optical axis, both in scene units.
  CPU is the default. To use Apple hardware with a Metal-enabled
  executable, confirm `METAL` in `"$CYCLES" --list-devices`, then pass
  `--device METAL`. Time the first run separately because kernel setup can
  dominate. Denoising uses the accurate prefilter by default. Try
  `--denoise --prefilter fast` for iterative previews and check fine
  detail again with the accurate filter before delivery.
- **Color.** The standalone build must support float OpenEXR with
  scanline ZIP. Give the CLI an `.exr` output for the scene-linear plate
  with film exposure, before the display transform. The usual `.png` path
  uses the scene's tone curve, then the sRGB transfer function and tag.
  By default `renderStill` returns both `exr` and `png`. Set `exrOnly: true`
  to validate the full linear output and skip creating the PNG. The CLI
  chooses this mode for an `.exr` destination.
  [Color transform sources and notices](scripts/cycles/Godot.md).
- **Comparison.** Match the scene, tick and framing first. The interactive
  player uses real-time materials, environment lighting and post-processing.
  Cycles reconstructs lights and physical surfaces for indirect transport.
  A studio softbox or nonzero sky fill selects a gradient world with
  a separate ambient mix for indirect rays. Simple scenes keep their
  constant background and ambient lighting.
  Screen-space effects, animated water shading, parallax and tone mapping
  differ. Use the player frames when exact gameplay appearance matters.
  Keep the original document alongside both outputs.

The adapters are separate from the browser runtime. Run `node --test tests/movie*.test.mjs tests/still.test.mjs`
to check planning and export. Set both executables to include the native
still test. Include `tests/pose*.test.mjs` to check the captured geometry.

## License and dependencies

The compiler, examples and player scripts are [MIT licensed](LICENSE).
[Earcut](https://github.com/mapbox/earcut) triangulates outlines under ISC.
[Manifold](https://github.com/elalish/manifold) supplies solid operations under
Apache-2.0. [meshoptimizer](https://github.com/zeux/meshoptimizer) supplies
tangent generation, mesh decoding and optional mesh simplification under MIT. [Godot](https://github.com/godotengine/godot) is a separate MIT-licensed
runtime. This repository does not bundle engine binaries. Preserve applicable
third-party notices when distributing a player. The player includes
Cormorant Garamond SemiBold by the Cormorant Project Authors, distributed
under the [SIL Open Font License](godot/Cormorant-OFL.md). Keep this
license with the font.
