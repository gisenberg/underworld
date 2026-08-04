export const MAP_SIZE = 64;
export const CEILING_HEIGHT = 128;
export const HEIGHT_SCALE = 1 / 32;

export enum TileType {
  Solid = 0,
  Open = 1,
  DiagonalSE = 2,
  DiagonalSW = 3,
  DiagonalNE = 4,
  DiagonalNW = 5,
  SlopeN = 6,
  SlopeS = 7,
  SlopeE = 8,
  SlopeW = 9,
}

export interface Tile {
  type: TileType;
  floorHeight: number;
  wallTexture: number;
  floorTexture: number;
  ceilingTexture: number;
  objectList: number;
  magicDisabled: boolean;
  doorPresent: boolean;
  specialLight: boolean;
  terrainType: number;
  isWater: boolean;
  isLava: boolean;
}

export interface Level {
  index: number;
  tiles: Tile[];
  objects: LevelObject[];
  objectTable: Array<LevelObject | undefined>;
  freeMobileObjectIndices?: number[];
  freeStaticObjectIndices?: number[];
  wallTextureMap: number[];
  floorTextureMap: number[];
  doorTextureMap: number[];
  terrainTypes?: number[];
  automap: Uint8Array;
  mapNotes: Array<{ text: string; x: number; y: number }>;
}

export interface LevelObject {
  listIndex: number;
  itemId: number;
  flags: number;
  enchanted: boolean;
  doorDirection: boolean;
  tileX: number;
  tileY: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  next: number;
  owner: number;
  specialLink: number;
  quality: number;
  hidden: boolean;
  quantityFlag: boolean;
  sourceSpell?: {
    encodedLink: number;
    flags: number;
    charges?: number;
    linkedObjectIndex?: number;
  };
  sourceDamageTrap?: {
    damage: number;
    poison: boolean;
    linkedObjectIndex: number;
  };
  mobile?: MobileObjectState;
}

export function allocateLevelObjectIndex(level: Level, mobile: boolean): number | undefined {
  const start = mobile ? 1 : 0x100;
  const end = mobile ? 0x100 : 0x400;
  const freeIndices = mobile ? level.freeMobileObjectIndices : level.freeStaticObjectIndices;
  if (freeIndices) {
    while (freeIndices.length > 0) {
      const index = freeIndices.pop()!;
      if (index >= start && index < end) return index;
    }
    return undefined;
  }
  for (let index = start; index < end; index += 1) {
    if (level.objectTable[index] === undefined) return index;
  }
  return undefined;
}

export function registerLevelObject(level: Level, object: LevelObject, inWorld: boolean): void {
  if (object.listIndex > 0 && object.listIndex < level.objectTable.length) {
    const freeIndices = object.listIndex < 0x100
      ? level.freeMobileObjectIndices
      : level.freeStaticObjectIndices;
    const freeIndex = freeIndices?.indexOf(object.listIndex) ?? -1;
    if (freeIndex >= 0) freeIndices!.splice(freeIndex, 1);
    level.objectTable[object.listIndex] = object;
  }
  if (inWorld && !level.objects.includes(object)) level.objects.push(object);
}

function objectOwnsLinkedList(object: LevelObject): boolean {
  return !object.quantityFlag ||
    (object.itemId >= 0x180 && object.itemId <= 0x190) ||
    (object.itemId >= 0x1a0 && object.itemId <= 0x1a6);
}

export function isLevelObjectAllocated(level: Level, listIndex: number): boolean {
  if (listIndex <= 0 || listIndex >= level.objectTable.length) return false;
  const freeIndices = listIndex < 0x100
    ? level.freeMobileObjectIndices
    : level.freeStaticObjectIndices;
  return !freeIndices?.includes(listIndex) && level.objectTable[listIndex] !== undefined;
}

export function unlinkLevelObject(level: Level, object: LevelObject): boolean {
  const listIndex = object.listIndex;
  if (listIndex <= 0 || listIndex >= level.objectTable.length) return false;
  let unlinked = false;
  const replacement = object.next;
  for (const tile of level.tiles) {
    if (tile.objectList !== listIndex) continue;
    tile.objectList = replacement;
    unlinked = true;
  }
  for (const candidate of level.objectTable) {
    if (!candidate || candidate === object) continue;
    if (!isLevelObjectAllocated(level, candidate.listIndex)) continue;
    if (candidate.next === listIndex) {
      candidate.next = replacement;
      unlinked = true;
    }
    if (objectOwnsLinkedList(candidate) && candidate.specialLink === listIndex) {
      candidate.specialLink = replacement;
      unlinked = true;
    }
  }
  object.next = 0;
  return unlinked;
}

