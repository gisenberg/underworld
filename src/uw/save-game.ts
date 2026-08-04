import type { ActivationState } from "./activation";
import { unzipSync } from "fflate";
import {
  MAP_SIZE,
  parseArchiveBlocks,
  parseLevel,
  type Level,
  type LevelObject,
  type Tile,
} from "./formats";
import type { InteractionSnapshot } from "./interaction";
import {
  SOURCE_PLAYER_STATUS_TICK_SECONDS,
  sourceElapsedSecondsFromGameClock,
  sourceGameClockFromElapsedSeconds,
  type PlayerSnapshot,
} from "./player";

export const SAVE_STORAGE_KEY = "ultima-underworld-save-1";
export const SAVE_SLOT_COUNT = 4;
export const UW1_PLAYER_DAT_HEADER_SIZE = 0x138;
export const UW1_PLAYER_DAT_ENCRYPTED_END = 0xd2;

export function cryptUw1PlayerDat(bytes: Uint8Array): Uint8Array {
  if (bytes.length <= UW1_PLAYER_DAT_ENCRYPTED_END) {
    throw new RangeError(
      `UW1 PLAYER.DAT is ${bytes.length} bytes, but its encrypted header requires at least ${UW1_PLAYER_DAT_ENCRYPTED_END + 1}`,
    );
  }
  const result = bytes.slice();
  const xorKey = result[0]!;
  let increment = 3;
  for (let index = 1; index <= UW1_PLAYER_DAT_ENCRYPTED_END; index += 1) {
    if (index === 81 || index === 161) increment = 3;
    result[index] = result[index]! ^ (xorKey + increment) & 0xff;
    increment += 3;
  }
  return result;
}

export const UW1_PLAYER_DAT_SLOT_OFFSETS = {
  head: 248,
  chest: 250,
  hands: 252,
  legs: 254,
  feet: 256,
  rightShoulder: 258,
  leftShoulder: 260,
  rightHand: 262,
  leftHand: 264,
  rightFinger: 266,
  leftFinger: 268,
  backpack0: 270,
  backpack1: 272,
  backpack2: 274,
  backpack3: 276,
  backpack4: 278,
  backpack5: 280,
  backpack6: 282,
  backpack7: 284,
} as const;

export type Uw1PlayerDatSlot = keyof typeof UW1_PLAYER_DAT_SLOT_OFFSETS;

export interface Uw1PlayerDatSpellEffect {
  effectId: number;
  stability: number;
}

export interface Uw1PlayerDat {
  xorKey: number;
  decodedHeader: Uint8Array;
  name: string;
  strength: number;
  dexterity: number;
  intelligence: number;
  skills: number[];
  vitality: number;
  maximumVitality: number;
  mana: number;
  maximumMana: number;
  foodLevel: number;
  foodHealthBonus: number;
  fatigue: number;
  level: number;
  activeSpellEffects: Uw1PlayerDatSpellEffect[];
  knownRunes: boolean[];
  activeRunes: number[];
  maximumCarryWeightTenths: number;
  experience: number;
  trainingPoints: number;
  xPosition: number;
  yPosition: number;
  zPosition: number;
  heading: number;
  dungeonLevel: number;
  silverTreeLevel: number;
  moonstoneLevel: number;
  incenseCounter: number;
  poisonStrength: number;
  orbDestroyed: boolean;
  cupFound: boolean;
  armageddon: boolean;
  intoxication: number;
  hallucinationStability: number;
  garamonBuried: boolean;
  rightHanded: boolean;
  gender: number;
  appearance: number;
  classIndex: number;
  questFlags: number[];
  variables: number[];
  trueMaximumMana: number;
  difficulty: number;
  soundEnabled: boolean;
  musicEnabled: boolean;
  detailLevel: number;
  relatedMotionState: number;
  lastDamagedNpcType: number;
  gameClock: number;
  inventorySlots: Record<Uw1PlayerDatSlot, number>;
  heldObject?: LevelObject;
  inventory: LevelObject[];
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]!
    | bytes[offset + 1]! << 8
    | bytes[offset + 2]! << 16
    | bytes[offset + 3]! << 24) >>> 0;
}

function writeUint16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = value >>> 8 & 0xff;
}

function writeUint32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = value >>> 8 & 0xff;
  bytes[offset + 2] = value >>> 16 & 0xff;
  bytes[offset + 3] = value >>> 24 & 0xff;
}

function decodeUw1InventoryObject(bytes: Uint8Array, offset: number, listIndex: number): LevelObject {
  const identity = readUint16(bytes, offset);
  const position = readUint16(bytes, offset + 2);
  const chain = readUint16(bytes, offset + 4);
  const special = readUint16(bytes, offset + 6);
  return {
    listIndex,
    itemId: identity & 0x1ff,
    flags: identity >>> 9 & 7,
    enchanted: (identity & 0x1000) !== 0,
    doorDirection: (identity & 0x2000) !== 0,
    hidden: (identity & 0x4000) !== 0,
    quantityFlag: (identity & 0x8000) !== 0,
    tileX: -1,
    tileY: -1,
    x: position >>> 13 & 7,
    y: position >>> 10 & 7,
    z: position & 0x7f,
    heading: position >>> 7 & 7,
    next: chain >>> 6 & 0x3ff,
    quality: chain & 0x3f,
    owner: special & 0x3f,
    specialLink: special >>> 6 & 0x3ff,
  };
}

function encodeUw1InventoryObject(bytes: Uint8Array, offset: number, object: LevelObject): void {
  writeUint16(
    bytes,
    offset,
    (object.quantityFlag ? 0x8000 : 0)
      | (object.hidden ? 0x4000 : 0)
      | (object.doorDirection ? 0x2000 : 0)
      | (object.enchanted ? 0x1000 : 0)
      | (object.flags & 7) << 9
      | object.itemId & 0x1ff,
  );
  writeUint16(
    bytes,
    offset + 2,
    (object.x & 7) << 13 | (object.y & 7) << 10 | (object.heading & 7) << 7 | object.z & 0x7f,
  );
  writeUint16(bytes, offset + 4, (object.next & 0x3ff) << 6 | object.quality & 0x3f);
  writeUint16(bytes, offset + 6, (object.specialLink & 0x3ff) << 6 | object.owner & 0x3f);
}

