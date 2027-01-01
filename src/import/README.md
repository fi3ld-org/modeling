# Editable GLB models

`importGlb` reads a self-contained glTF 2.0 binary and returns ordinary resource edits. Apply the edits and a placement together, or keep the model unplaced for later use. The importer never opens a file or resolves a URL. An embedding application supplies bytes and, for textured inputs, a bounded image decoder.

```ts
import { importGlb, editProject, emptyProject } from '@fi3ld-org/modeling';

const { edits, model, report } = await importGlb(bytes, {
    id: 'clock',
    origin: 'floor',
    fit: 1.8,
    decodeImage, // return a Uint8Array with size × size RGBA8 pixels
});
const project = editProject(emptyProject(), [
    ...edits,
    { op: 'node', scene: 'main', id: 'hall', value: { model } },
    { op: 'node', scene: 'main', id: 'study', value: { model, position: [3, 0, 0] } },
]);
```

All inserted resources use the requested ID or a suffix of it. Existing IDs cause a conflict. The return value also includes the selected scene, optional clip ID, resource counts, edit payload bytes, warnings, fitted bounds and scale in `report`. The vertex and triangle totals count unique rendered primitives before instancing and exclude morph endpoints. Mesh counts include those endpoints. Distinct skins and mirrored copies can require separate geometry. The host still checks budgets against the destination project.

## Options and fidelity

- Use an ASCII identifier up to 52 characters. The selected `scene` defaults to the glTF default scene or scene zero. Hierarchy and local transforms remain editable. Part names are sanitized and disambiguated. A multi-primitive node keeps a transform parent and a child draw per primitive.
- `roots` optionally selects an explicit subset of top-level node indices, preserving source scene order. For files with several overlapping detail levels, select one mesh root and include its skeleton root when separate.
- `origin` defaults to `'source'`. `'center'` centers the initial bounds on all axes. `'floor'` centers X and Z and places the minimum Y at zero. `fit` sets the longest dimension. Both adjustments are on the model's `root` part, leaving animation keys in their original local units. Bounds include default shape weights and the source node pose before any animation plays.
- `animation` selects one zero-based take, defaulting to the first. Use `'none'` to omit animation deliberately. Step channels stay stepped. Quaternion interpolation and cubic curves are sampled adaptively into editable linear keys. Tests at quarter steps target 0.025 degrees of rotation and 0.0001 plus a relative tolerance of 0.00001 on vector components. Unsupported singularities and overlong tracks fail. These sample tolerances do not certify every intermediate time.
- `extraAnimations` saves up to twelve other zero-based takes as independent clips for the same model. Use distinct indices, excluding the primary take. For example, `{ id: 'guest', animation: 7, extraAnimations: [0, 2] }` activates `guest_clip7` and returns `report.extraClips` containing `guest_clip0` and `guest_clip2` in that order. Alternatives share the original rig, geometry and conversion budget of 250,000 key values. Select them at playback or edit them separately. Only the primary belongs to the model's automatic clip list.
- Up to eight morph endpoints per primitive and convex shape weights are supported. Skins need a common root, at most 64 joints including that root and fixed uniform scale in the rig. Four or fewer influences are imported as explicit paint on at most 4,096 welded positions per mesh. Inconsistent weights at a seam fail. Weight sums must stay within 0.0002 of one. Constant scale channels within 0.00001 of their static values, in relative terms, can be removed.
- If a skeleton starts in a pose, explicit inverse binds must include the root and every parent joint in the chain. The importer recovers the rest transforms and preserves initial position and rotation with constant keys wherever the selected take has no channel. Without a selected animation this can create an `_pose` clip holding a single pose. Recovered joints allow 0.0001 relative scale or shear roundoff, including near-static scale keys. Incompatible rest frames on shared joints fail.
- `EXT_meshopt_compression` supports attribute streams, triangle indices and index sequences with embedded compressed bytes. A second buffer may only be a virtual fallback when this extension is required. The decoder loads on demand after checking sizes, ranges, strides and filters. Each view allows 16 MiB before and after decoding. Decoded views together allow 32 MiB and the combined binary allows 64 MiB. Aliases count separately. Required KTX2 textures and Draco geometry are unsupported.
- Full resolution is the default. `maxTriangles` explicitly requests attribute-aware meshoptimizer reduction for static or skinned geometry when needed. `maxError` is the simplifier's relative tolerance, default 0.02 and maximum 0.1. Material boundaries and UV folds constrain reduction. A request that cannot meet the budget fails instead of silently exceeding it. Triangles with exactly zero area at render precision are removed with a warning unless deformation could restore their area. The explicit reduction of a skinned primitive may drop zero-area rest faces and reports this separately. Morph topology cannot be reduced.
- Embedded PNG and JPEG maps require `decodeImage({ bytes, mimeType, index, size })`, synchronous or async. Return RGBA8 bytes in row-major order from the top left, without premultiplication. Preserve raw samples for data maps. Enforce image and memory limits in the host decoder too. `size` defaults to 128 and accepts 64, 128, 256 or 512. `credit` is the project's plain texture credit. `textures: 'omit'` discards maps explicitly and preserves factors.
- Unlit color maps and albedo maps with variable coverage use print sources. MASK keeps its threshold and alpha factor. BLEND uses straight alpha. Print sources cannot also carry normal, metallic, occlusion or roughness maps.
- Base color uses sRGB. Physical maps use linear data and share one UV transform. Base-only images become editable photo sources. PBR channels become editable rasters, using compact encoding at 512. The importer handles scalar clear coat, transmission, IOR and emission strength. It rejects unsupported required extensions, vertex colors, sheared transforms, non-triangle primitives and incompatible texture mappings. Camera and light settings are outside model resources. Review warnings before displaying a result.

