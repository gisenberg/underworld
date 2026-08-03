# Ultima Underworld in Three.js

This project is a clean web reconstruction of *Ultima Underworld: The Stygian Abyss* driven by the original 1993 game data.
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

Open the printed local URL, click inside the dungeon view, and use WASD or the arrow keys with mouse look.
Press Space to jump.
While flying or levitating, use R or Page Up to rise and V or Page Down to descend.
Press M to open the automap, click the parchment to write a note, and use the native eraser to remove one.
Right-click performs the selected native action.
Use T, G, L, F, and U to toggle talk, get, look, fight, and use modes, or click their original buttons.
In fight mode, hold the right button to charge and release it to strike or fire.
E directly uses the object at the center of the view.
Q or a left click in the dungeon drops the held object in front of the player.
Right-clicking a quantity stack in get mode opens the native quantity prompt.
Inventory items can be moved through the backpack, scrolling containers, hand and shoulder positions, rings, and paper-doll armour slots.
Pull the chain below the character panel to rotate between inventory and scrolling statistics.
Using a carried rune bag opens its native rune grid, where known stones can be placed on the three-rune shelf.
Click the prepared runes on the shelf to cast, right-click an active spell icon for its stability, and left-click an active icon to dispel it.
Talking to an NPC enters the native conversation screen; number keys choose responses, typing answers riddle prompts, and Space or Enter advances `[MORE]` pages.
During barter, click the NPC's four offer slots to select requested items and click the player's four slots to cycle carried items into the offer.

## Verification

Run the binary parser tests and the production build together:

```sh
npm run check
```

## Attribution

The level and graphics format work is independently implemented from documented Ultima Underworld file layouts and checked against the open-source Underworld Adventures project.
Underworld Adventures is licensed under GPL-2.0, so this reconstruction is distributed under GPL-2.0-or-later.

Ultima, Ultima Underworld, and the original game assets are property of their respective owners.
You must have the right to use the original data in your jurisdiction.