export function decodeUw1PlayerDat(encoded: Uint8Array): Uw1PlayerDat {
  if (encoded.length < UW1_PLAYER_DAT_HEADER_SIZE || (encoded.length - UW1_PLAYER_DAT_HEADER_SIZE) % 8 !== 0) {
    throw new RangeError(`UW1 PLAYER.DAT has invalid length ${encoded.length}`);
  }
  const bytes = cryptUw1PlayerDat(encoded);
  const effectCount = bytes[96]! >>> 6 & 3;
  const activeSpellEffects = Array.from({ length: effectCount }, (_value, index) => {
    const encodedId = bytes[63 + index * 2]!;
    return {
      effectId: (encodedId & 0x0f) << 4 | encodedId >>> 4,
      stability: bytes[64 + index * 2]!,
    };
  });
  const knownRunes = Array.from({ length: 24 }, (_value, index) =>
    (bytes[69 + Math.floor(index / 8)]! & 1 << (7 - index % 8)) !== 0);
  const packedCharacter = bytes[101]!;
  const body = packedCharacter >>> 1 & 0x0f;
  const questBits = readUint32(bytes, 102);
  const questFlags = Array.from({ length: 39 }, (_value, index) =>
    index < 32 ? questBits >>> index & 1 : bytes[106 + index - 32]!);
  const inventorySlots = Object.fromEntries(
    Object.entries(UW1_PLAYER_DAT_SLOT_OFFSETS).map(([name, offset]) => [name, readUint16(bytes, offset) >>> 6 & 0x3ff]),
  ) as Record<Uw1PlayerDatSlot, number>;
  const inventoryCount = (bytes.length - UW1_PLAYER_DAT_HEADER_SIZE) / 8;
  const inventoryCountPlusOne = readUint16(bytes, 211);
  if (inventoryCountPlusOne !== inventoryCount + 1) {
    throw new RangeError(
      `UW1 PLAYER.DAT inventory count-plus-one ${inventoryCountPlusOne} does not match ${inventoryCount} records`,
    );
  }
  const inventory = Array.from({ length: inventoryCount }, (_value, index) =>
    decodeUw1InventoryObject(bytes, UW1_PLAYER_DAT_HEADER_SIZE + index * 8, index + 1));
  const heldBytes = bytes.slice(240, 248);
  const heldObject = heldBytes.some((value) => value !== 0)
    ? decodeUw1InventoryObject(bytes, 240, 0)
    : undefined;
  const status = readUint16(bytes, 98);
  return {
    xorKey: bytes[0]!,
    decodedHeader: bytes.slice(0, UW1_PLAYER_DAT_HEADER_SIZE),
    name: String.fromCharCode(...bytes.slice(1, 14)).replace(/\0.*$/s, ""),
    strength: bytes[31]!,
    dexterity: bytes[32]!,
    intelligence: bytes[33]!,
    skills: [...bytes.slice(34, 54)],
    vitality: bytes[54]!,
    maximumVitality: bytes[55]!,
    mana: bytes[56]!,
    maximumMana: bytes[57]!,
    foodLevel: bytes[58]!,
    foodHealthBonus: bytes[60]!,
    fatigue: bytes[59]!,
    level: bytes[62]!,
    activeSpellEffects,
    knownRunes,
    activeRunes: [...bytes.slice(72, 75)].map((rune) => rune < 24 ? rune : -1),
    maximumCarryWeightTenths: readUint16(bytes, 77),
    experience: readUint32(bytes, 79),
    trainingPoints: bytes[83]!,
    xPosition: readUint16(bytes, 85),
    yPosition: readUint16(bytes, 87),
    zPosition: readUint16(bytes, 89),
    heading: readUint16(bytes, 91),
    dungeonLevel: Math.max(0, readUint16(bytes, 93) - 1),
    silverTreeLevel: bytes[95]! >>> 4,
    moonstoneLevel: bytes[95]! & 0x0f,
    incenseCounter: bytes[96]! & 3,
    poisonStrength: bytes[96]! >>> 2 & 0x0f,
    orbDestroyed: (bytes[97]! & 0x20) !== 0,
    cupFound: (bytes[97]! & 0x40) !== 0,
    armageddon: (bytes[97]! & 0x10) !== 0,
    intoxication: status >>> 4 & 0x3f,
    hallucinationStability: status >>> 2 & 3,
    garamonBuried: (status >>> 10 & 3) === 3,
    rightHanded: (packedCharacter & 1) !== 0,
    gender: body & 1,
    appearance: body >>> 1,
    classIndex: packedCharacter >>> 5,
    questFlags,
    variables: [...bytes.slice(113, 177)],
    trueMaximumMana: bytes[177]!,
    difficulty: bytes[181]! & 1,
    soundEnabled: (bytes[182]! & 1) !== 0,
    musicEnabled: (bytes[182]! & 4) !== 0,
    detailLevel: bytes[182]! >>> 4,
    relatedMotionState: bytes[183]!,
    lastDamagedNpcType: bytes[188]!,
    gameClock: readUint32(bytes, 207),
    inventorySlots,
    heldObject,
    inventory,
  };
}

export function encodeUw1PlayerDat(save: Uw1PlayerDat): Uint8Array {
  if (save.decodedHeader.length !== UW1_PLAYER_DAT_HEADER_SIZE) {
    throw new RangeError(`UW1 decoded PLAYER.DAT header has length ${save.decodedHeader.length}`);
  }
  if (save.inventory.length > 0x3ff) throw new RangeError("UW1 PLAYER.DAT inventory exceeds 1,023 records");
  const bytes = new Uint8Array(UW1_PLAYER_DAT_HEADER_SIZE + save.inventory.length * 8);
  bytes.set(save.decodedHeader);
  bytes[0] = save.xorKey & 0xff;
  bytes.fill(0, 1, 14);
  for (let index = 0; index < Math.min(13, save.name.length); index += 1) {
    bytes[1 + index] = save.name.charCodeAt(index) & 0xff;
  }
  bytes[31] = save.strength & 0xff;
  bytes[32] = save.dexterity & 0xff;
  bytes[33] = save.intelligence & 0xff;
  for (let index = 0; index < 20; index += 1) bytes[34 + index] = save.skills[index] ?? 0;
  bytes[54] = save.vitality & 0xff;
  bytes[55] = save.maximumVitality & 0xff;
  bytes[56] = save.mana & 0xff;
  bytes[57] = save.maximumMana & 0xff;
  bytes[58] = save.foodLevel & 0xff;
  bytes[59] = save.fatigue & 0xff;
  bytes[60] = save.foodHealthBonus & 0xff;
  bytes[62] = save.level & 0xff;
  bytes.fill(0, 63, 69);
  for (let index = 0; index < Math.min(3, save.activeSpellEffects.length); index += 1) {
    const effect = save.activeSpellEffects[index]!;
    bytes[63 + index * 2] = (effect.effectId & 0x0f) << 4 | effect.effectId >>> 4 & 0x0f;
    bytes[64 + index * 2] = effect.stability & 0xff;
  }
  bytes.fill(0, 69, 72);
  for (let index = 0; index < 24; index += 1) {
    if (save.knownRunes[index]) bytes[69 + Math.floor(index / 8)]! |= 1 << (7 - index % 8);
  }
  for (let index = 0; index < 3; index += 1) {
    const rune = save.activeRunes[index] ?? -1;
    bytes[72 + index] = rune >= 0 && rune < 24 ? rune : 24;
  }
  bytes[75] = save.inventory.length << 2 & 0xff;
  writeUint16(bytes, 77, save.maximumCarryWeightTenths);
  writeUint32(bytes, 79, save.experience);
  bytes[83] = save.trainingPoints & 0xff;
  writeUint16(bytes, 85, save.xPosition);
  writeUint16(bytes, 87, save.yPosition);
  writeUint16(bytes, 89, save.zPosition);
  writeUint16(bytes, 91, save.heading);
  writeUint16(bytes, 93, save.dungeonLevel + 1);
  bytes[95] = (save.silverTreeLevel & 0x0f) << 4 | save.moonstoneLevel & 0x0f;
  bytes[96] = (Math.min(3, save.activeSpellEffects.length) & 3) << 6
    | (save.poisonStrength & 0x0f) << 2
    | save.incenseCounter & 3;
  bytes[97] = bytes[97]! & ~0x70
    | (save.armageddon ? 0x10 : 0)
    | (save.orbDestroyed ? 0x20 : 0)
    | (save.cupFound ? 0x40 : 0);
  writeUint16(
    bytes,
    98,
    readUint16(bytes, 98) & ~0x0ffc
      | (save.hallucinationStability & 3) << 2
      | (save.intoxication & 0x3f) << 4
      | (save.garamonBuried ? 3 << 10 : 0),
  );
  const body = (save.appearance & 7) * 2 + (save.gender & 1);
  bytes[101] = (save.classIndex & 7) << 5 | (body & 0x0f) << 1 | (save.rightHanded ? 1 : 0);
  let questBits = 0;
  for (let index = 0; index < 32; index += 1) {
    questBits = (questBits | ((save.questFlags[index] ?? 0) & 1) << index) >>> 0;
  }
  writeUint32(bytes, 102, questBits);
  for (let index = 32; index < 39; index += 1) bytes[106 + index - 32] = save.questFlags[index] ?? 0;
  for (let index = 0; index < 64; index += 1) bytes[113 + index] = save.variables[index] ?? 0;
  bytes[177] = save.trueMaximumMana & 0xff;
  bytes[181] = bytes[181]! & ~1 | save.difficulty & 1;
  bytes[182] = (save.detailLevel & 0x0f) << 4 | (save.soundEnabled ? 1 : 0) | (save.musicEnabled ? 4 : 0);
  bytes[183] = save.relatedMotionState & 0xff;
  bytes[188] = save.lastDamagedNpcType & 0xff;
  writeUint32(bytes, 207, save.gameClock);
  writeUint16(bytes, 211, save.inventory.length + 1);
  for (const [name, offset] of Object.entries(UW1_PLAYER_DAT_SLOT_OFFSETS)) {
    const inventoryIndex = save.inventorySlots[name as Uw1PlayerDatSlot] ?? 0;
    if (inventoryIndex < 0 || inventoryIndex > save.inventory.length) {
      throw new RangeError(`UW1 PLAYER.DAT slot ${name} references inventory record ${inventoryIndex}`);
    }
    writeUint16(bytes, offset, inventoryIndex << 6);
  }
  for (let index = 0; index < save.inventory.length; index += 1) {
    encodeUw1InventoryObject(bytes, UW1_PLAYER_DAT_HEADER_SIZE + index * 8, save.inventory[index]!);
  }
  if (save.heldObject) encodeUw1InventoryObject(bytes, 240, save.heldObject);
  return cryptUw1PlayerDat(bytes);
}

