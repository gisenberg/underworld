import {
  allocateLevelObjectIndex,
  registerLevelObject,
  releaseLevelObject,
  type Level,
  type LevelObject,
} from "./formats";
import type { CommonObjectProperty } from "./game-data";

export const SOURCE_SPELL_OBJECT_ID = 0x120;
export const SOURCE_DAMAGE_TRAP_ID = 0x180;

export interface SourceRunicSpell {
  name: string;
  major: number;
  minor: number;
}

export type DecodedObjectSpell =
  | { kind: "runic"; index: number; major: number; minor: number; name: string }
  | { kind: "special"; major: number; minor: number; name: string };

export interface SourceWeaponEnchantmentBonus {
  accuracy: number;
  damage: number;
}

export interface SourceEquipmentEffects {
  lightBrightness: number;
  monochromeVision: boolean;
  leap: boolean;
  slowFall: boolean;
  levitate: boolean;
  waterWalk: boolean;
  dragonSkinBoots: boolean;
  fly: boolean;
  damageResistance: number;
  luckProtection: number;
  stealth: boolean;
  conceal: boolean;
  invisibility: boolean;
  damageScaleFlags: number;
  freezeTime: boolean;
  roamingSight: boolean;
  speed: boolean;
  telekinesis: boolean;
  healthRegeneration: boolean;
  manaRegeneration: boolean;
  mazeNavigation: boolean;
  curseDice: number[];
}

const SOURCE_WEAPON_ENCHANTMENT_NAMES = [
  "Minor Accuracy", "Accuracy", "Additional Accuracy", "Major Accuracy",
  "Great Accuracy", "Very Great Accuracy", "Tremendous Accuracy", "Unsurpassed Accuracy",
  "Minor Damage", "Damage", "Additional Damage", "Major Damage",
  "Great Damage", "Very Great Damage", "Tremendous Damage", "Unsurpassed Damage",
] as const;

const SOURCE_ARMOUR_ENCHANTMENT_NAMES = [
  "Minor Protection", "Protection", "Additional Protection", "Major Protection",
  "Great Protection", "Very Great Protection", "Tremendous Protection", "Unsurpassed Protection",
  "Minor Toughness", "Toughness", "Additional Toughness", "Major Toughness",
  "Great Toughness", "Very Great Toughness", "Tremendous Toughness", "Unsurpassed Toughness",
] as const;

const SOURCE_SPECIAL_ENCHANTMENT_NAMES: Readonly<Record<number, readonly string[]>> = {
  0: ["Darkness", "Burning Match", "Candlelight", "Light", "Magic Lantern", "Night Vision", "Daylight", "Sunlight"],
  1: ["", "Leap", "Slow Fall", "Levitate", "Water Walk", "Fly"],
  2: ["", "", "Resist Blows", "Thick Skin", "", "Iron Flesh"],
  3: ["", "Curse", "Stealth", "Conceal", "Invisibilty", "Missile Protection", "Flameproof", "Poison Resistance", "Magic Protection", "Greater Magic Protection"],
  9: new Array(16).fill("Cursed"),
  11: ["Speed", "Detect Monster", "Strengthen Door", "Remove Trap", "Name Enchantment", "Open", "Cure Poison", "Roaming Sight", "Telekinesis", "Tremor", "Gate Travel", "Freeze Time", "Armageddon", "", "Regeneration", "Mana Regeneration"],
  13: ["", "", "", "the Frog", "Maze Navigation", "Hallucination"],
};

const SOURCE_SPELL_NAMES = [
  "Light", "Resist Blows", "Magic Arrow", "Create Food", "Stealth", "Leap",
  "Curse", "Slow Fall", "Lesser Heal", "Detect Monster", "Cause Fear",
  "Rune of Warding", "Speed", "Conceal", "Night Vision", "Electrical Bolt",
  "Strengthen Door", "Thick Skin", "Water Walk", "Heal", "Levitate", "Poison",
  "Flameproof", "Remove Trap", "Fireball", "Smite Undead", "Name Enchantment",
  "Missile Protection", "Open", "Cure Poison", "Greater Heal", "Sheet Lightning",
  "Gate Travel", "Paralyze", "Daylight", "Telekinesis", "Fly", "Ally",
  "Summon Monster", "Invisibility", "Confusion", "Reveal", "Iron Flesh", "Tremor",
  "Roaming Sight", "Flame Wind", "Freeze Time", "Armageddon", "Mass Paralyze",
  "Acid", "Local Teleport", "Mana Boost", "Restore Mana",
] as const;