export function linkLevelObjectToTile(level: Level, object: LevelObject): boolean {
  if (object.listIndex <= 0 || level.objectTable[object.listIndex] !== object) return false;
  const tile = object.tileX >= 0 && object.tileX < MAP_SIZE && object.tileY >= 0 && object.tileY < MAP_SIZE
    ? level.tiles[object.tileY * MAP_SIZE + object.tileX]
    : undefined;
  if (!tile) return false;
  unlinkLevelObject(level, object);
  object.next = tile.objectList;
  tile.objectList = object.listIndex;
  return true;
}

export function releaseLevelObject(level: Level, object: LevelObject): void {
  const listIndex = object.listIndex;
  unlinkLevelObject(level, object);
  if (listIndex > 0 && level.objectTable[listIndex] === object) {
    level.objectTable[listIndex] = undefined;
    const freeIndices = listIndex < 0x100 ? level.freeMobileObjectIndices : level.freeStaticObjectIndices;
    if (freeIndices && !freeIndices.includes(listIndex)) freeIndices.push(listIndex);
  }
  const index = level.objects.indexOf(object);
  if (index >= 0) level.objects.splice(index, 1);
}

export interface MobileObjectState {
  hitPoints: number;
  projectileHeading?: number;
  nextFrame?: number;
  tileState?: number;
  active?: boolean;
  goal: number;
  goalTarget: number;
  animationFrame?: number;
  level: number;
  targetZHeight: number;
  targetX: number;
  targetY: number;
  swingChargeIndex: number;
  spawnedCritter: boolean;
  statusFlag0200?: boolean;
  powerful: boolean;
  statusFlag0800?: boolean;
  talkedTo: boolean;
  lootSpawned?: boolean;
  attitude: number;
  allied?: boolean;
  projectileSourceId?: number;
  projectileSpeed?: number;
  projectilePitch?: number;
  animation?: number;
  homeX: number;
  homeY: number;
  npcHeading: number;
  hunger: number;
  whoAmI: number;
  specialDeathState?: number;
}

export interface GraphicFrame {
  width: number;
  height: number;
  pixels: Uint8Array;
}

export interface TextureArchive {
  resolution: number;
  textures: Uint8Array[];
}

const UW1_PANEL_SIZES = [
  [83, 114],
  [83, 114],
  [83, 114],
  [6, 60],
] as const;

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

export function parsePalette(bytes: Uint8Array, paletteIndex = 0): Uint8Array {
  const paletteOffset = paletteIndex * 256 * 3;
  ensureRange(bytes, paletteOffset, 256 * 3, `palette ${paletteIndex}`);
  const colors = new Uint8Array(256 * 4);

  for (let index = 0; index < 256; index += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const sixBit = bytes[paletteOffset + index * 3 + channel]!;
      colors[index * 4 + channel] = sixBit << 2 | sixBit >> 4;
    }
    colors[index * 4 + 3] = index === 0 ? 0 : 255;
  }

  return colors;
}

export function expandIndexedPixels(indices: Uint8Array, palette: Uint8Array): Uint8Array {
  if (palette.byteLength !== 256 * 4) {
    throw new RangeError("An expanded palette must contain 256 RGBA colors");
  }

  const pixels = new Uint8Array(indices.byteLength * 4);
  for (let index = 0; index < indices.byteLength; index += 1) {
    const color = indices[index]! * 4;
    pixels.set(palette.subarray(color, color + 4), index * 4);
  }
  return pixels;
}

export function parseTextureArchive(bytes: Uint8Array): TextureArchive {
  ensureRange(bytes, 0, 4, "texture archive header");
  if (bytes[0] !== 2) {
    throw new Error(`Unsupported texture archive type ${bytes[0]}`);
  }

  const resolution = bytes[1]!;
  const textureCount = uint16(bytes, 2);
  const directoryEnd = 4 + textureCount * 4;
  ensureRange(bytes, 4, textureCount * 4, "texture offset directory");
  const pixelCount = resolution * resolution;
  const textures: Uint8Array[] = [];

  for (let index = 0; index < textureCount; index += 1) {
    const offset = uint32(bytes, 4 + index * 4);
    if (offset < directoryEnd || offset + pixelCount > bytes.byteLength) {
      throw new Error(`Texture ${index} has invalid offset ${offset}`);
    }
    textures.push(bytes.slice(offset, offset + pixelCount));
  }

  return { resolution, textures };
}

