import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ActivationSystem,
  createActivationState,
  type ActivationCallbacks,
  type ActivationWorld,
  type TeleportDestination,
} from "./activation";
import { GameStrings } from "./game-data";
import { TileType, parseLevel, parseTerrainTypes, type Level, type LevelObject } from "./formats";

function object(listIndex: number, itemId: number, overrides: Partial<LevelObject> = {}): LevelObject {
  return {
    listIndex,
    itemId,
    flags: 0,
    enchanted: false,
    doorDirection: false,
    tileX: 0,
    tileY: 0,
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    next: 0,
    owner: 0,
    specialLink: 0,
    quality: 0,
    hidden: false,
    quantityFlag: false,
    ...overrides,
  };
}

function level(...objects: LevelObject[]): Level {
  const objectTable: Array<LevelObject | undefined> = new Array(0x400);
  for (const entry of objects) objectTable[entry.listIndex] = entry;
  return {
    index: 0,
    tiles: [{
      type: TileType.Open,
      floorHeight: 0,
      wallTexture: 0,
      floorTexture: 0,
      ceilingTexture: 0,
      objectList: 0,
      magicDisabled: false,
      doorPresent: false,
      specialLight: false,
      terrainType: 0,
      isWater: false,
      isLava: false,
    }],
    objects,
    objectTable,
    wallTextureMap: [],
    floorTextureMap: [],
    doorTextureMap: [],
    automap: new Uint8Array(64 * 64).fill(0xff),
    mapNotes: [],
  };
}

class FakeWorld implements ActivationWorld {
  readonly open = new Map<number, boolean>();
  motionState: "opening" | "closing" | "settled" = "settled";
  readonly removed = new Set<number>();
  readonly crushed = new Set<number>();
  readonly heights = new Map<number, number>();
  readonly radii = new Map<number, number>();
  readonly teleportedObjects: Array<{ object: LevelObject; tileX: number; tileY: number }> = [];
  refreshed: LevelObject | undefined;
  created: LevelObject | undefined;

  constructor(private readonly doors: LevelObject[]) {
    for (const door of doors) this.open.set(door.listIndex, door.itemId >= 0x148);
  }

  isDoorOpen(object: LevelObject): boolean | undefined {
    return this.open.get(object.listIndex);
  }

  doorMotionState(object: LevelObject): "opening" | "closing" | "settled" | undefined {
    return this.open.has(object.listIndex) ? this.motionState : undefined;
  }

  setDoorOpen(object: LevelObject, open: boolean): boolean {
    if (!this.open.has(object.listIndex)) return false;
    if (this.motionState === "opening") return false;
    if (this.motionState === "closing" && !open) return false;
    this.open.set(object.listIndex, open);
    return true;
  }

  doorAtTile(tileX: number, tileY: number): LevelObject | undefined {
    return this.doors.find((door) => door.tileX === tileX && door.tileY === tileY);
  }

  refreshObject(object: LevelObject): void {
    this.refreshed = object;
  }

  removeFromWorld(object: LevelObject): boolean {
    this.removed.add(object.listIndex);
    return true;
  }

  deleteObject(object: LevelObject): boolean {
    this.removed.add(object.listIndex);
    return true;
  }

  createObject(template: LevelObject, tileX: number, tileY: number): LevelObject {
    this.created = { ...template, listIndex: -1, tileX, tileY, hidden: false };
    return this.created;
  }

  teleportObject(object: LevelObject, tileX: number, tileY: number): boolean {
    this.teleportedObjects.push({ object, tileX, tileY });
    return true;
  }

  crushObject(object: LevelObject): boolean {
    this.crushed.add(object.listIndex);
    return false;
  }

  objectHeight(itemId: number): number {
    return this.heights.get(itemId) ?? 0;
  }

  objectRadius(itemId: number): number {
    return this.radii.get(itemId) ?? 0;
  }
}

function strings(): GameStrings {
  const general: string[] = [];
  general[2] = "That is the wrong key.";
  general[3] = "There is no lock on that.";
  general[4] = "The door is now locked.";
  general[5] = "The door is now unlocked.";
  general[6] = "The door is already open.";
  general[0x83] = "The door is spiked.";
  general[194] = "You press the button.";
  general[225] = " is angered by your action.";
  const nouns: string[] = [];
  nouns[0x41] = "a_goblin";
  nouns[0x140] = "a_door";
  const levelText: string[] = [];
  levelText[3] = "A hidden mechanism moves.";
  return new GameStrings(new Map([
    [1, general],
    [4, nouns],
    [9, levelText],
  ]));
}