export interface Uw1BGlobalsLayoutEntry {
  slot: number;
  size: number;
}

export function decodeUw1BGlobalsLayout(bytes: Uint8Array): Uw1BGlobalsLayoutEntry[] {
  if (bytes.length % 4 !== 0) throw new RangeError(`UW1 BABGLOBS.DAT has invalid length ${bytes.length}`);
  const entries: Uw1BGlobalsLayoutEntry[] = [];
  for (let offset = 0; offset < bytes.length; offset += 4) {
    entries.push({ slot: readUint16(bytes, offset), size: readUint16(bytes, offset + 2) });
  }
  return entries;
}

export function decodeUw1BGlobals(bytes: Uint8Array): Map<number, number[]> {
  const result = new Map<number, number[]>();
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 4 > bytes.length) throw new RangeError(`UW1 BGLOBALS.DAT truncates a header at ${offset}`);
    const slot = readUint16(bytes, offset);
    const size = readUint16(bytes, offset + 2);
    offset += 4;
    if (offset + size * 2 > bytes.length) {
      throw new RangeError(`UW1 BGLOBALS.DAT slot ${slot} truncates ${size} globals at ${offset}`);
    }
    const globals = Array.from({ length: size }, (_value, index) => {
      const value = readUint16(bytes, offset + index * 2);
      return value < 0x8000 ? value : value - 0x10000;
    });
    result.set(slot, globals);
    offset += size * 2;
  }
  return result;
}

export function encodeUw1BGlobals(
  globals: ReadonlyMap<number, readonly number[]>,
  layout: readonly Uw1BGlobalsLayoutEntry[],
): Uint8Array {
  const byteLength = layout.reduce((sum, entry) => sum + 4 + entry.size * 2, 0);
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const entry of layout) {
    if (entry.slot < 0 || entry.slot > 0xffff || entry.size < 0 || entry.size > 0xffff) {
      throw new RangeError(`UW1 BGLOBALS.DAT has invalid slot ${entry.slot} size ${entry.size}`);
    }
    const values = globals.get(entry.slot) ?? [];
    if (values.length > entry.size) {
      throw new RangeError(`UW1 BGLOBALS.DAT slot ${entry.slot} has ${values.length} globals instead of ${entry.size}`);
    }
    writeUint16(bytes, offset, entry.slot);
    writeUint16(bytes, offset + 2, entry.size);
    offset += 4;
    for (let index = 0; index < entry.size; index += 1) {
      writeUint16(bytes, offset + index * 2, values[index] ?? 0);
    }
    offset += entry.size * 2;
  }
  return bytes;
}

function encodeUw1MapNotes(notes: readonly { text: string; x: number; y: number }[]): Uint8Array {
  const bytes = new Uint8Array(notes.length * 54);
  notes.forEach((note, index) => {
    const offset = index * 54;
    for (let character = 0; character < Math.min(49, note.text.length); character += 1) {
      bytes[offset + character] = note.text.charCodeAt(character) & 0xff;
    }
    writeUint16(bytes, offset + 50, Math.max(0, Math.min(0xffff, Math.floor(note.x))));
    writeUint16(bytes, offset + 52, Math.max(0, Math.min(0xffff, 200 - Math.floor(note.y))));
  });
  return bytes;
}

function encodeUw1MobileObject(
  bytes: Uint8Array,
  offset: number,
  mobile: NonNullable<LevelObject["mobile"]>,
  preserveUnusedBits: boolean,
): void {
  bytes[offset + 8] = mobile.hitPoints & 0xff;
  bytes[offset + 9] = mobile.projectileHeading ?? 0;
  bytes[offset + 10] = (mobile.nextFrame ?? 0) & 0x0f
    | ((mobile.tileState ?? mobile.specialDeathState ?? 0) & 7) << 4
    | (mobile.active ? 0x80 : 0);
  writeUint16(
    bytes,
    offset + 0x0b,
    mobile.goal & 0x0f | (mobile.goalTarget & 0xff) << 4 | (mobile.animationFrame ?? 0) << 12,
  );
  writeUint16(
    bytes,
    offset + 0x0d,
    mobile.level & 0x0f
      | (mobile.targetZHeight & 0x0f) << 4
      | (mobile.spawnedCritter ? 0x0100 : 0)
      | (mobile.statusFlag0200 ? 0x0200 : 0)
      | (mobile.powerful ? 0x0400 : 0)
      | (mobile.statusFlag0800 ? 0x0800 : 0)
      | (mobile.lootSpawned ? 0x1000 : 0)
      | (mobile.talkedTo ? 0x2000 : 0)
      | (mobile.attitude & 3) << 14,
  );
  writeUint16(
    bytes,
    offset + 0x0f,
    mobile.targetX & 0x3f | (mobile.targetY & 0x3f) << 6 | (mobile.swingChargeIndex & 0x0f) << 12,
  );
  bytes[offset + 0x12] = mobile.projectileSourceId ?? 0;
  bytes[offset + 0x14] = (mobile.projectileSpeed ?? 0) & 7 | ((mobile.projectilePitch ?? 0) & 0x1f) << 3;
  bytes[offset + 0x15] = (preserveUnusedBits ? bytes[offset + 0x15]! & 0xc0 : 0)
    | (mobile.animation ?? 0) & 0x3f;
  writeUint16(
    bytes,
    offset + 0x16,
    (preserveUnusedBits ? readUint16(bytes, offset + 0x16) & 0x0f : 0)
      | (mobile.homeY & 0x3f) << 4
      | (mobile.homeX & 0x3f) << 10,
  );
  bytes[offset + 0x18] = (preserveUnusedBits ? bytes[offset + 0x18]! & 0xe0 : 0)
    | mobile.npcHeading & 0x1f;
  bytes[offset + 0x19] = mobile.hunger & 0xff;
  bytes[offset + 0x1a] = mobile.whoAmI & 0xff;
}

