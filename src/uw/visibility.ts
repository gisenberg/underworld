import { MAP_SIZE, TileType, isPointOpen, type Level, type Tile } from "./formats";
import type { ShadeProfile } from "./lighting";

const SHADE_WIDTH = 33;
const SHADE_DEPTH = 17;
const SHADE_STRIDE = SHADE_WIDTH * 2;
const SHADE_CENTRE = 16;

const LATERAL_TILE_STEP = [1, -MAP_SIZE, -1, MAP_SIZE] as const;
const FORWARD_TILE_STEP = [MAP_SIZE, 1, -MAP_SIZE, -1] as const;
const CARDINAL_HEADINGS = [0, 0x4000, -0x8000, -0x4000] as const;
const TILE_ROTATION = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 0, 0, 0, 0, 0,
  0, 1, 4, 2, 5, 3, 9, 8, 6, 7, 0, 0, 0, 0, 0, 0,
  0, 1, 5, 4, 3, 2, 7, 6, 9, 8, 0, 0, 0, 0, 0, 0,
  0, 1, 3, 5, 2, 4, 8, 9, 7, 6, 0, 0, 0, 0, 0, 0,
] as const;
const VISIBILITY_FLAGS = [
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0xb8, 0x98, 0xb0, 0x98, 0xb0, 0x98, 0xb0,
  0xe4, 0xc4, 0xe4, 0xc4, 0xe0, 0xc4, 0xe4,
  0xcd, 0xcd, 0xc5, 0xc9, 0xc5, 0xcd, 0xc5,
  0xd6, 0xd2, 0x00, 0xd6, 0x00, 0xd6, 0x00,
  0xd7, 0x00, 0xd3, 0x00, 0xd7, 0x00, 0xd7,
  0xbc, 0x9c, 0xb4, 0x9c, 0xb4, 0x9c, 0xb4,
  0xbd, 0x9d, 0xb5, 0x9d, 0xb5, 0x9d, 0xb5,
  0xbe, 0x9e, 0xb6, 0x9e, 0xb6, 0x9e, 0xb6,
  0xbf, 0x9f, 0xb7, 0x9f, 0xb7, 0x9f, 0xb7,
] as const;
const TILE_WALL_FLAGS = [0x1e, 0x00, 0x13, 0x15, 0x0b, 0x0d, 0x20, 0x20, 0x20, 0x20] as const;
const TERRAIN_FACE_MASKS = [
  [0, 0x08, 0x20, 0x10, 0x00],
  [0, 0x00, 0x10, 0x08, 0x20],
  [0, 0x20, 0x08, 0x00, 0x10],
  [0, 0x10, 0x00, 0x20, 0x08],
] as const;
const SOURCE_CARDINAL_BOUNDARY_OVERLAP = Math.PI * 0x40 / 0x8000;

interface VisionParameters {
  next: number;
  fovX: number;
  fovY: number;
  lateral: number;
  cameraX: number;
  distance: number;
  cameraY: number;
  tileIndex: number;
  shadePointer: number;
  endShadePointer: number;
}

interface MutableReference {
  get(): number;
  set(value: number): void;
}

export interface SourceVisibilityResult {
  visibleTiles: Uint8Array;
  tileFlags: Uint8Array;
  tileShades: Uint8Array;
  shadeData: Uint8Array;
  cardinal: number;
  distance: number;
  projectionOverlap?: boolean;
}

function signed16(value: number): number {
  const wrapped = value & 0xffff;
  return wrapped & 0x8000 ? wrapped - 0x10000 : wrapped;
}

function signed8(value: number): number {
  const wrapped = value & 0xff;
  return wrapped & 0x80 ? wrapped - 0x100 : wrapped;
}

function byte(value: number): number {
  return value & 0xff;
}

function divide(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return Math.trunc(numerator / denominator);
}

function headingVector(heading: number): readonly [number, number] {
  const unsigned = heading & 0xffff;
  const tableIndex = unsigned >>> 8;
  const fraction = unsigned & 0xff;
  const sample = (index: number): number => Math.round(Math.sin(index * Math.PI / 128) * 0x7fff);
  const interpolate = (index: number): number => {
    const start = sample(index);
    return signed16(start + ((sample(index + 1) - start) * fraction >> 8));
  };
  return [interpolate(tableIndex), interpolate(tableIndex + 64)];
}

