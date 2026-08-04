import type { Level, LevelObject } from "./formats";
import { sourceRandomModulo } from "./rng";


export interface CommonObjectProperty {
  height: number;
  radius: number;
  mass: number;
  stackable: number;
  monetaryValue: number;
  qualityClass: number;
  qualityType: number;
  renderType: number;
  cullingPriority: number;
  projectileCullingPriority: number;
  damageScaleFlags: number;
  isCollisionSurface: boolean;
  noCollision: boolean;
  canHaveOwner: boolean;
  canBeLookedAt: boolean;
  canBePickedUp: boolean;
  isContainer: boolean;
}

export enum ArmourCategory {
  None = 0,
  Body = 1,
  Leggings = 3,
  Gloves = 4,
  Boots = 5,
  Hat = 8,
  Ring = 9,
}

export function sourceScaledDamage(
  damage: number,
  scaleFlags: number,
  damageType: number,
  random: () => number = Math.random,
): number {
  let remainingType = damageType & 0xff;
  if ((scaleFlags & remainingType) === 0) return damage;
  if ((remainingType & 3) !== 0) {
    const roll = Math.min(2, sourceRandomModulo(random, 3));
    if (roll < (scaleFlags & 3)) return 0;
    remainingType &= 0xfc;
  }
  return (scaleFlags & remainingType) !== 0 ? 0 : damage;
}

export interface ArmourProperty {
  protection: number;
  durability: number;
  category: ArmourCategory;
}

export interface MeleeWeaponProperty {
  slash: number;
  bash: number;
  stab: number;
  minimumCharge: number;
  attackSpeed: number;
  maximumCharge: number;
  skill: number;
  durability: number;
}

export interface RangedWeaponProperty {
  ammunitionItemId: number | undefined;
  damage: number;
  motionType: number;
}

export interface RangedProjectileProperty {
  damage: number;
  motionType: number;
  damageType: number;
}

export interface CritterProperty {
  level: number;
  conversationLevel: number;
  tradeAppraisal: number;
  tradeThreshold: number;
  tradePatience: number;
  toughness: readonly number[];
  vitality: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  fluidItemId: number | undefined;
  corpseItemId: number | undefined;
  deathSound: number;
  bleedType: number;
  generalTypeStringIndex: number;
  damagesWeaponOnCriticalMiss: boolean;
  summonExcluded: boolean;
  passive: boolean;
  swimmer: boolean;
  flier: boolean;
  alternateMovementSpeed: number;
  defense: number;
  movementSpeed: number;
  poisonDamage: number;
  category: number;
  defenderImpactSoundClass: number;
  attackerImpactSoundClass: number;
  travelRange: number;
  morale: number;
  stealthQuietness: number;
  stealthVisibility: number;
  noiseDetectionRange: number;
  sightDetectionRange: number;
  animationChangeProbability: number;
  awarenessCheckProbability: number;
  baseHitChance: number;
  attackChanceToHit: readonly number[];
  attackDamage: readonly number[];
  attackProbability: readonly number[];
  weaponLootItemIds: readonly number[];
  otherLoot: readonly { itemId: number; probability: number }[];
  foodLoot: { itemId: number; probability: number };
  valuableLootProbability: number;
  valuableLootMultiple: number;
  experience: number;
  spells: readonly number[];
  spellPower: number;
  caster: boolean;
  doorOpenSkill: number;
}

export interface ContainerProperty {
  capacity: number;
  acceptedObjectClass: number;
  sourceSlotValue: number;
}

export interface LightSourceProperty {
  duration: number;
  brightness: number;
}

export interface FoodProperty {
  nutrition: number;
}

export interface AnimationObjectProperty {
  type: number;
  startFrame: number;
  frameCount: number;
}

export interface ObjectProperties {
  meleeWeapons: MeleeWeaponProperty[];
  rangedWeapons: RangedWeaponProperty[];
  rangedProjectiles: RangedProjectileProperty[];
  armour: ArmourProperty[];
  critters: CritterProperty[];
  containers: ContainerProperty[];
  lightSources: LightSourceProperty[];
  food: FoodProperty[];
  animations: AnimationObjectProperty[];
}