function encodeUw1LevelMapBlock(template: Uint8Array, level: Level): Uint8Array {
  if (template.length < 0x7c06) throw new RangeError(`UW1 level ${level.index + 1} map block is truncated`);
  if (level.tiles.length !== MAP_SIZE * MAP_SIZE || level.objectTable.length < 0x400) {
    throw new RangeError(`UW1 level ${level.index + 1} runtime has invalid map or object-table dimensions`);
  }
  const bytes = template.slice();
  for (let index = 0; index < level.tiles.length; index += 1) {
    const tile = level.tiles[index]!;
    const floorMapIndex = level.floorTextureMap.indexOf(tile.floorTexture);
    const wallMapIndex = level.wallTextureMap.indexOf(tile.wallTexture);
    if (floorMapIndex < 0 || floorMapIndex > 0x0f || wallMapIndex < 0 || wallMapIndex > 0x3f) {
      throw new RangeError(`UW1 level ${level.index + 1} tile ${index} uses an unmapped texture`);
    }
    const oldProperties = readUint16(bytes, index * 4);
    const properties = oldProperties & 0x0200
      | tile.type & 0x0f
      | (tile.floorHeight >>> 3 & 0x0f) << 4
      | (tile.specialLight ? 0x0100 : 0)
      | (floorMapIndex & 0x0f) << 10
      | (tile.magicDisabled ? 0x4000 : 0)
      | (tile.doorPresent ? 0x8000 : 0);
    writeUint16(bytes, index * 4, properties);
    writeUint16(bytes, index * 4 + 2, (tile.objectList & 0x3ff) << 6 | wallMapIndex & 0x3f);
  }
  for (let listIndex = 1; listIndex < 0x400; listIndex += 1) {
    const object = level.objectTable[listIndex];
    if (!object) continue;
    const offset = listIndex < 0x100 ? 0x4000 + listIndex * 27 : 0x5b00 + (listIndex - 0x100) * 8;
    const nativePlayerMarker = listIndex === 1
      && object.itemId === 0x3f
      && object.flags === 0
      && !object.enchanted
      && object.doorDirection
      && object.mobile?.whoAmI === 0xfd;
    if (nativePlayerMarker) bytes.fill(0, offset, offset + 27);
    encodeUw1InventoryObject(bytes, offset, object);
    const mobile = object.mobile;
    if (!mobile || listIndex >= 0x100) continue;
    encodeUw1MobileObject(bytes, offset, mobile, !nativePlayerMarker);
  }
  const freeMobile = level.freeMobileObjectIndices ?? [];
  const freeStatic = level.freeStaticObjectIndices ?? [];
  if (freeMobile.length > 254 || freeStatic.length > 768) {
    throw new RangeError(`UW1 level ${level.index + 1} free-object lists exceed native capacity`);
  }
  freeMobile.forEach((listIndex, index) => writeUint16(bytes, 0x7300 + index * 2, listIndex));
  freeStatic.forEach((listIndex, index) => writeUint16(bytes, 0x74fc + index * 2, listIndex));
  writeUint16(bytes, 0x7c02, freeMobile.length);
  writeUint16(bytes, 0x7c04, freeStatic.length);
  return bytes;
}

function encodeUw1TextureBlock(template: Uint8Array, level: Level): Uint8Array {
  if (template.length < 122) throw new RangeError(`UW1 level ${level.index + 1} texture block is truncated`);
  const bytes = template.slice();
  for (let index = 0; index < 48; index += 1) writeUint16(bytes, index * 2, level.wallTextureMap[index] ?? 0);
  for (let index = 0; index < 10; index += 1) writeUint16(bytes, 96 + index * 2, level.floorTextureMap[index] ?? 0);
  for (let index = 0; index < 6; index += 1) bytes[116 + index] = level.doorTextureMap[index] ?? 0;
  return bytes;
}

export function encodeUw1LevelArchive(template: Uint8Array, levels: readonly Level[]): Uint8Array {
  const blocks = parseArchiveBlocks(template);
  if (blocks.length !== 135) throw new RangeError(`UW1 LEV.ARK has ${blocks.length} blocks instead of 135`);
  for (const level of levels) {
    if (level.index < 0 || level.index >= 9) throw new RangeError(`UW1 level index ${level.index} is invalid`);
    blocks[level.index] = encodeUw1LevelMapBlock(blocks[level.index]!, level);
    blocks[18 + level.index] = encodeUw1TextureBlock(blocks[18 + level.index]!, level);
    blocks[27 + level.index] = level.automap.length === MAP_SIZE * MAP_SIZE
      ? level.automap.slice()
      : new Uint8Array(MAP_SIZE * MAP_SIZE).fill(0xff);
    blocks[36 + level.index] = encodeUw1MapNotes(level.mapNotes);
  }
  const headerSize = 2 + blocks.length * 4;
  const totalSize = headerSize + blocks.reduce((sum, block) => sum + block.length, 0);
  const bytes = new Uint8Array(totalSize);
  writeUint16(bytes, 0, blocks.length);
  let offset = headerSize;
  blocks.forEach((block, index) => {
    if (block.length === 0) return;
    writeUint32(bytes, 2 + index * 4, offset);
    bytes.set(block, offset);
    offset += block.length;
  });
  return bytes;
}

const UW1_ACTIVE_EFFECT_IDS: Readonly<Record<string, number>> = {
  light: 0x03,
  leap: 0x11,
  "resist-blows": 0x22,
  "thick-skin": 0x23,
  stealth: 0x32,
  "slow-fall": 0x12,
  conceal: 0x33,
  "night-vision": 0x05,
  speed: 0xb2,
  levitate: 0x13,
  "water-walk": 0x14,
  luck: 0x31,
  "resist-fire": 0x36,
  "missile-protection": 0x35,
  daylight: 0x06,
  telekinesis: 0xb3,
  fly: 0x15,
  invisibility: 0x34,
  "freeze-time": 0xb0,
  "iron-flesh": 0x25,
  "roaming-sight": 0xb7,
};

function sourceHeadingFromYaw(yaw: number): number {
  const turns = ((-yaw / (Math.PI * 2)) % 1 + 1) % 1;
  return Math.round(turns * 0x10000) & 0xffff;
}