Triangle budgets cover the whole selected model. A fixed morph reserves its original topology when possible. If a primitive cannot meet its share because of locked edges or error limits, other primitives can contribute. Each contributor can retry once from its original positions, attributes and indices with the same error tolerance. Sharing needs at most 12 MiB of estimated retained geometry and retry attributes. Larger imports keep single-pass proportional quotas. An infeasible budget reports the retained count and rejects the import.

For a dense rigged source, set `maxTriangles` explicitly. The simplifier includes bone weights in its error metric. It uses every weight channel up to 27 joints and three compact projections above that count. The projection only affects the collapse order. Surviving render slots keep their original joint IDs and relative weights, then the skin binder normalizes them. No replacement skeleton is inferred. Inspect the deformed silhouettes in several poses since positional error in the rest pose does not bound motion. Each primitive may use at most six million simplification attribute values.

## Geometry and bounds

`kind: 'buffer'` stores eight little-endian float32 components per render vertex in position XYZ, normal XYZ, UV order. Triangle indices follow as unsigned little-endian 16-bit integers below 65,536 vertices and 32-bit integers at that count. The bytes use the package's 1024-character unpadded base64 chunks. Older base64url resources are also readable. A single resource must use the same alphabet throughout.

`encodeBufferMesh(mesh)` and `decodeBufferMesh(recipe)` convert between independent base channels and compact storage. `validateBufferMesh` checks the encoding, channels, bounds, triangle integrity and modifier cost. `buildMesh(recipe)` evaluates the usual modifiers. UV-only edits retain authored normals. Geometric edits recompute normals and smooth across UV copies whose positions and source normals coincide.

A GLB may contain up to 64 MiB with a 4 MiB manifest. The selected geometry is limited to one million source triangles, one million source vertices and 24 million decoded attribute components. Each output mesh allows 65,536 vertices and 131,072 triangles. A project allows 256 meshes, 350,000 vertices and 600,000 triangles, plus the document-wide byte and structural limits. Exceeding any limit rejects the batch. Split the source into smaller models, reduce image resolution or request simplification explicitly.