class WordReader {
  private position = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly wordSize: number,
    private readonly wordLimit: number,
  ) {}

  get wordsRead(): number {
    return this.position;
  }

  read(): number {
    if (this.position >= this.wordLimit) {
      throw new RangeError("Compressed bitmap ended before its pixels were decoded");
    }
    const bitPosition = this.position * this.wordSize;
    const bytePosition = Math.floor(bitPosition / 8);
    const bitOffset = bitPosition % 8;
    let value = (this.bytes[bytePosition]! << 8) | (this.bytes[bytePosition + 1] ?? 0);
    value = (value << bitOffset) & 0xffff;
    this.position += 1;
    return value >> (16 - this.wordSize);
  }
}

export function decodeRleWords(
  encoded: Uint8Array,
  wordCount: number,
  pixelCount: number,
  auxiliaryPalette: Uint8Array,
  wordSize = 4,
): Uint8Array {
  if (wordSize < 1 || wordSize > 8) throw new RangeError(`Unsupported RLE word size ${wordSize}`);
  const reader = new WordReader(encoded, wordSize, wordCount);
  const output = new Uint8Array(pixelCount);
  let outputPosition = 0;
  let stage = 0;
  let count = 0;
  let record = 0;
  let repeatCount = 0;

  while (reader.wordsRead < wordCount && outputPosition < pixelCount) {
    const word = reader.read();
    if (stage < 6) {
      if (stage === 0) {
        if (word === 0) stage = 1;
        else {
          count = word;
          stage = 6;
        }
      } else if (stage === 1) {
        count = word;
        stage = 2;
      } else if (stage === 2) {
        count = (count << 4) | word;
        stage = count === 0 ? 3 : 6;
      } else {
        count = (count << 4) | word;
        stage += 1;
      }
    }
    if (stage < 6) continue;

    if (record === 0) {
      if (count === 1) record = 3;
      else if (count === 2) record = 2;
      else {
        record = 1;
        continue;
      }
    } else if (record === 1) {
      const color = auxiliaryPalette[word] ?? 0;
      output.fill(color, outputPosition, Math.min(outputPosition + count, pixelCount));
      outputPosition = Math.min(outputPosition + count, pixelCount);
      if (repeatCount === 0) record = 3;
      else {
        repeatCount -= 1;
        record = 0;
      }
    } else if (record === 2) {
      repeatCount = count - 1;
      record = 0;
    } else if (record === 3) {
      record = 4;
      continue;
    } else {
      output[outputPosition++] = auxiliaryPalette[word] ?? 0;
      count -= 1;
      if (count === 0) record = 0;
      else continue;
    }

    stage = 0;
  }

  return output;
}