function browserInventoryToUw1(snapshot: InteractionSnapshot["inventory"]): {
  inventory: LevelObject[];
  slots: Record<Uw1PlayerDatSlot, number>;
  heldObject?: LevelObject;
} {
  const heldId = snapshot.held ?? undefined;
  const equipmentSlots: ReadonlyArray<[Uw1PlayerDatSlot, keyof typeof snapshot.equipment]> = [
    ["head", "head"],
    ["chest", "chest"],
    ["hands", "hands"],
    ["legs", "legs"],
    ["feet", "feet"],
    ["rightShoulder", "rightShoulder"],
    ["leftShoulder", "leftShoulder"],
    ["rightHand", "rightHand"],
    ["leftHand", "leftHand"],
    ["rightFinger", "rightFinger"],
    ["leftFinger", "leftFinger"],
  ];
  const childrenByParent = new Map(snapshot.contents);
  const emissionOrder: number[] = [];
  const visited = new Set<number>();
  const visit = (snapshotId: number): void => {
    if (snapshotId === heldId
      || snapshotId < 0
      || snapshotId >= snapshot.objects.length
      || visited.has(snapshotId)) return;
    visited.add(snapshotId);
    emissionOrder.push(snapshotId);
    const object = snapshot.objects[snapshotId]!;
    if (object.quantityFlag) return;
    for (const childId of childrenByParent.get(snapshotId) ?? []) visit(childId);
  };
  const rootSnapshotIds: number[] = [];
  const visitRoot = (snapshotId: number | null | undefined): void => {
    if (snapshotId === null || snapshotId === undefined || visited.has(snapshotId)) return;
    rootSnapshotIds.push(snapshotId);
    visit(snapshotId);
  };
  for (const [_nativeSlot, browserSlot] of equipmentSlots) visitRoot(snapshot.equipment[browserSlot]);
  for (const snapshotId of snapshot.backpack) visitRoot(snapshotId);
  if (heldId !== undefined) {
    for (const childId of childrenByParent.get(heldId) ?? []) visit(childId);
  }
  for (let snapshotId = 0; snapshotId < snapshot.objects.length; snapshotId += 1) {
    if (snapshotId !== heldId && !visited.has(snapshotId)) visitRoot(snapshotId);
  }

  const localIndexBySnapshotId = new Map<number, number>();
  const inventory = emissionOrder.map((snapshotId, index) => {
    const object = snapshot.objects[snapshotId]!;
    const listIndex = index + 1;
    localIndexBySnapshotId.set(snapshotId, listIndex);
    return {
      ...object,
      listIndex,
      tileX: -1,
      tileY: -1,
      next: 0,
      specialLink: object.quantityFlag ? object.specialLink : 0,
      mobile: undefined,
    };
  });
  const heldObject = heldId === undefined
    ? undefined
    : {
        ...snapshot.objects[heldId]!,
        listIndex: 0,
        tileX: -1,
        tileY: -1,
        next: 0,
        specialLink: snapshot.objects[heldId]!.quantityFlag ? snapshot.objects[heldId]!.specialLink : 0,
        mobile: undefined,
      };
  for (const [parentId, childIds] of snapshot.contents) {
    const parentIndex = localIndexBySnapshotId.get(parentId);
    const parent = parentId === heldId ? heldObject : parentIndex === undefined ? undefined : inventory[parentIndex - 1];
    if (!parent) continue;
    const children = childIds.map((childId) => localIndexBySnapshotId.get(childId) ?? 0).filter((index) => index !== 0);
    if (!parent.quantityFlag) parent.specialLink = children[0] ?? 0;
    children.forEach((childIndex, index) => {
      inventory[childIndex - 1]!.next = children[index + 1] ?? 0;
    });
  }
  const rootIndices = rootSnapshotIds
    .map((snapshotId) => localIndexBySnapshotId.get(snapshotId) ?? 0)
    .filter((listIndex) => listIndex > 0);
  rootIndices.forEach((listIndex, index) => {
    inventory[listIndex - 1]!.next = rootIndices[index + 1] ?? 0;
  });
  const slots = Object.fromEntries(
    Object.keys(UW1_PLAYER_DAT_SLOT_OFFSETS).map((name) => [name, 0]),
  ) as Record<Uw1PlayerDatSlot, number>;
  for (const [nativeSlot, browserSlot] of equipmentSlots) {
    const snapshotId = snapshot.equipment[browserSlot];
    slots[nativeSlot] = snapshotId === undefined ? 0 : localIndexBySnapshotId.get(snapshotId) ?? 0;
  }
  snapshot.backpack.forEach((snapshotId, index) => {
    const slot = `backpack${index}` as Uw1PlayerDatSlot;
    slots[slot] = snapshotId === null ? 0 : localIndexBySnapshotId.get(snapshotId) ?? 0;
  });
  return { inventory, slots, heldObject };
}

function browserPlayerObject(player: PlayerSnapshot, itemId: number, inventoryPresent = false): LevelObject {
  const xPosition = Math.round(player.worldX * 256) & 0xffff;
  const yPosition = Math.round(player.mapY * 256) & 0xffff;
  const zPosition = Math.round((player.height ?? 0) * 256) & 0xffff;
  const heading = sourceHeadingFromYaw(player.yaw);
  return {
    listIndex: 1,
    itemId,
    flags: 0,
    enchanted: false,
    doorDirection: true,
    hidden: false,
    quantityFlag: false,
    tileX: -1,
    tileY: -1,
    x: xPosition >>> 5 & 7,
    y: yPosition >>> 5 & 7,
    z: zPosition >>> 3 & 0x7f,
    heading: heading >>> 13 & 7,
    next: 0,
    quality: 0,
    owner: 0,
    specialLink: inventoryPresent ? 1 : 0,
    mobile: {
      hitPoints: player.vitality,
      projectileHeading: 0,
      nextFrame: 0,
      tileState: 0,
      active: false,
      goal: 0,
      goalTarget: 0,
      animationFrame: 0,
      level: 0,
      targetZHeight: 0,
      targetX: 0,
      targetY: 0,
      swingChargeIndex: 0,
      spawnedCritter: false,
      powerful: false,
      talkedTo: false,
      lootSpawned: false,
      attitude: 0,
      projectileSourceId: 0,
      projectileSpeed: 0,
      projectilePitch: 0,
      animation: 0x2c,
      homeX: Math.floor(player.worldX) & 0x3f,
      homeY: Math.floor(player.mapY) & 0x3f,
      npcHeading: 0,
      hunger: 0,
      whoAmI: 0xfd,
      specialDeathState: 0,
    },
  };
}

function detachPlayerObjectFromLevel(level: Level): void {
  for (const tile of level.tiles) {
    let previous: LevelObject | undefined;
    let listIndex = tile.objectList;
    const visited = new Set<number>();
    while (listIndex > 0 && listIndex < level.objectTable.length && !visited.has(listIndex)) {
      visited.add(listIndex);
      const object = level.objectTable[listIndex];
      if (!object) break;
      if (listIndex === 1) {
        if (previous) previous.next = object.next;
        else tile.objectList = object.next;
        break;
      }
      previous = object;
      listIndex = object.next;
    }
  }
  level.objects = level.objects.filter((object) => object.listIndex !== 1);
}

