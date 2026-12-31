# Geometry

The portable geometry entry point has no runtime dependencies. Keep a recipe as the editable
source. Rebuild only when a recipe changes. A mesh can be shared by many transformed instances.

```ts
import { buildMesh, estimateMesh, inspectMesh, type Geometry } from '@fi3ld-org/modeling/geometry';

const form: Geometry = {
    kind: 'loft',
    sections: [
        [-3, 0, 0],
        [-2, 0.6, 0.9],
        [0, 1, 0.75],
        [2, 0.2, 0.3, 0, 0.35],
        [3, 0, 0, 0, 0.55],
    ],
    segments: 32,
    steps: 6,
    modifiers: [{ kind: 'bend', axis: 'z', towards: 'x', angle: 0.5 }],
};

const budget = estimateMesh(form);
const mesh = buildMesh(form);
const report = inspectMesh(mesh);
console.log(report.closed, report.size, report.area, budget.bytes);
```

All recipes are JSON values. Coordinates use a right-handed frame with Y up. Angles are in
radians. Each triangle has counterclockwise winding seen from the outside. A renderer with
clockwise front faces should swap two indices per triangle at the boundary. The returned mesh
has flat arrays of XYZ positions, unit XYZ normals, UV pairs and zero-based triangle indices.

## Recipes

The [TypeScript union](types.ts) defines the property names and tuple order. All dimensions
are positive unless a pole or zero bevel is explicitly allowed. Segment counts are integers.

