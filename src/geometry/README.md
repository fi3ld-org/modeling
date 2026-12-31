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

| Kind       | Construction                                                                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `box`      | Full XYZ `size`, centered at the origin. Optional `bevel` smaller than half the narrowest dimension. `segments` divides each edge or each bevel band. Defaults to one for plain faces and three for bevels.                      |
| `plane`    | Full XZ `size`, facing +Y. `segments` and `rings` divide X and Z. The default is one segment and as many rings as segments.                                                                                                      |
| `sphere`   | `radius`, `segments` around Y and `rings` from pole to pole. Default ring count is half the segment count rounded up.                                                                                                            |
| `cylinder` | Bottom `radius`, centered `height` along Y and optional `topRadius`. A zero top makes a cone.                                                                                                                                    |
| `torus`    | Major `radius` around Y, smaller `tube` radius and `rings` around the tube, default 12.                                                                                                                                          |
| `lathe`    | Rotate `profile` pairs [radius, y] about Y in strictly rising order. End radii may be zero.                                                                                                                                      |
| `loft`     | Interpolate `sections` [z, radiusX, radiusY, offsetX?, offsetY?] in strictly rising Z. Offsets default to zero. Both radii can be zero at either end. Cubic interpolation preserves extrema and the specified cross sections.    |
| `tube`     | Sweep a circle along XYZ `path` points. Supply one `radius` or one per point. Smooth bends use parallel transport. Use `closed: true` to join the ends without duplicating the first point. Do not reverse direction at a point. |
| `extrude`  | A simple XY `polygon` in either winding and full `depth` centered on Z. Concavities are allowed. Omit repeated, collinear and closing corners. Holes can be cut later with a solid subtraction.                                  |
| `mesh`     | Explicit indexed `positions` and `indices`. Optional `uvs` defaults to zero. Duplicate vertices for hard edges.                                                                                                                  |

Circular shapes default to 32 segments. Open tubes, lofts and lathes have flat end caps
unless `capped` is false. Use `steps` to interpolate more rows per control interval on a loft
or tube. Its default of one connects the indicated rows directly. Closed tubes have no caps.

## Modifiers

The optional `modifiers` array is evaluated in order. All operations keep the input untouched.
Place refinement before a deformation if the source has large flat triangles. Each operation
uses the current local geometry. An optional axis defaults to Y.

- `subdivide` takes one to four `levels`. Each triangle becomes four, preserving the existing
  surface and interpolating UVs at shared edge midpoints.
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

## Budgets and inspection

Preflight with `estimateMesh` before generating a collection of shapes. It checks recipe structure,
bounds and worst-case vertex and triangle counts. Subdivision conservatively counts three new
vertices per triangle. The byte estimate assumes eight float32 attributes per vertex and three
uint32 indices per triangle. JavaScript arrays and intermediate working memory require more space.

A recipe allows at most 65,536 vertices, 131,072 triangles, eight modifiers, 256 points per
profile, path or polygon, 256 intervals per grid dimension and 32 interpolated steps per
span. Input dimensions range from 0.00001 through 10,000 and generated positions are bounded
to ±100,000. Generation can still fail when positions collapse at float32 precision or a
direction becomes undefined.

`inspectMesh` measures bounds, area, signed volume, components and Euler characteristic. It
joins positions coincident at float32 precision, so material edges and UV seams do not look
like holes. The `closed` flag requires consistent edge winding, two incident faces per edge,
a connected fan at each vertex and no degenerate triangles. Inspect signed volume only for
closed solids. Positive volume indicates outward winding on a single simple shell. This
topological check cannot detect every geometric self-intersection. For example, a thick tube
can pass through itself on a tightly curved path.