export function browserSaveToUw1PlayerDat(
  save: BrowserSaveGame,
  xorKey = 0x6d,
): Uw1PlayerDat {
  const decodedHeader = new Uint8Array(UW1_PLAYER_DAT_HEADER_SIZE);
  decodedHeader[0] = xorKey & 0xff;
  writeUint16(decodedHeader, 211, 1);
  const playerDat = decodeUw1PlayerDat(cryptUw1PlayerDat(decodedHeader));
  const inventory = browserInventoryToUw1(save.interaction.inventory);
  const player = save.player;
  const activeSpellEffects = save.interaction.activeSpellEffects.flatMap(([effect, remaining]) => {
    const effectId = UW1_ACTIVE_EFFECT_IDS[effect];
    return effect === "hallucination" || effectId === undefined || remaining <= 0
      ? []
      : [{
        effectId,
        stability: Math.max(1, Math.min(255, Math.ceil(remaining / SOURCE_PLAYER_STATUS_TICK_SECONDS))),
      }];
  }).slice(0, 3);
  Object.assign(playerDat, {
    name: player.name ?? "Avatar",
    strength: player.strength ?? 0,
    dexterity: player.dexterity ?? 0,
    intelligence: player.intelligence ?? 0,
    skills: [...player.skills],
    vitality: player.vitality,
    maximumVitality: player.maximumVitality,
    mana: player.mana,
    maximumMana: player.maximumMana,
    foodLevel: player.foodLevel,
    foodHealthBonus: player.foodHealthBonus ?? 0x40,
    fatigue: player.fatigue ?? 0x40,
    level: player.level,
    activeSpellEffects,
    knownRunes: [...save.interaction.knownRunes],
    activeRunes: [...(save.interaction.activeRunes ?? [])],
    maximumCarryWeightTenths: (player.strength ?? 0) * 20,
    experience: player.experience,
    trainingPoints: player.trainingPoints,
    xPosition: Math.round(player.worldX * 256) & 0xffff,
    yPosition: Math.round(player.mapY * 256) & 0xffff,
    zPosition: Math.round((player.height ?? 0) * 256) & 0xffff,
    heading: sourceHeadingFromYaw(player.yaw),
    dungeonLevel: save.currentLevel,
    silverTreeLevel: save.interaction.silverTreeLevel ?? 0,
    moonstoneLevel: save.interaction.moonstoneLevel ?? 0,
    incenseCounter: save.interaction.incenseCounter ?? 0,
    poisonStrength: player.poisonStrength ?? (player.poisoned ? 1 : 0),
    orbDestroyed: save.interaction.tybalOrbDestroyed ?? false,
    cupFound: save.interaction.gotCupOfWonder ?? false,
    armageddon: save.interaction.armageddon ?? false,
    intoxication: player.intoxication,
    hallucinationStability: Math.min(
      3,
      Math.ceil((player.spellEffects.find(([effect]) => effect === "hallucination")?.[1] ?? 0)
        / SOURCE_PLAYER_STATUS_TICK_SECONDS),
    ),
    garamonBuried: save.interaction.garamonBuried ?? false,
    rightHanded: (player.handedness ?? 0) === 0,
    gender: player.gender ?? 0,
    appearance: player.appearance ?? 0,
    classIndex: player.classIndex ?? 0,
    questFlags: [...save.interaction.questFlags.slice(0, 39)],
    variables: [...save.activationVariables.slice(0, 64)],
    trueMaximumMana: player.tybalManaSuppressed ? player.manaBackup ?? 0 : player.maximumMana,
    difficulty: player.difficulty ?? 0,
    soundEnabled: save.interaction.soundEnabled,
    musicEnabled: save.interaction.musicEnabled,
    detailLevel: save.interaction.detailLevel,
    relatedMotionState: 8,
    lastDamagedNpcType: 0xff,
    gameClock: sourceGameClockFromElapsedSeconds(player.elapsedGameSeconds ?? 0),
    inventorySlots: inventory.slots,
    heldObject: inventory.heldObject,
    inventory: inventory.inventory,
  });
  const playerObject = browserPlayerObject(player, 0x7f, inventory.inventory.length > 0);
  playerDat.decodedHeader.fill(0, 0xd5, 0xf0);
  encodeUw1InventoryObject(playerDat.decodedHeader, 0xd5, playerObject);
  encodeUw1MobileObject(playerDat.decodedHeader, 0xd5, playerObject.mobile!, false);
  return playerDat;
}

export interface Uw1DosSaveBundle {
  desc: Uint8Array;
  playerDat: Uint8Array;
  bGlobalsDat: Uint8Array;
  levArk: Uint8Array;
}

export interface Uw1DosSaveZip {
  slot: number;
  bundle: Uw1DosSaveBundle;
}

export function encodeUw1DosSaveBundle(
  save: BrowserSaveGame,
  description: string,
  levelArchiveTemplate: Uint8Array,
  bGlobalsLayoutBytes: Uint8Array,
  xorKey = 0x6d,
): Uw1DosSaveBundle {
  if (save.interaction.inventory.held !== null) {
    throw new RangeError("UW1 save slots cannot preserve an object held by the cursor");
  }
  const levels = save.levels.map((snapshot) => {
    const level = parseLevel(levelArchiveTemplate, snapshot.index);
    restoreLevel(level, snapshot);
    return level;
  });
  const currentLevel = levels.find((level) => level.index === save.currentLevel);
  if (!currentLevel) throw new RangeError(`UW1 browser save is missing current level ${save.currentLevel + 1}`);
  detachPlayerObjectFromLevel(currentLevel);
  // UW.EXE expects the serialized PLAYER.DAT avatar link to advertise inventory,
  // while LEV.ARK slot 1 remains detached with a zero link.
  currentLevel.objectTable[1] = browserPlayerObject(save.player, 0x3f);
  currentLevel.freeMobileObjectIndices = (currentLevel.freeMobileObjectIndices ?? [])
    .filter((listIndex) => listIndex !== 1);
  const descriptionText = description.slice(0, 30);
  const desc = Uint8Array.from(Array.from(descriptionText, (character) => character.charCodeAt(0) & 0xff));
  return {
    desc,
    playerDat: encodeUw1PlayerDat(browserSaveToUw1PlayerDat(save, xorKey)),
    bGlobalsDat: encodeUw1BGlobals(
      new Map(save.interaction.conversationGlobals),
      decodeUw1BGlobalsLayout(bGlobalsLayoutBytes),
    ),
    levArk: encodeUw1LevelArchive(levelArchiveTemplate, levels),
  };
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const value of bytes) {
    crc ^= value;
    for (let bit = 0; bit < 8; bit += 1) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function encodeUw1DosSaveZip(bundle: Uw1DosSaveBundle, slot: number): Uint8Array {
  if (!Number.isInteger(slot) || slot < 1 || slot > SAVE_SLOT_COUNT) {
    throw new RangeError(`UW1 DOS save slot ${slot} is outside 1 through ${SAVE_SLOT_COUNT}`);
  }
  const encoder = new TextEncoder();
  const files = [
    [`SAVE${slot}/DESC`, bundle.desc],
    [`SAVE${slot}/PLAYER.DAT`, bundle.playerDat],
    [`SAVE${slot}/BGLOBALS.DAT`, bundle.bGlobalsDat],
    [`SAVE${slot}/LEV.ARK`, bundle.levArk],
  ] as const;
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;
  for (const [filename, data] of files) {
    const name = encoder.encode(filename);
    const checksum = crc32(data);
    const local = new Uint8Array(30 + name.length + data.length);
    writeUint32(local, 0, 0x04034b50);
    writeUint16(local, 4, 20);
    writeUint16(local, 6, 0);
    writeUint16(local, 8, 0);
    writeUint16(local, 10, 0);
    writeUint16(local, 12, 0);
    writeUint32(local, 14, checksum);
    writeUint32(local, 18, data.length);
    writeUint32(local, 22, data.length);
    writeUint16(local, 26, name.length);
    writeUint16(local, 28, 0);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    localParts.push(local);

    const central = new Uint8Array(46 + name.length);
    writeUint32(central, 0, 0x02014b50);
    writeUint16(central, 4, 20);
    writeUint16(central, 6, 20);
    writeUint16(central, 8, 0);
    writeUint16(central, 10, 0);
    writeUint16(central, 12, 0);
    writeUint16(central, 14, 0);
    writeUint32(central, 16, checksum);
    writeUint32(central, 20, data.length);
    writeUint32(central, 24, data.length);
    writeUint16(central, 28, name.length);
    writeUint16(central, 30, 0);
    writeUint16(central, 32, 0);
    writeUint16(central, 34, 0);
    writeUint16(central, 36, 0);
    writeUint32(central, 38, 0);
    writeUint32(central, 42, localOffset);
    central.set(name, 46);
    centralParts.push(central);
    localOffset += local.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  writeUint32(end, 0, 0x06054b50);
  writeUint16(end, 4, 0);
  writeUint16(end, 6, 0);
  writeUint16(end, 8, files.length);
  writeUint16(end, 10, files.length);
  writeUint32(end, 12, centralSize);
  writeUint32(end, 16, localOffset);
  writeUint16(end, 20, 0);
  const result = new Uint8Array(localOffset + centralSize + end.length);
  let offset = 0;
  for (const part of [...localParts, ...centralParts, end]) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function decodeUw1DosSaveZip(bytes: Uint8Array): Uw1DosSaveZip {
  if (bytes.byteLength > 16 * 1024 * 1024) {
    throw new RangeError("The selected ZIP archive is larger than 16 MiB");
  }
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        const filename = name.replaceAll("\\", "/").split("/").pop()?.toUpperCase();
        const limits: Record<string, number> = {
          DESC: 4096,
          "PLAYER.DAT": 64 * 1024,
          "BGLOBALS.DAT": 64 * 1024,
          "LEV.ARK": 4 * 1024 * 1024,
        };
        return filename !== undefined && filename in limits && originalSize <= limits[filename]!;
      },
    });
  } catch (error) {
    throw new Error("The selected file is not a readable ZIP archive", { cause: error });
  }
  type PartialBundle = Partial<Record<"DESC" | "PLAYER.DAT" | "BGLOBALS.DAT" | "LEV.ARK", Uint8Array>>;
  const groups = new Map<string, { slot: number; files: PartialBundle }>();
  for (const [rawName, data] of Object.entries(files)) {
    const components = rawName.replaceAll("\\", "/").split("/").filter((component) => component && component !== ".");
    const filename = components.pop()?.toUpperCase();
    if (filename !== "DESC" && filename !== "PLAYER.DAT" && filename !== "BGLOBALS.DAT" && filename !== "LEV.ARK") {
      continue;
    }
    let saveDirectoryIndex = -1;
    for (let index = components.length - 1; index >= 0; index -= 1) {
      if (/^SAVE[1-4]$/i.test(components[index]!)) {
        saveDirectoryIndex = index;
        break;
      }
    }
    if (saveDirectoryIndex < 0 || saveDirectoryIndex !== components.length - 1) continue;
    const key = components.map((component) => component.toUpperCase()).join("/");
    const slot = Number(components[saveDirectoryIndex]!.slice(4));
    const group = groups.get(key) ?? { slot, files: {} };
    if (group.files[filename]) throw new Error(`The ZIP archive contains duplicate ${filename} files in SAVE${slot}`);
    group.files[filename] = data;
    groups.set(key, group);
  }
  const candidates = [...groups.values()].filter(({ files: group }) =>
    group.DESC && group["PLAYER.DAT"] && group["BGLOBALS.DAT"] && group["LEV.ARK"],
  );
  if (candidates.length === 0) {
    throw new Error("The ZIP archive does not contain a complete SAVE1 through SAVE4 directory");
  }
  if (candidates.length > 1) {
    throw new Error("The ZIP archive contains more than one complete UW1 save directory");
  }
  const candidate = candidates[0]!;
  return {
    slot: candidate.slot,
    bundle: {
      desc: candidate.files.DESC!,
      playerDat: candidate.files["PLAYER.DAT"]!,
      bGlobalsDat: candidate.files["BGLOBALS.DAT"]!,
      levArk: candidate.files["LEV.ARK"]!,
    },
  };
}

