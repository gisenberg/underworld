# Rendering investigation brief

## Scope

This document tracks the open, user-visible rendering complaints.
[`RENDERER.md`](../RENDERER.md) remains the durable reference for decoded source behaviour and tooling.

The original complaint, in the user's words:

> textures are shearing, shifting around, are off the ground, with lighting off in the distance rendering through walls. rendering is still in a bad place.

The user is looking at the running game, not at test output.
Do not report success from a passing test suite, a single screenshot, or a statistic.

## Status of each reported symptom

| Symptom | Status |
| --- | --- |
| Textures off the ground | Fixed in `cdeda2c`. A wall's bottom texture course was being smeared into a black wedge at the floor junction. Verified visually at a lit profile. |
| Textures shearing | **Diagnosed and fixed.** See below. Needs the user's confirmation in play. |
| Textures shifting during movement | **Diagnosed and fixed.** Same mechanism as the shearing. Needs the user's confirmation in play. |
| Lighting off in the distance | **Not a defect.** The harsh tile-edged shading at the unlit start is `SHADES.DAT` profile 0 read straight from the executable's data. Confirm with the user before changing anything here; smoothing it is a rejected approach. |
| Rendering through walls | **Not reproduced.** What was observed at profile 0 in a corridor was a bright floor region and a sprite billboard block, neither confirmed to be geometry drawn through an occluder. Ask the user for a screenshot or a location before spending time here. |
| Lighting flickery in motion, geometry not uniformly lit (reported 2026-08-04, after the shearing fix) | **Diagnosed and fixed.** Wall and ceiling shade was evaluated per vertex, so triangle interpolation of the quantized levels drew a seam along each quad diagonal and popped a whole face by one band whenever a corner crossed a distance boundary. The same decoded shade function is now applied per fragment from the interpolated view position. Slow-walk wall shade churn fell from bursts of 2 to 17 percent to a steady 0.1 to 0.4 percent. Needs the user's confirmation in play. |
| Wall grate floating at the wrong height, off centre, and z-fighting (reported 2026-08-04 as "a grate ... inverted, ceiling aligned instead of floor aligned") | **Diagnosed and fixed.** The flat quad models - tmap panels such as the sewer grates, levers, switches, and writing - carry no origin node in `UW.EXE`, and the renderer treated their missing origin as zero, which raised a tmap panel by half a tile, shifted it 1/16 sideways, and pushed its plane into the wall it decorates. `parseBuiltInModels` now synthesizes the anchor every origin-bearing model encodes: the horizontal midpoint of the geometry, half an extent above the base. Verified against the level-3 sewer grate at tile 23,6, which now sits on the floor flush with its wall. |
| Player cannot fit through a doorway (reported 2026-08-04) | **Diagnosed and fixed.** The player radius of 2/8 tile matches the source (`COMOBJ.DAT` item 0x7f), but the renderer's invented door-frame line colliders demanded `radius + 0.02` of clearance from jambs that sit exactly `radius` from a centred player, sealing every doorway for the player and for NPCs; a fully open swinging leaf also kept blocking because its branch lacked the portcullis's open pass-through. Doors now block only on their closed line until 80 percent open, like the source's tile passability; the frame sides need no collision because tile collision already constrains a source-radius mover to the opening. |
| Lighting "scuffed", near geometry black at the unlit profile (reported 2026-08-04 at level 1, 34.5/8.6; likely also the earlier "rendering through walls") | **Diagnosed and fixed.** The composite compared the ownership pass depth against the colour pass depth with a one-millionth tolerance on nonlinear depth, but the two passes draw the same geometry through different shader programs, whose depths differ by floating-point scheduling noise of up to a few millionths. Most terrain pixels therefore failed the match, fell into the object shading path, and had their vertex shade added on top of the distance-band shade - invisible at bright profiles, near-black rooms at profile 0, with the unsubmitted-region clear colour showing as a floating rectangle. The comparison now unprojects both depths and accepts matches within half a raster unit of linear view depth. |
| Half the view black, missing rooms (reported 2026-08-04 at level 1, 38.0/9.2 facing south) | **Diagnosed and mitigated.** The reconstructed LOS arc walker in `sourceTileVisibility` under-submits erratically: sweeping positions across one room produced masks of 2 to 21 tiles for near-identical views, and at the reported pose only three tiles passed, blacking out the west half of the room at every light profile. The walker now unions with a conservative fallback: open tiles within the viewing distance, inside a cone slightly wider than the rendered frustum, with straight-line sight to the camera, shaded from the same distance table. Solid geometry still occludes. The walker itself still needs re-deriving from the executable; see RENDERER.md remaining gaps. |
| Wall decal lit differently from its wall (reported 2026-08-04 at level 1, 28.3/10.1) | **Diagnosed and fixed.** Levers, switches, writing, and the special tmap panels were shaded as objects with the sprite distance shade while the wall behind them uses the terrain camera-shade function, so a decal could sit one or two levels brighter or darker than its wall. The source draws these decal classes as texture-mapped polygons with terrain vertex shade, and `sourceObjectUsesTerrainShade` now routes them through that formula. A follow-up report showed even the terrain formula evaluated once per object lands a band off the wall's per-fragment shade, so these panels now shade per fragment: their ownership shade is zero and the index pass writes the terrain camera shade into the additive model-darkness channel, the same one-shader approach UnderworldGodot uses for all terrain. Floor lighting stepping per tile at the same spot is authentic flat-fill behaviour, not a defect. The user subsequently chose to smooth it anyway; see the next row. |
| Floor lighting "still not quite right" (2026-08-04, user request referencing UnderworldGodot) | **Deliberate departure, implemented.** UnderworldGodot lights all terrain per fragment from continuous camera distance and its author notes the values are "okay enough" rather than decoded. Our floors now take the same per-fragment camera shade already used by walls and ceilings instead of the source's per-tile LOS shade, so the light pool is continuous and floors meet walls at one level. The LOS tile shade still drives flat fill and reduced-texture selection, and the departure is recorded in RENDERER.md. |
| Pull chain floating off its wall (reported 2026-08-04 at level 1, 32.75/7.30) | **Diagnosed and fixed.** The model path for wall-mounted decals and tmap panels placed the quad at the packed object position, up to a sixteenth of a tile away from the wall, while only the spriteless fallback path snapped to the wall plane. UnderworldGodot anchors these against the tile edge. `wallAnchoredPosition` now snaps the wall-normal axis to just inside the edge the cardinal heading names, for decals and tmap panels alike. |
| Tmap grate not meshing with the wall band; power gem drawn over the compass (reported 2026-08-04 at level 1, 23.74/9.27) | **Fixed, following UnderworldGodot.** Its tmap quad spans the full floor-to-ceiling wall band in its vertical scale, so ours now stretches the unit-height panel over the owning tile's floor-to-ceiling span, which also lines its texture up with the wall's one-texture-per-polygon mapping. Its UW1 power gem rect sits at 320x200 coordinates (4, 139) on the left frame edge; ours drew at (124, 144), on top of the compass. |
| Doors misaligned with a transparent gap along the floor | **Diagnosed and fixed.** Model UVs put V zero at the top of the source bitmap while the textures are uploaded with flipY enabled, so every mapped model texture rendered upside down; DOORS.GR art carries 13 transparent rows at its top, which appeared as a gap at the door's base. `buildBuiltInModelGroup` now flips V. Verified at the level-1 door at tile 24,7, which now meets the floor with its art upright. |

