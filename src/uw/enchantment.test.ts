import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  SOURCE_RUNIC_SPELLS,
  applySourceEquipmentEnchantment,
  captureSourceObjectMagic,
  decodeObjectSpell,
  emptySourceEquipmentEffects,
  isSourceObjectCursed,
  migrateInventorySourceObjects,
  sourceEnchantmentSuffix,
  sourceArmourEnchantmentBonus,
  sourceArmourEnchantmentBonuses,
  sourceWeaponEnchantmentBonus,
  spendWandCharge,
} from "./enchantment";
import { parseLevel, type LevelObject } from "./formats";
import { parseCommonObjectProperties, parseGameStrings } from "./game-data";

const levelArchive = new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK"));

function sourceObject(levelIndex: number, listIndex: number): { object: LevelObject; table: Level["objectTable"] } {
  const level = parseLevel(levelArchive, levelIndex);
  const object = level.objectTable[listIndex];
  if (!object) throw new Error(`Missing source object ${levelIndex}:${listIndex}`);
  return { object, table: level.objectTable };
}

type Level = ReturnType<typeof parseLevel>;

describe("UW1 object enchantments", () => {
  it("retains the executable's complete 53-entry runic spell lookup", () => {
    expect(SOURCE_RUNIC_SPELLS).toHaveLength(53);
    expect(SOURCE_RUNIC_SPELLS[0]).toEqual({ name: "Light", major: 0, minor: 131 });
    expect(SOURCE_RUNIC_SPELLS[31]).toEqual({ name: "Sheet Lightning", major: 6, minor: 66 });
    expect(SOURCE_RUNIC_SPELLS[52]).toEqual({ name: "Restore Mana", major: 10, minor: 9 });
    const strings = parseGameStrings(new Uint8Array(readFileSync("original/UW/DATA/STRINGS.PAK")));
    expect(SOURCE_RUNIC_SPELLS.map((spell) => spell.name))
      .toEqual(Array.from({ length: 53 }, (_, index) => strings.get(6, 256 + index)));
  });

  it("decodes both Miles flag layouts and the special mushroom-potion spell", () => {
    expect(decodeObjectSpell(0x200 + 49, 4)).toMatchObject({
      kind: "runic", index: 49, name: "Acid", major: 5, minor: 4,
    });
    expect(decodeObjectSpell(0x200 + 69, 4)).toEqual({
      kind: "special", major: 13, minor: 5, name: "Hallucination",
    });
    expect(decodeObjectSpell(0x123, 0)).toMatchObject({ kind: "special", major: 18, minor: 3 });
  });

  it("resolves linked wand spells and their original charge counts", () => {
    const acidWand = sourceObject(2, 540);
    captureSourceObjectMagic(acidWand.object, acidWand.table);
    expect(acidWand.object.sourceSpell).toMatchObject({ charges: 10, linkedObjectIndex: 531 });
    expect(decodeObjectSpell(
      acidWand.object.sourceSpell!.encodedLink,
      acidWand.object.sourceSpell!.flags,
    )).toMatchObject({ kind: "runic", index: 49, name: "Acid" });

    const lightningWand = sourceObject(3, 870);
    captureSourceObjectMagic(lightningWand.object, lightningWand.table);
    expect(lightningWand.object.sourceSpell).toMatchObject({ charges: 2, linkedObjectIndex: 935 });
    expect(decodeObjectSpell(
      lightningWand.object.sourceSpell!.encodedLink,
      lightningWand.object.sourceSpell!.flags,
    )).toMatchObject({ kind: "runic", index: 31, name: "Sheet Lightning" });
    expect(sourceEnchantmentSuffix(lightningWand.object))
      .toBe(" of Sheet Lightning with 2 full charges remaining");
  });

  it("resolves direct potion enchantments and linked poison traps", () => {
    const healingPotion = sourceObject(1, 565);
    captureSourceObjectMagic(healingPotion.object, healingPotion.table);
    expect(decodeObjectSpell(
      healingPotion.object.sourceSpell!.encodedLink,
      healingPotion.object.sourceSpell!.flags,
    )).toMatchObject({ kind: "runic", index: 8, name: "Lesser Heal" });

    const poisonPotion = sourceObject(1, 871);
    captureSourceObjectMagic(poisonPotion.object, poisonPotion.table);
    expect(poisonPotion.object.sourceSpell).toBeUndefined();
    expect(poisonPotion.object.sourceDamageTrap).toEqual({
      damage: 10,
      poison: true,
      linkedObjectIndex: 859,
    });
    expect(sourceEnchantmentSuffix(poisonPotion.object)).toBe(" of poison");
  });

  it("migrates raw linked wand and potion records between level object tables", () => {
    const properties = parseCommonObjectProperties(
      new Uint8Array(readFileSync("original/UW/DATA/COMOBJ.DAT")),
    );

    const wandSource = parseLevel(levelArchive, 2);
    const wandDestination = parseLevel(levelArchive, 0);
    const wand = wandSource.objectTable[540]!;
    migrateInventorySourceObjects([wand], wandSource, wandDestination, properties);
    const migratedSpell = wandDestination.objectTable[wand.specialLink];
    expect(wandSource.objectTable[540]).toBeUndefined();
    expect(wandSource.objectTable[531]).toBeUndefined();
    expect(migratedSpell?.itemId).toBe(0x120);
    expect(migratedSpell?.specialLink).toBe(0x231);
    expect(migratedSpell?.quality).toBe(10);
    expect(wand.sourceSpell?.linkedObjectIndex).toBe(migratedSpell?.listIndex);
    wand.sourceSpell = undefined;
    captureSourceObjectMagic(wand, wandDestination.objectTable);
    expect(wand.sourceSpell).toMatchObject({ encodedLink: 0x231, charges: 10 });

    const potionSource = parseLevel(levelArchive, 1);
    const potionDestination = parseLevel(levelArchive, 0);
    const potion = potionSource.objectTable[871]!;
    migrateInventorySourceObjects([potion], potionSource, potionDestination, properties);
    const migratedTrap = potionDestination.objectTable[potion.specialLink];
    expect(potionSource.objectTable[871]).toBeUndefined();
    expect(potionSource.objectTable[859]).toBeUndefined();
    expect(migratedTrap?.itemId).toBe(0x180);
    expect(migratedTrap?.quality).toBe(10);
    expect(migratedTrap?.owner).toBe(1);
    expect(potion.sourceDamageTrap?.linkedObjectIndex).toBe(migratedTrap?.listIndex);
    potion.sourceDamageTrap = undefined;
    captureSourceObjectMagic(potion, potionDestination.objectTable);
    expect(potion.sourceDamageTrap).toMatchObject({ damage: 10, poison: true });
  });

  it("spends linked charges and applies the source 40 percent empty-wand crack roll", () => {
    const wand = sourceObject(3, 870).object;
    wand.sourceSpell = { encodedLink: 0x21f, flags: 4, charges: 2 };
    expect(spendWandCharge(wand, () => 0.9)).toEqual({ cast: true, cracked: false });
    expect(wand.sourceSpell.charges).toBe(1);
    expect(spendWandCharge(wand, () => 0.9)).toEqual({ cast: true, cracked: false });
    expect(wand.sourceSpell.charges).toBe(0);
    expect(spendWandCharge(wand, () => 0.4)).toEqual({ cast: true, cracked: false });
    expect(spendWandCharge(wand, () => 0.399)).toEqual({ cast: true, cracked: true });
  });

  it("applies all eight source accuracy and damage ranks from exact enchanted weapons", () => {
    const accuracyWeapon = sourceObject(3, 749);
    captureSourceObjectMagic(accuracyWeapon.object, accuracyWeapon.table);
    expect(sourceWeaponEnchantmentBonus(accuracyWeapon.object)).toEqual({ accuracy: 2, damage: 0 });
    expect(sourceEnchantmentSuffix(accuracyWeapon.object)).toBe(" of Accuracy");

    const damageWeapon = sourceObject(2, 616);
    captureSourceObjectMagic(damageWeapon.object, damageWeapon.table);
    expect(sourceWeaponEnchantmentBonus(damageWeapon.object)).toEqual({ accuracy: 0, damage: 1 });
    expect(sourceEnchantmentSuffix(damageWeapon.object)).toBe(" of Minor Damage");

    const unsurpassedDamage = sourceObject(7, 759);
    captureSourceObjectMagic(unsurpassedDamage.object, unsurpassedDamage.table);
    expect(sourceWeaponEnchantmentBonus(unsurpassedDamage.object)).toEqual({ accuracy: 0, damage: 8 });
    expect(sourceEnchantmentSuffix(unsurpassedDamage.object)).toBe(" of Unsurpassed Damage");
  });

  it("decodes source protection and toughness ranks from exact armour", () => {
    const vest = sourceObject(5, 741);
    captureSourceObjectMagic(vest.object, vest.table);
    expect(sourceArmourEnchantmentBonus(vest.object)).toBe(4);
    expect(sourceArmourEnchantmentBonuses(vest.object)).toEqual({ protection: 4, toughness: 0 });
    expect(sourceEnchantmentSuffix(vest.object)).toBe(" of Major Protection");

    const cap = sourceObject(2, 621);
    captureSourceObjectMagic(cap.object, cap.table);
    expect(sourceArmourEnchantmentBonus(cap.object)).toBe(2);
    expect(sourceArmourEnchantmentBonuses(cap.object)).toEqual({ protection: 0, toughness: 2 });
    expect(sourceEnchantmentSuffix(cap.object)).toBe(" of Toughness");
  });

  it("applies exact passive effects from archive equipment and excludes no effect classes", () => {
    const effects = emptySourceEquipmentEffects();
    for (const [levelIndex, objectIndex] of [
      [6, 474], // Magic Lantern crown
      [3, 595], // Slow Fall boots
      [6, 683], // Levitate silver ring
      [7, 695], // Regeneration silver ring
      [7, 703], // Mana Regeneration red ring
      [7, 775], // Poison Resistance gold ring
      [7, 819], // Invisibility gold ring
      [6, 654], // Maze Navigation crown
    ] as const) {
      const source = sourceObject(levelIndex, objectIndex);
      captureSourceObjectMagic(source.object, source.table);
      applySourceEquipmentEnchantment(effects, source.object);
    }
    expect(effects).toMatchObject({
      lightBrightness: 4,
      slowFall: true,
      levitate: true,
      invisibility: true,
      healthRegeneration: true,
      manaRegeneration: true,
      mazeNavigation: true,
      damageScaleFlags: 0x10,
    });

    const cursedCrown = sourceObject(6, 438);
    captureSourceObjectMagic(cursedCrown.object, cursedCrown.table);
    expect(isSourceObjectCursed(cursedCrown.object)).toBe(true);
    expect(sourceEnchantmentSuffix(cursedCrown.object)).toBeUndefined();
  });

  it("recognizes the executable's hard-coded dragon skin boots lava protection", () => {
    const effects = emptySourceEquipmentEffects();
    applySourceEquipmentEnchantment(effects, { itemId: 0x2f } as LevelObject);
    expect(effects.dragonSkinBoots).toBe(true);
  });
});