const SOURCE_SPELL_CLASSES: ReadonlyArray<readonly [number, number]> = [
  [0, 131], [2, 2], [5, 1], [8, 1], [3, 2], [1, 1], [3, 1], [1, 2],
  [4, 2], [11, 1], [7, 1], [8, 3], [11, 0], [3, 3], [0, 133], [5, 2],
  [11, 2], [2, 67], [1, 68], [4, 4], [1, 3], [7, 4], [3, 70], [11, 3],
  [5, 3], [7, 2], [11, 4], [3, 5], [11, 5], [11, 6], [4, 15], [6, 66],
  [11, 10], [7, 5], [0, 134], [11, 8], [1, 5], [7, 3], [8, 4], [3, 68],
  [6, 3], [6, 129], [2, 69], [11, 9], [11, 7], [6, 68], [11, 11], [11, 12],
  [6, 5], [5, 4], [11, 13], [10, 3], [10, 9],
];

export const SOURCE_RUNIC_SPELLS: readonly SourceRunicSpell[] = SOURCE_SPELL_NAMES.map(
  (name, index) => ({
    name,
    major: SOURCE_SPELL_CLASSES[index]![0],
    minor: SOURCE_SPELL_CLASSES[index]![1],
  }),
);

export function isWorkingWand(itemId: number): boolean {
  return itemId >= 0x98 && itemId <= 0x9b;
}

export function isBrokenWand(itemId: number): boolean {
  return itemId >= 0x9c && itemId <= 0x9f;
}

export function isPotion(itemId: number): boolean {
  return itemId === 0xbb || itemId === 0xbc;
}

export function decodeObjectSpell(encodedLink: number, flags: number): DecodedObjectSpell | undefined {
  const encoded = encodedLink & 0x1ff;
  if ((flags & 4) !== 0) {
    const encodedMajor = encoded >> 6;
    const minor = encoded & 0x3f;
    if (encodedMajor === 0) {
      const source = SOURCE_RUNIC_SPELLS[minor];
      return source
        ? { kind: "runic", index: minor, major: source.major, minor: source.minor, name: source.name }
        : undefined;
    }
    const major = encodedMajor + 12;
    return {
      kind: "special",
      major,
      minor,
      name: sourceSpecialEnchantmentName(major, minor),
    };
  }

  const major = encoded >> 4;
  const minor = encoded & 0x0f;
  return { kind: "special", major, minor, name: sourceSpecialEnchantmentName(major, minor) };
}

function sourceSpecialEnchantmentName(major: number, minor: number): string {
  return SOURCE_SPECIAL_ENCHANTMENT_NAMES[major]?.[minor] || `Object spell ${major}:${minor}`;
}

export function emptySourceEquipmentEffects(): SourceEquipmentEffects {
  return {
    lightBrightness: 0,
    monochromeVision: false,
    leap: false,
    slowFall: false,
    levitate: false,
    waterWalk: false,
    dragonSkinBoots: false,
    fly: false,
    damageResistance: 0,
    luckProtection: 0,
    stealth: false,
    conceal: false,
    invisibility: false,
    damageScaleFlags: 0,
    freezeTime: false,
    roamingSight: false,
    speed: false,
    telekinesis: false,
    healthRegeneration: false,
    manaRegeneration: false,
    mazeNavigation: false,
    curseDice: [],
  };
}

