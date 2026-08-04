# Ultima Underworld in Three.js

This project is a clean web reconstruction of _Ultima Underworld: The Stygian Abyss_ driven by the original 1993 game data.
It decodes the original palette, HUD, world and weapon graphics, critter animation pages, executable models, strings, object properties, activation graphs, all nine level maps, and their terrain and object state.

The proprietary game data is not committed to the repository.
The asset setup command downloads the exact Internet Archive CD image requested for this reconstruction, verifies its SHA-1 digest, and extracts the Ultima Underworld I directory.

## Run

Install Node.js 22 or newer and 7-Zip, then run:

```sh
npm install
npm run assets
npm run dev
```

Open the printed local URL to see the original Origin and Blue Sky splashes, animated title, and main menu.
Introduction plays the complete source control stream with original animation files, subtitles, and VOC narration.
Create Character reproduces the original gender, handedness, class, skill, appearance, difficulty, name, and confirmation flow.
Journey Onward appears when any of the four browser save slots is populated.
After entering the Abyss, hold the left mouse button in one of the original nine viewport movement regions.
The native keyboard layout uses W to run forward, S to walk forward, X to walk backward, A and D to turn, and Z and C to strafe.
Gameplay sound effects are synthesized live from the original `SOUNDS.DAT` and `UW.AD` TVFX programs through a shared nine-voice OPL2 chip.
The original `UWxx.XMI` score is synthesized live with all 152 AdLib timbres from `UW.AD`, including the source intro, ambient, armed, combat, conversation, map, victory, and death transitions.
Press J to jump.
Shift+J performs the native standing long jump, while 1, 2, and 3 look up, centre the view, and look down.
While flying or levitating, use E to rise and Q to descend.
Press M to open the automap, click the parchment to write a note, and use the native eraser to remove one.
Right-click performs the selected native action.
Use F2 through F6 to toggle talk, get, look, fight, and use modes, or click their original buttons.
F1 opens Options, F7 rotates the character panel, F8 casts the prepared runes, F9 uses Tracking, and F10 makes camp.
Ctrl+S, Ctrl+R, Ctrl+M, Ctrl+F, Ctrl+D, and Ctrl+Q open Save or Restore, toggle music or sound, cycle detail, and open Quit.
In fight mode, hold the right button to charge and release it to strike or fire.
P, semicolon, and period charge the native bash, slash, and stab attacks.
Left-clicking the dungeon while holding an object throws it in the aimed direction.
Right-clicking a quantity stack in get mode opens the native quantity prompt.
Inventory items can be moved through the backpack, scrolling containers, hand and shoulder positions, rings, and paper-doll armour slots.
Pull the chain below the character panel to rotate between inventory and scrolling statistics.
Using a carried rune bag opens its native rune grid, where known stones can be placed on the three-rune shelf.
Click the prepared runes on the shelf to cast, right-click an active spell icon for its stability, and left-click an active icon to dispel it.
Talking to an NPC enters the native conversation screen; number keys choose responses, typing answers riddle prompts, and Space or Enter advances `[MORE]` pages.
During barter, click the NPC's four offer slots to select requested items and drag carried items between the inventory and the player's four offer slots.
Click Options at the top left to use the original Save, Restore, Music, Sound, Detail, Return, and Quit panels.
Save and Restore expose the original four numbered slots and persist character, inventory, quest, activation, automap, note, and loaded-level state in browser storage.
Each Save also downloads `UW1-SAVE#.zip`, whose directly extractable `SAVE#/` directory contains native `DESC`, encrypted `PLAYER.DAT`, `BGLOBALS.DAT`, and `LEV.ARK` files.
Use the external Import button or drop one of those ZIPs onto the game to resume a native UW1 save in its matching slot.
Imported and browser-created saves retain the compact native archive alongside browser-only metadata so all nine levels fit within browser storage.

## Verification

Run the binary parser tests and the production build together:

```sh
npm run check
```

## Deploy to GitHub Pages

The production site is published at <https://gisenberg.github.io/underworld/>.

The deployment path is:

1. Push a commit to the `main` branch on `origin`.
2. [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml) installs the dependencies and asset extraction tools on GitHub Actions.
3. The workflow runs `npm run assets` to download, verify, and extract the original game data.
4. The workflow runs `npm run build` and uploads `dist/` as a GitHub Pages artifact.
5. GitHub deploys that artifact through the `github-pages` environment.

Run the automatic deployment with:

```sh
git push origin main
```

The workflow can also be started manually from the repository's Actions page or with:

```sh
gh workflow run deploy-pages.yml --ref main
```

Check the most recent deployment with:

```sh
gh run list --workflow deploy-pages.yml --limit 1
curl --fail https://gisenberg.github.io/underworld/
```

The repository's Pages source must be set to **GitHub Actions** under **Settings > Pages > Build and deployment**.
This setting has already been configured for this repository.

The Vite base path is `/underworld/`, matching the repository name, and runtime game assets are resolved relative to that base path.
If the repository is renamed or moved to a custom domain, update `base` in [`vite.config.ts`](vite.config.ts) and verify the asset URL construction in [`src/uw/assets.ts`](src/uw/assets.ts).

## Attribution

The level and graphics format work is independently implemented from documented Ultima Underworld file layouts and checked against the open-source Underworld Adventures project.
Underworld Adventures is licensed under GPL-2.0, so this reconstruction is distributed under GPL-2.0-or-later.

Ultima, Ultima Underworld, and the original game assets are property of their respective owners.
You must have the right to use the original data in your jurisdiction.
