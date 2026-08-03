import { MAP_SIZE, TileType, tileAt, type Level } from "./formats";

export interface AutomapNote {
  text: string;
  x: number;
  y: number;
}

const WALL_COLOURS = [0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48] as const;
const FLOOR_COLOURS = [0x3c, 0x3e, 0x3f, 0x40] as const;
const DOOR_COLOURS = [0x44, 0x45, 0x43, 0x46, 0x47, 0x48] as const;
const WATER_COLOURS = [0xb1, 0xb2] as const;
const BRIDGE_COLOURS = [0xe9, 0xea, 0xeb] as const;
const LAVA_COLOURS = [0xb5, 0xb6] as const;

function colourAt(colours: readonly number[], tileX: number, tileY: number, pixel: number): number {
  return colours[(tileX * 17 + tileY * 31 + pixel * 7) % colours.length]!;
}

export function automapFlag(level: Level, tileX: number, tileY: number): number {
  if (level.objects.some((object) => object.tileX === tileX && object.tileY === tileY && object.itemId >= 0x140 && object.itemId <= 0x14f)) return 1;
  if (level.objects.some((object) => object.tileX === tileX && object.tileY === tileY && object.itemId === 0x164)) return 6;
  const tile = tileAt(level, tileX, tileY);
  if (tile?.isWater) return 4;
  if (tile?.isLava) return 12;
  return 0;
}

export function revealAutomap(level: Level, centerX: number, centerY: number): number {
  let revealed = 0;
  const tileCenterX = Math.floor(centerX);
  const tileCenterY = Math.floor(centerY);
  for (let offsetY = -2; offsetY <= 2; offsetY += 1) {
    for (let offsetX = -2; offsetX <= 2; offsetX += 1) {
      const tileX = tileCenterX + offsetX;
      const tileY = tileCenterY + offsetY;
      const tile = tileAt(level, tileX, tileY);
      if (!tile) continue;
      const border = Math.abs(offsetX) === 2 || Math.abs(offsetY) === 2;
      if (border && tile.type !== TileType.Solid) continue;
      const index = tileY * MAP_SIZE + tileX;
      const value = automapFlag(level, tileX, tileY) << 4 | tile.type;
      if (level.automap[index] === 0xff) revealed += 1;
      level.automap[index] = value;
    }
  }
  return revealed;
}

function discovered(level: Level, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < MAP_SIZE && y < MAP_SIZE && level.automap[y * MAP_SIZE + x] !== 0xff;
}

function openFrom(level: Level, x: number, y: number, dx: number, dy: number): boolean {
  const nextX = x + dx;
  const nextY = y + dy;
  if (!discovered(level, nextX, nextY)) return false;
  const type = tileAt(level, nextX, nextY)?.type ?? TileType.Solid;
  if (type === TileType.Solid) return false;
  if (type === TileType.DiagonalSE) return (dy > 0 || dx < 0) && !(dy < 0 || dx > 0);
  if (type === TileType.DiagonalSW) return (dy > 0 || dx > 0) && !(dy < 0 || dx < 0);
  if (type === TileType.DiagonalNW) return (dy < 0 || dx > 0) && !(dy > 0 || dx < 0);
  if (type === TileType.DiagonalNE) return (dy < 0 || dx < 0) && !(dy > 0 || dx > 0);
  return true;
}

function fillSolid(level: Level, tileX: number, tileY: number, pixels: number[]): void {
  const left = openFrom(level, tileX, tileY, -1, 0);
  const right = openFrom(level, tileX, tileY, 1, 0);
  const top = openFrom(level, tileX, tileY, 0, 1);
  const bottom = openFrom(level, tileX, tileY, 0, -1);
  const set = (index: number): void => { pixels[index] = colourAt(WALL_COLOURS, tileX, tileY, index); };
  if (left || top) set(0);
  if (top) set(1);
  if (right || top) set(2);
  if (left) set(3);
  if (right) set(5);
  if (left || bottom) set(6);
  if (bottom) set(7);
  if (right || bottom) set(8);
}

function tilePixels(level: Level, tileX: number, tileY: number): number[] {
  const encoded = level.automap[tileY * MAP_SIZE + tileX]!;
  const type = encoded & 0x0f;
  const flag = encoded >> 4;
  const colours = flag === 4 ? WATER_COLOURS : flag === 6 ? BRIDGE_COLOURS : flag === 12 ? LAVA_COLOURS : FLOOR_COLOURS;
  const pixels = new Array<number>(9).fill(0);
  const floor = (index: number): void => { pixels[index] = colourAt(colours, tileX, tileY, index); };
  const wall = (index: number): void => { pixels[index] = colourAt(WALL_COLOURS, tileX, tileY, index); };
  if (type === TileType.Solid) {
    fillSolid(level, tileX, tileY, pixels);
  } else if (type === TileType.DiagonalSE) {
    [2, 4, 5, 6, 7, 8].forEach(floor); [1, 3].forEach(wall);
  } else if (type === TileType.DiagonalSW) {
    [0, 3, 4, 6, 7, 8].forEach(floor); [1, 5].forEach(wall);
  } else if (type === TileType.DiagonalNW) {
    [0, 1, 2, 3, 4, 6].forEach(floor); [5, 7].forEach(wall);
  } else if (type === TileType.DiagonalNE) {
    [0, 1, 2, 4, 5, 8].forEach(floor); [3, 7].forEach(wall);
  } else {
    for (let index = 0; index < 9; index += 1) floor(index);
  }
  if (flag === 1 && type !== TileType.Solid) {
    const vertical = tileAt(level, tileX, (tileY + 1) & 63)?.type === TileType.Solid;
    const horizontal = tileAt(level, (tileX + 1) & 63, tileY)?.type === TileType.Solid;
    if (vertical || horizontal) {
      for (const index of vertical ? [1, 4, 7] : [3, 4, 5]) {
        pixels[index] = colourAt(DOOR_COLOURS, tileX, tileY, index);
      }
    }
  }
  return pixels;
}

export function renderAutomapIndices(level: Level, blankMap: Uint8Array): Uint8Array {
  if (blankMap.byteLength !== 320 * 200) throw new Error("BLNKMAP.BYT must contain 64000 pixels");
  const output = blankMap.slice();
  const copyRect = (sourceX: number, sourceY: number, width: number, height: number, targetX: number, targetY: number): void => {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        output[(targetY + y) * 320 + targetX + x] = blankMap[(sourceY + y) * 320 + sourceX + x]!;
      }
    }
  };
  if (level.index === 0) {
    copyRect(303, 18, 1, 9, 303, 5);
    copyRect(301, 19, 5, 3, 301, 7);
  }
  if (level.index === 8) {
    copyRect(285, 182, 1, 9, 303, 185);
    copyRect(285, 187, 5, 3, 301, 189);
  }
  for (let tileY = 0; tileY < MAP_SIZE; tileY += 1) {
    for (let tileX = 0; tileX < MAP_SIZE; tileX += 1) {
      if (!discovered(level, tileX, tileY)) continue;
      const pixels = tilePixels(level, tileX, tileY);
      const left = tileX * 3 + 5;
      const top = (63 - tileY) * 3 + 3;
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 3; x += 1) output[(top + y) * 320 + left + x] = pixels[y * 3 + x]!;
      }
    }
  }
  return output;
}