export function applySourceEquipmentEnchantment(
  effects: SourceEquipmentEffects,
  object: LevelObject | undefined,
): void {
  if (object?.itemId === 0x2f) effects.dragonSkinBoots = true;
  if (!object?.sourceSpell) return;
  const spell = decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags);
  if (!spell || spell.kind !== "special") return;
  const minor = spell.minor & 0x3f;
  switch (spell.major) {
    case 0:
      effects.lightBrightness = Math.max(effects.lightBrightness, minor);
      effects.monochromeVision ||= minor === 5;
      break;
    case 1:
      if (minor === 1) effects.leap = true;
      if (minor === 2) effects.slowFall = true;
      if (minor === 3) effects.levitate = true;
      if (minor === 4) effects.waterWalk = true;
      if (minor === 5) effects.fly = true;
      break;
    case 2:
      effects.damageResistance = Math.max(effects.damageResistance, minor);
      break;
    case 3:
      if (minor === 1) effects.luckProtection += 3;
      if (minor === 2) effects.stealth = true;
      if (minor === 3) effects.conceal = true;
      if (minor === 4) effects.invisibility = true;
      effects.damageScaleFlags |= [0, 0, 0, 0, 0, 0x40, 0x08, 0x10, 0x01, 0x02][minor] ?? 0;
      break;
    case 9:
      effects.curseDice.push(minor);
      break;
    case 11:
      if (minor === 0) effects.freezeTime = true;
      if (minor === 1) effects.roamingSight = true;
      if (minor === 2) effects.speed = true;
      if (minor === 3) effects.telekinesis = true;
      if (minor === 14) effects.healthRegeneration = true;
      if (minor === 15) effects.manaRegeneration = true;
      break;
    case 13:
      effects.mazeNavigation ||= minor === 4;
      break;
  }
}

function linkedChain(
  object: LevelObject,
  objectTable: readonly (LevelObject | undefined)[],
): LevelObject[] {
  if (object.quantityFlag || object.specialLink === 0) return [];
  const result: LevelObject[] = [];
  const visited = new Set<number>();
  let index = object.specialLink;
  while (index > 0 && index < objectTable.length && !visited.has(index)) {
    visited.add(index);
    const linked = objectTable[index];
    if (!linked) break;
    result.push(linked);
    index = linked.next;
  }
  return result;
}

export function captureSourceObjectMagic(
  object: LevelObject,
  objectTable: readonly (LevelObject | undefined)[],
): void {
  if (!object.sourceSpell) {
    if (object.quantityFlag && object.enchanted) {
      object.sourceSpell = {
        encodedLink: object.specialLink,
        flags: object.flags,
      };
    } else {
      const spellObject = linkedChain(object, objectTable)
        .find((linked) => linked.itemId === SOURCE_SPELL_OBJECT_ID);
      if (spellObject) {
        object.sourceSpell = {
          encodedLink: spellObject.specialLink,
          flags: spellObject.flags,
          charges: spellObject.quality,
          linkedObjectIndex: spellObject.listIndex,
        };
      }
    }
  }

  if (isPotion(object.itemId) && !object.sourceDamageTrap) {
    const damageTrap = linkedChain(object, objectTable)
      .find((linked) => linked.itemId === SOURCE_DAMAGE_TRAP_ID);
    if (damageTrap) {
      object.sourceDamageTrap = {
        damage: damageTrap.quality,
        poison: damageTrap.owner > 0,
        linkedObjectIndex: damageTrap.listIndex,
      };
    }
  }
}

export function migrateInventorySourceObjects(
  objects: LevelObject[],
  sourceLevel: Level,
  destinationLevel: Level,
  properties: readonly CommonObjectProperty[],
): void {
  for (const object of objects) captureSourceObjectMagic(object, sourceLevel.objectTable);

  const linkedRecords = new Map<number, LevelObject>();
  const linkedHeadByObject = new Map<LevelObject, number>();
  for (const object of objects) {
    if (object.quantityFlag || properties[object.itemId]?.isContainer) continue;
    const head = object.specialLink;
    if (head === 0) continue;
    linkedHeadByObject.set(object, head);
    const visited = new Set<number>();
    let link = head;
    while (link > 0 && link < sourceLevel.objectTable.length && !visited.has(link)) {
      visited.add(link);
      const linked = sourceLevel.objectTable[link];
      if (!linked) break;
      linkedRecords.set(link, {
        ...linked,
        mobile: linked.mobile ? { ...linked.mobile } : undefined,
        sourceSpell: linked.sourceSpell ? { ...linked.sourceSpell } : undefined,
        sourceDamageTrap: linked.sourceDamageTrap ? { ...linked.sourceDamageTrap } : undefined,
      });
      link = linked.next;
    }
  }

  for (const oldIndex of linkedRecords.keys()) {
    const linked = sourceLevel.objectTable[oldIndex];
    if (linked) releaseLevelObject(sourceLevel, linked);
  }
  for (const object of objects) releaseLevelObject(sourceLevel, object);

  for (const object of objects) {
    const index = allocateLevelObjectIndex(destinationLevel, false);
    if (index === undefined) throw new RangeError("The UW1 static object table has no free inventory slot");
    object.listIndex = index;
    registerLevelObject(destinationLevel, object, false);
  }

  const migratedIndices = new Map<number, number>();
  for (const [oldIndex, linked] of linkedRecords) {
    const index = allocateLevelObjectIndex(destinationLevel, false);
    if (index === undefined) throw new RangeError("The UW1 static object table has no free magic-link slot");
    linked.listIndex = index;
    migratedIndices.set(oldIndex, index);
    registerLevelObject(destinationLevel, linked, false);
  }
  for (const linked of linkedRecords.values()) linked.next = migratedIndices.get(linked.next) ?? 0;

  for (const object of objects) {
    const oldHead = linkedHeadByObject.get(object);
    if (oldHead !== undefined) object.specialLink = migratedIndices.get(oldHead) ?? 0;
    if (object.sourceSpell?.linkedObjectIndex !== undefined) {
      object.sourceSpell.linkedObjectIndex = migratedIndices.get(object.sourceSpell.linkedObjectIndex);
    }
    if (object.sourceDamageTrap) {
      object.sourceDamageTrap.linkedObjectIndex = migratedIndices.get(object.sourceDamageTrap.linkedObjectIndex) ?? 0;
    }
  }
}

