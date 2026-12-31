# Skin weights

A binding defines how a mesh follows moving joints. Author its anchors in mesh-local
coordinates in the rest pose, after all geometry modifiers. Give each anchor a positive
`radius` and a `start` point. Add an `end` for a segment. A zero-length segment behaves
like a point.

```ts
import { bindSkin, buildMesh, inspectTopology, type SkinBinding } from '@fi3ld-org/modeling';

const sleeve = buildMesh({
    kind: 'lathe',
    segments: 16,
    profile: Array.from({ length: 33 }, (_, i): [number, number] => [0.1, (i - 16) / 16]),
});
const binding: SkinBinding = {
    bones: [
        { start: [0, -1, 0], end: [0, 0, 0], radius: 0.25 },
        { start: [0, 0, 0], end: [0, 1, 0], radius: 0.25 },
    ],
};

// Make the first ring and the center of the lower cap rigid.
const bottom = inspectTopology(sleeve, { kind: 'vertex', limit: 17 });
const vertices = bottom.items
    .filter((p) => p.kind === 'vertex' && p.position[1] === -1)
    .map((p) => p.id);
binding.paint = [{ vertices, weights: [[0, 1]] }];
const skin = bindSkin(sleeve, binding);
console.log(skin.uncovered, skin.painted); // 0, 17
```

Store the recipe in `project.meshes` and the binding in `project.skins` under the same ID.
On each deforming mesh part, set `joints` to local node names in the order of `bones`.
For example, `joints: ['lower', 'upper']` maps influence 0 to the lower joint. The anchors
control the weight distribution. The actual joint transforms control the pose.

## Control the transition

For each welded point, the score for a bone is the squared distance to its nearest point
on the segment divided by the squared radius. Keep the four lowest scores, resolving
ties by bone index. For a score `s` and the best score `m`, use `exp(-2 * (s - m))` and
divide each result by the sum. Even a remote point receives a finite distribution.

A larger radius broadens the transition. A smaller radius concentrates the bend. Inspect
the posed mesh at the extremes of motion. Linear blending can shrink the cross section
during strong bends and twists. Check thickness, clearance, volume and the motion of the
endpoints, especially near another limb. Distance alone can pull adjacent surfaces along.

Use `paint` to replace the entire distribution at specific welded point IDs. Each entry
in `weights` is a pair of zero-based bone index and positive relative weight. For example,
`[[0, 1], [1, 3]]` gives 25% to the first joint and 75% to the second. Supply each bone
at most once per stroke and each point at most once in the binding. Obtain IDs from
[`inspectTopology`](../geometry/README.md#indexed-selection-and-editing) on the final mesh.
Recheck them after a topology change. A paint stroke affects every render copy at a UV
or hard-normal seam.

## Inspect the result

`validateSkin` checks the binding before a mesh is available. `bindSkin` also validates
the final vertex IDs and returns two flat arrays. Render vertex `i` occupies four slots
starting at `4 * i`. The `bones` array holds unsigned 32-bit indices and `weights` holds
normalized float32 weights, largest first. Empty slots use index and weight zero.

`painted` counts manually assigned welded points. `uncovered` counts automatic points
outside every anchor radius. These points still move. Review their anchors or paint them
explicitly. Seam copies do not increase either count.

A mesh accepts 1–64 anchors with coordinates within ±100,000 and radii from 0.00001
to 100,000. Each stroke covers 1–256 vertices and assigns 1–4 influences. A binding can
paint at most 4,096 welded points. Binding checks a budget of 8,000,000 render vertex
and bone pairs, also enforced across the project. Remove detail levels before binding.