## The shearing and shifting diagnosis

The renderer carried two contradictory wall texture mappings and switched between them continuously:

- `appendWall` in `src/uw/geometry.ts` gave walls perspective-path UVs whose V spanned `(128 - floorHeight) / 32`, up to four vertical texture repeats on a full-height wall.
- `sourceWallRasterUv` in `src/uw/lighting.ts` reconstructed the wall polygon per fragment and assigned it exactly one complete texture, matching the decoded corner codes of commands `0x34` and `0x36`.
- `sourceTerrainUsesPerspective` chose between the two per tile face per frame from a depth ratio that changes while walking or pitching the camera.

The visible consequence was captured directly: two lit stills of the same corridor wall at pitch 0 and pitch -0.25 showed brick courses at roughly half and full size.
A camera pitch change must never change a wall's texture scale.

The decoded corner codes are unambiguous - every submitted wall polygon carries one complete texture - so the geometry UVs were wrong and the per-fragment reconstruction was the fragile way to be right.
The fix, in one pass:

- `appendWall` now emits unit-square UVs, V zero at the top edge and one at the bottom edge.
- The per-fragment reconstruction, the screen-affine path, and the per-tile raster-mode flip were removed.
- Every terrain surface interpolates its UVs perspective-correct, and only the texel addressing reproduces the source fixed-point ramp.

