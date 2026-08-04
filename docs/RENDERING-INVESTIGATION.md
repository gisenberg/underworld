# Rendering investigation brief

## Who this is for

This is a request for a more capable agent to take over an unresolved rendering problem.
The previous pass made partial progress, introduced one regression of its own, and disproved its own leading hypothesis without finding the real cause.
[`RENDERER.md`](../RENDERER.md) is the durable reference for decoded source behaviour and tooling.
This document is the open investigation: what is broken, what has been proven, what has been ruled out, and what to try.

Please read the "How to not waste your time" section before touching any code.
Two of the three days of effort behind this document were lost to the mistakes it lists.

## The problem, in the user's words

> textures are shearing, shifting around, are off the ground, with lighting off in the distance rendering through walls. rendering is still in a bad place.

That is the acceptance criterion.
The user is looking at the running game, not at test output.
Do not report success from a passing test suite, a single screenshot, or a statistic.

## Status of each reported symptom

| Symptom | Status |
| --- | --- |
| Textures off the ground | Partially fixed in `cdeda2c`. A wall's bottom texture course was being smeared into a black wedge at the floor junction. Verified visually. May not be fully resolved. |
| Textures shearing | **Open. Not diagnosed.** The one concrete hypothesis was tested and disproved. |
| Textures shifting during movement | **Open. Not diagnosed.** Probably the same mechanism as the shearing. |
| Lighting off in the distance | **Not a defect.** See "Lighting is authentic" below. Confirm with the user before changing anything here. |
| Rendering through walls | **Not reproduced.** See "Unconfirmed" below. |

## How to not waste your time

### Do not diagnose in the dark

This is the single biggest lesson from the previous pass.

Ultima Underworld's light profile 0 means *no light source*, and the game starts unlit.
`SHADES.DAT` profile 0 resolves to shade levels `[5, 11, 14, 14, 15, 15, ...]` with a viewing distance of 3 tiles.
Almost the entire viewport is black.

Every diagnostic frame captured during the first two days used profile 0.
That is why the previous pass reasoned from buffer statistics for hours instead of simply looking at the picture.
The moment a lit profile was forced, a real defect was visible in the first frame.

Always call `setLightProfile(7)` before capturing anything you intend to look at.

### Do not trust the "index churn" metric

The frame oracle reports the fraction of pixels that changed palette index while keeping the same tile and face.
It sounds like a texture-stability measure.
It is not, for small camera movements.

Moving the camera 0.01 tiles moves the floor surface about 0.32 texels, so roughly 32 percent of pixels legitimately cross a texel boundary.
Measured values of 25 to 29 percent are therefore consistent with *correct* rendering, and the metric cannot separate correct motion from shearing.

It is still useful for detecting discontinuities against a sequence's own baseline, which is how `scripts/capture-frames.mjs` uses it.
It is useless as an absolute measure.

### Verify a hypothesis by A/B before shipping it

The previous pass was confident that per-tile raster mode flipping caused the shearing, and was wrong.
It cost ten minutes to disprove by experiment and would have cost a bad deploy to ship.

## Confirmed facts

### The source texture mapper is decoded

Traced from the `UWReverseEngineering` listing against the exact `UW.EXE` in `original/UW`, MD5 `8AFC3C29EF5667A3AB6667E8CBC8D63A`.

- `seg051_2738` is indexed by the *already doubled* opcode from the command stream.
  Command `0x36` reaches `seg004_5E04`.
  `seg004_7A41` is command `0x3A`, a sprite blit that interpolates no texture coordinate.
- `cs:[bx+6960h]` is a texture unpack and shade-remap dispatch reached only from that sprite path.
  It has no influence on texture coordinates. Do not re-trace it.
- Commands `0x34` and `0x36` are the same four-vertex textured polygon submission, differing only in the span routine at `ds:0B006h`: `545h` shaded, `1DAh` unshaded.
- `seg003_1DA` keeps U as 8.8 fixed point and addresses a column by taking its high byte.
  V is pre-scaled by the texture width so the loop can mask it straight into a row offset.
- Polygon corners therefore carry zero or the texture size minus one fixed-point unit, and the addressed texel is the truncation of that ramp.