export interface ItemCombinationRule {
  firstItemId: number;
  secondItemId: number;
  resultItemId: number;
  destroyedMask: number;
}

export interface ConversationImport {
  name: string;
  idOrAddress: number;
  importType: number;
  returnType: number;
}

export interface ConversationRecord {
  stringBlock: number;
  memorySlotCount: number;
  imports: ConversationImport[];
  instructions: Int16Array;
}

interface HuffmanNode {
  symbol: number;
  left: number;
  right: number;
}

function ensureRange(bytes: Uint8Array, offset: number, length: number, label: string): void {
  if (offset < 0 || length < 0 || offset + length > bytes.byteLength) {
    throw new RangeError(`${label} exceeds its source buffer`);
  }
}

function uint16(bytes: Uint8Array, offset: number): number {
  ensureRange(bytes, offset, 2, "16-bit read");
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function uint32(bytes: Uint8Array, offset: number): number {
  ensureRange(bytes, offset, 4, "32-bit read");
  return (
    bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    (bytes[offset + 3]! << 24)
  ) >>> 0;
}

export class GameStrings {
  constructor(private readonly blocks: ReadonlyMap<number, readonly string[]>) {}

  get(block: number, index: number): string {
    return this.blocks.get(block)?.[index] ?? "";
  }

  getBlock(block: number): readonly string[] {
    return this.blocks.get(block) ?? [];
  }

  get blockIds(): number[] {
    return [...this.blocks.keys()].sort((left, right) => left - right);
  }
}

export function parseGameStrings(bytes: Uint8Array): GameStrings {
  const nodeCount = uint16(bytes, 0);
  ensureRange(bytes, 2, nodeCount * 4, "STRINGS.PAK Huffman tree");
  if (nodeCount === 0) throw new Error("STRINGS.PAK contains no Huffman nodes");

  const nodes: HuffmanNode[] = Array.from({ length: nodeCount }, (_, index) => {
    const offset = 2 + index * 4;
    return {
      symbol: bytes[offset]!,
      left: bytes[offset + 2]!,
      right: bytes[offset + 3]!,
    };
  });
  const directoryOffset = 2 + nodeCount * 4;
  const blockCount = uint16(bytes, directoryOffset);
  ensureRange(bytes, directoryOffset + 2, blockCount * 6, "STRINGS.PAK block directory");

  const blocks = new Map<number, string[]>();
  for (let blockIndex = 0; blockIndex < blockCount; blockIndex += 1) {
    const entryOffset = directoryOffset + 2 + blockIndex * 6;
    const blockId = uint16(bytes, entryOffset);
    const blockOffset = uint32(bytes, entryOffset + 2);
    const stringCount = uint16(bytes, blockOffset);
    ensureRange(bytes, blockOffset + 2, stringCount * 2, `string block ${blockId} directory`);
    const dataOffset = blockOffset + (stringCount + 1) * 2;
    const strings: string[] = [];

    for (let stringIndex = 0; stringIndex < stringCount; stringIndex += 1) {
      const relativeOffset = uint16(bytes, blockOffset + 2 + stringIndex * 2);
      let byteOffset = dataOffset + relativeOffset;
      let bitsRemaining = 0;
      let packed = 0;
      let result = "";
      let decodedSymbols = 0;

      for (;;) {
        let nodeIndex = nodes.length - 1;
        let traversed = 0;
        while (nodes[nodeIndex]!.left !== 0xff && nodes[nodeIndex]!.right !== 0xff) {
          if (bitsRemaining === 0) {
            ensureRange(bytes, byteOffset, 1, `string ${blockId}:${stringIndex}`);
            packed = bytes[byteOffset++]!;
            bitsRemaining = 8;
          }
          const node = nodes[nodeIndex]!;
          nodeIndex = (packed & 0x80) !== 0 ? node.right : node.left;
          if (nodeIndex >= nodes.length) {
            throw new Error(`String ${blockId}:${stringIndex} references Huffman node ${nodeIndex}`);
          }
          packed = (packed << 1) & 0xff;
          bitsRemaining -= 1;
          traversed += 1;
          if (traversed > nodes.length) {
            throw new Error(`String ${blockId}:${stringIndex} contains a cyclic Huffman path`);
          }
        }

        const symbol = nodes[nodeIndex]!.symbol;
        if (symbol === 0x7c) break;
        result += String.fromCharCode(symbol);
        decodedSymbols += 1;
        if (decodedSymbols > bytes.byteLength) {
          throw new Error(`String ${blockId}:${stringIndex} has no terminator`);
        }
      }
      strings.push(result);
    }
    blocks.set(blockId, strings);
  }
  return new GameStrings(blocks);
}

export function parseCommonObjectProperties(bytes: Uint8Array): CommonObjectProperty[] {
  ensureRange(bytes, 0, 2, "COMOBJ.DAT header");
  const recordCount = (bytes.byteLength - 2) / 11;
  if (!Number.isInteger(recordCount) || recordCount !== 512) {
    throw new Error(`COMOBJ.DAT contains ${recordCount} records instead of 512`);
  }

  return Array.from({ length: recordCount }, (_, index) => {
    const offset = 2 + index * 11;
    const massAndRadius = uint16(bytes, offset + 1);
    const flags = bytes[offset + 3]!;
    return {
      height: bytes[offset]!,
      radius: massAndRadius & 7,
      mass: massAndRadius >> 4,
      stackable: (flags >> 6) & 0x03,
      monetaryValue: uint16(bytes, offset + 4),
      qualityClass: (bytes[offset + 6]! >> 2) & 3,
      qualityType: bytes[offset + 10]! & 0x0f,
      renderType: bytes[offset + 9]! & 0x03,
      cullingPriority: (bytes[offset + 9]! >> 2) & 0x0f,
      projectileCullingPriority: (bytes[offset + 7]! >> 1) & 0x0f,
      damageScaleFlags: uint16(bytes, offset + 8),
      isCollisionSurface: (flags & 0x02) !== 0,
      noCollision: (flags & 0x04) !== 0,
      canHaveOwner: (bytes[offset + 7]! & 0x80) !== 0,
      canBeLookedAt: (bytes[offset + 10]! & 0x10) !== 0,
      canBePickedUp: (flags & 0x20) !== 0,
      isContainer: (flags & 0x80) !== 0,
    };
  });
}

export function isSourceUndead(
  properties: readonly CommonObjectProperty[],
  itemId: number,
): boolean {
  return ((properties[itemId]?.damageScaleFlags ?? 0) & 0x80) !== 0;
}

function signedByte(value: number): number {
  return value < 0x80 ? value : value - 0x100;
}

export function parseObjectProperties(bytes: Uint8Array): ObjectProperties {
  const meleeOffset = 0x2;
  const meleeCount = 16;
  const meleeRecordSize = 8;
  const rangedOffset = 0x9a;
  const rangedCount = 8;
  const rangedRecordSize = 3;
  const projectileOffset = 0x82;
  const projectileCount = 8;
  const armourOffset = 0xb2;
  const armourCount = 32;
  const armourRecordSize = 4;
  const critterOffset = 0x132;
  const critterCount = 64;
  const critterRecordSize = 48;
  const containerOffset = 0xd32;
  const containerCount = 16;
  const containerRecordSize = 3;
  const lightOffset = 0xd62;
  const lightCount = 16;
  const lightRecordSize = 2;
  const foodOffset = 0xd82;
  const foodCount = 16;
  const animationOffset = 0xda2;
  const animationCount = 16;
  const animationRecordSize = 4;
  ensureRange(bytes, meleeOffset, meleeCount * meleeRecordSize, "OBJECTS.DAT melee table");
  ensureRange(bytes, rangedOffset, rangedCount * rangedRecordSize, "OBJECTS.DAT ranged table");
  ensureRange(bytes, projectileOffset, projectileCount * rangedRecordSize, "OBJECTS.DAT projectile table");
  ensureRange(bytes, armourOffset, armourCount * armourRecordSize, "OBJECTS.DAT armour table");
  ensureRange(bytes, critterOffset, critterCount * critterRecordSize, "OBJECTS.DAT critter table");
  ensureRange(bytes, containerOffset, containerCount * containerRecordSize, "OBJECTS.DAT container table");
  ensureRange(bytes, lightOffset, lightCount * lightRecordSize, "OBJECTS.DAT light source table");
  ensureRange(bytes, foodOffset, foodCount, "OBJECTS.DAT food table");
  ensureRange(bytes, animationOffset, animationCount * animationRecordSize, "OBJECTS.DAT animation table");

  const meleeWeapons = Array.from({ length: meleeCount }, (_, index): MeleeWeaponProperty => {
    const offset = meleeOffset + index * meleeRecordSize;
    return {
      slash: signedByte(bytes[offset]!),
      bash: signedByte(bytes[offset + 1]!),
      stab: signedByte(bytes[offset + 2]!),
      minimumCharge: bytes[offset + 3]!,
      attackSpeed: bytes[offset + 4]!,
      maximumCharge: bytes[offset + 5]!,
      skill: bytes[offset + 6]!,
      durability: bytes[offset + 7]!,
    };
  });
  const rangedWeapons = Array.from({ length: rangedCount }, (_, index): RangedWeaponProperty => {
    const offset = rangedOffset + index * rangedRecordSize;
    const ammunitionIndex = bytes[offset + 2]!;
    return {
      ammunitionItemId: ammunitionIndex === 0xff ? undefined : 0x10 + ammunitionIndex,
      damage: bytes[offset]!,
      motionType: bytes[offset + 1]!,
    };
  });
  const rangedProjectiles = Array.from(
    { length: projectileCount },
    (_, index): RangedProjectileProperty => {
      const offset = projectileOffset + index * rangedRecordSize;
      return {
        damage: bytes[offset]!,
        motionType: bytes[offset + 1]!,
        damageType: bytes[offset + 2]!,
      };
    },
  );
  const armour = Array.from({ length: armourCount }, (_, index): ArmourProperty => {
    const offset = armourOffset + index * armourRecordSize;
    return {
      protection: bytes[offset]!,
      durability: bytes[offset + 1]!,
      category: bytes[offset + 3]! as ArmourCategory,
    };
  });
  const critters = Array.from({ length: critterCount }, (_, index): CritterProperty => {
    const offset = critterOffset + index * critterRecordSize;
    const deathAndFluids = bytes[offset + 8]!;
    const creatureFlags = bytes[offset + 10]!;
    const fluidCode = (deathAndFluids >> 5) & 0x07;
    const corpseCode = (creatureFlags >> 2) & 0x07;
    const firstLoot = bytes[offset + 0x20]!;
    const secondLoot = bytes[offset + 0x21]!;
    const otherLoot = [uint16(bytes, offset + 0x22), uint16(bytes, offset + 0x24)];
    const valuableLoot = bytes[offset + 0x26]!;
    const foodLoot = bytes[offset + 0x27]!;
    return {
      level: bytes[offset]!,
      conversationLevel: bytes[offset + 0x0d]! & 0x0f,
      tradeAppraisal: bytes[offset + 0x0d]! >> 4,
      tradeThreshold: bytes[offset + 0x0e]! & 0x0f,
      tradePatience: bytes[offset + 0x0e]! >> 4,
      toughness: Array.from(bytes.slice(offset, offset + 4), signedByte),
      vitality: bytes[offset + 4]!,
      strength: bytes[offset + 5]!,
      dexterity: bytes[offset + 6]!,
      intelligence: bytes[offset + 7]!,
      fluidItemId: fluidCode === 0 ? undefined : 0xd8 + fluidCode,
      corpseItemId: corpseCode === 0 ? undefined : 0xc0 + corpseCode,
      deathSound: deathAndFluids & 0x07,
      bleedType: (deathAndFluids >> 3) & 0x03,
      generalTypeStringIndex: bytes[offset + 9]!,
      damagesWeaponOnCriticalMiss: (bytes[offset + 10]! & 0x01) !== 0,
      summonExcluded: (bytes[offset + 10]! & 0x02) !== 0,
      passive: (bytes[offset + 10]! & 0x02) !== 0,
      swimmer: (bytes[offset + 10]! & 0x40) !== 0,
      flier: (bytes[offset + 10]! & 0x80) !== 0,
      alternateMovementSpeed: bytes[offset + 11]!,
      defense: bytes[offset + 18]!,
      movementSpeed: bytes[offset + 12]!,
      poisonDamage: bytes[offset + 15]!,
      category: bytes[offset + 16]! & 0x0f,
      defenderImpactSoundClass: (bytes[offset + 16]! >> 4) & 0x03,
      attackerImpactSoundClass: bytes[offset + 16]! >> 6,
      travelRange: bytes[offset + 0x1c]! >> 4,
      morale: bytes[offset + 0x1c]! & 0x0f,
      stealthQuietness: bytes[offset + 0x1d]! & 0x0f,
      stealthVisibility: bytes[offset + 0x1d]! >> 4,
      noiseDetectionRange: bytes[offset + 0x1e]! & 0x0f,
      sightDetectionRange: bytes[offset + 0x1e]! >> 4,
      animationChangeProbability: bytes[offset + 0x1f]! & 0x0f,
      awarenessCheckProbability: bytes[offset + 0x1f]! >> 4,
      baseHitChance: bytes[offset + 17]!,
      attackChanceToHit: [bytes[offset + 0x13]!, bytes[offset + 0x16]!, bytes[offset + 0x19]!],
      attackDamage: [bytes[offset + 0x14]!, bytes[offset + 0x17]!, bytes[offset + 0x1a]!],
      attackProbability: [bytes[offset + 0x15]!, bytes[offset + 0x18]!, bytes[offset + 0x1b]!],
      weaponLootItemIds: [
        (firstLoot & 1) !== 0 ? firstLoot >> 1 : -1,
        (secondLoot & 1) !== 0 ? secondLoot >> 1 : -1,
      ].filter((itemId) => itemId >= 0),
      otherLoot: otherLoot.map((encoded) => ({ itemId: encoded >> 4, probability: encoded & 0x0f })),
      foodLoot: { itemId: 0xb0 + (foodLoot >> 4), probability: foodLoot & 0x0f },
      valuableLootProbability: valuableLoot >> 4,
      valuableLootMultiple: valuableLoot & 0x0f,
      experience: uint16(bytes, offset + 40),
      spells: Array.from(bytes.slice(offset + 0x2a, offset + 0x2d), signedByte),
      spellPower: bytes[offset + 0x2d]! >> 1,
      caster: (bytes[offset + 0x2d]! & 1) !== 0,
      doorOpenSkill: bytes[offset + 0x2e]!,
    };
  });
  const containers = Array.from({ length: containerCount }, (_, index): ContainerProperty => {
    const offset = containerOffset + index * containerRecordSize;
    return {
      capacity: bytes[offset]!,
      acceptedObjectClass: signedByte(bytes[offset + 1]!),
      sourceSlotValue: signedByte(bytes[offset + 2]!),
    };
  });
  const lightSources = Array.from({ length: lightCount }, (_, index): LightSourceProperty => {
    const offset = lightOffset + index * lightRecordSize;
    return { duration: bytes[offset]!, brightness: bytes[offset + 1]! };
  });
  const food = Array.from({ length: foodCount }, (_, index): FoodProperty => ({
    nutrition: signedByte(bytes[foodOffset + index]!),
  }));
  const animations = Array.from(
    { length: animationCount },
    (_, index): AnimationObjectProperty => {
      const offset = animationOffset + index * animationRecordSize;
      return {
        type: bytes[offset]!,
        startFrame: bytes[offset + 2]!,
        frameCount: bytes[offset + 3]!,
      };
    },
  );
  return {
    meleeWeapons,
    rangedWeapons,
    rangedProjectiles,
    armour,
    critters,
    containers,
    lightSources,
    food,
    animations,
  };
}

export function parseItemCombinationRules(bytes: Uint8Array): ItemCombinationRule[] {
  if (bytes.byteLength % 6 !== 0) {
    throw new Error(`CMB.DAT byte length ${bytes.byteLength} is not divisible by six`);
  }
  const rules: ItemCombinationRule[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += 6) {
    const first = uint16(bytes, offset);
    const second = uint16(bytes, offset + 2);
    const result = uint16(bytes, offset + 4);
    if ((first === 0 && second === 0 && result === 0) ||
      (first === 0xffff && second === 0xffff && result === 0xffff)) continue;
    rules.push({
      firstItemId: first & 0x01ff,
      secondItemId: second & 0x01ff,
      resultItemId: result & 0x01ff,
      destroyedMask: ((first & 0x8000) !== 0 ? 1 : 0) | ((second & 0x8000) !== 0 ? 2 : 0),
    });
  }
  return rules;
}

export function parseConversationArchive(bytes: Uint8Array): Array<ConversationRecord | undefined> {
  const conversationCount = uint16(bytes, 0);
  ensureRange(bytes, 2, conversationCount * 4, "CNV.ARK directory");
  return Array.from({ length: conversationCount }, (_, index): ConversationRecord | undefined => {
    const offset = uint32(bytes, 2 + index * 4);
    if (offset === 0) return undefined;
    ensureRange(bytes, offset, 0x10, `conversation ${index} header`);
    const codeSize = uint16(bytes, offset + 4);
    const stringBlock = uint16(bytes, offset + 0x0a);
    const memorySlotCount = uint16(bytes, offset + 0x0c);
    const importCount = uint16(bytes, offset + 0x0e);
    const imports: ConversationImport[] = [];
    let position = offset + 0x10;
    for (let importIndex = 0; importIndex < importCount; importIndex += 1) {
      const nameLength = uint16(bytes, position);
      ensureRange(bytes, position + 2, nameLength + 8, `conversation ${index} import ${importIndex}`);
      const name = String.fromCharCode(...bytes.subarray(position + 2, position + 2 + nameLength));
      imports.push({
        name,
        idOrAddress: uint16(bytes, position + nameLength + 2),
        importType: uint16(bytes, position + nameLength + 6),
        returnType: uint16(bytes, position + nameLength + 8),
      });
      position += nameLength + 10;
    }
    ensureRange(bytes, position, codeSize * 2, `conversation ${index} instructions`);
    const instructions = new Int16Array(codeSize);
    for (let instruction = 0; instruction < codeSize; instruction += 1) {
      const value = uint16(bytes, position + instruction * 2);
      instructions[instruction] = value < 0x8000 ? value : value - 0x10000;
    }
    if (index === 6 && instructions.length > 0x076e) instructions[0x076e] = 0x0016;
    if (index === 15 && instructions.length > 0x0584) instructions[0x0584] = 0x0666;
    if (index === 23 && instructions.length > 0x04fd) instructions[0x04fd] = 3;
    return { stringBlock, memorySlotCount, imports, instructions };
  });
}

function singularObjectString(strings: GameStrings, itemId: number): string {
  return strings.get(4, itemId).split("&", 1)[0] ?? "";
}

export function simpleObjectName(strings: GameStrings, itemId: number): string {
  return singularObjectString(strings, itemId).replaceAll("_", " ");
}

export function objectNoun(strings: GameStrings, itemId: number): string {
  return singularObjectString(strings, itemId)
    .replace(/^an?_/, "")
    .replace(/^some_/, "")
    .replaceAll("_", " ");
}

export function sourceObjectDescription(
  strings: GameStrings,
  properties: readonly CommonObjectProperty[],
  object: LevelObject,
  magic: { magical?: boolean; cursed?: boolean; suffix?: string } = {},
): string {
  const property = properties[object.itemId];
  const quantity = object.quantityFlag && object.specialLink < 0x200
    ? Math.max(1, object.specialLink)
    : 0;
  const forms = strings.get(4, object.itemId).split("&");
  let noun = quantity > 1 && forms[1] ? forms[1] : forms[0] ?? `object_${object.itemId}`;
  if (quantity > 1 && forms.length === 1) noun += "s";
  noun = noun
    .replace(/^an?_/, "")
    .replace(/^some_/, quantity > 1 ? "" : "some ")
    .replace(/^the_/, "the ")
    .replaceAll("_", " ");

  let qualityClass = 0;
  if (object.quality > 0) {
    if (object.quality === 1) {
      if ((object.itemId & 0x1f8) !== 0x90) qualityClass = 1;
    } else if (property?.qualityClass === 3) qualityClass = 5;
    else qualityClass = 1 + (object.quality >> 4);
  }
  const quality = strings.get(5, (property?.qualityType ?? 0) * 6 + qualityClass).trim();
  const adjective = [quality, magic.cursed ? "cursed" : "", magic.magical ? "magical" : ""]
    .filter(Boolean)
    .join(" ");
  const quantityText = quantity > 1 ? `${quantity} ` : "";
  const someNoun = noun.startsWith("some ");
  const articleTarget = adjective || noun;
  const article = quantity > 1 || someNoun ? "" : /^[aeiou]/i.test(articleTarget) ? "an " : "a ";
  let description = `${article}${quantityText}${adjective ? `${adjective} ` : ""}${noun}${magic.suffix ?? ""}`;
  if (property?.canHaveOwner && object.owner > 0 && object.owner <= 27) {
    description += ` belonging to${strings.get(1, 370 + object.owner)}`;
  }
  return description;
}

export function formatObjectName(strings: GameStrings, object: LevelObject): string {
  const source = strings.get(4, object.itemId);
  if (!source) return `object ${object.itemId}`;
  let output = source;
  const readable = object.itemId >= 0x130 && object.itemId <= 0x13f;
  if (object.quantityFlag && !object.enchanted && !readable) {
    const quantity = object.specialLink;
    const forms = output.split("&");
    if (quantity > 1 && forms.length > 1) {
      output = `${quantity} ${forms[1]}`;
    } else if (quantity <= 1 && forms.length > 1) {
      output = forms[0]!;
    } else if (quantity > 1) {
      output = output
        .replace("a_", `${quantity}_`)
        .replace("an_", `${quantity}_`)
        .replace("some_", `${quantity}_`) + "s";
    }
  } else {
    output = output.split("&", 1)[0] ?? output;
  }
  return output.replaceAll("_", " ");
}

export function lookAtObjectText(strings: GameStrings, object: LevelObject): string {
  if (object.itemId >= 0x40 && object.itemId < 0x80 && object.mobile) {
    const { attitude, talkedTo, whoAmI } = object.mobile;
    if (whoAmI === 231) return "You see Tybal";
    const mood = strings.get(5, 96 + attitude).trim();
    if (whoAmI === 207) return `You see an ${mood} ${strings.get(7, whoAmI + 16).trim()}`;
    const base = formatObjectName(strings, object);
    const described = base.replace(/^(an?) /, `$1 ${mood} `);
    const name = talkedTo && whoAmI >= 1 && whoAmI < 255
      ? ` named ${strings.get(7, whoAmI + 16).trim()}`
      : "";
    return `${strings.get(1, 260)}${described}${name}`;
  }
  return `${strings.get(1, 260)}${formatObjectName(strings, object)}`;
}

export function sourcePunctuatedLookText(text: string): string {
  return text.split("\n").map((line) => {
    const trimmed = line.trimEnd();
    return trimmed === "" || /[.!?:]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  }).join("\n");
}

export function sourceBonesIdentityText(
  strings: GameStrings,
  object: Pick<LevelObject, "itemId" | "owner" | "specialLink">,
): string | undefined {
  if (object.itemId < 0xc2 || object.itemId > 0xc6) return undefined;
  if (object.owner === 0 || object.owner === 40 || (object.owner >= 60 && object.owner !== 63)) {
    return undefined;
  }
  const plural = object.itemId === 0xc6 || object.specialLink > 1;
  const identity = object.owner === 63
    ? "an adventurer."
    : `${formatObjectName(strings, {
      ...object,
      itemId: 0x40 + object.owner,
      quantityFlag: false,
    } as LevelObject)}.`;
  return `${strings.get(1, plural ? 23 : 22)}${identity}`;
}

export function containerContents(level: Level, container: LevelObject): LevelObject[] {
  const contents: LevelObject[] = [];
  const visited = new Set<number>();
  let index = container.specialLink;
  while (index !== 0 && index < level.objectTable.length && !visited.has(index)) {
    visited.add(index);
    const object = level.objectTable[index];
    if (!object) break;
    contents.push(object);
    index = object.next;
  }
  return contents;
}