export function parseGraphicArchive(bytes: Uint8Array, auxiliaryPalettes: Uint8Array): Array<GraphicFrame | null> {
  ensureRange(bytes, 0, 3, "graphic archive header");
  if (bytes[0] !== 1) {
    throw new Error(`Unsupported graphic archive type ${bytes[0]}`);
  }
  if (auxiliaryPalettes.byteLength < 32 * 16) {
    throw new RangeError("ALLPALS.DAT must provide 32 auxiliary palettes");
  }

  const frameCount = uint16(bytes, 1);
  ensureRange(bytes, 3, frameCount * 4, "graphic archive directory");
  const offsets = Array.from({ length: frameCount }, (_, index) => uint32(bytes, 3 + index * 4));

  return offsets.map((offset, index) => {
    if (offset >= bytes.byteLength) return null;
    ensureRange(bytes, offset, 5, `graphic frame ${index}`);
    const type = bytes[offset]!;
    const width = bytes[offset + 1]!;
    const height = bytes[offset + 2]!;
    const pixelCount = width * height;
    let pixels: Uint8Array;

    if (type === 0x04) {
      const dataLength = uint16(bytes, offset + 3);
      ensureRange(bytes, offset + 5, dataLength, `graphic frame ${index} pixels`);
      pixels = new Uint8Array(pixelCount);
      pixels.set(bytes.subarray(offset + 5, offset + 5 + Math.min(dataLength, pixelCount)));
    } else if (type === 0x08 || type === 0x0a) {
      ensureRange(bytes, offset, 6, `graphic frame ${index} 4-bit header`);
      const auxiliaryIndex = Math.min(bytes[offset + 3]!, 31);
      const auxiliaryPalette = auxiliaryPalettes.subarray(auxiliaryIndex * 16, auxiliaryIndex * 16 + 16);
      const dataLength = uint16(bytes, offset + 4);
      if (type === 0x08) {
        const byteLength = Math.ceil(dataLength / 2);
        ensureRange(bytes, offset + 6, byteLength, `graphic frame ${index} RLE data`);
        pixels = decodeRleWords(bytes.subarray(offset + 6, offset + 6 + byteLength), dataLength, pixelCount, auxiliaryPalette);
      } else {
        ensureRange(bytes, offset + 6, dataLength, `graphic frame ${index} packed pixels`);
        pixels = new Uint8Array(pixelCount);
        let outputPosition = 0;
        for (let byteIndex = 0; byteIndex < dataLength && outputPosition < pixelCount; byteIndex += 1) {
          const packed = bytes[offset + 6 + byteIndex]!;
          pixels[outputPosition++] = auxiliaryPalette[packed >> 4]!;
          if (outputPosition < pixelCount) pixels[outputPosition++] = auxiliaryPalette[packed & 0x0f]!;
        }
      }
    } else {
      throw new Error(`Graphic frame ${index} uses unsupported bitmap type ${type}`);
    }

    return { width, height, pixels };
  });
}

export function parsePanelArchive(bytes: Uint8Array): GraphicFrame[] {
  ensureRange(bytes, 0, 3, "panel archive header");
  if (bytes[0] !== 1) throw new Error(`Unsupported panel archive type ${bytes[0]}`);
  const frameCount = uint16(bytes, 1);
  if (frameCount !== UW1_PANEL_SIZES.length) {
    throw new Error(`PANELS.GR has ${frameCount} frames instead of ${UW1_PANEL_SIZES.length}`);
  }
  ensureRange(bytes, 3, (frameCount + 1) * 4, "panel archive directory");
  const offsets = Array.from({ length: frameCount + 1 }, (_, index) => uint32(bytes, 3 + index * 4));
  const directoryEnd = 3 + (frameCount + 1) * 4;
  if (offsets[0] !== directoryEnd || offsets.at(-1) !== bytes.byteLength) {
    throw new Error("PANELS.GR has an invalid offset directory");
  }

  return UW1_PANEL_SIZES.map(([width, height], index): GraphicFrame => {
    const offset = offsets[index]!;
    const end = offsets[index + 1]!;
    const pixelCount = width * height;
    if (end - offset !== pixelCount) {
      throw new Error(`Panel frame ${index} has ${end - offset} pixels instead of ${pixelCount}`);
    }
    ensureRange(bytes, offset, pixelCount, `panel frame ${index} pixels`);
    return { width, height, pixels: bytes.slice(offset, end) };
  });
}