The renderer implements this in `sourceTerrainSampleUv` and `sourceTerrainFixedPointUnits` in `src/uw/lighting.ts`.

### Lighting is authentic

The harsh tile-edged floor lighting is not a bug.

Measured tile shade field with the player on tile 32,2 at profile 0:

```
y=3  14 11 11 11 11 11
y=2  14 11  5 11 11 ...
```

The player's tile is 5, every neighbour is 11, then 14.
That is `profile.levels` read straight out of `SHADES.DAT`, which is `[5, 11, 14, 14, 15, ...]` for profile 0.
`initialiseShadeData` in `src/uw/visibility.ts` indexes it by `sqrt(distance² + lateral²)`.

The user perceives this as "lighting off in the distance".
It is faithful to the original at the unlit start.
Raise this with the user rather than smoothing it away, and note that `RENDERER.md` already records that smoothing the floor shade field is a rejected approach.

## Dead ends, with the evidence that killed them

### Per-tile raster mode flipping is not the shearing cause

`sourceTerrainUsesPerspective` in `src/uw/lighting.ts` decides per tile per face, every frame:

```ts
return minimum < 0 || maximum > (minimum + 1) * 2;
```

A tile flips between Three.js perspective interpolation and the emulated software raster whenever its far depth crosses roughly twice its near depth, which happens continuously while walking.
That looked like an obvious cause of textures snapping during movement.

It was tested by forcing `sourceTerrainUsesPerspective` to return `true` unconditionally, rebuilding, and re-measuring wall pixel churn over a small forward step.

| Step | Wall churn, mode switching | Wall churn, perspective forced |
| --- | --- | --- |
| 0.01 | 29.1% | 27.0% |
| 0.02 | 45.4% | 44.3% |
| 0.04 | 68.0% | 64.5% |

The difference is marginal.
The mode switch is still worth removing on simplicity and performance grounds, since `updateTerrainRasterModes` walks every vertex of the level every frame, but it is not the reported defect.

### `cs:[bx+6960h]` is not a mapping routine

See above. It unpacks textures. The earlier handoff's recommendation to keep tracing it was withdrawn.

## Mistakes made in the previous pass

Read these so you do not repeat or trust them.

1. **A clamp regression.**
   The texel addressing change added `clamp(unitUv, 0.0, 1.0)`.
   Wall geometry carries `V = (128 - floorHeight) / 32` from `appendWall` in `src/uw/geometry.ts`, which reaches 4.0 on a full-height wall because the texture is meant to repeat vertically.
   The clamp collapsed every repeat past the first into the final texel row and produced a black wedge where walls met the floor.
   Fixed in `cdeda2c` by wrapping instead.
   **Check for other places that assume terrain UVs are within 0..1.**

2. **Shipping a confident diagnosis without visual confirmation.**
   The texel ramp correction is well supported by the disassembly and is almost certainly right in isolation, but it was reported to the user as addressing their symptom when it had never been checked against a lit frame.

3. **Building a metric that could not answer the question.**
   See the churn note above.

## Unconfirmed

The "rendering through walls" symptom was not reproduced.

What was observed at profile 0 in a corridor was a bright blue floor region against near-black neighbours, plus a solid rectangular block in the ownership buffer that is a sprite billboard rather than terrain.
Neither was confirmed to be geometry drawn through an occluder.

Ask the user for a screenshot or a location before spending time here.

## Ranked hypotheses for the shearing

Nothing below has been tested.

1. **`sourceWallRasterUv` reconstructs a polygon per fragment.**
   It rebuilds the wall quad from `sourceRasterWallEndpoints`, clips it against four planes, and walks a scanline, all inside the fragment shader, independently of how Three.js actually rasterizes the two triangles.
   Any disagreement between that reconstruction and the real rasterization appears as shear within a face.
   `RENDERER.md` already records that routing floors through this path produced "curved, swimming textures".
   The same path is still active for walls.
   Consider removing it entirely and using perspective-correct interpolation everywhere, then asking the user whether it looks better.
   This is the highest-value experiment and it is cheap.

