import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ArmourCategory,
  containerContents,
  parseCommonObjectProperties,
  parseItemCombinationRules,
  parseObjectProperties,
  type CommonObjectProperty,
} from "./game-data";
import { parseLevel, type LevelObject } from "./formats";
import { PlayerInventory } from "./inventory";

const objectDat = (): Uint8Array => new Uint8Array(readFileSync("original/UW/DATA/OBJECTS.DAT"));

let nextObjectIndex = 1;

function object(itemId: number, overrides: Partial<LevelObject> = {}): LevelObject {
  return {
    listIndex: nextObjectIndex++,
    itemId,
    flags: 0,
    enchanted: false,
    doorDirection: false,
    tileX: -1,
    tileY: -1,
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

function commonProperties(): CommonObjectProperty[] {
  return Array.from({ length: 512 }, (): CommonObjectProperty => ({
    height: 0,
    radius: 0,
    mass: 1,
    monetaryValue: 0,
    qualityClass: 0,
    qualityType: 0,
    canHaveOwner: false,
    canBeLookedAt: true,
    canBePickedUp: true,
    isContainer: false,
  }));
}

describe("native inventory rules", () => {
  it("decodes armour and container constraints from OBJECTS.DAT", () => {
    const properties = parseObjectProperties(objectDat());
    expect(properties.armour).toHaveLength(32);
    expect(properties.meleeWeapons).toHaveLength(16);
    expect(properties.rangedWeapons).toHaveLength(8);
    expect(properties.rangedWeapons[0]).toEqual({ ammunitionItemId: 0x10, damage: 3, durability: 15 });
    expect(properties.critters).toHaveLength(64);
    expect(properties.containers).toHaveLength(16);
    expect(properties.armour[0]!.category).toBe(ArmourCategory.Body);
    expect(properties.armour[3]!.category).toBe(ArmourCategory.Leggings);
    expect(properties.containers[0]).toEqual({
      capacity: 125,
      acceptedObjectClass: -1,
      sourceSlotValue: -1,
    });
    expect(properties.containers[8]).toEqual({
      capacity: 30,
      acceptedObjectClass: 2,
      sourceSlotValue: 2,
    });
    expect(properties.containers[13]!.acceptedObjectClass).toBe(1);
    expect(properties.containers[15]!.acceptedObjectClass).toBe(0);
    expect(properties.lightSources[4]).toEqual({ duration: 10, brightness: 4 });
    expect(properties.lightSources[7]).toEqual({ duration: 0, brightness: 3 });
    expect(properties.food[0]!.nutrition).toBe(64);
    expect(properties.food[10]!.nutrition).toBe(-3);
    expect(properties.meleeWeapons[0]!.durability).toBeGreaterThan(0);
    expect(properties.critters.some((critter) => critter.vitality > 0)).toBe(true);
    const combinations = parseItemCombinationRules(
      new Uint8Array(readFileSync("original/UW/DATA/CMB.DAT")),
    );
    expect(combinations).toHaveLength(9);
    expect(combinations[0]).toEqual({
      firstItemId: 0x95,
      secondItemId: 0x116,
      resultItemId: 0x115,
      destroyedMask: 2,
    });
  });

  it("enforces paper-doll categories while keeping hand and shoulder slots general", () => {
    const properties = parseObjectProperties(objectDat());
    const inventory = new PlayerInventory(commonProperties(), properties, 30);
    const sword = object(0);
    const hat = object(0x2c);
    expect(inventory.pickupWorld(sword)).toBe("picked-up");
    expect(inventory.interactEquipment("head")).toBe("does-not-fit");
    expect(inventory.interactEquipment("leftHand")).toBe("placed");
    expect(inventory.pickupWorld(hat)).toBe("picked-up");
    expect(inventory.interactEquipment("head")).toBe("placed");
    const armour = properties.armour[hat.itemId - 0x20]!;
    expect(inventory.armourProtection).toBe(1 + ((armour.protection * hat.quality) >> 6));
  });

  it("merges compatible quantity records and preserves incompatible key ownership", () => {
    const inventory = new PlayerInventory(commonProperties(), parseObjectProperties(objectDat()), 30);
    const first = object(0x151, { quantityFlag: true, specialLink: 3, quality: 20 });
    const second = object(0x151, { quantityFlag: true, specialLink: 2, quality: 20 });
    expect(inventory.pickupWorld(first)).toBe("picked-up");
    expect(inventory.interactVisible(0)).toBe("placed");
    expect(inventory.pickupWorld(second)).toBe("picked-up");
    expect(inventory.interactVisible(0)).toBe("merged");
    expect(first.specialLink).toBe(5);

    const keyOne = object(0x100, { quantityFlag: true, specialLink: 1, owner: 4 });
    const keyTwo = object(0x100, { quantityFlag: true, specialLink: 1, owner: 7 });
    expect(inventory.pickupWorld(keyOne)).toBe("picked-up");
    expect(inventory.interactVisible(1)).toBe("placed");
    expect(inventory.pickupWorld(keyTwo)).toBe("picked-up");
    expect(inventory.interactVisible(1)).toBe("swapped");
  });

  it("splits source quantity records without removing the remaining stack", () => {
    const inventory = new PlayerInventory(commonProperties(), parseObjectProperties(objectDat()), 30);
    const arrows = object(0x151, { quantityFlag: true, specialLink: 7 });
    expect(inventory.pickupWorld(arrows)).toBe("picked-up");
    expect(inventory.interactVisible(0)).toBe("placed");
    expect(inventory.takeVisibleQuantity(0, 3)).toBe("picked-up");
    expect(arrows.specialLink).toBe(4);
    expect(inventory.hand?.specialLink).toBe(3);
    expect(inventory.hand?.listIndex).toBeLessThan(0);
  });

  it("applies CMB.DAT replacement masks when one item is dropped on another", () => {
    const combinations = parseItemCombinationRules(
      new Uint8Array(readFileSync("original/UW/DATA/CMB.DAT")),
    );
    const inventory = new PlayerInventory(
      commonProperties(),
      parseObjectProperties(objectDat()),
      30,
      combinations,
    );
    const first = object(0x95);
    const second = object(0x116);
    expect(inventory.pickupWorld(first)).toBe("picked-up");
    expect(inventory.interactVisible(0)).toBe("placed");
    expect(inventory.pickupWorld(second)).toBe("picked-up");
    expect(inventory.interactVisible(0)).toBe("combined");
    expect(first.itemId).toBe(0x95);
    expect(inventory.hand?.itemId).toBe(0x115);
  });

  it("applies source container classes and weight capacities", () => {
    const common = commonProperties();
    common[0x138] = { ...common[0x138]!, mass: 20 };
    const inventory = new PlayerInventory(common, parseObjectProperties(objectDat()), 30);
    const mapCase = object(0x88);
    expect(inventory.open(mapCase)).toBe("opened");
    const scrolls = object(0x138, { quantityFlag: true, specialLink: 2 });
    expect(inventory.pickupWorld(scrolls)).toBe("picked-up");
    expect(inventory.interactVisible(0)).toBe("placed");
    expect(inventory.containerItems(mapCase)).toEqual([scrolls]);

    const food = object(0xb0);
    expect(inventory.pickupWorld(food)).toBe("picked-up");
    expect(inventory.interactVisible(1)).toBe("does-not-fit");
    expect(inventory.takeHand()).toBe(food);

    const moreScrolls = object(0x138, { quantityFlag: true, specialLink: 2, quality: 1 });
    expect(inventory.pickupWorld(moreScrolls)).toBe("picked-up");
    expect(inventory.interactVisible(1)).toBe("does-not-fit");
  });

  it("pages through long native linked-container inventories four slots at a time", () => {
    const inventory = new PlayerInventory(commonProperties(), parseObjectProperties(objectDat()), 30);
    const sack = object(0x80);
    const items = Array.from({ length: 11 }, (_, index) => object(index));
    expect(inventory.open(sack, items)).toBe("opened");
    expect(inventory.visiblePage().slice(0, 2)).toEqual(items.slice(0, 2));
    inventory.scrollRows(1);
    expect(inventory.scrollOffset).toBe(4);
    expect(inventory.visiblePage()[0]).toBe(items[4]);
    inventory.scrollRows(1);
    expect(inventory.scrollOffset).toBe(4);
    inventory.scrollRows(-1);
    expect(inventory.scrollOffset).toBe(0);
  });

  it("enforces the finite slot byte on specialized containers", () => {
    const inventory = new PlayerInventory(commonProperties(), parseObjectProperties(objectDat()), 30);
    const runeBag = object(0x8f);
    expect(inventory.open(runeBag)).toBe("opened");
    for (const itemId of [0xe8, 0xe9]) {
      expect(inventory.pickupWorld(object(itemId))).toBe("picked-up");
      expect(inventory.interactVisible(inventory.currentItemCount)).toBe("placed");
    }
    expect(inventory.pickupWorld(object(0xea))).toBe("picked-up");
    expect(inventory.interactVisible(2)).toBe("does-not-fit");
    expect(inventory.containerItems(runeBag)).toHaveLength(2);
  });

  it("counts nested stacks against the UW1 Strength carry limit", () => {
    const common = commonProperties();
    common[0x80] = { ...common[0x80]!, mass: 5, isContainer: true };
    common[0x151] = { ...common[0x151]!, mass: 10 };
    const inventory = new PlayerInventory(common, parseObjectProperties(objectDat()), 2);
    const sack = object(0x80);
    const arrows = object(0x151, { quantityFlag: true, specialLink: 3 });
    expect(inventory.pickupWorld(sack, [arrows])).toBe("picked-up");
    expect(inventory.objectWeightTenths(sack)).toBe(35);
    expect(inventory.interactVisible(0)).toBe("placed");
    expect(inventory.inventoryWeightTenths).toBe(35);
    expect(inventory.pickupWorld(object(0, { quantityFlag: true, specialLink: 6 }))).toBe("too-heavy");
  });

  it("does not interpret a readable object's special link as stack quantity", () => {
    const common = parseCommonObjectProperties(
      new Uint8Array(readFileSync("original/UW/DATA/COMOBJ.DAT")),
    );
    const level = parseLevel(new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")), 0);
    const sack = level.objectTable[942]!;
    const inventory = new PlayerInventory(common, parseObjectProperties(objectDat()), 20);
    expect(inventory.pickupWorld(sack, containerContents(level, sack))).toBe("picked-up");
    expect(inventory.objectWeightTenths(sack)).toBe(30);
  });

  it("adds and removes complete objects for conversation transfers", () => {
    const inventory = new PlayerInventory(commonProperties(), parseObjectProperties(objectDat()), 30);
    const token = object(0xa2, { quantityFlag: true, specialLink: 4 });
    expect(inventory.addObject(token)).toBe("placed");
    expect(inventory.objectByListIndex(token.listIndex)).toBe(token);
    expect(inventory.removeObject(token)).toBe(true);
    expect(inventory.objectByListIndex(token.listIndex)).toBeUndefined();
  });

  it("applies source durability resistance and turns destroyed equipment into debris", () => {
    const inventory = new PlayerInventory(commonProperties(), parseObjectProperties(objectDat()), 30);
    const sword = object(0, { quality: 1 });
    expect(inventory.pickupWorld(sword)).toBe("picked-up");
    expect(inventory.interactEquipment("rightHand")).toBe("placed");
    const weaponDamage = inventory.damageWeapon(100, () => 1);
    expect(weaponDamage).toMatchObject({ originalItemId: 0, destroyed: true });
    expect(sword.itemId).toBe(0xd0);
    expect(inventory.equipmentObject("rightHand")).toBeUndefined();

    const armour = object(0x20, { quality: 1 });
    expect(inventory.pickupWorld(armour)).toBe("picked-up");
    expect(inventory.interactEquipment("chest")).toBe("placed");
    expect(inventory.damageArmour(100, () => 0)).toMatchObject({ originalItemId: 0x20, destroyed: true });
    expect(armour.itemId).toBe(0xd0);
    expect(inventory.equipmentObject("chest")).toBeUndefined();
  });
});