export function parseWeaponGraphicArchive(
  bytes: Uint8Array,
  positions: Uint8Array,
  colourMaps: Uint8Array,
  colourMapIndex = 0,
): GraphicFrame[] {
  ensureRange(bytes, 0, 3, "weapon graphic archive header");
  if (bytes[0] !== 1) throw new Error(`Unsupported weapon graphic archive type ${bytes[0]}`);
  const frameCount = uint16(bytes, 1);
  if (frameCount !== 224) throw new Error(`WEAPONS.GR has ${frameCount} frames instead of 224`);
  ensureRange(bytes, 3, frameCount * 4, "weapon graphic archive directory");
  ensureRange(positions, 0, 8 * 56, "WEAPONS.DAT positions");
  ensureRange(colourMaps, colourMapIndex * 16, 16, "WEAPONS.CM colour map");
  const colourMap = colourMaps.subarray(colourMapIndex * 16, colourMapIndex * 16 + 16);

  return Array.from({ length: frameCount }, (_, index): GraphicFrame => {
    const offset = uint32(bytes, 3 + index * 4);
    ensureRange(bytes, offset, 6, `weapon graphic frame ${index}`);
    if (bytes[offset] !== 0x08) {
      throw new Error(`Weapon graphic frame ${index} uses unsupported bitmap type ${bytes[offset]}`);
    }
    const sourceWidth = bytes[offset + 1]!;
    const sourceHeight = bytes[offset + 2]!;
    const nibbleCount = uint16(bytes, offset + 4);
    const packedLength = Math.ceil(nibbleCount / 2);
    ensureRange(bytes, offset + 6, packedLength, `weapon graphic frame ${index} RLE data`);
    const source = decodeRleWords(
      bytes.subarray(offset + 6, offset + 6 + packedLength),
      nibbleCount,
      sourceWidth * sourceHeight,
      colourMap,
    );
    const groupOffset = Math.floor(index / 28) * 56;
    const groupIndex = index % 28;
    const cornerX = positions[groupOffset + groupIndex]!;
    const cornerY = positions[groupOffset + 28 + groupIndex]!;
    const destination = new Uint8Array(172 * 112);
    const top = 112 - cornerY;
    for (let y = 0; y < sourceHeight; y += 1) {
      const destinationY = top + y;
      if (destinationY < 0 || destinationY >= 112) continue;
      for (let x = 0; x < sourceWidth; x += 1) {
        const destinationX = cornerX + x;
        if (destinationX < 0 || destinationX >= 172) continue;
        destination[destinationY * 172 + destinationX] = source[y * sourceWidth + x]!;
      }
    }
    return { width: 172, height: 112, pixels: destination };
  });
}

export function parseArchiveBlocks(bytes: Uint8Array): Uint8Array[] {
  const blockCount = uint16(bytes, 0);
  ensureRange(bytes, 2, blockCount * 4, "archive block directory");
  const offsets = Array.from({ length: blockCount }, (_, index) => uint32(bytes, 2 + index * 4));

  return offsets.map((offset, index) => {
    if (offset === 0) {
      return new Uint8Array();
    }
    if (offset < 2 + blockCount * 4 || offset >= bytes.byteLength) {
      throw new Error(`Archive block ${index} has invalid offset ${offset}`);
    }

    let end = bytes.byteLength;
    for (let next = index + 1; next < offsets.length; next += 1) {
      const nextOffset = offsets[next]!;
      if (nextOffset > offset) {
        end = nextOffset;
        break;
      }
    }
    return bytes.slice(offset, end);
  });
}

export function parseTerrainTypes(bytes: Uint8Array): number[] {
  if (bytes.byteLength !== 1024) throw new Error(`TERRAIN.DAT has ${bytes.byteLength} bytes instead of 1024`);
  return Array.from({ length: 52 }, (_, index) => uint16(bytes, 0x200 + index * 2));
}