Lit stills and motion sequences after the change show rigid, consistently scaled wall textures with no scale snap between camera poses.

## What still needs doing

### The user's confirmation

The acceptance criterion is the user's live observation while playing.
The captures cover six poses and three scripted motion sequences on level 1 near the start; they do not cover every slope, diagonal, and doorway in the game.

### The native oracle

There is still no capture from the original executable, so no parity claim can be made from this repository's evidence.
In particular, whether the original's affine wall mapping visibly shears at close range - and therefore whether perspective-correct interpolation is a faithful rendering or a quiet improvement - can only be settled against a native frame.

Progress so far, recorded in `RENDERER.md` under "Remaining gaps":

- DOSBox-X runs `UW.EXE` headless on Xvfb; `mididevice=none` and a running window manager are both mandatory.
- `scripts/export-native-save.mjs` writes a DOS save from a browser pose and the original executable accepts it.
- The guest mouse can be aimed accurately using locked relative motion after pinning to a corner.
- **Blocked:** UW1's main menu does not accept the synthesized click, so the run never reaches the dungeon.

Suggestions: press the button while the pointer is still moving, try DOSBox-X's `autotype`, or bypass the menu entirely by reading the VGA framebuffer through the DOSBox-X debugger.

## Reproduction

Everything below is repository-owned and needs no external assets beyond `original/UW`, which `npm run assets` extracts from the tracked ISO.

### Report a location

Pressing the backquote/tilde key in the running game copies a JSON diagnostic to the clipboard: level index, player and camera position, yaw, pitch, and the active light profile.
A report containing that line can be reproduced exactly with the capture tooling below.

### Watch the game

`npm run motion` builds the site, drives a headless browser through documented poses and motion sequences at the brightest light profile, and writes point-upscaled stills plus animated GIFs into `motion-capture/`.

Always capture at a lit profile.
The game starts unlit, and profile 0 blacks out almost the entire viewport beyond three tiles; two days of a previous pass were lost to diagnosing black frames from buffer statistics.
From Playwright the hook is `window.uwSourceFrameCapture.setLightProfile(7)`.

### Read the raw renderer buffers

`npm run frames` runs the frame oracle: eight documented poses and three motion sequences, captured at the brightest profile, with discontinuity checks against each sequence's own baseline.
`window.uwSourceFrameCapture.readFrame()` returns base64 buffers at 172 by 112, row zero at the bottom:

- `indices`: red is the source palette index, green the shade level, blue the validity flag, alpha the flat-fill representative index.
- `tiles`: red and green are tile coordinates scaled by 64, blue is `193 + face + ceiling * 6`, alpha is the line-of-sight tile shade.

Face values: 193 floor, 194 to 197 walls, 198 diagonal wall, 199 ceiling.
Anything below 193 is an object or sprite, not terrain.

Note that the index churn measure cannot separate correct motion from texture defects for small camera steps; it is only useful for detecting discontinuities against a sequence's own baseline.

## Working rules

Preserve unrelated worktree changes.
Every shell command in this profile must be prefixed with `rtk`, or `rtk proxy` when RTK cannot wrap it.
`npm run check` runs the suite and the production build, which includes `tsc --noEmit`.
Deployment is a push to `main`, which triggers `.github/workflows/deploy-pages.yml`.

Do not claim parity from a static screenshot or a single scripted capture.
Tell the user plainly what you verified and what you did not.
