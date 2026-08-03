import type { Level, LevelObject } from "./formats";

const LOCK_ITEM_ID = 0x10f;

export interface CommonObjectProperty {
  height: number;
  radius: number;
  mass: number;
  monetaryValue: number;
  qualityClass: number;
  qualityType: number;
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
  durability: number;
}

export interface CritterProperty {
  level: number;
  unknownArmour: readonly number[];
  vitality: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  remainsItemId: number | undefined;
  bloodType: number;
  generalTypeStringIndex: number;
  passiveness: number;
  defense: number;
  movementSpeed: number;
  poisonDamage: number;
  category: number;
  equipmentDamage: number;
  attackChanceToHit: readonly number[];
  attackDamage: readonly number[];
  attackProbability: readonly number[];
  lootItemIds: readonly number[];
  experience: number;
  spells: readonly number[];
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

export interface ObjectProperties {
  meleeWeapons: MeleeWeaponProperty[];
  rangedWeapons: RangedWeaponProperty[];
  armour: ArmourProperty[];
  critters: CritterProperty[];
  containers: ContainerProperty[];
  lightSources: LightSourceProperty[];
  food: FoodProperty[];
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
      monetaryValue: uint16(bytes, offset + 4),
      qualityClass: (bytes[offset + 6]! >> 2) & 3,
      qualityType: bytes[offset + 10]! & 0x0f,
      canHaveOwner: (bytes[offset + 7]! & 0x80) !== 0,
      canBeLookedAt: (bytes[offset + 10]! & 0x10) !== 0,
      canBePickedUp: (flags & 0x20) !== 0,
      isContainer: (flags & 0x80) !== 0,
    };
  });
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
  ensureRange(bytes, meleeOffset, meleeCount * meleeRecordSize, "OBJECTS.DAT melee table");
  ensureRange(bytes, rangedOffset, rangedCount * rangedRecordSize, "OBJECTS.DAT ranged table");
  ensureRange(bytes, armourOffset, armourCount * armourRecordSize, "OBJECTS.DAT armour table");
  ensureRange(bytes, critterOffset, critterCount * critterRecordSize, "OBJECTS.DAT critter table");
  ensureRange(bytes, containerOffset, containerCount * containerRecordSize, "OBJECTS.DAT container table");
  ensureRange(bytes, lightOffset, lightCount * lightRecordSize, "OBJECTS.DAT light source table");
  ensureRange(bytes, foodOffset, foodCount, "OBJECTS.DAT food table");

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
      durability: bytes[offset + 1]!,
    };
  });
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
    const remainsAndBlood = bytes[offset + 8]!;
    const remainsCode = remainsAndBlood >> 4;
    const firstLoot = bytes[offset + 0x20]!;
    const secondLoot = bytes[offset + 0x21]!;
    const thirdLoot = uint16(bytes, offset + 0x22);
    const fourthLoot = uint16(bytes, offset + 0x24);
    return {
      level: bytes[offset]!,
      unknownArmour: Array.from(bytes.slice(offset + 1, offset + 4)),
      vitality: bytes[offset + 4]!,
      strength: bytes[offset + 5]!,
      dexterity: bytes[offset + 6]!,
      intelligence: bytes[offset + 7]!,
      remainsItemId: remainsCode === 0 ? undefined : 0xd8 + remainsCode / 2,
      bloodType: remainsAndBlood & 0x0f,
      generalTypeStringIndex: bytes[offset + 9]!,
      passiveness: bytes[offset + 10]!,
      defense: bytes[offset + 11]!,
      movementSpeed: bytes[offset + 12]!,
      poisonDamage: bytes[offset + 15]! & 0x0f,
      category: bytes[offset + 16]!,
      equipmentDamage: bytes[offset + 17]!,
      attackChanceToHit: [bytes[offset + 0x13]!, bytes[offset + 0x16]!, bytes[offset + 0x19]!],
      attackDamage: [bytes[offset + 0x14]!, bytes[offset + 0x17]!, bytes[offset + 0x1a]!],
      attackProbability: [bytes[offset + 0x15]!, bytes[offset + 0x18]!, bytes[offset + 0x1b]!],
      lootItemIds: [
        (firstLoot & 1) !== 0 ? firstLoot >> 1 : -1,
        (secondLoot & 1) !== 0 ? secondLoot >> 1 : -1,
        thirdLoot !== 0 ? thirdLoot >> 4 : -1,
        fourthLoot !== 0 ? fourthLoot >> 4 : -1,
      ].filter((itemId) => itemId >= 0),
      experience: uint16(bytes, offset + 40),
      spells: Array.from(bytes.slice(offset + 0x2a, offset + 0x2d), signedByte),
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
  return { meleeWeapons, rangedWeapons, armour, critters, containers, lightSources, food };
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

export function containerContents(level: Level, container: LevelObject): LevelObject[] {
  const contents: LevelObject[] = [];
  const visited = new Set<number>();
  let index = container.specialLink;
  while (index !== 0 && index < level.objectTable.length && !visited.has(index)) {
    visited.add(index);
    const object = level.objectTable[index];
    if (!object) break;
    if (object.itemId !== LOCK_ITEM_ID) contents.push(object);
    index = object.next;
  }
  return contents;
}