| Kind        | Construction                                                                                                                                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `box`       | Full XYZ `size`, centered at the origin. Optional `bevel` smaller than half the narrowest dimension. `segments` divides each edge or each bevel band. Defaults to one for plain faces and three for bevels.                      |
| `plane`     | Full XZ `size`, facing +Y. `segments` and `rings` divide X and Z. The default is one segment and as many rings as segments.                                                                                                      |
| `sphere`    | `radius`, `segments` around Y and `rings` from pole to pole. Default ring count is half the segment count rounded up.                                                                                                            |
| `dome`      | Ellipse `radii: [x,y]` on the +Z side of a sphere of `radius`. Optional `offset: [x,y]` shifts its center. The entire ellipse must fit. Defaults to 32 `segments` and 6 `rings`. UVs share the sphere's XY projection.           |
| `cylinder`  | Bottom `radius`, centered `height` along Y and optional `topRadius`. A zero top makes a cone.                                                                                                                                    |
| `torus`     | Major `radius` around Y, smaller `tube` radius and `rings` around the tube, default 12.                                                                                                                                          |
| `lathe`     | Rotate `profile` pairs [radius, y] about Y in strictly rising order. End radii may be zero.                                                                                                                                      |
| `revolve`   | Sweep one closed `profile` of [radius, axial position] pairs around X, Y or Z. See [turned solids](#turned-solids).                                                                                                              |
| `loft`      | Interpolate `sections` [z, radiusX, radiusY, offsetX?, offsetY?] in strictly rising Z. Offsets default to zero. Both radii can be zero at either end. Cubic interpolation preserves extrema and the specified cross sections.    |
| `tube`      | Sweep a circle along XYZ `path` points. Supply one `radius` or one per point. Smooth bends use parallel transport. Use `closed: true` to join the ends without duplicating the first point. Do not reverse direction at a point. |
| `extrude`   | A simple XY `polygon` in either winding and full `depth` centered on Z. Concavities are allowed. Omit repeated, collinear and closing corners.                                                                                   |
| `outline`   | [Extrude curves and holes](#extrude-curves-and-holes) from one or more flat islands.                                                                                                                                             |
| `lettering` | [Set an inscription](#set-an-inscription) in geometric capitals with editable spacing, width, slant and depth.                                                                                                                   |
| `mesh`      | Explicit indexed `positions` and `indices`. Optional `uvs` defaults to zero. Duplicate vertices for hard edges.                                                                                                                  |
| `cage`      | Indexed quad control net with Catmull–Clark `levels`, optional `creases` and per-corner `cornerUVs`. See [control cages](#control-cages).                                                                                        |
| `nurbs`     | Rectangular rational surface with weighted controls, clamped knots and analytic normals. See [NURBS patches](#nurbs-patches).                                                                                                    |
| `implicit`  | Smooth unions and cuts between rounded, tapered segments and rotated ellipsoids. See [implicit volumes](#implicit-volumes).                                                                                                      |

Circular shapes default to 32 segments. Open tubes, lofts and lathes have flat end caps
unless `capped` is false. Use `steps` to interpolate more rows per control interval on a loft
or tube. Its default of one connects the indicated rows directly. Closed tubes have no caps.

## Extrude curves and holes

Use an `outline` for a shaped plate, stencil or emblem. Each island is one
continuous piece. Describe its outside and any through holes on the XY plane.
The front is at +depth/2 and faces +Z. This arch has a rounded opening.

```ts
const arch = {
    kind: 'outline',
    depth: 0.12,
    steps: 10,
    islands: [
        {
            outer: [
                [-1, 0],
                [1, 0],
                [1, 1],
                [1, 2, -1, 2, -1, 1],
            ],
            holes: [
                [
                    [-0.4, 0.8],
                    [-0.4, 0.27, 0.4, 0.27, 0.4, 0.8],
                    [0.4, 1.33, -0.4, 1.33, -0.4, 0.8],
                ],
            ],
        },
    ],
};
```

Start each contour with `[x,y]`. Continue with lines to `[x,y]`, quadratic
Bézier curves `[cx,cy,x,y]` or cubics `[c1x,c1y,c2x,c2y,x,y]`. The last point
connects back to the first in a straight line unless a segment already closed
the loop. Winding is normalized. The walls shade continuously across smooth
joins and the caps keep sharp rims and independent UV space.

Keep the paths simple and separate. Holes must be inside their island, and
boundaries cannot cross or touch. For material inside a hole, add a separate
island. There can be 1–128 islands, up to 256 loops and up to 4,096 sampled
corners in total. The default `steps` is 6 segments per curve, from 1 to 32.
For close curves the sampled edges must also fit. Increase the steps or split
an intricate drawing into parts when needed. The compiler checks the input
and verifies the connectivity and area after triangulation.

## Set an inscription

```ts
const sign = {
    kind: 'lettering',
    text: 'CAFÉ MIRAMAR',
    height: 0.4,
    depth: 0.05,
    align: 'center',
    tracking: 0.04,
    width: 0.92,
    slant: 0.08,
};
```

The [built-in alphabet](letters/index.ts) draws closed contours. The same
extrusion, curve resolution, hole and mesh checks apply. No system font or
network connection is needed. Characters become geometry with pickable
faces, even in a GLB. The editable words stay in the Simulation file.

- Use one line with 1–64 characters, including at least one visible glyph.
  Latin letters render in capitals. Supported accents include Á, Ñ and Ü.
  Digits, spaces and [common punctuation](letters/signs.ts) are available.
  Unsupported glyphs fail the edit. For a custom mark use an `outline`.
- `height` measures capitals from the baseline Y=0. Allow space above for
  accents and below for descenders. Centered alignment is the default.
  Set `align` to `left` or `right` to anchor the start or end at X=0.
- Optical spacing is built in. `tracking` adds −0.05 to 2 cap heights
  per gap. `width` scales the full line, including gaps, from 0.25 to 4.
  `slant` shifts X by −1 to 1 times Y. The defaults are 0, 1 and 0.
  `depth` is the full thickness in Z. Use a single shared recipe to
  replace a whole inscription in multiple scenes.

## Turned solids

Draw the cross-section of the material, including the return along the
inside wall. This optical housing has a narrow bore, a raised outside
lip and a smaller opening at the front. Both meshes use the same section.

```ts
const housing: Geometry = {
    kind: 'revolve',
    axis: 'z',
    profile: [
        [0.7, -1],
        [1, -1],
        [1, 0.65],
        [1.16, 0.65],
        [1.16, 1],
        [0.63, 1],
        [0.63, 0.8],
        [0.7, 0.8],
    ],
};
const full = buildMesh(housing);
const cutaway = buildMesh({ ...housing, angle: 1.5 * Math.PI });
```

Provide 3 to 256 points in either winding. The last point joins the first
automatically. Use one simple polygon without repeated or collinear
corners. Positive radii leave the center open. To reach the axis, place
exactly two consecutive points at radius zero, for example
`[[0,-1],[1,-1],[0,1]]` for a cone. The first and last points are adjacent.
A lone zero would pinch the surface into a non-manifold point.

The second coordinate follows `axis`, default Y. The right-handed sweep
starts at +X and turns toward −Z about Y, at +X toward +Y about Z, or
at +Y toward +Z about X. Set `start` in radians within ±16π and `angle`
from 0.00001 to 2π. Both exposed cross-sections of a partial sweep close
with flat faces. The default is a full turn starting at zero. Use 3 to
256 `segments` across the requested angle, default 32. Each angular step
and any remaining gap must measure at least 0.000002 radians.

Shading is smooth around the axis and sharp at profile corners by default.
Set `creases: []` for a smooth profile, or list the zero-based indices of
the corners to keep sharp. These indices always refer to the supplied
order. Creases affect shading only. Add a `bevel` modifier for actual
rounded edges. A full hollow turn wraps UVs once around the axis and
once along the section perimeter. The two cuts of a partial turn have
their own UVs below the side strip. Increase wall thickness or simplify
the profile if features would merge at render precision.

## Implicit volumes

Join a limb and muscle into one closed surface. Each capsule sweeps a ball
from `start` to `end`. Set `radius` to one value or a pair for a linear
taper. One end may taper to zero. An ellipsoid uses half-axis lengths in
`radii` and optional local `rotation` in YXZ order. Coordinates and blend
widths use local mesh units.

```js
const arm = {
    kind: 'implicit',
    resolution: 48,
    blend: 0.08,
    parts: [
        { kind: 'capsule', start: [0, -1, 0], end: [0, 0, 0], radius: [0.18, 0.24] },
        { kind: 'capsule', start: [0, 0, 0], end: [0, 1, 0], radius: [0.24, 0.165] },
        { kind: 'ellipsoid', center: [0.09, 0.39, 0], radii: [0.21, 0.4, 0.21] },
    ],
};
const layout = implicitLayout(arm);
const mesh = buildMesh(arm);
```

Supply 1 to 128 parts in order. The first must be a union. Subsequent
parts add volume by default. Set `operation: 'subtract'` to hollow a shell,
bore an opening or carve a recess, then add further parts as needed. A
part's `blend` overrides the global width. Zero, the default, gives a hard
join. A smooth join can also bridge a small gap. Use `inspectMesh` to
check connected components, cavities and volume.

`resolution` sets 8 to 192 cells along the longest unpadded extent of the
positive parts, default 48. `implicitLayout` reports cell spacing in
`step`, grid `origin` and sample `dimensions`, plus `samples` and clipped
part `evaluations` before allocating the field. Aim for several cells
across the thinnest feature. A very thin horn, gap or wall can disappear
or disconnect at low resolution. Model near the origin to preserve
precision. The ellipsoid field approximates distance near its surface.

The grid has at most 2,097,152 samples and 16,777,216 part evaluations.
The default triangle reservation depends on the projected grid areas and
allows extra room for cavities. Set `maxTriangles` explicitly from 64 to
131,072 to allocate more room for intricate parts or reserve less for a
thin silhouette. Each triangle reserved allows at most 64 samples and
512 part evaluations. The extractor counts actual crossings and triangles
before creating vertices. Exceeding either reported limit, `maxVertices`
or `maxTriangles`, fails without returning a partial mesh.

Adjacent cells share intersection vertices. Normals follow the sampled
field, with the local face fan at thin tips. The initial XY projection
can overlap. Use `projectUV` or `packUV` with box projection to texture
the other sides. For more even edge lengths before sculpting, use
`remesh`. Both `remesh` and `packUV` need an input reservation of at most
32,768 triangles. Recheck vertex IDs and painted weights after changing
the volume or its sampling resolution.

## NURBS patches

Use an open rectangular patch for a fairing, a sail or an arched panel.
Each control point, also called a pole, has a position and a positive weight.
The following quadratic profile with two rows draws an exact quarter cylinder
before tessellation. The middle pole of each row controls the arc.

```js
const k = Math.SQRT1_2
const panel = {
    kind: 'nurbs', columns: 3, rows: 2, degree: [2, 1],
    positions: [1,0,0, 1,1,0, 0,1,0, 1,0,2, 1,1,2, 0,1,2],
    weights: [1,k,1, 1,k,1], segments: [32,8]
}
const middle = sampleNurbs(panel, 0.5, 0.5)
// middle.position is approximately [0.707107, 0.707107, 1]
```

Columns follow U and rows follow V. Supply 2 to 32 of each. The pole ID is
`row * columns + column`. Omit `weights` for uniform ones or give one value
in [0.0001, 10000] per pole. Degree is 1 to 5 on each axis, strictly below
its point count. Each default is the smaller of 3 or that count minus one.
Open uniform clamped knots are the default. Optional `knotsU` and `knotsV`
each have `point count + degree + 1` entries. Endpoints 0 and 1 appear
exactly `degree + 1` times each. Keep successive distinct knots at least
0.000001 apart. Interior multiplicity may reach `max(1, degree - 1)`.

`sampleNurbs` returns the continuous local position, both first derivatives,
their normalized cross product and the contributing control IDs with their
rational coefficients. The normal points along dU × dV. The display mesh
samples evenly across the unit square with 1 to 256 intervals per axis,
24 each by default. Change `segments` to see smaller curved features. Use
`doubleSided` on a fabric material to show its back face too.

### Refining and shaping a patch

Use the shared project edits on a mesh named `arch`. Starting with the
quarter cylinder above, add one span on V before pulling the middle. Both
end profiles and the two straight boundary edges remain in place.

```js
const shaped = editProject(project, [
    {op:'insertKnot', id:'arch', axis:'v', parameter:0.5},
    {op:'pullSurface', id:'arch', uv:[0.5,0.5], move:[0.08,0.08,0], pinBoundary:true}
])
```

`insertKnot` refines U or V without changing the continuous form or the
display grid. Optional `count` defaults to 1. Inspect pole IDs again after
refining. To set individual controls use
`{op:'nurbs', id:'arch', points:[[4,1.1,1.1,1,0.8]]}`.
Supply 1 to 256 unique IDs with XYZ and an optional replacement weight.

Use `inspectNurbs(mesh,{uv:[u,v]})` for the support of a point. Use
`{ids:[0,1]}` or `{offset:0,limit:16}` to read up to 36 poles. From a
local ray hit, `nurbsAtHit(mesh,hit.triangle,hit.barycentric)` uses the
grid's winding to recover the base patch parameters. They can differ from
the texture UVs after a projection. Operations that change triangle order
or topology can disable this lookup.

`pullSurface` distributes a local displacement across the contributing
poles while minimizing the sum of squared control movements. Pinning
excludes all four boundary edges. A pull with no free support or excessive
amplification fails. Moving a point on the base patch precedes modifiers,
shape keys and skinning. Inspect the result after those steps as well.
The sampled triangles approximate the analytic surface. Check high-curvature
areas for folds, clipping and self-intersection. A patch has no automatic
trimming, stitching to neighboring patches or guaranteed watertight volume.

## Control cages

Use a cage to reshape a curved part by moving a few controls. Supply XYZ triples in the flat
`positions` array and four zero-based position IDs per quad in `quads`. Each shared edge runs
in opposite directions in the two incident faces. An open surface is allowed. Each control
point must be used, unique at float32 precision and part of one connected fan. A warped
quad is valid when its projection along the area normal remains strictly convex.

The following two panels form a folded sheet. Move the two controls on their shared edge
to change the fold. Remove `creases` to round it. The shared UVs keep a texture continuous
in both versions.

```ts
import { buildMesh, pickMesh, type Cage } from '@fi3ld-org/modeling/geometry';

const sheet: Cage = {
    kind: 'cage',
    positions: [0, 0, 0, 1, 0, 0, 2, 0, 1, 0, 1, 0, 1, 1, 0, 2, 1, 1],
    quads: [0, 1, 4, 3, 1, 2, 5, 4],
    levels: 2,
    creases: [[1, 4]],
    cornerUVs: [0, 0, 0.5, 0, 0.5, 1, 0, 1, 0.5, 0, 1, 0, 1, 1, 0.5, 1],
};
const hit = pickMesh(buildMesh(sheet), [1.5, 0.5, 3], [0, 0, -1]);
if (hit) {
    const quad = Math.floor(hit.triangle / (2 * 4 ** sheet.levels));
    console.log(quad, sheet.quads.slice(4 * quad, 4 * quad + 4)); // 1, [1, 2, 5, 4]
}
```

Set `levels` from zero to four. Level zero triangulates the authored quads directly. Each
additional level makes four child quads per parent. It applies the Catmull–Clark vertex,
edge and face rules to the complete quad net before inserting render diagonals. The first
welded points retain the control IDs at each level, though their evaluated positions can
move. Each control face owns a contiguous range of triangles, as shown above. Subsequent
modifiers run on the triangles. Reinspect the result after any change to connectivity or
face order before using triangle IDs. Edit the control coordinates for a reusable change to
the underlying net.

Each crease is an unordered pair of control point IDs that already share an edge. Hard edges
remain sharp through every level. Open boundaries also use the sharp rule. Edge points are
midpoints along a crease. Two hard edges at a point use a cubic 1:6:1 boundary mask. Three or
more pin the point. A single crease ending at an interior point blends into a smooth fan.

`cornerUVs` supplies eight numbers per quad in the same order as `quads`. It defaults to a
unit square per face. Bilinear interpolation refines each chart independently. UV splits
retain smooth normals across uncreased edges. A sharp edge can have continuous UVs. Controls
remain shared across all of these render copies.

### Shaping controls by distance along edges

`applyCageTransform(cage, edit)` reshapes a cage in local coordinates. For the folded
`sheet` above, this bends the outer edge, moves the crease slightly and leaves the
opposite edge fixed.

```ts
import { applyCageTransform } from '@fi3ld-org/modeling/geometry';

const bent = applyCageTransform(sheet, {
    op: 'shapeCage',
    id: 'sheet',
    points: [2, 5],
    pivot: [1, 0.5, 0],
    rotation: [0, -0.2, 0],
    move: [0, 0, 0.2],
    radius: 2,
});
const bentMesh = buildMesh(bent);
```

Choose 1 to 256 unique control IDs in `points`. Without a `radius`, only those controls
move. With a radius, the distance to the nearest selected control follows the shortest
path along the original cage edges, including creases. UV seams have no effect. Triangle
diagonals, nearby folds and disconnected layers provide no shortcuts.

Controls at or beyond the radius stay fixed. Inside it, set `t = 1 - distance / radius`.
The default `falloff: 'smooth'` uses `t²(3 − 2t)`. Use `'linear'` for weight `t` or
`'constant'` for full influence. A radius must be between 0.00001 and 10,000 local units.

The pivot defaults to the mean of the selected points. Supply any combination of positive
XYZ `scale` factors (0.0001 to 1,000), YXZ Euler `rotation` (±16π radians per axis, Z first,
then X, then Y) and XYZ `move` (±10,000), applied in that order. The influence weight
blends scale from unity, multiplies each angle and
scales the displacement. A partially rotated ring follows a circular arc. For a single
point, give an explicit pivot to change its position by rotation or scaling alone.

The result is a fresh recipe. Only positions change, so control and quad IDs, creases,
corner UVs and the modifier stack survive. The operation rejects changes with no effect at
render precision, collapsed panels and inversions across a selection boundary. Use
`buildMesh` after shaping to check the subdivided surface and subsequent modifiers.

### Cutting and extending controls

`applyCageTopologyEdit(cage, edit)` returns a new cage. The input stays unchanged if the
operation succeeds or fails. The edit's `id` names the mesh in a project. Apply these edits
to the source controls before inspecting or painting IDs on the evaluated mesh.

```ts
import { applyCageTopologyEdit, buildMesh, type Cage } from '@fi3ld-org/modeling/geometry';

const plate: Cage = {
    kind: 'cage',
    positions: [0, 0, 0, 4, 0, 0, 4, 2, 0, 0, 2, 0],
    quads: [0, 1, 2, 3],
    levels: 2,
};
const divided = applyCageTopologyEdit(plate, {
    op: 'cutLoop',
    id: 'plate',
    edge: [0, 1],
    fractions: [0.25, 0.75],
});
const raised = applyCageTopologyEdit(divided, {
    op: 'extendQuads',
    id: 'plate',
    quads: [1],
    inset: 0.1,
    distance: 0.4,
    sharp: true,
});
const mesh = buildMesh(raised);
```

`cutLoop` follows opposite edges in both directions until it reaches open ends or completes
a circuit. Specify 1 to 16 strictly increasing `fractions` between zero and one, measured
from the first endpoint of `edge`. The default is one midpoint. Every crossed edge gets a
single shared sequence of points, including at a UV seam. The two sides interpolate their
own corner UVs. Existing creases continue through the inserted points. A strip crossing the
same panel on both axes makes a bilinear grid.

The child containing corner zero keeps its source quad ID. Other children follow all the
old quads, in source face order and then in rows, advancing along the first edge of each
source face. In the example the left, middle and right panels have IDs 0, 1 and 2.

`extendQuads` translates 1 to 256 edge-connected quads along their area-weighted normal
by a signed `distance`. A curved patch can be extended if each panel still faces forward
and its outlines do not cross in projection. An optional positive `inset` first offsets a
single convex planar outline inward in local units. Set the distance to zero for a rim
alone. Inward travel on a closed part must stop before the opposite extent. Check clearance
against nearby surfaces separately, especially on concave parts.

The moving cap keeps its face IDs and UVs. Interior points move in their existing slots.
Original perimeter points remain at the base. New controls, rim panels and walls append
to the cage. A separate chart runs once around each perimeter and spans the rim and wall.
Interior creases move with the cap. A perimeter crease continues on each new ring.
`sharp: true` creases all ring and connecting edges, keeping a hard profile through further
subdivision. The default allows new edges to round.

## Recovering an editable quad cage

Use `inspectQuadPlan` before converting a triangulated scan or baked model.
It reports the source `triangles`, accepted `pairs`, `unmatched` triangles,
optional `firstUnmatched` triangle ID, `splitPairs` affected by neighboring cuts,
and the resulting control `points`, `quads` and `creases`. The counts describe
the proposed topology. Conversion checks the actual render and subdivision budgets.

```ts
import { buildMesh, inspectQuadPlan, quadCage } from '@fi3ld-org/modeling/geometry';

const source = buildMesh({ kind: 'torus', radius: 1, tube: 0.3 });
const plan = inspectQuadPlan(source);
const cage = quadCage(source, { mode: 'auto', levels: 0, maxQuads: 4096 });
```

Welded source point IDs come first. New edge samples and interior controls append.
At level zero, each uncut pair renders along the original triangle diagonal.
Matching favors rectangular cells, preserves winding and avoids crossing UV cuts,
opposite UV orientations, abrupt normal changes and creases. Existing hard
normals and angles of at least `featureAngle` (default π/4) produce creases.
`maxAngle` limits the bend within a pair (default π/6). Both angles are in
radians from 0 through π. Shading normals are recomputed from the cage.

- `auto` pairs adjacent triangles and converts each leftover triangle into
  three quads. Midpoint cuts continue across neighboring cells to avoid
  T-junctions. A planar strip with affine UVs needs only two quads per cut
  pair. Warped strips keep the source diagonal using extra controls.
- `pairs` requires complete matching. The search tries short rearrangements
  after ranking the candidate edges. It can miss a global solution.
  When it leaves triangles unmatched, the error names the first one.
  Inspection in this mode shows the cost of the automatic fallback.
- `split` turns every triangle into three quads, sharing edge midpoints.

The input must be an oriented manifold of at most 32,768 triangles.
`maxQuads` is a control budget from 1 through 65,536, default 65,536.
`levels` runs from 0 through 4, default 0. Positive levels apply Catmull–Clark
and change the surface. Keep the original mesh if you need to repeat the
conversion or retain its modifier history. Reinspect face IDs and rebind
any skin or morph data to the new topology.

## Modifiers

The optional `modifiers` array is evaluated in order. All operations keep the input untouched.
Place refinement before a deformation if the source has large flat triangles. Each operation
uses the current local geometry. An optional axis defaults to Y.

- `subdivide` takes one to four `levels`. Each triangle becomes four, preserving the existing
  surface and interpolating UVs at shared edge midpoints.
- `loop` takes one to four `levels` of Loop subdivision. The original points move according
  to their valence and interior edge samples use both opposite corners. Open contours use a
  cubic boundary rule. This rounds sharp corners, smooths split normals and keeps separate UV
  islands. Use `subdivide` when you need the exact original planes.
- `remesh` aims for approximately equilateral triangles with a target edge `length` in local
  units. It can refine stretched areas and simplify dense ones in the same pass.
  See [remeshing a sculpt or scan](#remeshing-a-sculpt-or-scan).
- `solidify` gives an open surface positive `thickness`. The two copies use opposite winding,
  joined by walls around every boundary. Each connected sheet must have an open edge. Set
  `offset` from −1 to +1. At −1 the original surface stays outside, at zero the thickness
  straddles the original surface and at +1 the original surface stays inside. Zero is the default.
- `extrudeRegion` selects connected coplanar faces from a zero-based `triangle` and moves the
  cap along its face normal by signed `distance`. An optional positive `inset` shrinks the
  cap in local length units, leaving a flat rim. See the selection example below.
- `sculpt` evaluates up to 64 brush stamps in `strokes` in order. Optional `symmetry` reflects
  the brush across the plane through the origin perpendicular to the selected axis.
- `multires` retains fine sculpted detail while the underlying shape moves. Capture the
  displacement once and switch between coarse and fine [sculpt layers](#sculpt-layers).
- `taper` scales both transverse directions linearly from one at the lower end to `factor` at
  the upper end of the selected axis.
- `twist` rotates each slice about the center of the bounds. Its total `angle` goes from
  negative half to positive half.
- `bend` maps the selected axis onto an arc with a total `angle`. The middle stays fixed.
  Positive angles bend `towards` a transverse axis, X by default or Y when bending X.
  A bend with a collapsed inner radius is rejected.
- `mirror` reflects through the origin along its required `axis` and preserves front faces.
- `displace` moves points along welded normals using deterministic object-space value noise.
  Specify `frequency`, maximum `amplitude` and an optional signed 32-bit `seed`.

## Picking a face and editing a region

Pass a mesh, a local ray origin and a nonzero direction to `pickMesh`. It returns the closest
hit on either side or `null`. Transform a world-space ray into the instance's local frame first.
The result includes the local `point` and `distance`, interpolated `normal` and `uv`, oriented
`faceNormal`, `frontFacing`, `triangle` and the three `barycentric` weights in index order.
The first triangle wins an equal-distance tie along a shared edge.

```ts
import { buildMesh, inspectMesh, pickMesh, type Geometry } from '@fi3ld-org/modeling/geometry';

const block: Geometry = { kind: 'box', size: [2, 2, 2], segments: 4 };
const hit = pickMesh(buildMesh(block), [0, 5, 0], [0, -1, 0]);
if (hit) {
    const pocket = buildMesh({
        ...block,
        modifiers: [{ kind: 'extrudeRegion', triangle: hit.triangle, distance: -0.5, inset: 0.25 }],
    });
    console.log(inspectMesh(pocket).signedVolume); // 8 minus 1.5 × 1.5 × 0.5
}
```

Pick on the mesh just before the new modifier. Changing earlier topology can change face IDs.
An extrusion keeps the original faces in order and appends the side triangles. Without an inset
the region can have holes and concave contours. Insetting requires a single convex contour
and enough space for every edge. A zero distance makes just the inset. When cutting a recess
into a box, use a positive inset so the walls clear the adjacent sides. The boundary limit is
2,048 edges, with an additional limit of 2,000,000 interior point and corner pairs for an inset.

## Indexed selection and editing

Use `inspectTopology(mesh, selector)` to turn a hit into a local selection. IDs start at zero.
A `face` ID is the triangle returned by `pickMesh`. A `vertex` joins every render copy at the
same float32 position, ordered by first occurrence in the position buffer. An `edge` joins two
welded points. Its ID and direction come from its first occurrence in triangle order. Each
`boundary` is an oriented open contour starting at its first exposed edge.

The following recipe raises one grid cell. The diagonal is the only edge with length greater
than one on a unit grid. Its two incident faces give the exact patch to extrude.

```ts
import { buildMesh, inspectTopology, pickMesh, type Geometry } from '@fi3ld-org/modeling/geometry';

const sheet: Geometry = { kind: 'plane', size: [4, 4], segments: 4 };
const mesh = buildMesh(sheet);
const hit = pickMesh(mesh, [-0.25, 2, 0.75], [0, -1, 0]);
if (hit) {
    const around = { kind: 'face' as const, id: hit.triangle };
    const { items } = inspectTopology(mesh, { kind: 'edge', around });
    const diagonal = items.find((e) => e.kind === 'edge' && e.length > 1);
    if (diagonal?.kind === 'edge') {
        const panel = buildMesh({
            ...sheet,
            modifiers: [
                { kind: 'extrudeFaces', faces: diagonal.faces, distance: 0.75, inset: 0.1 },
                { kind: 'projectUV', projection: 'box' },
            ],
        });
        console.log(inspectTopology(panel, { ids: diagonal.faces }).items);
    }
}
```

Set `kind` to the desired result type, defaulting to `face`. Supply `ids` in the desired order,
or `around: { kind, id }` for a neighborhood. Omit both to page through all elements of that
kind. A face lists corners in winding order, with a neighbor opposite each directed edge and
`null` at an opening. Edge records distinguish split render slots, UV discontinuities and
changes in shading normals. A vertex lists its one-ring in order. A boundary lists points and
edges in contour order. The vertex and boundary previews are limited to 12 entries each.
Use `around` for the full adjacent vertex, edge or face lists.

Pages contain `counts` for the whole mesh, a filtered `total`, `offset`, `items` and an optional
`nextOffset`. Follow that cursor until absent. The default `limit` is eight, the maximum is
32 and a page can end early to keep its JSON under 12,000 characters. Validate a request
before loading the mesh with `validateTopologySelector(value)`. The read also verifies the
actual IDs and manifold connectivity. Each explicit ID list allows 1 to 256 distinct elements.

For repeated queries on the same revision, call `const read = prepareTopology(mesh)` once
and use `read(selector)` for each page. The reader indexes a private snapshot. Changing the
mesh or mutating a returned page leaves other reads unchanged. Prepare a new reader when
you want to inspect a later revision.

- `transformSelection` accepts a `selection` with `kind` and `ids`. It transforms all welded
  points in the selection once. Apply positive XYZ `scale` around an optional `pivot` (the
  unique point centroid by default), then YXZ Euler `rotation` in radians and `translation`.
  The local rotation acts on Z first, then X, then Y. A partially selected triangle may fold
  up to a right angle in one edit. Complete faces can rotate freely.
- `extrudeFaces` limits a region extrusion to the given connected coplanar `faces`. It shares
  the `distance` and `inset` semantics of `extrudeRegion`.
- `splitEdges` inserts a point along each listed edge in `edges`. The `ratio` defaults to 0.5
  and runs from 0.00001 to 0.99999 in the reported direction. The two sides share a point
  and preserve their own UV interpolation. One child keeps the source face ID.
- `deleteFaces` removes the given `faces` and unused render slots. Survivors remain in order
  and IDs are compacted. At least one face and a connected fan at each surviving point must
  remain.
- `fillBoundary` caps a single `boundary` with a separate flat UV chart. It accepts a simple
  planar loop of 3 to 256 edges, including concavities and collinear edge samples.
- `bridgeBoundaries` takes two different IDs in `boundaries`. Both contours need the same
  number of vertices, from 3 to 512. The shortest sum of squared cross-edge distances sets the
  starting alignment. An integer `offset` from −512 to 512 shifts that match along the second
  contour. Use `splitEdges` first to match sample counts.

Select against the result immediately before each edit. Reinspect after changing connectivity.
For example, after closing boundary 0 the next opening can become boundary 0 as well.

## Bevel selected edges

Append `{kind:'bevel',edges:'sharp',width:0.03,segments:4}` to a closed
mesh. This cuts strips into adjacent faces and joins them at corners.
Width measures the setback along the incident faces in local units.
One segment gives a flat chamfer. Use up to twelve for a rounder edge.
Smooth normals default to enabled for more than one segment.

The automatic selection uses bends of at least 30 degrees. Inspect a
welded edge to see `bendDegrees` (null at a boundary). Pass an array of
current edge IDs to select specific creases. Use up to 256 edges in one
operation. Edges must join two faces, with a bend of at least 0.1 degrees.
Select whole physical edges along straight chains. At a junction of more
than three creases, select all of them. A three-way corner can support a
symmetric pair of bevels. Leave room between the cut and nearby surfaces.
Flat diagonals, incompatible corners, folded rails, width collisions and
unsupported contacts can fail the edit. Start with a small setback and
inspect the result at the actual display size. Split complicated parts or
reduce the selection to stay within the topology and contact test limits.

The output has new vertices and edges. Re-query IDs after each topology
edit, before assigning skin weights. Pack UVs after beveling for unique
paint space. See [the textured case](../../README.md#follow-the-surface-across-uv-cuts).

## UV projection

`projectUV` writes texture coordinates for the whole mesh or a list of `faces`. Each projection
uses the full mesh bounds so independently projected regions line up. Shared corners split only
where charts disagree, keeping the original smoothing groups, face IDs and welded positions.

- `planar` projects along the positive `axis` (Y by default). A zero extent maps to the midpoint.
- `box` uses each face's dominant signed normal to choose one of six planar charts.
- `cylindrical` and `spherical` wrap around the chosen `axis` through the bounds center. They
  use linear height and angular latitude respectively. U can exceed one across the seam to
  keep interpolation local. Use a repeating texture. Each pole uses its triangle's longitude.

Apply an optional signed two-component `scale`, a `rotation` in radians around the chart center
at (0.5, 0.5), then a two-component `offset`. Charts can overlap. A projection can append up to
8,192 render copies within the mesh budget.

### Pack a texture atlas

When a mark should appear on only one face of a solid, use `packUV` as the
last modifier. It applies to the whole mesh. It preserves face order,
positions, sharp edges, smooth normals and the welded points. It can add up to
8,192 render copies for cuts. Removing the modifier restores the previous UVs.

```ts
const die = buildMesh({
    kind: 'box', size: [1, 1, 1],
    modifiers: [{kind: 'packUV', padding: 2 / 512}]
})
const chart = islandAtTriangle(die, 3)
```

The default `source: 'box'` projects each triangle along its strongest normal
component. For +X, +Y and +Z the coordinate pairs in local units are (−Z,Y),
(X,−Z) and (X,Y). Negative faces reverse the first coordinate.
`source: 'uv'` keeps the authored coordinates within each island. It requires
nonzero UV area on every triangle. Use box projection when some triangles
flatten to a line or point. Both choices join neighbors with a matching
orientation and endpoints. Incompatible projections, seams and overlapping
interiors start additional islands. Two disjoint regions can still share an
edge or a point in the source.

On curved surfaces, try `source: 'conformal'` to reduce angle distortion.
It fits a least-squares conformal map to each suitable connected patch.
Optionally pass `seams: [edgeId, ...]` with 1 to 256 welded edge IDs from
the mesh at that step. Recheck them when earlier modifiers change topology.
The solver can add cuts of its own. It retries smaller charts within a
bounded amount of work. A chart that cannot be laid out reliably falls
back to the box projection with those cuts. Check `fallback: 'box'` on
the resulting islands. Inspect the result with a checker and compare
stretch, area and packing density. Unwrap before painting. To keep paint
in its original UV coordinates use the separate UV repacking edit.

The layout packs bounding rectangles at one scale, with optional quarter turns
enabled by default. Set `rotate: false` to fix their orientation. `padding`
reserves a margin on each side in normalized UV units, from 1/16384 to 1/8.
The default 1/256 reserves two texels per side on a 512 × 512 texture. Each
gap between island boxes includes both margins. Verify the result at the
intended viewing distances when mipmapping and filtering matter.

`mesh.atlas.coverage` is the sum of the packed triangle areas in the unit
square. `islandAtTriangle` returns the island ID, triangle count, first face,
source, scale and two matrix rows. Multiply each row by [u, v, 1] to move a
source point into this island. Use the same scale for a brush radius. The
atlas belongs to this evaluation. Geometry edits may change the layout.
The runtime and GLB receive only the resulting attributes.

Single rectangular grids support the full mesh budget for an unmodified plane
or for the authored UVs of an unmodified torus or NURBS patch. The general
search supports up to 32,768 triangles and 512 islands. It rejects
overlaps, inversions and lost gaps at Float32 precision. Layout uses bounded
search and can reject a crowded atlas. Reduce padding or simplify the input.
An exceptionally dense fan can exhaust the intersection budget even when
the surface is valid. For morph targets, check that the cuts preserve the same
render indices on every pose.

## Sculpting a surface

Use the local hit point as a brush `center`. Each brush needs a positive `radius`, and the
surface must have at least one vertex strictly inside the brush. Increase the radius or refine
the mesh first if the stamp misses. The default `smooth` falloff tapers to zero at the rim.
`linear` and `constant` are also available. Overlapping mirror stamps blend once per vertex.

- `inflate` takes a signed `amount` along the welded angle-weighted normal. A negative amount
  makes a dent.
- `drag` takes a local `delta` vector. The mirrored stamp reflects this vector too.
- `smooth` takes a `strength` from zero to one towards the mean of the neighboring points.
  Boundary points move only along their contour at half strength.
- `flatten` projects towards the plane through the center with the supplied `normal`. Its
  optional `strength` ranges from zero to one and defaults to one.

```ts
import { buildMesh } from '@fi3ld-org/modeling/geometry';

const relief = buildMesh({
    kind: 'plane',
    size: [4, 4],
    segments: 48,
    modifiers: [
        {
            kind: 'sculpt',
            symmetry: 'x',
            strokes: [
                { mode: 'inflate', center: [0.8, 0, 0], radius: 0.7, amount: 0.32 },
                { mode: 'smooth', center: [0.8, 0.2, 0], radius: 0.8, strength: 0.4 },
            ],
        },
        { kind: 'solidify', thickness: 0.1, offset: -1 },
    ],
});
```

Sculpt, Loop, solidify, extrusion and indexed edits work on oriented triangular surfaces. They weld
coincident positions at float32 precision for connectivity. Degenerate faces, branching edges
or disconnected vertex fans cause an error. Rebuild from the original recipe to undo an edit.

## Sculpt layers

Use one `multires` modifier in a recipe. Its `levels` sets the highest resolution from
1 through 4. Each level divides every triangle into four. The default `scheme: 'loop'`
rounds the surface. Choose `'linear'` to keep straight edges and hard shading. Level 0
is the input to the modifier. The optional `preview` selects which level to build, display
and export. It defaults to `levels`. Higher levels remain in the recipe without being
generated for that preview.

```ts
import {
    appendSculptLayer,
    buildMesh,
    setSculptLevel,
    setSculptStrength,
    type Geometry,
} from '@fi3ld-org/modeling/geometry';

const sphere: Geometry = {
    kind: 'sphere',
    radius: 1,
    segments: 16,
    modifiers: [{ kind: 'multires', levels: 2 }],
};
const detailed = appendSculptLayer(sphere, {
    level: 2,
    symmetry: 'x',
    strokes: [{ mode: 'inflate', amount: 0.04, center: [1, 0, 0], radius: 0.26 }],
});
const reshaped = appendSculptLayer(detailed, {
    level: 0,
    strokes: [{ mode: 'drag', center: [0.8, 0.4, 0.1], radius: 1.6, delta: [0.15, 0.22, 0.07] }],
});
const coarse = buildMesh(setSculptLevel(reshaped, 0));
const final = buildMesh(setSculptStrength(reshaped, 0, 0.75));
```

`appendSculptLayer` accepts the same local `strokes` and optional `symmetry` as `sculpt`.
Place brush centers on the requested level, after earlier modifiers and before later ones.
Capture works even when previewing another level. Layers apply from low to high resolution
and in capture order within each level. The two fine bumps above therefore follow the new
shape. For each affected welded point the layer stores a local displacement relative to its
normal and an incident edge. All render copies move together, including at a UV cut.
Displacements keep their magnitude in object units when the underlying shape changes scale.

`setSculptStrength(recipe, index, strength)` uses zero-based capture order across all levels.
Strength ranges from −2 through 2, default 1. Zero mutes a layer and negative values reverse
its displacement. `removeSculptLayer(recipe, index)` deletes it and compacts later indices.
Each helper returns an independent recipe. Rebuild to check the selected level and the rest
of the stack. A layer that inverts a face, merges points or loses its tangent frame fails.

The layer binds to the ordered welded connectivity. Keep the point and face identities
when editing underneath. Remesh, cut loops or change a cage's subdivision count before
capturing detail. To change connectivity afterwards, remove the layers and recapture them.
Switching previews changes output topology too. Revisit downstream selections, skin weights
and morph targets before using another level.

A recipe allows 16 layers, 8,192 changed points per layer and 16,384 across the stack.
The mesh budget checks every declared level before generating the chosen preview.
Each stored layer counts the estimated vertices and corners at its level toward the
sculpt work budget. Use a smaller brush or a coarser level for large changes.

## Remeshing a sculpt or scan

After stretching a surface with a brush, small details can become harder to place on the
long, narrow triangles. Use `remesh` to redistribute samples before the next brush stroke.
For a scan, start with an oriented, indexed `mesh`. Close unwanted holes separately. Remeshing
preserves the existing components and open contours and requires a manifold input.

```ts
const relief = buildMesh({
    kind: 'plane',
    size: [2, 2],
    segments: 3,
    modifiers: [
        { kind: 'remesh', length: 0.1 },
        {
            kind: 'sculpt',
            strokes: [{ mode: 'inflate', center: [0.15, 0, -0.25], radius: 0.5, amount: 0.3 }],
        },
        { kind: 'remesh', length: 0.11, maxSplits: 512 },
        { kind: 'solidify', thickness: 0.03, offset: -1 },
    ],
});
```

Each round bisects edges longer than 4/3 of the target and considers edges at most 0.8 times
the target for contraction. Local diagonal exchanges improve triangle shape and vertex valence.
Relaxation moves samples tangentially and walks the original triangles to project back onto
the surface, interpolating the UVs there. The walk stays on the same side of each protected edge.
It cannot jump directly across a gap between disconnected sheets.

- `length` ranges from 0.00001 through 10,000. For surface area A and a desired triangle
  count N, try `Math.sqrt(4 * A / (Math.sqrt(3) * N))` as a starting length.
- `iterations` allows 1 through 8 rounds, default 4. Each edge can split once per round.
  More rounds help when a few large triangles span most of the model.
- `smoothing` ranges from 0 through 1, default 0.5. Zero turns off tangential relaxation.
  New samples can still be projected to the original surface.
- `featureAngle` is the crease threshold between adjacent face normals, in radians from 0
  through π, default π/4. Zero protects every input edge. Open boundaries, split render
  edges and changes of UV orientation stay protected at every setting. Protected edges
  can split, retaining their points, UV cuts and smoothing groups.
- `maxSplits` counts welded edge bisections over all rounds, including boundary edges. It
  ranges from 0 through 32,768 and defaults to 4,096. A cut at a seam counts once even
  when it adds two render slots. Exceeding the budget raises an error. For a strict
  zero allowance, ensure every input edge already fits the upper length threshold.

The target is approximate. Pinned features and checks on winding, UV orientation and local
surface deviation take priority. Fine features smaller than the target may disappear.
Reinspect topology and pick again after remeshing. Point, edge and face IDs can all change.
Apply indexed edits and paint weights to that revision. Pack a texture atlas last.

The input and every intermediate mesh support up to 32,768 triangles. A stack reserves
up to 262,144 triangle visits across remeshing rounds, using the estimated output triangle
count times the iterations for each modifier. Each modifier also caps neighborhood work
at 16,777,216 visits and reprojection at 4,194,304 source triangle visits. A very dense
fan can exhaust these limits. Reduce iterations or simplify the input. The output checks
manifold connectivity, boundary size, protected edges and Euler characteristic at render
precision. Inspect small clearances separately. Local checks do not prove a global distance
bound or rule out every self-intersection.

## Budgets and inspection

Preflight with `estimateMesh` before generating a collection of shapes. It checks recipe structure,
bounds and worst-case vertex and triangle counts. Subdivision counts shared render edges on
rectangular charts and control cages. Unresolved connectivity allows up to three new vertices
per triangle. A cage at level L produces 2 × 4^L triangles per input quad. Each UV chart edge
gains 2^L − 1 samples and each face gains (2^L − 1)² interior points. The byte estimate assumes
eight float32 attributes per vertex and three uint32 indices per triangle. JavaScript arrays
and intermediate working memory require more space.

A recipe allows at most 65,536 vertices, 131,072 triangles, eight modifiers, 256 points per
profile, path or polygon, 256 intervals per grid dimension and 32 interpolated steps per
span. Input dimensions range from 0.00001 through 10,000 and generated positions are bounded
to ±100,000. Generation can still fail when positions collapse at float32 precision or a
direction becomes undefined.

Sculpting reserves at most 8,388,608 point and corner visits per recipe. Each stamp counts the
estimated vertices once per side. Inflation and smoothing also count three visits per triangle.
Estimate the complete modifier stack because refinement earlier in the stack raises these costs.

`inspectMesh` measures bounds, area, signed volume, components and Euler characteristic. It
joins positions coincident at float32 precision, so material edges and UV seams do not look
like holes. The `closed` flag requires consistent edge winding, two incident faces per edge,
a connected fan at each vertex and no degenerate triangles. Inspect signed volume only for
closed solids. Positive volume indicates outward winding on a single simple shell. This
topological check cannot detect every geometric self-intersection. For example, a thick tube
can pass through itself on a tightly curved path.