function rotatedTileType(tile: Tile, cardinal: number): number {
  return TILE_ROTATION[(cardinal << 4) + tile.type] ?? TileType.Solid;
}

function tileAtIndex(level: Level, index: number): Tile {
  if (index < 0 || index >= MAP_SIZE * MAP_SIZE) {
    return {
      type: TileType.Solid,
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
    };
  }
  return level.tiles[index]!;
}

function sourceFloorHeight(tile: Tile): number {
  return tile.floorHeight >> 3 & 0x0f;
}

function initialiseShadeData(profile: ShadeProfile): Uint8Array {
  const output = new Uint8Array(SHADE_DEPTH * SHADE_STRIDE);
  const squareRoot = (value: number): number => {
    if (value <= 0) return 0;
    let estimate = value < 0x100 ? 4 : value < 0x1_0000 ? 0x40 : 0x400;
    for (let iteration = 0; iteration < 5; iteration += 1) {
      estimate = Math.floor((estimate + Math.floor(value / estimate)) / 2);
    }
    return estimate;
  };
  for (let distance = 0; distance < SHADE_DEPTH; distance += 1) {
    for (let column = 0; column < SHADE_WIDTH; column += 1) {
      const lateral = SHADE_CENTRE - column;
      const root = squareRoot(distance * distance + lateral * lateral);
      output[distance * SHADE_STRIDE + column * 2 + 1] = root > profile.viewingDistance
        ? 0x0f
        : profile.levels[Math.min(15, root)]!;
    }
  }
  return output;
}

export function sourceCameraYawRaw(cameraYaw: number): number {
  const scaled = -cameraYaw * 0x7fff / Math.PI;
  return signed16(Math.trunc(scaled + Math.sign(scaled) * 0.5));
}

export function sourceTerrainFaceVisible(flags: number, sourceFace: number, cardinal: number): boolean {
  if ((flags & 0x80) === 0) return false;
  const face = Math.trunc(sourceFace);
  if (face === 0) return true;
  if (face === 5) return (flags & 0x44) === 0x44;
  const mask = TERRAIN_FACE_MASKS[Math.trunc(cardinal) & 3]![face] ?? 0;
  return mask !== 0 && (flags & mask) !== 0;
}

export function sourceTerrainRemapFaceFlags(
  flags: number,
  sourceCardinal: number,
  targetCardinal: number,
): number {
  if ((flags & 0x80) === 0) return 0;
  let remapped = 0x80;
  for (let face = 1; face <= 4; face += 1) {
    if (!sourceTerrainFaceVisible(flags, face, sourceCardinal)) continue;
    remapped |= TERRAIN_FACE_MASKS[Math.trunc(targetCardinal) & 3]![face]!;
  }
  if (sourceTerrainFaceVisible(flags, 5, sourceCardinal)) remapped |= 0x44;
  return remapped;
}