export function spendWandCharge(
  object: LevelObject,
  random: () => number = Math.random,
): { cast: boolean; cracked: boolean } {
  const charges = object.sourceSpell?.charges;
  if (charges === undefined) return { cast: object.sourceSpell !== undefined, cracked: false };
  if (charges <= 0) return { cast: true, cracked: Math.floor(random() * 10) < 4 };
  object.sourceSpell!.charges = charges - 1;
  return { cast: true, cracked: false };
}

export function sourceWeaponEnchantmentBonus(object: LevelObject | undefined): SourceWeaponEnchantmentBonus {
  if (!object?.sourceSpell || object.itemId < 0 || object.itemId >= 0x10) {
    return { accuracy: 0, damage: 0 };
  }
  if ((object.sourceSpell.flags & 4) !== 0) return { accuracy: 0, damage: 0 };
  const spell = decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags);
  if (!spell || spell.major !== 12) return { accuracy: 0, damage: 0 };
  const bonus = 1 + (spell.minor & 7);
  return (spell.minor & 8) === 0
    ? { accuracy: bonus, damage: 0 }
    : { accuracy: 0, damage: bonus };
}

export function sourceArmourEnchantmentBonus(object: LevelObject | undefined): number {
  const bonuses = sourceArmourEnchantmentBonuses(object);
  return bonuses.protection + bonuses.toughness;
}

export function sourceArmourEnchantmentBonuses(
  object: LevelObject | undefined,
): { protection: number; toughness: number } {
  if (!object?.sourceSpell || object.itemId < 0x20 || object.itemId >= 0x40) {
    return { protection: 0, toughness: 0 };
  }
  if ((object.sourceSpell.flags & 4) !== 0) return { protection: 0, toughness: 0 };
  const spell = decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags);
  if (spell?.major !== 12) return { protection: 0, toughness: 0 };
  const bonus = 1 + (spell.minor & 7);
  return (spell.minor & 8) === 0
    ? { protection: bonus, toughness: 0 }
    : { protection: 0, toughness: bonus };
}

export function isSourceObjectCursed(object: LevelObject): boolean {
  if (!object.sourceSpell) return false;
  const spell = decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags);
  return spell?.kind === "special" && spell.major === 9;
}

export function sourceEnchantmentSuffix(object: LevelObject): string | undefined {
  if (object.sourceDamageTrap?.poison) return " of poison";
  if (!object.sourceSpell) return undefined;
  const spell = decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags);
  if (!spell) return undefined;
  let name = spell.name;
  if (spell.kind === "special" && spell.major === 12) {
    name = (object.itemId < 0x10
      ? SOURCE_WEAPON_ENCHANTMENT_NAMES
      : SOURCE_ARMOUR_ENCHANTMENT_NAMES)[spell.minor] ?? name;
  } else if (spell.kind === "special" && spell.major === 9) return undefined;
  let result = ` of ${name}`;
  const charges = object.sourceSpell.charges;
  if (charges === undefined) return result;
  if (charges <= 0) return `${result} with no charges remaining`;
  result += ` with ${charges} full charge${charges === 1 ? "" : "s"} remaining`;
  return result;
}