2. **The affine path.**
   `sourceAffineUvTimesClipW / sourceAffineClipW` reproduces screen-affine mapping.
   Affine mapping across a large near-camera polygon shears visibly by construction.
   That is authentic for the original at its resolution, but the browser viewport geometry may not match closely enough for it to land the same way.

3. **Wall UV orientation per face.**
   `appendWall` assigns `u` from 0 to 1 along the wall and `v` from the height, and the software path assigns its own corner UVs in a different winding, with a comment noting the source order is "top-left, top-right, bottom-right, bottom-left, while this reconstruction stores the inverse winding".
   A mismatch here would shear or mirror specific faces rather than all of them.
   Check whether the artifact is face-dependent.

4. **Slope tiles.**
   `edge` in `src/uw/geometry.ts` raises corners by a hardcoded `slope = 8`, and wall V is derived from those heights.
   Worth checking whether shearing is worse on or near slopes.

## Reproduction

Everything below is repository-owned and needs no external assets beyond `original/UW`, which `npm run assets` extracts from the tracked ISO.

### Look at a lit frame

Start a server, then drive the page with the capture hook.

```bash
npm run build
npx vite preview --port 5190 --strictPort --host 127.0.0.1
```

Load `http://127.0.0.1:5190/?capture=1&level=0&pose=32,2,0,-0.25`, then from Playwright:

```js
await page.evaluate(() => window.uwSourceFrameCapture.setLightProfile(7));
await page.evaluate(() => window.uwSourceFrameCapture.setPose(32, 2, 0, -0.25));
```

Screenshot the unnamed canvas inside `#view`; it is the raw 172 by 112 viewport.
Upscale with a point filter, never a smooth one:

```bash
convert frame.png -filter point -resize 400% frame-big.png
```

### Read the raw renderer buffers

`window.uwSourceFrameCapture.readFrame()` returns base64 buffers at 172 by 112, row zero at the bottom.

- `indices`: red is the source palette index, green the shade level, blue the validity flag, alpha the flat-fill representative index.
- `tiles`: red and green are tile coordinates scaled by 64, blue is `193 + face + ceiling * 6`, alpha is the line-of-sight tile shade.

Face values: 193 floor, 194 to 197 walls, 198 diagonal wall, 199 ceiling.
Anything below 193 is an object or sprite, not terrain.

### Run the frame oracle

```bash
npm run frames
```

Captures eight documented poses and three motion sequences into `frame-oracle/`, and fails on discontinuities against each sequence's own baseline.
Note that it currently captures at the ambient profile, so its images are dark; the buffers are still meaningful.
**Improving it to capture at a lit profile is a good first contribution.**

### Motion, which is what the user is actually complaining about

No tooling produces a watchable motion sequence yet.
The previous pass never watched one.
Building that, at a lit profile, is probably the fastest route to the cause.

## The native oracle

There is still no capture from the original executable to compare against, so no parity claim can be made from this repository's evidence.

Progress, in `RENDERER.md` under "Remaining gaps":

- DOSBox-X runs `UW.EXE` headless on Xvfb.
  Two settings are mandatory: `mididevice=none`, because the ALSA sequencer open blocks startup and leaves a permanently black window, and a running window manager, because SDL needs real input focus.
- `scripts/export-native-save.mjs` writes a DOS save from a browser pose, and the original executable accepts it: its menu offers "Journey Onward".
- The guest mouse can be aimed accurately using locked relative motion after pinning to a corner. It ignores warped absolute positions.
- **Blocked:** UW1's main menu does not accept the synthesized click, so the run never reaches the dungeon.

Suggestions: press the button while the pointer is still moving, try DOSBox-X's `autotype`, or bypass the menu entirely by reading the VGA framebuffer through the DOSBox-X debugger.

Getting one native frame would settle several open questions at once, including whether the affine shearing is authentic.

## Working rules

Preserve unrelated worktree changes.
Every shell command in this profile must be prefixed with `rtk`, or `rtk proxy` when RTK cannot wrap it.
`npm run check` runs the suite and the production build, which includes `tsc --noEmit`.
Deployment is a push to `main`, which triggers `.github/workflows/deploy-pages.yml`.

Do not claim parity from a static screenshot or a single scripted capture.
Tell the user plainly what you verified and what you did not.