const UW1_ACTIVE_EFFECT_NAMES = new Map(
  Object.entries(UW1_ACTIVE_EFFECT_IDS).map(([name, effectId]) => [effectId, name]),
);

function uw1InventoryToBrowser(playerDat: Uw1PlayerDat): InteractionSnapshot["inventory"] {
  const hasOnlyNativeEmptyPadding = playerDat.inventory.length === 1
    && playerDat.heldObject === undefined
    && Object.values(playerDat.inventorySlots).every((listIndex) => listIndex === 0)
    && (({ itemId, flags, enchanted, doorDirection, hidden, quantityFlag, x, y, z, heading, next,
      quality, owner, specialLink }) =>
      itemId === 0
      && flags === 0
      && !enchanted
      && !doorDirection
      && !hidden
      && !quantityFlag
      && x === 0
      && y === 0
      && z === 0
      && heading === 0
      && next === 0
      && quality === 0
      && owner === 0
      && specialLink === 0)(playerDat.inventory[0]!);
  const nativeInventory = hasOnlyNativeEmptyPadding ? [] : playerDat.inventory;
  const objects = nativeInventory.map((object) => ({ ...object, mobile: undefined }));
  const heldId = playerDat.heldObject ? objects.length : null;
  if (playerDat.heldObject) objects.push({ ...playerDat.heldObject, mobile: undefined });
  const contents: Array<[number, number[]]> = [];
  const collectChildren = (parent: LevelObject, parentId: number): void => {
    if (parent.quantityFlag || parent.specialLink <= 0 || parent.specialLink > nativeInventory.length) return;
    const childIds: number[] = [];
    const visited = new Set<number>();
    let listIndex = parent.specialLink;
    while (listIndex > 0 && listIndex <= nativeInventory.length && !visited.has(listIndex)) {
      visited.add(listIndex);
      childIds.push(listIndex - 1);
      listIndex = nativeInventory[listIndex - 1]!.next;
    }
    if (childIds.length > 0) contents.push([parentId, childIds]);
  };
  nativeInventory.forEach((object, index) => collectChildren(object, index));
  if (playerDat.heldObject && heldId !== null) collectChildren(playerDat.heldObject, heldId);
  const equipment: InteractionSnapshot["inventory"]["equipment"] = {};
  const equipmentSlots = [
    ["head", "head"],
    ["chest", "chest"],
    ["hands", "hands"],
    ["legs", "legs"],
    ["feet", "feet"],
    ["rightShoulder", "rightShoulder"],
    ["leftShoulder", "leftShoulder"],
    ["rightHand", "rightHand"],
    ["leftHand", "leftHand"],
    ["rightFinger", "rightFinger"],
    ["leftFinger", "leftFinger"],
  ] as const;
  for (const [nativeSlot, browserSlot] of equipmentSlots) {
    const listIndex = playerDat.inventorySlots[nativeSlot];
    if (listIndex > 0 && listIndex <= nativeInventory.length) equipment[browserSlot] = listIndex - 1;
  }
  const backpack = Array.from({ length: 8 }, (_value, index): number | null => {
    const listIndex = playerDat.inventorySlots[`backpack${index}` as Uw1PlayerDatSlot];
    return listIndex > 0 && listIndex <= nativeInventory.length ? listIndex - 1 : null;
  });
  return {
    objects,
    backpack,
    equipment,
    held: heldId,
    contents,
    openContainers: [],
    scrollOffset: 0,
  };
}