export function sourceTileVisibility(
  level: Level,
  profile: ShadeProfile,
  cameraWorldX: number,
  cameraMapY: number,
  cameraYaw: number,
): SourceVisibilityResult {
  const playerTileX = Math.floor(cameraWorldX);
  const playerTileY = Math.floor(cameraMapY);
  const playerTileIndex = playerTileY * MAP_SIZE + playerTileX;
  const shadeData = initialiseShadeData(profile);
  const visibleTiles = new Uint8Array(MAP_SIZE * MAP_SIZE);
  const tileFlags = new Uint8Array(MAP_SIZE * MAP_SIZE);
  const tileShades = new Uint8Array(MAP_SIZE * MAP_SIZE);
  tileShades.fill(0x0f);
  const yawRaw = sourceCameraYawRaw(cameraYaw);
  const cardinal = ((1 + (yawRaw >> 13) & 7) >> 1) & 3;
  const lateralStep = LATERAL_TILE_STEP[cardinal]!;
  const forwardStep = FORWARD_TILE_STEP[cardinal]!;
  let localX = Math.round((cameraWorldX - playerTileX) * 0x100) & 0xff;
  let localY = Math.round((cameraMapY - playerTileY) * 0x100) & 0xff;
  if (cardinal === 1) [localX, localY] = [0xff - localY, localX];
  if (cardinal === 2) [localX, localY] = [0xff - localX, 0xff - localY];
  if (cardinal === 3) [localX, localY] = [localY, 0xff - localX];
  const losX = localX;
  const losY = localY;
  const relativeYaw = signed16(yawRaw - CARDINAL_HEADINGS[cardinal]!);
  const visions: VisionParameters[] = Array.from({ length: 15 }, () => ({
    next: 0,
    fovX: 0,
    fovY: 0,
    lateral: 0,
    cameraX: 0,
    distance: 0,
    cameraY: 0,
    tileIndex: playerTileIndex,
    shadePointer: SHADE_CENTRE * 2,
    endShadePointer: SHADE_CENTRE * 2,
  }));
  let relatedVision = tileAtIndex(level, playerTileIndex).type === TileType.Solid ? 0x0f : 0;
  if (relatedVision !== 0x0f) {
    const left = visions[0]!;
    left.next = 0x81;
    left.cameraX = localX;
    left.cameraY = localY;
    const right = visions[1]!;
    right.next = 0x0f;
    right.cameraX = localX;
    right.cameraY = localY;
    const rightVector = headingVector(relativeYaw + 0x2040);
    right.fovX = rightVector[0] >> 4;
    right.fovY = rightVector[1] >> 4;
    const leftVector = headingVector(relativeYaw - 0x2040);
    left.fovX = leftVector[0] >> 4;
    left.fovY = leftVector[1] >> 4;
  }

  const nextPositive = (vision: VisionParameters): void => {
    vision.lateral = signed8(vision.lateral + 1);
    vision.tileIndex += lateralStep;
    vision.shadePointer += 2;
  };
  const nextNegative = (vision: VisionParameters): void => {
    vision.lateral = signed8(vision.lateral - 1);
    vision.tileIndex -= lateralStep;
    vision.shadePointer -= 2;
  };
  const testVisibilityNextTile = (
    vision: VisionParameters,
    direction: -1 | 0 | 1,
    argument: 0 | 8,
  ): boolean => {
    let shade = shadeData[vision.shadePointer + 1]! & 0x0f;
    const tile = tileAtIndex(level, vision.tileIndex);
    const orientedType = rotatedTileType(tile, cardinal);
    let lateralClass = 0;
    if (vision.lateral !== 0) {
      lateralClass = vision.lateral > 0 ? 2 : 1;
      if (Math.abs(vision.lateral) > Math.abs(vision.distance)) lateralClass += 2;
      if (Math.abs(vision.lateral) === Math.abs(vision.distance)) lateralClass += 4;
    }
    let flags = VISIBILITY_FLAGS[orientedType * 7 + lateralClass] ?? 0;
    if (flags === 0) {
      shadeData[vision.shadePointer] = 0;
      return false;
    }
    const adjustHeightBoundary = (
      mask: number,
      neighbourIndex: number,
      neighbourWallMask: number,
      neighbourSlope: number,
      currentSlope: number,
      shadeFlag: number,
    ): void => {
      if ((flags & mask) === 0) return;
      const neighbour = tileAtIndex(level, neighbourIndex);
      const neighbourType = rotatedTileType(neighbour, cardinal);
      if ((TILE_WALL_FLAGS[neighbourType]! & neighbourWallMask) !== 0) return;
      let neighbourHeight = sourceFloorHeight(neighbour);
      let currentHeight = sourceFloorHeight(tile);
      if ((TILE_WALL_FLAGS[neighbourType]! & 0x20) !== 0) neighbourHeight += 1;
      if (neighbourType === neighbourSlope) neighbourHeight -= 1;
      if (orientedType === currentSlope) currentHeight += 1;
      if (neighbourType === orientedType && orientedType !== TileType.Open) {
        currentHeight += 1;
      }
      if (neighbourHeight > currentHeight) shade += shadeFlag;
      else flags -= mask;
    };
    adjustHeightBoundary(0x10, vision.tileIndex + forwardStep, 0x08, 6, 6, 0x20);
    adjustHeightBoundary(0x20, vision.tileIndex + lateralStep, 0x02, 8, 8, 0x40);
    adjustHeightBoundary(0x08, vision.tileIndex - lateralStep, 0x04, 9, 9, 0x10);
    shadeData[vision.shadePointer] = flags;
    shadeData[vision.shadePointer + 1] = shade;
    if (direction === 0) return false;
    const forwardTile = tileAtIndex(level, vision.tileIndex + forwardStep);
    const forwardType = rotatedTileType(forwardTile, cardinal);
    const currentWallFlags = TILE_WALL_FLAGS[orientedType]!;
    const forwardMatches = (TILE_WALL_FLAGS[forwardType]! & 0x08) === argument;
    const expectedDiagonal = argument === 8 ? 0 : 0x10;
    if (!(
      forwardMatches && expectedDiagonal === (currentWallFlags & 0x10) ||
      (currentWallFlags & 1) !== 0 && (argument === 0 ? 0 : 0x10) === (currentWallFlags & 0x10)
    )) return false;
    if (direction === 1) {
      nextPositive(vision);
      vision.cameraX = 0;
    } else {
      nextNegative(vision);
      vision.cameraX = 0xff;
    }
    return true;
  };

  const testVisionIntoDarkness = (left: VisionParameters, right: VisionParameters): boolean => {
    left.distance = byte(left.distance + 1);
    if (left.distance > 0x10) return false;
    while ((shadeData[left.shadePointer + SHADE_STRIDE + 1]! & 0x0f) === 0x0f) {
      nextPositive(left);
      left.cameraX = 0;
      testVisibilityNextTile(left, 0, 0);
      if (left.lateral > right.lateral) return false;
    }
    if (
      left.distance > 1 ||
      Math.abs(left.cameraX - losX) + Math.abs(left.cameraY - losY) > 0x10
    ) {
      left.fovX = signed16((left.lateral << 8) + left.cameraX - losX);
      left.fovX = signed16(left.fovX - (2 + divide(Math.abs(left.fovX), 0x32)));
      left.fovY = signed16((left.distance << 8) - losY);
    }
    left.tileIndex += forwardStep;
    left.shadePointer += SHADE_STRIDE;
    left.cameraY = 0;
    right.distance = byte(right.distance + 1);
    while ((shadeData[right.shadePointer + SHADE_STRIDE + 1]! & 0x0f) === 0x0f) {
      nextNegative(right);
      right.cameraX = 0xff;
      testVisibilityNextTile(right, 0, 0);
      if (left.lateral > right.lateral) return false;
    }
    if (
      right.distance > 1 ||
      Math.abs(right.cameraX - losX) + Math.abs(right.cameraY - losY) > 0x10
    ) {
      right.fovX = signed16((right.lateral << 8) + right.cameraX - losX);
      right.fovX = signed16(right.fovX + 2 + divide(Math.abs(right.fovX), 0x32));
      right.fovY = signed16((right.distance << 8) - losY - 1);
    }
    right.cameraY = 0;
    right.shadePointer += SHADE_STRIDE;
    right.tileIndex += forwardStep;
    return true;
  };

  const processLosArc = (vision: VisionParameters): void => {
    const side = vision.fovX < 0 ? 0 : 1;
    let tileWidth = side === 1 ? 0x100 - vision.cameraX : vision.cameraX;
    if ((side << 7) === (vision.next & 0x80)) vision.endShadePointer = vision.shadePointer;
    let advanceAcrossBoundary = vision.fovY === 0
      ? true
      : vision.fovX === 0
        ? false
        : (-1 + side * 2) * vision.fovX * (0x100 - vision.cameraY) > tileWidth * vision.fovY;
    for (let guard = 0; guard < 96; guard += 1) {
      if (!advanceAcrossBoundary) {
        vision.cameraX = byte(vision.cameraX + divide(
          (0xff - vision.cameraY) * (vision.fovX * (-1 + side * 2)),
          vision.fovY,
        ) * (-1 + side * 2));
        vision.cameraY = 0xff;
        if ((vision.next & 0x80) !== (side << 7)) vision.endShadePointer = vision.shadePointer;
        return;
      }
      const currentType = rotatedTileType(tileAtIndex(level, vision.tileIndex), cardinal);
      if (([0x02, 0x04][side]! & TILE_WALL_FLAGS[currentType]!) === 0) {
        const adjacent = tileAtIndex(level, vision.tileIndex + (-1 + side * 2) * lateralStep);
        const adjacentType = rotatedTileType(adjacent, cardinal);
        if (([0x04, 0x02][side]! & TILE_WALL_FLAGS[adjacentType]!) === 0) {
          vision.cameraY = byte(vision.cameraY + divide(tileWidth * vision.fovY, (-1 + side * 2) * vision.fovX));
          vision.cameraX = 0xff * (1 - side);
          tileWidth = 0x100;
          if ((vision.next & 0x80) === (side << 7)) testVisibilityNextTile(vision, 0, 0);
          if (side === 0) nextNegative(vision);
          else nextPositive(vision);
          if (
            (shadeData[vision.shadePointer + 1]! & 0x0f) !== 0x0f &&
            Math.abs(vision.lateral) <= 0x10
          ) {
            advanceAcrossBoundary = vision.fovY === 0 ||
              (-1 + side * 2) * vision.fovX * (0x100 - vision.cameraY) > tileWidth * vision.fovY;
            continue;
          }
          if (side === 0) nextPositive(vision);
          else nextNegative(vision);
          vision.cameraX = 0xff * side;
          vision.cameraY = 0xff;
          if ((vision.next & 0x80) !== (side << 7)) vision.endShadePointer = vision.shadePointer;
          return;
        }
      }
      vision.cameraY = 0xff;
      if ((TILE_WALL_FLAGS[currentType]! & [0x02, 0x04][side]!) !== [0x02, 0x04][side]!) {
        vision.cameraX = side * 0xff;
      } else {
        vision.cameraX = currentType === [2, 3][side]! ? (1 - side) * 0xff : side * 0xff;
      }
      if ((vision.next & 0x80) !== (side << 7)) vision.endShadePointer = vision.shadePointer;
      return;
    }
    throw new Error("Source LOS arc exceeded its 17-tile workspace");
  };

  const cloneVision = (vision: VisionParameters): VisionParameters => ({ ...vision });
  const testVisionAndShade = (
    reference: MutableReference,
    shadePointer: { value: number },
  ): MutableReference => {
    const right = visions[reference.get() & 0x0f]!;
    const left = visions[right.next & 0x0f]!;
    shadePointer.value = left.endShadePointer + 2;
    while (testVisibilityNextTile(right, 1, 8)) {
      if ((left.lateral << 8) + left.cameraX <= (right.lateral << 8) + right.cameraX) {
        reference.set((reference.get() & 0xf0) + (left.next & 0x0f));
        right.next = 0;
        left.next = 0;
        return reference;
      }
    }
    if (right.lateral < left.lateral) {
      while (testVisibilityNextTile(left, -1, 8)) continue;
    }
    const temporary = cloneVision(right);
    if (!testVisionIntoDarkness(right, left)) {
      reference.set((reference.get() & 0xf0) + (left.next & 0x0f));
      right.next = 0;
      left.next = 0;
      return reference;
    }
    const nextReference: MutableReference = {
      get: () => left.next,
      set: (value) => { left.next = byte(value); },
    };
    if (right.lateral === left.lateral) return nextReference;
    for (let guard = 0; guard < 96 && left.lateral > temporary.lateral; guard += 1) {
      nextPositive(temporary);
      while (left.lateral > temporary.lateral && testVisibilityNextTile(temporary, 1, 0)) continue;
      if (left.lateral <= temporary.lateral) continue;
      nextPositive(temporary);
      while (testVisibilityNextTile(temporary, 1, 8)) {
        if (left.lateral <= temporary.lateral) break;
      }
    }
    return nextReference;
  };

  let maximumDistance = -1;
  let shadePointer = 0;
  for (let outerGuard = 0; outerGuard < SHADE_DEPTH + 1; outerGuard += 1) {
    maximumDistance += 1;
    let reference: MutableReference = {
      get: () => relatedVision,
      set: (value) => { relatedVision = byte(value); },
    };
    for (let chainGuard = 0; (reference.get() & 0x0f) !== 0x0f; chainGuard += 1) {
      if (chainGuard >= 64) throw new Error("Source LOS arc chain did not terminate");
      const vision = visions[reference.get() & 0x0f]!;
      processLosArc(vision);
      reference = {
        get: () => vision.next,
        set: (value) => { vision.next = byte(value); },
      };
    }
    reference = {
      get: () => relatedVision,
      set: (value) => { relatedVision = byte(value); },
    };
    const rowEnd = shadePointer + SHADE_STRIDE;
    for (let shadeGuard = 0; (reference.get() & 0x0f) !== 0x0f; shadeGuard += 1) {
      if (shadeGuard >= 64) throw new Error("Source LOS shade chain did not terminate");
      const endPointer = visions[reference.get() & 0x0f]!.endShadePointer;
      while (endPointer > shadePointer) {
        shadeData[shadePointer] = 0;
        shadePointer += 2;
      }
      const mutableShadePointer = { value: shadePointer };
      reference = testVisionAndShade(reference, mutableShadePointer);
      shadePointer = mutableShadePointer.value;
    }
    while (shadePointer < rowEnd) {
      shadeData[shadePointer] = 0;
      shadePointer += 2;
    }
    if (relatedVision === 0x0f) break;
  }

  for (let distance = 0; distance < SHADE_DEPTH; distance += 1) {
    for (let column = 0; column < SHADE_WIDTH; column += 1) {
      const flags = shadeData[distance * SHADE_STRIDE + column * 2]!;
      if ((flags & 0x80) === 0) continue;
      const lateral = column - SHADE_CENTRE;
      const tileIndex = playerTileIndex + distance * forwardStep + lateral * lateralStep;
      if (tileIndex >= 0 && tileIndex < visibleTiles.length) {
        tileFlags[tileIndex] = tileFlags[tileIndex]! | flags;
        tileShades[tileIndex] = shadeData[distance * SHADE_STRIDE + column * 2 + 1]! & 0x0f;
        visibleTiles[tileIndex] = 0xff;
      }
    }
  }

  // The reconstructed arc walk above drops open tiles the source submits: at
  // some positions the mask collapses to two or three tiles, which blacks out
  // whole rooms that are plainly in view. Until the walker is re-derived from
  // the executable, union it with a conservative straight-line fallback:
  // every open tile within the profile's viewing distance whose centre has
  // line of sight from the camera is submitted with every face, shaded from
  // the same distance table the scan uses. Solid geometry still occludes, so
  // this cannot draw through walls; it can only recover dropped tiles.
  const squareRoot = (value: number): number => {
    if (value <= 0) return 0;
    let estimate = value < 0x100 ? 4 : 0x40;
    for (let iteration = 0; iteration < 5; iteration += 1) {
      estimate = Math.floor((estimate + Math.floor(value / estimate)) / 2);
    }
    return estimate;
  };
  const lineOfSight = (endX: number, endY: number): boolean => {
    const distance = Math.hypot(endX - cameraWorldX, endY - cameraMapY);
    const steps = Math.max(1, Math.ceil(distance / 0.05));
    for (let step = 1; step < steps; step += 1) {
      const amount = step / steps;
      const worldX = cameraWorldX + (endX - cameraWorldX) * amount;
      const mapY = cameraMapY + (endY - cameraMapY) * amount;
      const tileX = Math.floor(worldX);
      const tileY = Math.floor(mapY);
      if (tileX < 0 || tileY < 0 || tileX >= MAP_SIZE || tileY >= MAP_SIZE) return false;
      const tile = tileAtIndex(level, tileY * MAP_SIZE + tileX);
      if (!isPointOpen(tile, worldX - tileX, mapY - tileY)) return false;
    }
    return true;
  };
  const forwardX = -Math.sin(cameraYaw);
  const forwardY = Math.cos(cameraYaw);
  const reach = Math.min(15, profile.viewingDistance);
  for (let deltaY = -reach; deltaY <= reach; deltaY += 1) {
    for (let deltaX = -reach; deltaX <= reach; deltaX += 1) {
      const tileX = playerTileX + deltaX;
      const tileY = playerTileY + deltaY;
      if (tileX < 0 || tileY < 0 || tileX >= MAP_SIZE || tileY >= MAP_SIZE) continue;
      const tileIndex = tileY * MAP_SIZE + tileX;
      if ((tileFlags[tileIndex]! & 0x80) !== 0) continue;
      if (tileAtIndex(level, tileIndex).type === TileType.Solid) continue;
      // The source submits the forward view only, so keep the fallback inside
      // a cone slightly wider than the rendered frustum: the horizontal
      // half-angle is about 57 degrees (slope 1.54), with lateral slack so a
      // tile whose centre sits outside still contributes its onscreen faces,
      // and half a tile of slack behind for the player's own row.
      const ahead = (tileX + 0.5 - cameraWorldX) * forwardX +
        (tileY + 0.5 - cameraMapY) * forwardY;
      if (ahead < -0.5) continue;
      const lateral = Math.abs(
        (tileX + 0.5 - cameraWorldX) * forwardY -
        (tileY + 0.5 - cameraMapY) * forwardX,
      );
      if (lateral > ahead * 1.6 + 1.5) continue;
      const band = squareRoot(deltaX * deltaX + deltaY * deltaY);
      if (band > profile.viewingDistance) continue;
      if (!lineOfSight(tileX + 0.5, tileY + 0.5)) continue;
      tileFlags[tileIndex] = 0xfc;
      tileShades[tileIndex] = profile.levels[Math.min(15, band)]! & 0x0f;
      visibleTiles[tileIndex] = 0xff;
    }
  }

  return { visibleTiles, tileFlags, tileShades, shadeData, cardinal, distance: maximumDistance };
}

