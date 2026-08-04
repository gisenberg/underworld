# Renderer handoff

## Scope

This document records the current Ultima Underworld renderer state, the user-visible failures that remain, the native evidence collected so far, and the guardrails for the next implementation pass.
The target is visual and behavioral parity with the original UW1 executable, not a modernized interpretation of its lighting or texture mapping.

This document is the durable reference for decoded source behaviour, confirmed facts, and tooling.
The open, undiagnosed rendering defects are tracked separately in [`docs/RENDERING-INVESTIGATION.md`](docs/RENDERING-INVESTIGATION.md), which is written as a brief for whoever picks the work up next.

## Current status

The command stream that draws textured terrain polygons has now been decoded from the UW1 executable, and the browser renderer's texel addressing has been corrected to match it.
See [Decoded source behavior](#decoded-source-behavior) for the trace and [Texel addressing](#1-texel-addressing-now-follows-the-source-ramp) for the defect it exposed.

The texture shearing and shifting complaint has since been diagnosed and fixed.
The renderer carried two contradictory wall texture mappings: the geometry path repeated the wall texture every 32 height units, reaching four vertical repeats on a full-height wall, while the software polygon reconstruction assigned one complete texture per wall polygon as the decoded corner codes require.
`sourceTerrainUsesPerspective` flipped each tile face between the two mappings every frame as the camera moved, so a pitch or position change could halve or quadruple the apparent brick size of a wall mid-motion.
The fix gives wall geometry the source-correct single-texture UVs and removes the per-fragment software polygon reconstruction, the screen-affine path, and the per-tile raster-mode flip entirely; every terrain surface now interpolates its UVs perspective-correct and only the texel addressing reproduces the source fixed-point ramp.
Lit stills and motion sequences captured through `scripts/capture-motion.mjs` confirm the wall texture scale no longer changes with camera pose, but the result has not been checked against a native capture.

The previous handoff's leading theory - that the unresolved routine at `cs:[bx+6960h]` explained the floor phase mismatch - was wrong on two counts, and both are now closed.
That routine is a texture unpacker, and the command that reaches it is `0x3A`, not `0x36`.

The renderer still has no native oracle.
DOSBox is not installed on this machine, so no capture from the original executable could be produced or compared during this pass.
Every claim below is backed by the disassembly or by a repository test, never by a visual match against the original.

The user's live observation remains the acceptance criterion.
The motion defect should be treated as improved but not confirmed resolved until it is checked in play.

The relevant renderer code is concentrated in:

- [`src/uw/geometry.ts`](src/uw/geometry.ts), which builds terrain geometry, source UVs, face identifiers, and tile identifiers.
- [`src/uw/lighting.ts`](src/uw/lighting.ts), which performs indexed-color rendering, source palette lighting, visibility rejection, full/reduced/flat texture selection, and source shade selection.
- [`src/uw/rendering.ts`](src/uw/rendering.ts), which contains the decoded native matrix and projection scales.
- [`src/uw/visibility.ts`](src/uw/visibility.ts), which reconstructs source tile submission and cardinal-view overlap behavior.
- [`src/uw/objects.ts`](src/uw/objects.ts), which contains door and object placement.

## Decoded source behavior

The audit used the exact `UW.EXE` shipped in `original/UW`, whose MD5 is `8AFC3C29EF5667A3AB6667E8CBC8D63A`.
That matches the executable represented by the `UWReverseEngineering` listing, so the listing's offsets apply directly to the game files this project already tracks.
The findings are recorded here rather than as a path into `/tmp`, because that working copy is ephemeral and must not become a project dependency.

### The command dispatch table

`seg051_2738` is a table of 33 near pointers.
The renderer's command stream stores the already-doubled opcode, so a command word of `n` selects entry `n / 2`.

Reading the table gives:

| Command word | Entry | Handler |
| --- | --- | --- |
| `0x34` | 26 | `seg004_5DFC` |
| `0x36` | 27 | `seg004_5E04` |
| `0x3A` | 29 | `seg004_7A41` |
| `0x3E` | 31 | `seg004_796E` |

The previous handoff recorded that command `0x36` dispatches to `seg004_7A41`.
It does not.
`seg004_7A41` is command `0x3A`, and it is a shaded sprite blit: it unpacks a texture, projects a single point, and calls `seg003_1082` with a screen rectangle.
It draws no polygon and interpolates no texture coordinate.

### `cs:[bx+6960h]` is a texture unpacker, not a mapper

`seg004_6950` is a single byte followed by `align 10h`, which places the table at `seg004:6960h`.
Decoding the bytes IDA rendered as instructions there gives six word entries indexed by the texture record's type byte, which is already a byte offset:

| Type byte | Target | Role |
| --- | --- | --- |
| `0` | `seg004:696C` | `int 3; retn`, an invalid-type stub |
| `2` | `seg004:018B` | Unpack |
| `4` | `seg004:0020` | 8-bit run expansion |
| `6` | `seg004:031C` | Unpack |
| `8` | `seg004:00CB` | Raw 8-bit, points `ds` at the texture and returns |
| `0Ah` | `seg004:0039` | 4-bit nibble expansion |

Every target expands a texture into `seg050` and optionally remaps its palette indices through the 256-byte shade table at `cs:696Eh + shade * 256`, with `0FFh` meaning "copy unshaded".
None of them touch vertex or texture coordinates.
This routine therefore cannot explain any sampling-phase mismatch, and the previous handoff's recommendation to keep tracing it is withdrawn.

It does confirm one thing about lighting: the sprite path applies shade by remapping palette indices through a table before drawing, which is what the indexed pipeline in `lighting.ts` already reproduces.

### Command `0x34` and `0x36` are the textured polygon draw

Both handlers fall into the same body at `seg004_5E0A`, differing only in the span routine pointer they store at `ds:0B006h`: `545h` for `0x34` and `1DAh` for `0x36`.

The submission reads:

- One word selecting an 8-byte texture record at `0B07Eh + 8 * k`.
  The record holds the texture width at `+0`, the maximum V value at `+2`, the texture segment at `+4`, and the V row mask at `+6`.
  Command `0x3E` (`seg004_796E`) is what writes the segment field, which is why the previous handoff correctly observed `0x3E` preceding `0x36`.
- Four vertices.
  Each is an index into the vertex table at `1620h`, which supplies X, Y, Z and a flag byte, followed by a corner-code word.

The corner code assigns texture coordinates, and this is the decisive detail:

- Bit 0 clear gives `U = 0`; bit 0 set gives `U = ((width - 1) << 8) | 0xFF`.
- Bit 1 clear gives `V = 0`; bit 1 set gives `V = record[+2]`.

The coordinate order across the four corners is selected through the cardinal table referenced by `dseg_2E1A`, whose observed corner order is `[0, 1, 3, 2]`.

### The span loop

`seg003_1DA` sets up a self-modifying unrolled inner loop whose body is:

```asm
mov si, ax          ; V accumulator, integer word
and si, <row mask>  ; record[+6]
mov bl, dh          ; U accumulator, high byte
add si, bx
movsb               ; fetch the texel
add dx, <du>        ; U step, 8.8
add bp, <dv_low>    ; V step, 16.16
adc ax, <dv_high>
```

So:

- **U is 8.8 fixed point**, and the addressed column is its high byte, which is a truncation.
  Its fixed-point unit is 1/256 of a texel, and the corner maximum is `size - 1/256`.
- **V is pre-scaled by the texture width** so the loop can mask it straight into a row offset.
  Its fixed-point unit is 1/`size` of a texel, and the corner maximum is `size - 1/size`.

`seg003_545`, the shaded variant used by command `0x34`, reads the same record fields in the same order and addresses texels the same way.

The consequence is that source texture coordinates run from zero to **one fixed-point unit below the texture size**, and the texel is the truncation of that ramp.
Every texel therefore covers an equal share of the polygon.

## User-visible renderer challenges

### 1. Texel addressing now follows the source ramp

The renderer previously converted a unit surface coordinate with:

```glsl
(mappedUv * (textureSize - 1.0) + 0.5) / textureSize
```

That is a ramp over `size - 1` units sampled at texel centres.
It agrees with the source at both ends and disagrees in between: at the middle of a 32-texel surface it addresses texel 16 where the source addresses texel 15.

The renderer now truncates the source ramp instead, in `sourceTerrainSampleUv`:

```glsl
vec2 range = sourceTerrainFixedPointUnits(size) / vec2(256.0, size);
vec2 texel = mod(floor(unitUv * range), size);
```

This is a genuine one-texel phase error that was present across the middle of every terrain surface.

It did not resolve the user's reported symptoms, and the first version of it introduced a regression.
That version clamped the unit coordinate to 0 through 1, which at the time broke walls, because `appendWall` then derived V from `(128 - floorHeight) / 32` and reached 4.0 on a full-height wall.
That wall V range has since been found to contradict the decoded corner codes, which assign one complete texture per submitted wall polygon, and `appendWall` now emits unit-square UVs; the sample address still wraps through `mod` purely to absorb interpolation error at the far corner.

Every terrain surface now uses Three.js perspective-correct interpolation.
The per-fragment software polygon reconstruction (`sourceWallRasterUv`), the screen-affine path, and the per-tile raster-mode selection have been removed: the reconstruction rebuilt and clipped the wall quad inside the fragment shader independently of how the hardware rasterizes the two triangles, so any disagreement between the two appeared as shear within a face, and the mode flip made the two contradictory wall mappings swap mid-motion.

### 2. Projection is closer, but exact raster alignment still needs an oracle

The native renderer loads its vertical focal value directly.
Terrain height has already been converted into renderer coordinates before projection, so applying the matrix ratio to the vertical focal a second time was incorrect.

`sourceRendererProjectionFocal` uses the decoded vertical focal directly, which produces a value of `56` for the native viewport.
The horizontal focal still composes the native X and Z renderer scales.

The decoded terrain scales are:

```text
X = 201.890625
Y = 127.98828125
Z = 195.28125
```

Geometry alignment by eye is close.
The most recent indexed-pixel comparisons, made before the texel addressing fix and on a machine that no longer holds them, found about 21 percent exact agreement for the floor and about 33 percent for the ceiling.
Those numbers are diagnostic only, and they have not been recomputed since the addressing change.
Recomputing them needs a native capture, which this pass could not produce.

### 3. Lighting rules differ by surface in the original

The floor should not be forced to use the same shade interpolation as walls and ceilings.
Native command construction shows that a submitted floor receives one line-of-sight workspace tile shade.
Walls and ceilings use transformed vertex shade data and can interpolate or change shade across their projected polygon.

The current implementation preserves that distinction through `sourceTerrainSurfaceShade`:

- A floor took the tile shade when still textured, until the user chose the UnderworldGodot-style smoothing recorded under rejected approaches; floors now share the wall path below the cutoff.
- A wall uses the source camera-shade function evaluated per fragment.
- A ceiling does the same even though its source face identifier shares the horizontal-surface value.
- At the source flat-fill cutoff, the representative texture index and adjusted shade are used.

Wall and ceiling shade was previously evaluated per vertex and interpolated across the triangles.
Because the shade function returns quantized integer levels, triangle interpolation drew a visible seam along each quad's diagonal, and a whole face popped one band whenever a single corner crossed a distance boundary, which the user reported as flickery, non-uniform lighting.
The shader now interpolates the view-space position and applies the same decoded quantized shade function per fragment, so band edges are iso-distance contours that sweep smoothly during motion.
Measured on a 0.005-tile-per-step walk at profile 7, wall shade churn for ownership-stable pixels fell from bursts of 2 to 17 percent to a steady 0.1 to 0.4 percent, and from 5 to 21 percent to under 1.5 percent during slow rotation.
The exact native interpolation remains untraced (see "Remaining gaps"), so this is a reconstruction chosen for stability, not decoded behaviour.

Hard tile-sized changes on floors may therefore be authentic.
They should not be smoothed away without native evidence.
However, a light region disappearing exactly at a visibility or triangle boundary is not automatically authentic and must be checked against the native indexed framebuffer.

The likely remaining failure boundaries are:

- The per-cardinal visible-tile mask and its overlap interval.
- Fragment rejection in the terrain visibility shader.
- A mismatch between a tile's LOS shade owner and the geometry carrying that tile identifier.
- A clipped wall polygon reconstructing a shade span from different endpoints than the source renderer.
- Full, reduced, and flat texture modes switching on the wrong frame or distance band.

The shade field was checked across one cardinal transition at approximately 0.784 to 0.787 radians and remained identical for the overlapping visible tiles.
That observation indicates that the flicker seen in that transition was caused by texture mapping or polygon submission, not by the shade values themselves.
It does not prove all cardinal transitions are correct.

### 4. Visibility changes can masquerade as texture flicker

`sourceTileVisibilityWithProjectionOverlap` reconstructs the source cardinal submission flags and exposes a short overlap state while the camera crosses a cardinal boundary.
The fragment shader normally discards faces not submitted by the active source mask.
During the overlap interval it keeps already submitted geometry visible to avoid a one-frame crack.

This behavior needs broader motion coverage.
A single crossing is not enough because walls with different face identifiers, diagonal tiles, slopes, and partially occluded tiles can all exercise different flag combinations.

The frame oracle described below separates the two cases.
If the source tile or face changes while the visible world surface should remain the same, investigate visibility and geometry ownership before changing UV math.
If those identifiers remain stable while only the sampled index changes, investigate raster phase and UV interpolation.

### 5. Door grounding has a source-backed correction that must be preserved

Closed door leaves use their authored object Z position instead of borrowing the doorway tile floor.
They overlap the rendered floor by one model-space raster unit, represented by `DOOR_GROUND_OVERLAP = 1 / 256`.
This prevents the bright gap that made doors appear to float while preserving the native object placement.

Future terrain or object-scale changes must re-run the exact door bounds tests in `src/uw/objects.test.ts`.
Do not compensate for a projection or floor-height error by moving all doors globally.

## Tooling

### Frame oracle

`scripts/capture-frames.mjs` replaces the previous ad-hoc `/tmp` captures.
Run it with `npm run frames`, which builds the site, serves it, and drives a headless browser through a fixed set of poses and motion sequences.

It records the renderer's own auxiliary buffers rather than the composited view, because a texture defect and a lighting defect look identical in final colour:

- `*.indices.raw` is RGBA, where red is the source palette index, green is the shade level, blue is the validity flag, and alpha is the flat-fill representative index.
- `*.tiles.raw` is RGBA, where red and green are the source tile coordinates scaled by 64, blue is `193 + face + ceiling * 6`, and alpha is the line-of-sight tile shade.
- `report.json` records the exact camera pose, eye height, light profile, and viewport size for every capture, plus the per-step motion measurements.

The captured poses cover the starting corridor, a floor-dominated view, a diagonal transition, a slope, a cardinal boundary approached from both directions, a doorway with the floor visible beneath it, and a full-to-reduced texture cutoff.
The motion sequences cover forward translation, strafing, and a slow rotation through a cardinal boundary.

Neither of the two churn measures has a meaningful absolute target.
Every step moves the camera, so the world point under a given screen pixel genuinely changes and some churn is correct.
An earlier version of this harness compared screen pixels across a moved camera and treated any change as a defect, which was wrong for exactly that reason.

What is not correct is a discontinuity.
A texture that flips at a cardinal boundary, and a visibility pop that reattributes a large part of the viewport, both appear as a single step far above the sequence's own baseline while the pose steps stay uniform.
The harness therefore compares each step against the sequence median and fails on spikes.

The measured baselines on the current build are stable: ownership churn sits near 3 to 6 percent per step and index churn varies smoothly with step size.
The cardinal-rotation sequence shows a clean ownership spike to about 14 percent at the crossing near 0.788 radians, which matches the documented 0.784 to 0.787 boundary.
The source does re-submit geometry there, so the ownership threshold is deliberately loose enough to allow it while still catching a wholesale swap.

The buffers land in `frame-oracle/`, which is ignored by git.
They are evidence for one run on one machine, not fixtures.

The renderer exposes this through `PaletteLightingRenderer.readSourceFrameBuffers`, reached from the page by loading with `?capture=1`.
The hook is only installed when that parameter is present, so ordinary play carries no cost.
It also exposes `saveNative`, which writes a DOS-format save for the current pose so the same state can be loaded into the original executable.

### Lit motion capture

`scripts/capture-motion.mjs`, run with `npm run motion`, produces what the frame oracle cannot: watchable evidence.
It screenshots the raw viewport at the brightest light profile for six documented poses and three motion sequences, upscales the stills with a point filter, and assembles each sequence into an animated GIF.
The frame oracle itself also captures at the brightest profile now, since profile 0 blacked out almost the whole viewport and let flat fill replace most textured surfaces.

### Native save export

`scripts/export-native-save.mjs` poses the browser build, saves through the ordinary save path, and unpacks the resulting DOS archive into a `SAVE<n>` directory:

```
node scripts/export-native-save.mjs --out /path/to/UW --pose 32,2,0,0 --level 0 --slot 1
```

Dropping that directory beside `UW.EXE` makes the original game offer "Journey Onward".

### Motion invariants

`src/uw/renderer-invariants.test.ts` holds the invariants that do not need a GPU.
They run in the ordinary test suite and assert that:

- A floor UV is the tile-local fraction of the world point and nothing else, so no camera rotation can reorient a tile.
- Both triangles of a tile agree along their shared diagonal, in interpolated UV and in addressed texel.
- A stationary world point addresses one fixed texel regardless of camera movement.
- The addressed texel rises monotonically, never by more than one step, and covers every texel of the texture exactly once.
- Diagonal tiles and sloped tiles keep the same world-anchored UVs as their square neighbours.

## Confirmed source behavior that should remain intact

- UW1 floor and ceiling textures come from the original `F32.TR` archive at 32 by 32 texels.
- Wall textures come from the original `W64.TR` archive at 64 by 64 texels.
- Reduced 16 by 16 archives are selected at the decoded second shade cutoff.
- Flat fill uses the source representative palette index and adjusted shade.
- Palette indices are retained through an indexed render target before palette and lighting lookup.
- Equal RGB colors with different palette indices remain distinct because `LIGHT.DAT` can map them differently.
- Polygon corner texture coordinates are zero or one fixed-point unit below the texture size, and the addressed texel is the truncation of that ramp.
- A submitted wall polygon therefore carries exactly one complete texture regardless of its world height; the wall texture does not repeat vertically with height.
- U carries a 1/256 texel unit; V is pre-scaled by the texture width and carries a 1/size texel unit.
- The native floor UV orientation is world-fixed and follows the cardinal corner table rather than rotating freely with the camera.
- Floors receive one LOS tile shade, while walls and ceilings receive transformed vertex shade behavior.
- The native vertical focal for the reconstructed viewport is 56.
- Door leaves use authored Z and overlap the ground by `1 / 256`.

## Rejected approaches

The following experiments were tested and should not be repeated without new source evidence:

- Routing floors through the wall software-polygon rasterizer produced curved, swimming textures and was reverted.
- Screen-affine floor mapping compared worse than perspective-correct mapping against the native index oracle.
- Sampling texel centres over a `size - 1` coordinate range, which the disassembly has now shown to be wrong in the interior of every surface.
- Clamping the terrain texel address to a single texture repeat, which flattened every repeated wall row into the last texel row.
- Deciding the texture mapper per tile per frame from a depth ratio, as a theory of the texture-shearing complaint. Forcing perspective everywhere moved wall pixel churn only from 29.1 to 27.0 percent, so the mode switch is not the cause.
- Explicitly truncating the final texel coordinate of that `size - 1` ramp, which compared slightly worse still.
- Adding arbitrary UV offsets can improve one static screenshot while making motion continuity and other orientations worse.
- Smoothing the floor shade field was long rejected as unjustified by the command stream, and then adopted deliberately at the user's request on 2026-08-04: floors now take the same per-fragment camera shade as walls, matching UnderworldGodot's terrain shader, because the authentic per-tile LOS floor shade reads as hard grid squares. The LOS tile shade still drives flat fill and reduced-texture selection. Restoring the per-tile floor shade is a one-line revert in the composite.
- Deriving wall V from `(128 - floorHeight) / 32` so the texture repeats vertically. The decoded corner codes assign one complete texture per submitted wall polygon, and the repeat disagreed with the software path's unit-square mapping whenever the raster mode flipped.
- Reconstructing the wall polygon per fragment (`sourceWallRasterUv`) to emulate the source scanline mapper. Its clipping and scanline walk disagreed with the hardware rasterization of the same triangles and appeared as shear within a face; it was removed together with the per-tile raster-mode flip.
- Evaluating wall and ceiling shade per vertex and letting the triangles interpolate the quantized levels. The interpolation seam follows the quad diagonal and a whole face pops a band when one corner crosses a distance boundary; the shade function is applied per fragment instead.
- Moving doors to the doorway tile floor breaks doors whose authored object Z intentionally differs from that tile.
- Tracing `cs:[bx+6960h]` for mapping behavior. It is a texture unpacker reached only from the sprite command.

## Validation completed before this handoff

The renderer validation completed successfully with 32 test files and 411 passing tests.
`npm run build` also completed successfully and includes `tsc --noEmit` before the Vite production build.
There is no separate `npm run typecheck` script.

The frame oracle was run end to end at the lit profile and its motion invariants held, with no discontinuity spikes in any sequence.
The simplified shader was confirmed to compile and render in a headless WebGL context through the lit motion captures.

## Remaining gaps

### 1. The native oracle is most of the way there, but not finished

This is still the single largest gap, though it is no longer blocked on tooling.

What now works:

- DOSBox-X runs `UW.EXE` headless on Xvfb. Two settings are required and both cost a day if missed: `mididevice=none`, because the ALSA sequencer open blocks startup and leaves a permanently black window, and a running window manager, because SDL needs real input focus.
- `scripts/export-native-save.mjs` drives the browser build to a chosen pose and writes the four DOS save-directory files. The original executable accepts them: with the exported `SAVE1` present, its main menu offers "Journey Onward". That is a real end-to-end validation of the save encoder against the actual game.
- The guest mouse can be aimed accurately. It ignores warped absolute positions, so pointer moves have to be delivered as relative motion with the pointer locked, after pinning to a corner.

What does not work yet: UW1's main menu does not accept the synthesized click. The pointer lands exactly on "Journey Onward" and a press with a dwell still does not select it, so the run never reaches the dungeon and no native frame has been captured.

Worth trying next: pressing the button while the pointer is still in motion, checking whether the menu wants the release at a slightly different position, DOSBox-X's own `autotype`, or bypassing the menu by reading the VGA framebuffer through the DOSBox-X debugger instead of driving the game at all.

Until a native frame exists, no claim of parity can be made from this repository's own evidence, and the texel-ramp correction rests on the disassembly alone.

### 2. The LOS arc walker under-submits and is patched by a fallback

The reconstruction of the source's visible-tile arc walk in `sourceTileVisibility` drops open tiles the source submits: position sweeps across a single room produced masks between 2 and 21 tiles for near-identical views, which blacked out whole visible rooms.
A conservative straight-line fallback now unions with the walker's result (open tiles within the viewing distance, inside a frustum-shaped cone, with line of sight to the camera), so rooms can no longer vanish, but the walker itself has not been re-derived from the executable and its per-face flags in the fallback are simply all faces.
Re-tracing `seg` routines behind the LOS workspace against `UW.EXE` would restore exact parity and allow the fallback to be removed.

### 3. The shaded span routine is only partially traced

`seg003_545`, used by command `0x34`, was confirmed to share the texture record layout and texel addressing of `seg003_1DA`.
Its shade interpolation was not traced to the same depth.

That matters for the wall and ceiling vertex-shade behavior described above, which is currently reconstructed rather than decoded.

### 4. The frame oracle has no cross-run baseline

The harness detects motion defects within a single run.
It does not yet compare a run against a recorded baseline, so a slow drift across commits would go unnoticed.
Adding a committed baseline is worth doing only once a native oracle exists to establish that the baseline is right.

## Acceptance criteria for the renderer pass

The texture issue is not complete until all of the following hold:

- Floors, walls, ceilings, slopes, and diagonal tiles remain visually rigid during forward, backward, strafing, and rotational movement.
- No texture changes orientation or flips when crossing a cardinal view boundary.
- Shared tile and triangle boundaries do not create visible UV seams.
- Native and browser indexed captures agree at aligned camera poses apart from explicitly documented native raster differences.
- Floor shade changes match the native tile shade buffer rather than an inferred smooth-lighting model.
- Walls and ceilings retain their source vertex shade behavior.
- Doors remain grounded at their authored Z positions without visible light leaks.
- The full automated test suite and production build remain clean.

## Working rules for the next pass

Preserve unrelated worktree changes.
In the current wmux agent profile, every shell command must be prefixed with `rtk`, or with `rtk proxy` when RTK cannot wrap the command directly.
Do not claim renderer parity from a single static screenshot or a single scripted movement capture.
Do not start the final external comparison pass until the native oracle and live motion checks both hold up.