export function decodeUw1DosSaveBundle(
  bundle: Uw1DosSaveBundle,
  terrainTypes: readonly number[] = [],
): BrowserSaveGame {
  const playerDat = decodeUw1PlayerDat(bundle.playerDat);
  const conversationGlobals = [...decodeUw1BGlobals(bundle.bGlobalsDat)]
    .map(([slot, values]): [number, number[]] => [slot, [...values]]);
  const spellEffects = playerDat.activeSpellEffects.flatMap(({ effectId, stability }) => {
    const effect = UW1_ACTIVE_EFFECT_NAMES.get(effectId);
    return effect === undefined
      ? []
      : [[effect, stability * SOURCE_PLAYER_STATUS_TICK_SECONDS] as [string, number]];
  });
  if (playerDat.hallucinationStability > 0) {
    spellEffects.push([
      "hallucination",
      playerDat.hallucinationStability * SOURCE_PLAYER_STATUS_TICK_SECONDS,
    ]);
  }
  const questFlags = new Array(256).fill(0);
  playerDat.questFlags.forEach((value, index) => {
    questFlags[index] = value;
  });
  const activationVariables = new Array(256).fill(0);
  playerDat.variables.forEach((value, index) => {
    activationVariables[index] = value;
  });
  const levels = Array.from({ length: 9 }, (_value, index) => {
    const level = parseLevel(bundle.levArk, index, terrainTypes);
    return snapshotLevel(level, []);
  });
  const interactionEffects = spellEffects.map(([effect, duration]): [string, number] => [effect, duration]);
  return {
    version: 1,
    currentLevel: playerDat.dungeonLevel,
    player: {
      worldX: playerDat.xPosition / 256,
      mapY: playerDat.yPosition / 256,
      height: playerDat.zPosition / 256,
      yaw: -playerDat.heading / 0x10000 * Math.PI * 2,
      pitch: 0,
      vitality: playerDat.vitality,
      maximumVitality: playerDat.maximumVitality,
      mana: playerDat.mana,
      maximumMana: playerDat.maximumMana,
      manaBackup: playerDat.trueMaximumMana,
      tybalManaSuppressed: playerDat.maximumMana === 0 && playerDat.trueMaximumMana > 0,
      skills: [...playerDat.skills],
      level: playerDat.level,
      experience: playerDat.experience,
      trainingPoints: playerDat.trainingPoints,
      poisoned: playerDat.poisonStrength > 0,
      poisonStrength: playerDat.poisonStrength,
      foodLevel: playerDat.foodLevel,
      foodHealthBonus: playerDat.foodHealthBonus,
      fatigue: playerDat.fatigue,
      intoxication: playerDat.intoxication,
      elapsedGameSeconds: sourceElapsedSecondsFromGameClock(playerDat.gameClock),
      spellEffects,
      name: playerDat.name,
      classIndex: playerDat.classIndex,
      gender: playerDat.gender,
      handedness: playerDat.rightHanded ? 0 : 1,
      appearance: playerDat.appearance,
      difficulty: playerDat.difficulty,
      strength: playerDat.strength,
      dexterity: playerDat.dexterity,
      intelligence: playerDat.intelligence,
    },
    interaction: {
      inventory: uw1InventoryToBrowser(playerDat),
      knownRunes: [...playerDat.knownRunes],
      activeRunes: [...playerDat.activeRunes],
      activeSpellEffects: interactionEffects,
      panelMode: "inventory",
      musicEnabled: playerDat.musicEnabled,
      soundEnabled: playerDat.soundEnabled,
      detailLevel: playerDat.detailLevel,
      conversationGlobals,
      questFlags,
      trapFlags: new Array(512).fill(0),
      incenseCounter: playerDat.incenseCounter,
      gotCupOfWonder: playerDat.cupFound,
      silverTreeLevel: playerDat.silverTreeLevel,
      moonstoneLevel: playerDat.moonstoneLevel,
      garamonBuried: playerDat.garamonBuried,
      tybalOrbDestroyed: playerDat.orbDestroyed,
      armageddon: playerDat.armageddon,
    },
    activationVariables,
    activationBitVariables: [],
    levels,
  };
}

export function saveStorageKey(slot: number): string {
  if (!Number.isInteger(slot) || slot < 1 || slot > SAVE_SLOT_COUNT) {
    throw new RangeError(`Save slot ${slot} is outside 1 through ${SAVE_SLOT_COUNT}`);
  }
  return `ultima-underworld-save-${slot}`;
}

export function nativeSaveStorageKey(slot: number): string {
  if (!Number.isInteger(slot) || slot < 1 || slot > SAVE_SLOT_COUNT) {
    throw new RangeError(`Native save slot ${slot} is outside 1 through ${SAVE_SLOT_COUNT}`);
  }
  return `ultima-underworld-native-save-${slot}`;
}

export interface LevelSnapshot {
  index: number;
  tiles: Tile[];
  objects: LevelObject[];
  automap: number[];
  mapNotes: Array<{ text: string; x: number; y: number }>;
  removedObjectIndices: number[];
  objectTable?: Array<LevelObject | null>;
  freeMobileObjectIndices?: number[];
  freeStaticObjectIndices?: number[];
}

export interface BrowserSaveGame {
  version: 1;
  currentLevel: number;
  player: PlayerSnapshot;
  interaction: InteractionSnapshot;
  activationVariables: number[];
  activationBitVariables: number[];
  levels: LevelSnapshot[];
}

function cloneObject(object: LevelObject): LevelObject {
  return {
    ...object,
    mobile: object.mobile ? { ...object.mobile } : undefined,
    sourceSpell: object.sourceSpell ? { ...object.sourceSpell } : undefined,
    sourceDamageTrap: object.sourceDamageTrap ? { ...object.sourceDamageTrap } : undefined,
  };
}

export function snapshotLevel(level: Level, removedObjectIndices: readonly number[]): LevelSnapshot {
  return {
    index: level.index,
    tiles: level.tiles.map((tile) => ({ ...tile })),
    objects: level.objects.map(cloneObject),
    automap: [...level.automap],
    mapNotes: level.mapNotes.map((note) => ({ ...note })),
    removedObjectIndices: [...removedObjectIndices],
    objectTable: level.objectTable.map((object) => object ? cloneObject(object) : null),
    freeMobileObjectIndices: [...(level.freeMobileObjectIndices ?? [])],
    freeStaticObjectIndices: [...(level.freeStaticObjectIndices ?? [])],
  };
}

export function restoreLevel(level: Level, snapshot: LevelSnapshot): void {
  if (snapshot.index !== level.index || snapshot.tiles.length !== level.tiles.length) {
    throw new Error(`Save level ${snapshot.index + 1} does not match loaded level ${level.index + 1}`);
  }
  level.tiles = snapshot.tiles.map((tile) => ({ ...tile }));
  const sourceTable = snapshot.objectTable
    ? snapshot.objectTable.map((object) => object ? cloneObject(object) : undefined)
    : level.objectTable.map((object) => object ? cloneObject(object) : undefined);
  for (const savedObject of snapshot.objects) {
    if (savedObject.listIndex > 0 && savedObject.listIndex < sourceTable.length) {
      sourceTable[savedObject.listIndex] = cloneObject(savedObject);
    }
  }
  level.objectTable = sourceTable;
  if (snapshot.freeMobileObjectIndices) {
    level.freeMobileObjectIndices = [...snapshot.freeMobileObjectIndices];
  }
  if (snapshot.freeStaticObjectIndices) {
    level.freeStaticObjectIndices = [...snapshot.freeStaticObjectIndices];
  }
  level.objects = snapshot.objects.map((savedObject) => {
    if (savedObject.listIndex > 0) {
      const tableObject = level.objectTable[savedObject.listIndex];
      if (tableObject) return tableObject;
    }
    return cloneObject(savedObject);
  });
  level.automap = Uint8Array.from(snapshot.automap);
  level.mapNotes = snapshot.mapNotes.map((note) => ({ ...note }));
}

export function restoreActivationState(state: ActivationState, save: BrowserSaveGame): void {
  state.variables.fill(0);
  state.variables.set(save.activationVariables.slice(0, state.variables.length));
  state.bitVariables.clear();
  for (const variable of save.activationBitVariables) state.bitVariables.add(variable);
}

export function parseBrowserSave(raw: string | null): BrowserSaveGame | undefined {
  if (!raw) return undefined;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1) return undefined;
  return parsed as BrowserSaveGame;
}
