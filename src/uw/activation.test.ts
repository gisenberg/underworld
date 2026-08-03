import { describe, expect, it } from "vitest";
import {
  ActivationSystem,
  createActivationState,
  type ActivationWorld,
  type TeleportDestination,
} from "./activation";
import { GameStrings } from "./game-data";
import { TileType, type Level, type LevelObject } from "./formats";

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
  readonly removed = new Set<number>();
  refreshed: LevelObject | undefined;
  created: LevelObject | undefined;

  constructor(private readonly doors: LevelObject[]) {
    for (const door of doors) this.open.set(door.listIndex, door.itemId >= 0x148);
  }

  isDoorOpen(object: LevelObject): boolean | undefined {
    return this.open.get(object.listIndex);
  }

  setDoorOpen(object: LevelObject, open: boolean): boolean {
    if (!this.open.has(object.listIndex)) return false;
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

  createObject(template: LevelObject, tileX: number, tileY: number): LevelObject {
    this.created = { ...template, listIndex: -1, tileX, tileY, hidden: false };
    return this.created;
  }
}

function strings(): GameStrings {
  const general: string[] = [];
  general[2] = "That is the wrong key.";
  general[3] = "There is no lock on that.";
  general[4] = "The door is now locked.";
  general[5] = "The door is now unlocked.";
  general[194] = "You press the button.";
  const nouns: string[] = [];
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
  it("honors lock flags and source key identifiers before opening a door", () => {
    const door = object(1, 0x140, { specialLink: 2 });
    const lock = object(2, 0x10f, { flags: 1, specialLink: 7 });
    const wrongKey = object(3, 0x100, { owner: 8 });
    const rightKey = object(4, 0x100, { owner: 7 });
    const world = new FakeWorld([door]);
    const messages: string[] = [];
    const activation = new ActivationSystem(level(door, lock, wrongKey, rightKey), world, strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
    });

    activation.useObject(door, wrongKey, []);
    expect(lock.flags & 1).toBe(1);
    expect(messages.at(-1)).toBe("That is the wrong key.");
    activation.useObject(door, rightKey, []);
    expect(lock.flags & 1).toBe(0);
    expect(messages.at(-1)).toBe("The door is now unlocked.");
    activation.useObject(door, undefined, []);
    expect(world.isDoorOpen(door)).toBe(true);
  });

  it("routes a paired switch through a use trigger and door trap", () => {
    const door = object(1, 0x140, { tileX: 10, tileY: 11 });
    const button = object(2, 0x170, { specialLink: 3 });
    const trigger = object(3, 0x1a2, { flags: 6, quality: 10, owner: 11, specialLink: 4 });
    const trap = object(4, 0x188, { flags: 1, quality: 1 });
    const world = new FakeWorld([door]);
    const messages: string[] = [];
    const activation = new ActivationSystem(level(door, button, trigger, trap), world, strings(), {
      showMessage: (message) => messages.push(message),
      teleport: () => undefined,
    });

    expect(activation.useObject(button, undefined, [])).toBe(true);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(button.itemId).toBe(0x178);
    expect(world.refreshed).toBe(button);
    expect(messages.at(-1)).toBe("You press the button.");
  });

  it("prints level text once and decodes teleport trap destinations", () => {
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
      heading: 3,
      dropFromAbove: true,
    }]);
  });

  it("persists UW1 variables and follows successful check and inventory branches", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const setVariable = object(3, 0x18d, { y: 5, z: 1, heading: 2, specialLink: 4 });
    const checkVariable = object(4, 0x18e, { y: 5, z: 1, heading: 0, specialLink: 5 });
    const inventoryTrap = object(5, 0x18c, { quality: 8, owner: 0, z: 1, specialLink: 6 });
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
    let terrainChanges = 0;
    const activation = new ActivationSystem(testLevel, world, strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      terrainChanged: () => { terrainChanges += 1; },
      random: () => 0.99,
    });

    activation.activateMoveTrigger(object(9, 0x1a0));
    const createSource = object(10, 0x100, { specialLink: 3 });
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
    expect(testLevel.tiles[0]!.floorHeight).toBe(16);
    expect(testLevel.tiles[0]!.floorTexture).toBe(22);
    expect(testLevel.tiles[0]!.wallTexture).toBe(33);
    expect(terrainChanges).toBe(1);
  });

  it("decodes direct damage and poison trap variants", () => {
    const source = object(1, 0x100, { specialLink: 2 });
    const trigger = object(2, 0x1a2, { flags: 6, specialLink: 3 });
    const damage = object(3, 0x180, { flags: 1, quality: 12 });
    const poison = object(4, 0x180, { flags: 1, quality: 4, owner: 1 });
    const damageEvents: Array<{ amount: number; poison: boolean }> = [];
    const testLevel = level(source, trigger, damage, poison);
    const activation = new ActivationSystem(testLevel, new FakeWorld([]), strings(), {
      showMessage: () => undefined,
      teleport: () => undefined,
      random: () => 0.99,
      damagePlayer: (amount, isPoison) => damageEvents.push({ amount, poison: isPoison }),
    });

    expect(activation.useObject(source, undefined, [])).toBe(true);
    trigger.specialLink = 4;
    expect(activation.useObject(source, undefined, [])).toBe(true);
    expect(damageEvents).toEqual([
      { amount: 12, poison: false },
      { amount: 4, poison: true },
    ]);
  });
});
