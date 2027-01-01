# Editable scenes

Each lab is a factory that returns an ordinary project. Load the source through the public
compiler and pass the result to the Godot player, or export any of its scenes to GLB.
The names in [labs.ts](labs.ts) select labs. Playback starts when the host enters the
entry scene with animation enabled.

```ts
import { example } from './examples/index.ts';
import { compileProject, exportGlb } from './src/index.ts';

const film = example('simulation');
const compiled = await compileProject(film);
const orbitalScene = exportGlb(compiled, 'orbit');
```

[Signal](story.ts) is a separate short playable example. See the
[interactive guide](interactive.md) to start it, turn the dial and replay
the solution in the same scene.

| Lab                         | What to look for                                                                                                                                                            | Something to edit                                                                                                                                |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Modeling](modeling.ts)     | A rangefinder slowly turns in a curved studio. The machined collar, iris, shutter and swept leather strap are separate parts.                                               | Inspect the circular cut through the jacket. Resize the bore and rebuild the solid.                                                              |
| [Materials](materials.ts)   | A ceramic jug, flowers, cup and bowl of citrus sit on a veined counter.                                                                                                     | Change the glaze's ridges, the grain on the fruit or the rim's roughness.                                                                        |
| [Optics](optics.ts)         | A pair of glass lenses moves across a striped chart as the camera travels.                                                                                                  | Change the glass index or lift the lenses farther from the chart. Compare both signs of curvature.                                               |
| [Animation](animation.ts)   | A butterfly beats its wings in front of an eclipse. Hinge tracks, hovering and drifting pollen keep independent time.                                                       | Move a key in the wing clip. Inspect the mirrored rotations and the shared body movement.                                                        |
| [Physics](physics.ts)       | Fifteen marbles bounce through 51 pins into colored pockets. The board resets after 11 seconds.                                                                             | Follow the white marble named `pearl`. Change restitution on the posts and compare contacts.                                                     |
| [Rendering](rendering.ts)   | A camera glides past three tiers of curved roof tiles, glowing lamps and layers of misty mountains at sunset.                                                               | Change the sun direction or the fog density. Look for changes in depth and shadow detail.                                                        |
| [Game](game.ts)             | Steer the courier through three floating lanterns to light the last gate. Each collection adds a marker above the courier.                                                  | Hold forward along the path for about four seconds. The lit portal leads to `summit`. Move the lanterns off the center line to change the route. |
| [Simulation](simulation.ts) | One spacecraft launches, passes a ringed planet, lands and takes off again. The orbital stage starts at 5.46 seconds and lasts 7.7 seconds. The outpost lasts 6.42 seconds. | Edit the ship's hatch once. Check all three scenes, including the falling parcel at the outpost.                                                 |

Try the [example checks](../tests/examples.test.mjs) with `node --test tests/examples.test.mjs`.
They compile and serialize every project and export its stages. For visual or contact checks,
use the player. A compiled scene alone cannot establish that it played correctly.

### Measure refraction

With a graphical Godot 4 executable in `GODOT`, run this from the package root.

```sh
node scripts/movie.mjs optics --scene converging --out positive --width 800 --height 620 --fps 30 --length 0.03
```

Compare the central bar with the same view in `reference`, `diverging` and
`plate`. Use a fresh destination for each. The 0.27 m reference stripe spans
54 px in this framing. The converging lens enlarges it to about 76 px, the
diverging lens shrinks it to about 42 px and the plate preserves its width.
The [calibration test](../tests/optics-player.test.mjs) also varies distance,
orientation, projection, thickness and refractive index.