describe("source-backed object activation", () => {
  it("resets the level-four Bullfrog puzzle across its source 8 by 8 grid", () => {
    const sourceLevel = level();
    sourceLevel.index = 3;
    sourceLevel.tiles = Array.from({ length: 64 * 64 }, () => ({ ...sourceLevel.tiles[0]! }));
    const state = createActivationState();
    let terrainChanges = 0;
    const activation = new ActivationSystem(sourceLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      terrainChanged: () => { terrainChanges += 1; },
    }, state);
    expect(activation.resetBullfrogPuzzle()).toBe(true);
    expect(state.variables[26]).toBe(0x3f);
    expect(sourceLevel.tiles[0x30 * 64 + 0x30]!.floorHeight).toBe(32);
    expect(sourceLevel.tiles[0x36 * 64 + 0x36]!.floorHeight).toBe(32);
    expect(sourceLevel.tiles[0x37 * 64 + 0x37]!.floorHeight).toBe(32);
    expect(sourceLevel.tiles[0x2f * 64 + 0x2f]!.floorHeight).toBe(0);
    expect(terrainChanges).toBe(1);
  });

  it("honors lock flags and source key identifiers before opening a door", () => {
    const door = object(1, 0x140, { specialLink: 2 });
    const lock = object(2, 0x10f, { flags: 3, specialLink: 7 });
    const wrongKey = object(3, 0x100, { owner: 8 });
    const rightKey = object(4, 0x100, { owner: 7 });
    const world = new FakeWorld([door]);
    const messages: string[] = [];
    const activation = new ActivationSystem(level(door, lock, wrongKey, rightKey), world, strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
    });

    activation.useObject(door, undefined, [rightKey]);
    expect(lock.flags & 1).toBe(1);
    expect(messages.at(-1)).toBe("The door is locked.");
    activation.useObject(door, wrongKey, []);
    expect(lock.flags & 1).toBe(1);
    expect(messages.at(-1)).toBe("That is the wrong key.");
    activation.useObject(door, rightKey, []);
    expect(lock.flags & 1).toBe(0);
    expect(messages.at(-1)).toBe("The door is now unlocked.");
    activation.useObject(door, undefined, []);
    expect(world.isDoorOpen(door)).toBe(true);
    activation.useObject(door, rightKey, []);
    expect(lock.flags & 1).toBe(0);
    expect(messages.at(-1)).toBe("The door is already open.");
  });

  it("lets the player open a spiked door whose owner flag only blocks NPCs", () => {
    const door = object(1, 0x140, { owner: 63 });
    const world = new FakeWorld([door]);
    const messages: string[] = [];
    const activation = new ActivationSystem(level(door), world, strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
    });

    expect(activation.useObject(door, undefined, [])).toBe(true);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(messages).toEqual([]);
  });

  it("removes a nonpersistent lock record after its source unlock event", () => {
    const door = object(1, 0x140, { specialLink: 2 });
    const lock = object(2, 0x10f, { flags: 1, specialLink: 7, next: 3 });
    const unlockTrigger = object(3, 0x1a6, { flags: 6, specialLink: 4 });
    const damageTrap = object(4, 0x180, { flags: 1, quality: 6 });
    const world = new FakeWorld([door]);
    const damage: number[] = [];
    const activation = new ActivationSystem(
      level(door, lock, unlockTrigger, damageTrap),
      world,
      strings(),
      {
        showMessage: () => undefined,
        teleport: () => undefined,
        damagePlayer: (amount) => damage.push(amount),
      },
    );

    expect(activation.unlockWithSpell(door)).toBe(true);
    expect(damage).toEqual([6]);
    expect(world.removed).toContain(lock.listIndex);
    expect(lock.flags & 1).toBe(1);
  });

  it("dispatches UW1 door open before universal use and omits a close event", () => {
    const door = object(1, 0x140, { specialLink: 2 });
    const useTrigger = object(2, 0x1a2, { flags: 6, specialLink: 4, next: 3 });
    const openTrigger = object(3, 0x1a5, { flags: 6, specialLink: 5 });
    const useDamage = object(4, 0x180, { flags: 1, quality: 4 });
    const openDamage = object(5, 0x180, { flags: 1, quality: 7 });
    const world = new FakeWorld([door]);
    const damage: number[] = [];
    const activation = new ActivationSystem(
      level(door, useTrigger, openTrigger, useDamage, openDamage),
      world,
      strings(),
      {
        showMessage: () => undefined,
        teleport: () => undefined,
        damagePlayer: (amount) => damage.push(amount),
      },
    );

    expect(activation.useObject(door, undefined, [])).toBe(true);
    expect(damage).toEqual([7, 4]);
    expect(activation.useObject(door, undefined, [])).toBe(true);
    expect(damage).toEqual([7, 4, 4]);
  });

  it("ignores use while opening and reverses closing without another open event", () => {
    const door = object(1, 0x140, { specialLink: 2 });
    const useTrigger = object(2, 0x1a2, { flags: 6, specialLink: 4, next: 3 });
    const openTrigger = object(3, 0x1a5, { flags: 6, specialLink: 5 });
    const useDamage = object(4, 0x180, { flags: 1, quality: 4 });
    const openDamage = object(5, 0x180, { flags: 1, quality: 7 });
    const world = new FakeWorld([door]);
    const damage: number[] = [];
    const sounds: number[] = [];
    const activation = new ActivationSystem(
      level(door, useTrigger, openTrigger, useDamage, openDamage),
      world,
      strings(),
      {
        showMessage: () => undefined,
        teleport: () => undefined,
        damagePlayer: (amount) => damage.push(amount),
        playSound: (sound) => sounds.push(sound),
      },
    );

    world.open.set(door.listIndex, true);
    world.motionState = "opening";
    expect(activation.useObject(door, undefined, [])).toBe(true);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(damage).toEqual([4]);
    expect(sounds).toEqual([]);

    world.open.set(door.listIndex, false);
    world.motionState = "closing";
    expect(activation.useObject(door, undefined, [])).toBe(true);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(damage).toEqual([4, 4]);
    expect(sounds).toEqual([11]);
  });

  it("routes a paired switch through a use trigger and door trap", () => {
    const door = object(1, 0x140, { tileX: 10, tileY: 11, specialLink: 5 });
    const button = object(2, 0x170, { specialLink: 3 });
    const trigger = object(3, 0x1a2, { flags: 6, quality: 10, owner: 11, specialLink: 4 });
    const trap = object(4, 0x188, { flags: 1, quality: 1 });
    const openTrigger = object(5, 0x1a5, { flags: 6, specialLink: 6 });
    const textTrap = object(6, 0x190, { flags: 1, owner: 3 });
    const world = new FakeWorld([door]);
    const messages: string[] = [];
    const sounds: number[] = [];
    const activation = new ActivationSystem(level(door, button, trigger, trap, openTrigger, textTrap), world, strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
      playSound: (sound) => sounds.push(sound),
    });

    expect(activation.useObject(button, undefined, [])).toBe(true);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(button.itemId).toBe(0x178);
    expect(world.refreshed).toBe(button);
    expect(messages).toEqual(["You press the button.", "A hidden mechanism moves."]);
    expect(sounds).toEqual([19, 11]);
  });

  it("replaces a door lock from the exact trap template before moving the door", () => {
    const sourceLevel = parseLevel(
      new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")),
      0,
    );
    const trigger = sourceLevel.objectTable[635]!;
    const trap = sourceLevel.objectTable[636]!;
    const template = sourceLevel.objectTable[568]!;
    const door = sourceLevel.objectTable[805]!;
    const oldLock = sourceLevel.objectTable[563]!;
    expect(trigger).toMatchObject({ itemId: 0x1a0, quality: 15, owner: 34, specialLink: 636 });
    expect(trap).toMatchObject({ itemId: 0x188, quality: 2, specialLink: 568 });
    expect(door).toMatchObject({ itemId: 0x146, tileX: 15, tileY: 34, specialLink: 563 });
    expect(oldLock).toMatchObject({ itemId: 0x10f, next: 636 });
    const world = new FakeWorld([door]);
    const activation = new ActivationSystem(sourceLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
    });

    activation.activateMoveTrigger(trigger);

    const replacement = sourceLevel.objectTable[563];
    expect(replacement).not.toBe(oldLock);
    expect(replacement).toMatchObject({
      itemId: template.itemId,
      flags: template.flags,
      specialLink: template.specialLink,
      next: 636,
    });
    expect(door.specialLink).toBe(563);
    expect(world.isDoorOpen(door)).toBe(false);
    expect(sourceLevel.objectTable[568]).toBe(template);
    expect(sourceLevel.objectTable[635]).toBe(trigger);
    expect(sourceLevel.objectTable[636]).toBe(trap);
  });

  it("prints level text once and preserves facing on UW1 teleport destinations", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 4, specialLink: 3 });
    const textTrap = object(3, 0x190, { flags: 4, owner: 3 });
    const teleportTrap = object(4, 0x181, { z: 2, quality: 12, owner: 13, heading: 3, x: 1 });
    const moveTrigger = object(5, 0x1a0, { flags: 6, specialLink: 4 });
    const world = new FakeWorld([]);
    const messages: string[] = [];
    const teleports: TeleportDestination[] = [];
    const activation = new ActivationSystem(level(source, trigger, textTrap, teleportTrap, moveTrigger), world, strings(), {
      showMessage: (message) => messages.push(message),
      teleport: (destination) => teleports.push(destination),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves."]);
    expect(source.specialLink).toBe(0);
    activation.activateMoveTrigger(moveTrigger);
    expect(teleports).toEqual([{
      levelIndex: 1,
      tileX: 12,
      tileY: 13,
      heading: undefined,
      dropFromAbove: false,
    }]);
  });

  it("finds an open trigger later in an object's source next chain", () => {
    const source = object(1, 0xe7, { specialLink: 2 });
    const unrelated = object(2, 0x10f, { next: 3 });
    const trigger = object(3, 0x1a5, { flags: 6, specialLink: 4 });
    const textTrap = object(4, 0x190, { flags: 4, owner: 3 });
    const messages: string[] = [];
    const activation = new ActivationSystem(level(source, unrelated, trigger, textTrap), new FakeWorld([]), strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
    });

    expect(activation.notify("open", source)).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves."]);
  });

  it("rolls Look triggers against Search skill and lets Reveal substitute 45", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a3, { flags: 6, z: 20, specialLink: 3 });
    const textTrap = object(3, 0x190, { flags: 4, owner: 3 });
    const messages: string[] = [];
    const activation = new ActivationSystem(level(source, trigger, textTrap), new FakeWorld([]), strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
      searchSkill: () => 0,
      random: () => 0,
    });

    expect(activation.notify("look", source)).toBe(false);
    expect(messages).toEqual([]);
    expect(activation.notify("look", source, undefined, 45)).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves."]);
  });

  it("counts Reveal's first matching Look trigger even when Search 45 fails", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const unrelated = object(2, 0x10f, { next: 3 });
    const trigger = object(3, 0x1a3, { flags: 6, z: 96, specialLink: 4, next: 5 });
    const textTrap = object(4, 0x190, { flags: 4, owner: 3 });
    const laterTrigger = object(5, 0x1a3, { flags: 6, specialLink: 4 });
    const messages: string[] = [];
    const activation = new ActivationSystem(
      level(source, unrelated, trigger, textTrap, laterTrigger),
      new FakeWorld([]),
      strings(),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
        random: () => 0,
      },
    );

    expect(activation.revealLookTrigger(source)).toBe(true);
    expect(messages).toEqual([]);
    source.quantityFlag = true;
    expect(activation.revealLookTrigger(source)).toBe(false);
  });

  it("unlocks with magic without opening and follows the unlock trigger", () => {
    const door = object(1, 0x140, { specialLink: 2 });
    const lock = object(2, 0x10f, { flags: 3, next: 3 });
    const trigger = object(3, 0x1a6, { flags: 6, specialLink: 4 });
    const textTrap = object(4, 0x190, { flags: 4, owner: 3 });
    const world = new FakeWorld([door]);
    const messages: string[] = [];
    const activation = new ActivationSystem(level(door, lock, trigger, textTrap), world, strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
    });

    expect(activation.unlockWithSpell(door)).toBe(true);
    expect(lock.flags & 1).toBe(0);
    expect(world.isDoorOpen(door)).toBe(false);
    expect(messages).toEqual(["A hidden mechanism moves."]);
    expect(activation.unlockWithSpell(door)).toBe(false);
  });

  it("disarms only source damage, teleport, and arrow trap links", () => {
    const chest = object(1, 0x80, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { specialLink: 3 });
    const arrowTrap = object(3, 0x182);
    const activation = new ActivationSystem(level(chest, trigger, arrowTrap), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
    });

    expect(activation.disarmTrapWithSpell(chest)).toBe(arrowTrap);
    expect(trigger.specialLink).toBe(0);
    expect(activation.disarmTrapWithSpell(chest)).toBeUndefined();
  });

  it("persists UW1 variables and follows successful check and inventory branches", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const setVariable = object(3, 0x18d, { flags: 1, y: 5, z: 1, heading: 2, specialLink: 4 });
    const checkVariable = object(4, 0x18e, { y: 5, z: 1, heading: 0, specialLink: 5 });
    const inventoryTrap = object(5, 0x18c, { flags: 1, quality: 8, owner: 0, z: 1, specialLink: 6 });
    const textTrap = object(6, 0x190, { flags: 1, owner: 3 });
    const key = object(7, 0x100);
    const world = new FakeWorld([]);
    const messages: string[] = [];
    const state = createActivationState();
    const activation = new ActivationSystem(
      level(source, trigger, setVariable, checkVariable, inventoryTrap, textTrap, key),
      world,
      strings(),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
        inventory: () => [key],
      },
      state,
    );

    expect(activation.useObject(source, undefined, [key])).toBe(true);
    expect(state.variables[1]).toBe(5);
    expect(messages).toEqual(["A hidden mechanism moves."]);

    inventoryTrap.z = 0;
    expect(activation.useObject(source, undefined, [key])).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves.", "A hidden mechanism moves."]);
  });

  it("applies source inventory quantity tests only to ordinary quantified stacks", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const inventoryTrap = object(3, 0x18c, { flags: 1, quality: 8, z: 63, specialLink: 4 });
    const textTrap = object(4, 0x190, { flags: 1, owner: 3 });
    const ordinary = object(5, 0x100);
    const inscription = object(6, 0x100, { quantityFlag: true, specialLink: 0x221 });
    const shortStack = object(7, 0x100, { quantityFlag: true, specialLink: 2 });
    const messages: string[] = [];
    let inventory: readonly LevelObject[] = [ordinary];
    const activation = new ActivationSystem(
      level(source, trigger, inventoryTrap, textTrap, ordinary, inscription, shortStack),
      new FakeWorld([]),
      strings(),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
        inventory: () => inventory,
      },
    );

    expect(activation.useObject(source, undefined, [])).toBe(true);
    inventory = [inscription];
    expect(activation.useObject(source, undefined, [])).toBe(true);
    inventory = [shortStack];
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves.", "A hidden mechanism moves."]);
  });

  it("takes the linked object's next branch after a failed variable check", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const check = object(3, 0x18e, { y: 6, z: 1, specialLink: 4 });
    const trueText = object(4, 0x190, { flags: 1, owner: 1, next: 5 });
    const falseText = object(5, 0x190, { flags: 1, owner: 3 });
    const messages: string[] = [];
    const activation = new ActivationSystem(
      level(source, trigger, check, trueText, falseText),
      new FakeWorld([]),
      strings(),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
      },
      createActivationState(),
    );

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves."]);
  });

  it("retains the sixth owner bit in packed variable checks", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const check = object(3, 0x18e, { z: 1, heading: 2, owner: 32, specialLink: 4 });
    const trueText = object(4, 0x190, { flags: 1, owner: 3 });
    const state = createActivationState();
    state.variables.set([4, 0, 0], 1);
    const messages: string[] = [];
    const activation = new ActivationSystem(
      level(source, trigger, check, trueText),
      new FakeWorld([]),
      strings(),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
      },
      state,
    );

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves."]);
  });

  it("checks game variable zero instead of quest bits when check-variable Z is zero", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const check = object(3, 0x18e, { z: 0, y: 5, specialLink: 4 });
    const trueText = object(4, 0x190, { flags: 1, owner: 1, next: 5 });
    const falseText = object(5, 0x190, { flags: 1, owner: 3 });
    const state = createActivationState();
    state.bitVariables.add(5);
    const levelText: string[] = [];
    levelText[1] = "quest bit branch";
    levelText[3] = "game variable branch";
    const messages: string[] = [];
    const activation = new ActivationSystem(
      level(source, trigger, check, trueText, falseText),
      new FakeWorld([]),
      new GameStrings(new Map([[9, levelText]])),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
      },
      state,
    );

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(messages).toEqual(["game variable branch"]);
  });

  it("creates template objects and mutates terrain from source trap fields", () => {
    const template = object(7, 0x80, { hidden: true });
    const create = object(3, 0x187, { quality: 0, specialLink: 7 });
    const terrain = object(4, 0x185, {
      quality: 3,
      owner: 0,
      z: 8,
      heading: 0,
      x: 0,
      y: 0,
    });
    const world = new FakeWorld([]);
    const testLevel = level(template, create, terrain);
    testLevel.floorTextureMap = [11, 22];
    testLevel.wallTextureMap = [33];
    testLevel.terrainTypes = [];
    testLevel.terrainTypes[22] = 0x20;
    let terrainChanges = 0;
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      terrainChanged: () => { terrainChanges += 1; },
      random: () => 0.99,
    });

    activation.activateMoveTrigger(object(9, 0x1a0));
    const createSource = object(10, 0x100);
    testLevel.objectTable[10] = createSource;
    expect(activation.useObject(createSource, undefined, [])).toBe(false);
    const createTrigger = object(11, 0x1a2, { flags: 6, specialLink: 3, quality: 0, owner: 0 });
    testLevel.objectTable[11] = createTrigger;
    createSource.specialLink = 11;
    expect(activation.useObject(createSource, undefined, [])).toBe(true);
    expect(world.created?.itemId).toBe(0x80);

    const terrainSource = object(12, 0x100, { specialLink: 13 });
    const terrainTrigger = object(13, 0x1a2, { flags: 6, specialLink: 4, quality: 0, owner: 0 });
    testLevel.objectTable[12] = terrainSource;
    testLevel.objectTable[13] = terrainTrigger;
    expect(activation.useObject(terrainSource, undefined, [])).toBe(true);
    expect(testLevel.tiles[0]!.type).toBe(TileType.Open);
    expect(testLevel.tiles[0]!.floorHeight).toBe(8);
    expect(testLevel.tiles[0]!.floorTexture).toBe(22);
    expect(testLevel.tiles[0]!.wallTexture).toBe(33);
    expect(testLevel.tiles[0]!.terrainType).toBe(0x20);
    expect(testLevel.tiles[0]!.isWater).toBe(false);
    expect(testLevel.tiles[0]!.isLava).toBe(true);
    expect(template.z).toBe(8);

    terrain.z = 112;
    terrain.quality = 32;
    terrain.owner = 63;
    terrain.heading = 7;
    expect(activation.useObject(terrainSource, undefined, [])).toBe(true);
    expect(testLevel.tiles[0]!.type).toBe(TileType.Open);
    expect(testLevel.tiles[0]!.floorHeight).toBe(8);
    expect(testLevel.tiles[0]!.floorTexture).toBe(22);
    expect(testLevel.tiles[0]!.wallTexture).toBe(33);
    expect(terrainChanges).toBe(2);

    terrain.z = 120;
    expect(activation.useObject(terrainSource, undefined, [])).toBe(true);
    expect(testLevel.tiles[0]!.floorHeight).toBe(8);
    expect(terrainChanges).toBe(3);

    const staticObject = object(307, 0x80, { z: 8 });
    testLevel.objects.push(staticObject);
    testLevel.objectTable[staticObject.listIndex] = staticObject;
    terrain.z = 16;
    terrain.quality = 2;
    terrain.heading = 0;
    expect(activation.useObject(terrainSource, undefined, [])).toBe(true);
    expect(testLevel.tiles[0]!.type).toBe(TileType.Solid);
    expect(testLevel.tiles[0]!.floorHeight).toBe(16);
    expect(template.z).toBe(16);
    expect(testLevel.objectTable[staticObject.listIndex]).toBeUndefined();
    expect(world.removed).toContain(staticObject.listIndex);
    expect(terrainChanges).toBe(4);
  });

  it("moves overlapping neighbor objects and applies source ceiling crushing on raised terrain", () => {
    const source = object(300, 0x100, { tileX: 10, tileY: 10, specialLink: 301 });
    const trigger = object(301, 0x1a2, {
      tileX: 10,
      tileY: 10,
      flags: 6,
      specialLink: 302,
      quality: 10,
      owner: 10,
    });
    const terrain = object(302, 0x185, {
      tileX: 10,
      tileY: 10,
      quality: 1,
      z: 104,
    });
    const overlapping = object(303, 0x80, {
      tileX: 9,
      tileY: 10,
      x: 7,
      y: 3,
      z: 0,
      quality: 40,
    });
    const separated = object(304, 0x80, {
      tileX: 9,
      tileY: 10,
      x: 5,
      y: 3,
      z: 0,
      quality: 40,
    });
    const testLevel = level(source, trigger, terrain, overlapping, separated);
    const baseTile = testLevel.tiles[0]!;
    testLevel.tiles = Array.from({ length: 64 * 64 }, () => ({ ...baseTile }));
    const world = new FakeWorld([]);
    world.radii.set(0x80, 1);
    world.heights.set(0x80, 24);
    world.heights.set(0x7f, 32);
    const damage: number[] = [];
    const raised: number[] = [];
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      damagePlayer: (amount) => damage.push(amount),
      playerPosition: () => ({ worldX: 10.5, mapY: 10.5, height: 0 }),
      raisePlayerTo: (height) => raised.push(height),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(testLevel.tiles[10 * 64 + 10]!.floorHeight).toBe(104);
    expect(overlapping.z).toBe(104);
    expect(separated.z).toBe(0);
    expect(world.crushed).toContain(overlapping.listIndex);
    expect(world.crushed).not.toContain(separated.listIndex);
    expect(damage).toEqual([0xff]);
    expect(raised).toEqual([104]);
  });

  it("turns the shipped level-three water trap into ordinary terrain", () => {
    const sourceLevel = parseLevel(
      new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")),
      2,
      parseTerrainTypes(new Uint8Array(readFileSync("original/UW/DATA/TERRAIN.DAT"))),
    );
    const trigger = sourceLevel.objectTable[968]!;
    const trap = sourceLevel.objectTable[969]!;
    const target = sourceLevel.tiles[8 * 64 + 44]!;
    expect(trigger).toMatchObject({ itemId: 0x1a0, quality: 44, owner: 8, specialLink: 969 });
    expect(trap).toMatchObject({ itemId: 0x185, quality: 1, specialLink: 549 });
    expect(target).toMatchObject({ floorTexture: 16, terrainType: 0x10, isWater: true, isLava: false });
    const activation = new ActivationSystem(sourceLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
    });

    activation.activateMoveTrigger(trigger);
    expect(target).toMatchObject({
      floorTexture: sourceLevel.floorTextureMap[0],
      terrainType: 0,
      isWater: false,
      isLava: false,
    });
  });

  it("starts the UW1 ending from do-trap action 63", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const ending = object(3, 0x183, { quality: 0x3f });
    let ended = false;
    const activation = new ActivationSystem(level(source, trigger, ending), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      endGame: () => { ended = true; },
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(ended).toBe(true);
  });

  it("starts the source talking-door identity and dispatches both quake effects", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 7, specialLink: 3 });
    const trap = object(3, 0x183, { flags: 1, quality: 42 });
    const critter = object(4, 0x41);
    const pressure = object(300, 0x1a0, {
      tileX: 0,
      tileY: 0,
      x: 3,
      y: 3,
      flags: 6,
      enchanted: true,
      specialLink: 3,
    });
    const identities: number[] = [];
    const quakes: Array<{ shake: boolean; bounceIntensity?: number }> = [];
    const activation = new ActivationSystem(level(source, trigger, trap, critter, pressure), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      talkToIdentity: (whoAmI) => identities.push(whoAmI),
      quake: (shake, bounceIntensity) => quakes.push({ shake, bounceIntensity }),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(identities).toEqual([25]);
    trap.quality = 62;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(quakes).toEqual([{ shake: true, bounceIntensity: 0 }]);
    trap.owner = 33;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(quakes.at(-1)).toEqual({ shake: true, bounceIntensity: 33 });
    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);
    expect(quakes).toHaveLength(2);
  });

  it("targets the exact source jailor record and identity from do-trap action 50", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const trap = object(3, 0x183, { quality: 50 });
    const talks: Array<{ listIndex: number; whoAmI: number }> = [];
    const activation = new ActivationSystem(level(source, trigger, trap), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      talkToObject: (listIndex, whoAmI) => talks.push({ listIndex, whoAmI }),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(talks).toEqual([{ listIndex: 251, whoAmI: 216 }]);
  });

  it("plays the source Arial vision from do-trap action 57", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const trap = object(3, 0x183, { quality: 57 });
    const cutscenes: number[] = [];
    const activation = new ActivationSystem(level(source, trigger, trap), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      playCutscene: (cutsceneNumber) => cutscenes.push(cutsceneNumber),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(cutscenes).toEqual([3]);
  });

  it("runs the player-tile exploding-book search from do-trap action 41", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const trap = object(3, 0x183, { quality: 41 });
    let explosions = 0;
    const activation = new ActivationSystem(level(source, trigger, trap), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      explodeBook: () => { explosions += 1; },
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(explosions).toBe(1);
  });

  it("runs the source platform and level-four Bullfrog do-trap actions", () => {
    const platformButton = object(1, 0x170, { flags: 2, specialLink: 2 });
    const platformTrigger = object(2, 0x1a2, { flags: 6, quality: 0, owner: 0, specialLink: 3 });
    const platformTrap = object(3, 0x183, { quality: 3, z: 16 });
    const testLevel = level(platformButton, platformTrigger, platformTrap);
    testLevel.index = 3;
    testLevel.tiles = Array.from({ length: 64 * 64 }, () => ({ ...testLevel.tiles[0]! }));
    const state = createActivationState();
    state.variables[24] = 1;
    state.variables[25] = 1;
    state.variables[26] = 10;
    let terrainChanges = 0;
    const activation = new ActivationSystem(testLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      terrainChanged: () => { terrainChanges += 1; },
    }, state);

    expect(activation.useObject(platformButton, undefined, [])).toBe(true);
    expect(testLevel.tiles[0]!.floorHeight).toBe(32);

    const bullfrogButton = object(4, 0x170, { specialLink: 5 });
    const bullfrogTrigger = object(5, 0x1a2, { flags: 6, quality: 0x30, owner: 0x30, specialLink: 6 });
    const bullfrogTrap = object(6, 0x183, { quality: 24, owner: 0 });
    testLevel.objectTable[4] = bullfrogButton;
    testLevel.objectTable[5] = bullfrogTrigger;
    testLevel.objectTable[6] = bullfrogTrap;
    expect(activation.useObject(bullfrogButton, undefined, [])).toBe(true);
    expect(state.variables[26]).toBe(9);
    expect(testLevel.tiles[49 * 64 + 49]!.floorHeight).toBe(16);
    expect(testLevel.tiles[48 * 64 + 48]!.floorHeight).toBe(8);
    expect(terrainChanges).toBe(2);
  });

  it("uses do-trap action four to move its linked object instead of terrain", () => {
    const button = object(1, 0x170, { flags: 3, specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const platform = object(3, 0x183, { quality: 4, z: 8, specialLink: 4 });
    const linked = object(4, 0x80, { z: 1 });
    const testLevel = level(button, trigger, platform, linked);
    const world = new FakeWorld([]);
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
    });

    expect(activation.useObject(button, undefined, [])).toBe(true);
    expect(linked.z).toBe(32);
    expect(world.refreshed).toBe(linked);
    expect(testLevel.tiles[0]!.floorHeight).toBe(0);
  });

  it("consumes the four source emerald corners and creates the Vas rune", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, quality: 53, owner: 18, specialLink: 3 });
    const puzzle = object(3, 0x183, { quality: 40 });
    const emeralds = [
      object(4, 0xa7, { tileX: 49, tileY: 14 }),
      object(5, 0xa7, { tileX: 49, tileY: 22 }),
      object(6, 0xa7, { tileX: 57, tileY: 14 }),
      object(7, 0xa7, { tileX: 57, tileY: 22 }),
    ];
    const world = new FakeWorld([]);
    const testLevel = level(source, trigger, puzzle, ...emeralds);
    testLevel.tiles = Array.from({ length: 64 * 64 }, () => ({ ...testLevel.tiles[0]! }));
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(world.removed).toEqual(new Set([4, 5, 6, 7]));
    expect(world.created).toMatchObject({ itemId: 0xfd, tileX: 53, tileY: 19, x: 6, y: 6, z: 0x40 });
  });

  it("decodes direct damage and poison trap variants", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const damage = object(3, 0x180, { flags: 1, quality: 12 });
    const poison = object(4, 0x180, { flags: 1, quality: 4, owner: 1 });
    const damageEvents: Array<{ amount: number; poison: boolean; damageType: number | undefined }> = [];
    let randomCalls = 0;
    const testLevel = level(source, trigger, damage, poison);
    const activation = new ActivationSystem(testLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      random: () => {
        randomCalls += 1;
        return 0.99;
      },
      damagePlayer: (amount, isPoison, damageType) => damageEvents.push({
        amount,
        poison: isPoison,
        damageType,
      }),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    trigger.specialLink = 4;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(damageEvents).toEqual([
      { amount: 12, poison: false, damageType: 4 },
      { amount: 4, poison: true, damageType: undefined },
    ]);
    expect(randomCalls).toBe(2);
  });

  it("targets critters on enchanted move triggers once per entry", () => {
    const critter = object(1, 0x41);
    const trigger = object(300, 0x1a0, {
      tileX: 0,
      tileY: 0,
      x: 3,
      y: 3,
      flags: 6,
      enchanted: true,
      specialLink: 301,
    });
    const damageTrap = object(301, 0x180, { flags: 1, quality: 7, owner: 1 });
    const objectDamage: Array<{ object: LevelObject; amount: number; type: number }> = [];
    const playerDamage: number[] = [];
    const playerTeleports: TeleportDestination[] = [];
    const world = new FakeWorld([]);
    const activation = new ActivationSystem(level(critter, trigger, damageTrap), world, strings(), {
      showMessage: () => undefined,
      teleport: (destination) => playerTeleports.push(destination),
      damagePlayer: (amount) => playerDamage.push(amount),
      damageObject: (object, amount, type) => objectDamage.push({ object, amount, type }),
    });

    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);
    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);
    activation.updateObjectPosition(critter, 2, 2, 0);
    trigger.enchanted = false;
    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);
    trigger.enchanted = true;
    activation.updateObjectPosition(critter, 2, 2, 0);
    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);

    expect(objectDamage).toEqual([
      { object: critter, amount: 7, type: 4 },
      { object: critter, amount: 7, type: 4 },
    ]);
    expect(playerDamage).toEqual([]);

    damageTrap.itemId = 0x181;
    damageTrap.quality = 5;
    damageTrap.owner = 6;
    damageTrap.z = 2;
    activation.updateObjectPosition(critter, 2, 2, 0);
    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);
    expect(playerTeleports).toEqual([]);
    expect(world.teleportedObjects).toEqual([]);

    damageTrap.z = 0;
    activation.updateObjectPosition(critter, 2, 2, 0);
    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);
    expect(world.teleportedObjects).toEqual([{ object: critter, tileX: 5, tileY: 6 }]);
  });

  it("keeps the critter target through a pressure-opened door event", () => {
    const critter = object(1, 0x41);
    const trigger = object(300, 0x1a0, {
      tileX: 0,
      tileY: 0,
      x: 3,
      y: 3,
      flags: 6,
      enchanted: true,
      quality: 10,
      owner: 11,
      specialLink: 301,
    });
    const doorTrap = object(301, 0x188, { flags: 1, quality: 1 });
    const door = object(302, 0x140, { tileX: 10, tileY: 11, specialLink: 303 });
    const openTrigger = object(303, 0x1a5, { flags: 6, specialLink: 304 });
    const damageTrap = object(304, 0x180, { flags: 1, quality: 9 });
    const world = new FakeWorld([door]);
    const objectDamage: Array<{ object: LevelObject; amount: number; type: number }> = [];
    const playerDamage: number[] = [];
    const activation = new ActivationSystem(
      level(critter, trigger, doorTrap, door, openTrigger, damageTrap),
      world,
      strings(),
      {
        showMessage: () => undefined,
        teleport: () => undefined,
        damagePlayer: (amount) => playerDamage.push(amount),
        damageObject: (object, amount, type) => objectDamage.push({ object, amount, type }),
      },
    );

    activation.updateObjectPosition(critter, 0.4375, 0.4375, 0);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(objectDamage).toEqual([{ object: critter, amount: 9, type: 4 }]);
    expect(playerDamage).toEqual([]);
  });

  it("decodes UW1 text-trap strings from packed quality and owner fields", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const textTrap = object(3, 0x190, { quality: 2, owner: 5 });
    const textStrings: string[] = [];
    textStrings[(2 << 5) | 5] = "The packed trap message.";
    const messages: string[] = [];
    const activation = new ActivationSystem(
      level(source, trigger, textTrap),
      new FakeWorld([]),
      new GameStrings(new Map([[9, textStrings]])),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
      },
    );

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(messages).toEqual(["The packed trap message."]);
  });

  it("stops ward and tell chains while native null traps continue", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const ward = object(3, 0x189, { specialLink: 4 });
    const text = object(4, 0x190, { flags: 1, owner: 3 });
    const combination = object(5, 0x18f, { specialLink: 4 });
    const pit = object(6, 0x184, { specialLink: 4 });
    const messages: string[] = [];
    const activation = new ActivationSystem(
      level(source, trigger, ward, text, combination, pit),
      new FakeWorld([]),
      strings(),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
      },
    );

    expect(activation.useObject(source, undefined, [])).toBe(true);
    trigger.specialLink = 5;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    trigger.specialLink = 6;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(messages).toEqual(["A hidden mechanism moves.", "A hidden mechanism moves."]);
  });

  it("recursively frees a delete-trap target's owned object chains", () => {
    const target = object(300, 0x80, { next: 304, specialLink: 301 });
    const child = object(301, 0x80, { next: 302, specialLink: 303 });
    const sibling = object(302, 0x81);
    const nested = object(303, 0x82);
    const worldTail = object(304, 0x83);
    const source = object(305, 0x100, { specialLink: 306 });
    const trigger = object(306, 0x1a2, { flags: 6, specialLink: 307 });
    const trap = object(307, 0x18b, { flags: 1, specialLink: 300 });
    const testLevel = level(target, child, sibling, nested, worldTail, source, trigger, trap);
    testLevel.freeStaticObjectIndices = [];
    const world = new FakeWorld([]);
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(testLevel.objectTable[300]).toBeUndefined();
    expect(testLevel.objectTable[301]).toBeUndefined();
    expect(testLevel.objectTable[302]).toBeUndefined();
    expect(testLevel.objectTable[303]).toBeUndefined();
    expect(testLevel.objectTable[304]).toBe(worldTail);
    expect(testLevel.freeStaticObjectIndices).toEqual([302, 303, 301, 300]);
  });

  it("launches arrow traps with the source fixed speed and two-step fine heading", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, quality: 19, owner: 46, specialLink: 3 });
    const arrow = object(3, 0x182, {
      quality: 0,
      owner: 17,
      x: 4,
      y: 1,
      z: 112,
      heading: 5,
      tileX: -1,
      tileY: -1,
    });
    const projectiles: Parameters<NonNullable<ActivationCallbacks["launchProjectile"]>>[0][] = [];
    const activation = new ActivationSystem(level(source, trigger, arrow), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      launchProjectile: (event) => projectiles.push(event),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(projectiles).toEqual([{
      itemId: 17,
      tileX: 19,
      tileY: 46,
      offsetX: 4,
      offsetY: 1,
      height: 112,
      heading: 5.0625,
      force: 0,
      sourceMotionType: 0x14,
      sourcePitch: 2,
    }]);
  });

  it("passes source spell classes without repacking and enforces trap magic suppression", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const spell = object(3, 0x186, { quality: 14, owner: 3 });
    const casts: Array<[number, number, number]> = [];
    const testLevel = level(source, trigger, spell);
    const activation = new ActivationSystem(testLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      castSpell: (major, minor, trap) => casts.push([major, minor, trap.listIndex]),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(casts).toEqual([[14, 3, 3]]);

    testLevel.tiles[0]!.magicDisabled = true;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(casts).toEqual([[14, 3, 3]]);

    spell.quality = 5;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(casts).toEqual([[14, 3, 3]]);

    testLevel.tiles[0]!.magicDisabled = false;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(casts).toEqual([[14, 3, 3], [5, 3, 3]]);

    spell.quality = 14;
    testLevel.index = 8;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(casts).toEqual([[14, 3, 3], [5, 3, 3]]);
  });

  it("starts remote views and continues trespass do-trap chains after angering matching NPCs", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const cameraTrap = object(3, 0x183, { flags: 1, quality: 2, specialLink: 4 });
    const trespassTrap = object(4, 0x183, { flags: 1, quality: 5, owner: 6, specialLink: 5 });
    const chainedText = object(5, 0x190, { flags: 1, owner: 3 });
    const goblin = object(6, 0x41, { mobile: {
      hitPoints: 10,
      goal: 0,
      goalTarget: 0,
      level: 1,
      targetZHeight: 0,
      targetX: 0,
      targetY: 0,
      swingChargeIndex: 0,
      spawnedCritter: false,
      powerful: false,
      talkedTo: false,
      attitude: 2,
      homeX: 0,
      homeY: 0,
      npcHeading: 0,
      hunger: 0,
      whoAmI: 0,
    } });
    const remoteViews: number[] = [];
    const messages: string[] = [];
    const activation = new ActivationSystem(
      level(source, trigger, cameraTrap, trespassTrap, chainedText, goblin),
      new FakeWorld([]),
      strings(),
      {
        showMessage: (message) => messages.push(message),
        teleport: () => undefined,
        remoteView: (trap) => remoteViews.push(trap.listIndex),
        trespass: () => [goblin],
      },
    );

    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(remoteViews).toEqual([3]);
    expect(messages).toEqual([
      "goblin is angered by your action.",
      "A hidden mechanism moves.",
    ]);
  });

  it("unlinks and frees an entire one-shot trap chain and every shared trigger reference", () => {
    const firstSource = object(300, 0x100, { specialLink: 301 });
    const firstTrigger = object(301, 0x1a2, {
      flags: 4,
      quantityFlag: true,
      specialLink: 305,
    });
    const secondSource = object(302, 0x100, { specialLink: 303 });
    const secondTrigger = object(303, 0x1a2, {
      flags: 4,
      quantityFlag: true,
      specialLink: 305,
    });
    const trap = object(305, 0x180, { flags: 2, quality: 7, specialLink: 306 });
    const linkedTemplate = object(306, 0x80);
    const testLevel = level(firstSource, firstTrigger, secondSource, secondTrigger, trap, linkedTemplate);
    testLevel.freeMobileObjectIndices = [];
    testLevel.freeStaticObjectIndices = [];
    const world = new FakeWorld([]);
    const damage: number[] = [];
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      damagePlayer: (amount) => damage.push(amount),
    });

    expect(activation.useObject(firstSource, undefined, [])).toBe(true);
    expect(damage).toEqual([7]);
    expect(firstSource.specialLink).toBe(0);
    expect(secondSource.specialLink).toBe(0);
    expect(testLevel.objectTable[301]).toBeUndefined();
    expect(testLevel.objectTable[303]).toBeUndefined();
    expect(testLevel.objectTable[305]).toBeUndefined();
    expect(testLevel.objectTable[306]).toBeUndefined();
    expect(testLevel.freeStaticObjectIndices).toEqual([301, 303, 306, 305]);
    expect(world.removed).toEqual(new Set([301, 303, 306, 305]));
    expect(activation.useObject(secondSource, undefined, [])).toBe(false);
    expect(activation.isInactive(firstTrigger)).toBe(true);
    expect(activation.isInactive(secondTrigger)).toBe(true);
  });

  it("consumes a real one-shot level-two damage chain through the source free stack", () => {
    const sourceLevel = parseLevel(
      new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")),
      1,
    );
    const trigger = sourceLevel.objectTable[880]!;
    const trap = sourceLevel.objectTable[881]!;
    expect(trigger).toMatchObject({ itemId: 0x1a0, flags: 4, specialLink: 881 });
    expect(trap).toMatchObject({ itemId: 0x180, flags: 1 });
    const initialFreeCount = sourceLevel.freeStaticObjectIndices!.length;
    const damage: number[] = [];
    const activation = new ActivationSystem(sourceLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      damagePlayer: (amount) => damage.push(amount),
    });

    activation.activateMoveTrigger(trigger);
    expect(damage).toEqual([trap.quality]);
    expect(sourceLevel.objectTable[880]).toBeUndefined();
    expect(sourceLevel.objectTable[881]).toBeUndefined();
    expect(sourceLevel.freeStaticObjectIndices).toHaveLength(initialFreeCount + 2);
    expect(sourceLevel.freeStaticObjectIndices?.slice(-2)).toEqual([880, 881]);
    expect(sourceLevel.tiles.some((tile) => tile.objectList === 880 || tile.objectList === 881)).toBe(false);
  });

  it("runs and disposes the source zero-reference direct-use trap path", () => {
    const sourceLevel = parseLevel(
      new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")),
      1,
    );
    const potion = sourceLevel.objectTable[871]!;
    const trap = sourceLevel.objectTable[859]!;
    expect(potion).toMatchObject({ itemId: 0xbb, specialLink: 859 });
    expect(trap).toMatchObject({ itemId: 0x180, flags: 0, quality: 10, owner: 1 });
    const damage: Array<{ amount: number; poison: boolean }> = [];
    const activation = new ActivationSystem(sourceLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      damagePlayer: (amount, poison) => damage.push({ amount, poison }),
    });

    expect(activation.notify("use", potion)).toBe(true);
    expect(damage).toEqual([{ amount: 10, poison: true }]);
    expect(potion.specialLink).toBe(0);
    expect(sourceLevel.objectTable[859]).toBeUndefined();
    expect(sourceLevel.freeStaticObjectIndices?.at(-1)).toBe(859);
  });

  it("does not interpret quantified link bits as an activation chain", () => {
    const food = object(1, 0xb0, { quantityFlag: true, specialLink: 2 });
    const useTrigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const damageTrap = object(3, 0x180, { flags: 1, quality: 10 });
    const damage: number[] = [];
    const activation = new ActivationSystem(
      level(food, useTrigger, damageTrap),
      new FakeWorld([]),
      strings(),
      {
        showMessage: () => undefined,
        teleport: () => undefined,
        damagePlayer: (amount) => damage.push(amount),
      },
    );

    expect(activation.notify("use", food)).toBe(false);
    expect(damage).toEqual([]);
  });

  it("runs distant periodic creature traps once and suppresses duplicates near the template home", () => {
    const mobile = {
      hitPoints: 10,
      goal: 8,
      goalTarget: 0,
      level: 1,
      targetZHeight: 0,
      targetX: 0,
      targetY: 0,
      swingChargeIndex: 0,
      spawnedCritter: false,
      powerful: false,
      talkedTo: false,
      attitude: 0,
      homeX: 0,
      homeY: 0,
      npcHeading: 0,
      hunger: 0,
      whoAmI: 0,
    };
    const trap = object(300, 0x187, { tileX: 20, tileY: 21, specialLink: 42 });
    const template = object(42, 0x44, {
      mobile: { ...mobile, homeX: 20, homeY: 21 },
      tileX: -1,
      tileY: -1,
    });
    const blocker = object(43, 0x45, {
      mobile: { ...mobile, spawnedCritter: true },
      tileX: 19,
      tileY: 21,
    });
    const testLevel = level(trap, template);
    const world = new FakeWorld([]);
    let randomCalls = 0;
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      random: () => {
        randomCalls += 1;
        return 0.99;
      },
      playerPosition: () => ({ worldX: 10.5, mapY: 11.5 }),
    });

    expect(activation.runCreateObjectTraps(10.5, 11.5)).toBe(1);
    expect(template.mobile?.spawnedCritter).toBe(true);
    expect(world.created?.itemId).toBe(0x44);
    expect(randomCalls).toBe(1);
    testLevel.objects.push(blocker);
    testLevel.objectTable[blocker.listIndex] = blocker;
    expect(activation.runCreateObjectTraps(10.5, 11.5)).toBe(0);
    expect(randomCalls).toBe(2);
  });

  it("scans near and distant source create-object traps during sleep", () => {
    const mobile = {
      hitPoints: 10,
      goal: 8,
      goalTarget: 0,
      level: 1,
      targetZHeight: 0,
      targetX: 0,
      targetY: 0,
      swingChargeIndex: 0,
      spawnedCritter: false,
      powerful: false,
      talkedTo: false,
      attitude: 0,
      homeX: 11,
      homeY: 12,
      npcHeading: 0,
      hunger: 0,
      whoAmI: 0,
    };
    const trap = object(300, 0x187, { tileX: 11, tileY: 12, specialLink: 42 });
    const template = object(42, 0x44, { mobile, tileX: -1, tileY: -1 });
    const activation = new ActivationSystem(level(trap, template), new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      random: () => 0.99,
    });

    expect(activation.runCreateObjectTraps(10.5, 11.5)).toBe(0);
    expect(template.mobile?.spawnedCritter).toBe(true);
    expect(activation.runCreateObjectTraps(10.5, 11.5, true)).toBe(1);
    expect(template.mobile?.spawnedCritter).toBe(true);
  });
});