export function sourceTileVisibilityWithProjectionOverlap(
  level: Level,
  profile: ShadeProfile,
  cameraWorldX: number,
  cameraMapY: number,
  cameraYaw: number,
): SourceVisibilityResult {
  const primary = sourceTileVisibility(level, profile, cameraWorldX, cameraMapY, cameraYaw);
  const quarterTurn = Math.PI / 2;
  const boundary = Math.PI / 4 + Math.round((cameraYaw - Math.PI / 4) / quarterTurn) * quarterTurn;
  const boundaryDelta = Math.atan2(Math.sin(cameraYaw - boundary), Math.cos(cameraYaw - boundary));
  if (Math.abs(boundaryDelta) > SOURCE_CARDINAL_BOUNDARY_OVERLAP) return primary;

  const sourceAngleStep = Math.PI / 0x8000;
  const companionYaw = boundary + (boundaryDelta <= 0 ? sourceAngleStep : -sourceAngleStep);
  const companion = sourceTileVisibility(level, profile, cameraWorldX, cameraMapY, companionYaw);
  if (companion.cardinal === primary.cardinal) return primary;
  primary.projectionOverlap = true;

  for (let tileIndex = 0; tileIndex < primary.tileFlags.length; tileIndex += 1) {
    const companionFlags = sourceTerrainRemapFaceFlags(
      companion.tileFlags[tileIndex]!,
      companion.cardinal,
      primary.cardinal,
    );
    if ((companionFlags & 0x80) === 0) continue;
    const primaryVisible = (primary.tileFlags[tileIndex]! & 0x80) !== 0;
    primary.tileFlags[tileIndex] = primary.tileFlags[tileIndex]! | companionFlags;
    primary.visibleTiles[tileIndex] = 0xff;
    primary.tileShades[tileIndex] = primaryVisible
      ? Math.min(primary.tileShades[tileIndex]!, companion.tileShades[tileIndex]!)
      : companion.tileShades[tileIndex]!;
  }
  primary.distance = Math.max(primary.distance, companion.distance);
  return primary;
}