export function parseLevel(
  archiveBytes: Uint8Array,
  levelIndex: number,
  terrainTypes: readonly number[] = [],
): Level {
  if (!Number.isInteger(levelIndex) || levelIndex < 0 || levelIndex >= 9) {
    throw new RangeError(`Ultima Underworld I level index ${levelIndex} is outside 0 through 8`);
  }

  const blocks = parseArchiveBlocks(archiveBytes);
  const mapBlock = blocks[levelIndex];
  const textureBlock = blocks[18 + levelIndex];
  const automapBlock = blocks[27 + levelIndex];
  const noteBlock = blocks[36 + levelIndex];
  if (!mapBlock || mapBlock.byteLength < 0x7c06) {
    throw new Error(`Level ${levelIndex} tilemap block is missing or truncated`);
  }
  if (!textureBlock || textureBlock.byteLength < 122) {
    throw new Error(`Level ${levelIndex} texture mapping block is missing or truncated`);
  }

  const wallTextureMap = Array.from({ length: 48 }, (_, index) => uint16(textureBlock, index * 2));
  const floorTextureMap = Array.from({ length: 10 }, (_, index) => uint16(textureBlock, 96 + index * 2));
  const doorTextureMap = Array.from(textureBlock.slice(116, 122));
  const tiles: Tile[] = [];

  for (let index = 0; index < MAP_SIZE * MAP_SIZE; index += 1) {
    const properties = uint16(mapBlock, index * 4);
    const links = uint16(mapBlock, index * 4 + 2);
    const encodedFloorTexture = (properties >> 10) & 0x0f;
    const encodedWallTexture = links & 0x3f;
    const floorMapIndex = encodedFloorTexture < floorTextureMap.length ? encodedFloorTexture : 0;
    const wallMapIndex = encodedWallTexture < wallTextureMap.length ? encodedWallTexture : 0;

    const floorTexture = floorTextureMap[floorMapIndex]!;
    const terrainType = terrainTypes[floorTexture] ?? 0;
    tiles.push({
      type: (properties & 0x0f) <= TileType.SlopeW ? (properties & 0x0f) : TileType.Solid,
      floorHeight: ((properties >> 4) & 0x0f) << 3,
      wallTexture: wallTextureMap[wallMapIndex]!,
      floorTexture,
      ceilingTexture: floorTextureMap[9]!,
      objectList: (links >> 6) & 0x03ff,
      magicDisabled: (properties & 0x4000) !== 0,
      doorPresent: (properties & 0x8000) !== 0,
      specialLight: (properties & 0x0100) !== 0,
      terrainType,
      isWater: [0x10, 0x40, 72, 80, 88, 96].includes(terrainType),
      isLava: terrainType === 0x20 || terrainType === 0x80,
    });
  }

  const objectTable: Array<LevelObject | undefined> = new Array(0x400);
  for (let listIndex = 1; listIndex < 0x400; listIndex += 1) {
    const offset = listIndex < 0x100 ? 0x4000 + listIndex * 27 : 0x5b00 + (listIndex - 0x100) * 8;
    const identity = uint16(mapBlock, offset);
    const position = uint16(mapBlock, offset + 2);
    const chain = uint16(mapBlock, offset + 4);
    const special = uint16(mapBlock, offset + 6);
    const object: LevelObject = {
      listIndex,
      itemId: identity & 0x01ff,
      flags: (identity >> 9) & 0x07,
      enchanted: (identity & 0x1000) !== 0,
      doorDirection: (identity & 0x2000) !== 0,
      x: (position >> 13) & 0x07,
      y: (position >> 10) & 0x07,
      z: position & 0x7f,
      heading: (position >> 7) & 0x07,
      next: (chain >> 6) & 0x03ff,
      quality: chain & 0x3f,
      owner: special & 0x3f,
      specialLink: (special >> 6) & 0x03ff,
      hidden: (identity & 0x4000) !== 0,
      quantityFlag: (identity & 0x8000) !== 0,
      tileX: -1,
      tileY: -1,
    };
    if (listIndex < 0x100) {
      const goal = uint16(mapBlock, offset + 0x0b);
      const status = uint16(mapBlock, offset + 0x0d);
      const target = uint16(mapBlock, offset + 0x0f);
      const home = uint16(mapBlock, offset + 0x16);
      object.mobile = {
        hitPoints: mapBlock[offset + 0x08]!,
        projectileHeading: mapBlock[offset + 0x09]!,
        nextFrame: mapBlock[offset + 0x0a]! & 0x0f,
        tileState: (mapBlock[offset + 0x0a]! >> 4) & 0x07,
        active: (mapBlock[offset + 0x0a]! & 0x80) !== 0,
        goal: goal & 0x0f,
        goalTarget: (goal >> 4) & 0xff,
        animationFrame: goal >> 12,
        level: status & 0x0f,
        targetZHeight: (status >> 4) & 0x0f,
        targetX: target & 0x3f,
        targetY: (target >> 6) & 0x3f,
        swingChargeIndex: (target >> 12) & 0x0f,
        spawnedCritter: (status & 0x0100) !== 0,
        statusFlag0200: (status & 0x0200) !== 0,
        powerful: (status & 0x0400) !== 0,
        statusFlag0800: (status & 0x0800) !== 0,
        talkedTo: (status & 0x2000) !== 0,
        lootSpawned: (status & 0x1000) !== 0,
        attitude: (status >> 14) & 0x03,
        projectileSourceId: mapBlock[offset + 0x12]!,
        projectileSpeed: mapBlock[offset + 0x14]! & 0x07,
        projectilePitch: mapBlock[offset + 0x14]! >> 3,
        animation: mapBlock[offset + 0x15]! & 0x3f,
        homeX: (home >> 10) & 0x3f,
        homeY: (home >> 4) & 0x3f,
        npcHeading: mapBlock[offset + 0x18]! & 0x1f,
        hunger: mapBlock[offset + 0x19]!,
        whoAmI: mapBlock[offset + 0x1a]!,
        specialDeathState: (mapBlock[offset + 0x0a]! >> 4) & 0x07,
      };
    }
    objectTable[listIndex] = object;
  }

  const objects: LevelObject[] = [];
  const visited = new Set<number>();
  for (let tileY = 0; tileY < MAP_SIZE; tileY += 1) {
    for (let tileX = 0; tileX < MAP_SIZE; tileX += 1) {
      let listIndex = tiles[tileY * MAP_SIZE + tileX]!.objectList;
      const chainVisited = new Set<number>();
      while (listIndex !== 0 && listIndex < objectTable.length && !chainVisited.has(listIndex)) {
        chainVisited.add(listIndex);
        const object = objectTable[listIndex];
        if (!object) break;
        if (!visited.has(listIndex)) {
          object.tileX = tileX;
          object.tileY = tileY;
          objects.push(object);
          visited.add(listIndex);
        }
        listIndex = object.next;
      }
    }
  }

  const mobileFreeCount = uint16(mapBlock, 0x7c02);
  const staticFreeCount = uint16(mapBlock, 0x7c04);
  ensureRange(mapBlock, 0x7300, mobileFreeCount * 2, `level ${levelIndex} mobile object free list`);
  ensureRange(mapBlock, 0x74fc, staticFreeCount * 2, `level ${levelIndex} static object free list`);
  const freeMobileObjectIndices = Array.from({ length: mobileFreeCount }, (_, index) =>
    uint16(mapBlock, 0x7300 + index * 2),
  );
  const freeStaticObjectIndices = Array.from({ length: staticFreeCount }, (_, index) =>
    uint16(mapBlock, 0x74fc + index * 2),
  );
  const automap = automapBlock && automapBlock.byteLength >= MAP_SIZE * MAP_SIZE
    ? automapBlock.slice(0, MAP_SIZE * MAP_SIZE)
    : new Uint8Array(MAP_SIZE * MAP_SIZE).fill(0xff);
  const mapNotes: Array<{ text: string; x: number; y: number }> = [];
  if (noteBlock && noteBlock.byteLength > 0) {
    if (noteBlock.byteLength % 54 !== 0) {
      throw new Error(`Level ${levelIndex} map-note block has invalid length ${noteBlock.byteLength}`);
    }
    for (let offset = 0; offset < noteBlock.byteLength; offset += 54) {
      const terminator = noteBlock.indexOf(0, offset);
      const end = terminator >= offset && terminator < offset + 50 ? terminator : offset + 50;
      const text = String.fromCharCode(...noteBlock.slice(offset, end));
      if (!text) continue;
      mapNotes.push({
        text,
        x: uint16(noteBlock, offset + 50),
        y: 200 - uint16(noteBlock, offset + 52),
      });
    }
  }

  return {
    index: levelIndex,
    tiles,
    objects,
    objectTable,
    freeMobileObjectIndices,
    freeStaticObjectIndices,
    wallTextureMap,
    floorTextureMap,
    doorTextureMap,
    terrainTypes: [...terrainTypes],
    automap,
    mapNotes,
  };
}

export function tileAt(level: Level, x: number, y: number): Tile | undefined {
  if (x < 0 || y < 0 || x >= MAP_SIZE || y >= MAP_SIZE) {
    return undefined;
  }
  return level.tiles[y * MAP_SIZE + x];
}

export function isPointOpen(tile: Tile, localX: number, localY: number): boolean {
  switch (tile.type) {
    case TileType.Solid:
      return false;
    case TileType.DiagonalSE:
      return localX - localY >= 0;
    case TileType.DiagonalSW:
      return localX + localY <= 1;
    case TileType.DiagonalNW:
      return localX - localY <= 0;
    case TileType.DiagonalNE:
      return localX + localY >= 1;
    default:
      return true;
  }
}

export function floorHeightAt(tile: Tile, localX: number, localY: number): number {
  switch (tile.type) {
    case TileType.SlopeN:
      return tile.floorHeight + 8 * localY;
    case TileType.SlopeS:
      return tile.floorHeight + 8 * (1 - localY);
    case TileType.SlopeE:
      return tile.floorHeight + 8 * localX;
    case TileType.SlopeW:
      return tile.floorHeight + 8 * (1 - localX);
    default:
      return tile.floorHeight;
  }
}
