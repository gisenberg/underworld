import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAP_SIZE,
  TileType,
  allocateLevelObjectIndex,
  expandIndexedPixels,
  parseArchiveBlocks,
  parseLevel,
  parsePalette,
  parsePanelArchive,
  parseTerrainTypes,
  parseGraphicArchive,
  parseTextureArchive,
  parseWeaponGraphicArchive,
  registerLevelObject,
  releaseLevelObject,
} from "./formats";

const dataPath = (name: string): Uint8Array => new Uint8Array(readFileSync(`original/UW/DATA/${name}`));

describe("original Ultima Underworld binary formats", () => {
  it("decodes all source weapon animation frames at viewport resolution", () => {
    const frames = parseWeaponGraphicArchive(
      dataPath("WEAPONS.GR"),
      dataPath("WEAPONS.DAT"),
      dataPath("WEAPONS.CM"),
    );
    expect(frames).toHaveLength(224);
    expect(frames.every((frame) => frame.width === 172 && frame.height === 112)).toBe(true);
    expect(frames[27]!.pixels.some((pixel) => pixel !== 0)).toBe(true);
  });

  it("expands the first VGA palette without losing 6-bit precision", () => {
    const palette = parsePalette(dataPath("PALS.DAT"));
    expect(palette).toHaveLength(1024);
    expect(Array.from(palette.slice(0, 12))).toEqual([0, 0, 4, 0, 0, 0, 0, 255, 255, 150, 255, 255]);
  });

  it("decodes all wall and floor texture records", () => {
    const walls = parseTextureArchive(dataPath("W64.TR"));
    const floors = parseTextureArchive(dataPath("F32.TR"));
    const reducedWalls = parseTextureArchive(dataPath("W16.TR"));
    const reducedFloors = parseTextureArchive(dataPath("F16.TR"));
    expect(walls.resolution).toBe(64);
    expect(walls.textures).toHaveLength(210);
    expect(walls.textures[0]).toHaveLength(4096);
    expect(floors.resolution).toBe(32);
    expect(floors.textures).toHaveLength(52);
    expect(floors.textures[0]).toHaveLength(1024);
    expect(reducedWalls.resolution).toBe(16);
    expect(reducedWalls.textures).toHaveLength(210);
    expect(reducedFloors.resolution).toBe(16);
    expect(reducedFloors.textures).toHaveLength(52);
  });

  it("classifies water and lava through the original terrain table", () => {
    const terrain = parseTerrainTypes(dataPath("TERRAIN.DAT"));
    expect(terrain).toHaveLength(52);
    expect(terrain[16]).toBe(0x10);
    expect(terrain[23]).toBe(0x20);
    const archive = dataPath("LEV.ARK");
    const levels = Array.from({ length: 9 }, (_, index) => parseLevel(archive, index, terrain));
    expect(levels.flatMap((level) => level.tiles).some((tile) => tile.isWater)).toBe(true);
    expect(levels.flatMap((level) => level.tiles).some((tile) => tile.isLava)).toBe(true);
  });

  it("decodes the four compass poles and sixteen north indicators", () => {
    const frames = parseGraphicArchive(dataPath("COMPASS.GR"), dataPath("ALLPALS.DAT"));
    expect(frames).toHaveLength(20);
    expect(frames.slice(0, 4).every((frame) => frame?.width === 52 && frame.height === 26)).toBe(true);
  });

  it("decodes every attack-charge power gem frame", () => {
    const frames = parseGraphicArchive(dataPath("POWER.GR"), dataPath("ALLPALS.DAT"));
    expect(frames).toHaveLength(14);
    expect(frames.every((frame) => frame?.width === 31 && frame.height === 12)).toBe(true);
  });

  it("decodes every active spell icon", () => {
    const frames = parseGraphicArchive(dataPath("SPELLS.GR"), dataPath("ALLPALS.DAT"));
    expect(frames).toHaveLength(21);
    expect(frames.every((frame) => frame?.width === 16 && frame.height === 18)).toBe(true);
  });

  it("decodes the headerless source panel records at their explicit sizes", () => {
    const frames = parsePanelArchive(dataPath("PANELS.GR"));
    expect(frames.map((frame) => [frame.width, frame.height])).toEqual([
      [83, 114],
      [83, 114],
      [83, 114],
      [6, 60],
    ]);
    expect(frames.every((frame) => frame.pixels.length === frame.width * frame.height)).toBe(true);
    const hud = dataPath("MAIN.BYT");
    for (let y = 0; y < 114; y += 1) {
      expect(Array.from(frames[0]!.pixels.subarray(y * 83, y * 83 + 83)))
        .toEqual(Array.from(hud.subarray((y + 7) * 320 + 236, (y + 7) * 320 + 319)));
    }
  });

  it("decodes both source chain animation strips", () => {
    const frames = parseGraphicArchive(dataPath("CHAINS.GR"), dataPath("ALLPALS.DAT"));
    expect(frames).toHaveLength(16);
    expect(frames.slice(0, 8).every((frame) => frame?.width === 10 && frame.height === 18)).toBe(true);
    expect(frames.slice(8).every((frame) => frame?.width === 10 && frame.height === 4)).toBe(true);
  });

  it("reads the 135-block level archive and all nine UW1 tilemaps", () => {
    const archive = dataPath("LEV.ARK");
    const blocks = parseArchiveBlocks(archive);
    expect(blocks).toHaveLength(135);
    expect(blocks[0]).toHaveLength(31_752);
    expect(blocks[18]).toHaveLength(122);

    for (let index = 0; index < 9; index += 1) {
      const level = parseLevel(archive, index);
      expect(level.tiles).toHaveLength(MAP_SIZE * MAP_SIZE);
      expect(level.tiles.some((tile) => tile.type === TileType.Open)).toBe(true);
      expect(level.wallTextureMap).toHaveLength(48);
      expect(level.floorTextureMap).toHaveLength(10);
      expect(level.objects.length).toBeGreaterThan(0);
      for (const object of level.objects.filter((candidate) => candidate.listIndex < 0x100)) {
        expect(object.mobile).toBeDefined();
      }
    }
  });

  it("preserves the complete packed source mobile scheduler and animation state", () => {
    const level = parseLevel(dataPath("LEV.ARK"), 0);
    expect(level.objectTable[240]!.mobile).toMatchObject({
      projectileHeading: 0,
      nextFrame: 14,
      tileState: 0,
      active: false,
      animationFrame: 1,
      projectileSourceId: 0,
      projectileSpeed: 6,
      projectilePitch: 16,
      animation: 32,
    });
  });

  it("allocates and releases object records through the serialized source free stacks", () => {
    const level = parseLevel(dataPath("LEV.ARK"), 0);
    expect(level.freeMobileObjectIndices).toHaveLength(197);
    expect(level.freeStaticObjectIndices).toHaveLength(289);
    expect(level.freeMobileObjectIndices?.at(-1)).toBe(198);
    expect(level.freeStaticObjectIndices?.at(-1)).toBe(546);

    expect(allocateLevelObjectIndex(level, true)).toBe(198);
    const staticIndex = allocateLevelObjectIndex(level, false);
    expect(staticIndex).toBe(546);
    const object = { ...level.objectTable[staticIndex!]!, listIndex: staticIndex! };
    registerLevelObject(level, object, true);
    expect(level.objectTable[staticIndex!]).toBe(object);
    releaseLevelObject(level, object);
    expect(level.objectTable[staticIndex!]).toBeUndefined();
    expect(allocateLevelObjectIndex(level, false)).toBe(staticIndex);
  });

  it("decodes the complete object graphics archive", () => {
    const frames = parseGraphicArchive(dataPath("OBJECTS.GR"), dataPath("ALLPALS.DAT"));
    expect(frames).toHaveLength(464);
    expect(frames.filter(Boolean)).toHaveLength(461);
    for (const frame of frames) {
      if (frame) expect(frame.pixels).toHaveLength(frame.width * frame.height);
    }
    expect(frames[128]).not.toBeNull();
    expect(frames[128]!.pixels.some((pixel) => pixel !== 0)).toBe(true);
  });

  it("decodes the category-specific world graphics archives", () => {
    const palettes = dataPath("ALLPALS.DAT");
    const doors = parseGraphicArchive(dataPath("DOORS.GR"), palettes);
    const decals = parseGraphicArchive(dataPath("TMFLAT.GR"), palettes);
    const models = parseGraphicArchive(dataPath("TMOBJ.GR"), palettes);
    expect(doors).toHaveLength(13);
    expect(doors.every((frame) => frame?.width === 32 && frame.height === 64)).toBe(true);
    expect(decals).toHaveLength(16);
    expect(decals.every((frame) => frame?.width === 16 && frame.height === 16)).toBe(true);
    expect(models).toHaveLength(38);
    expect(models.filter(Boolean)).toHaveLength(38);
  });

  it("maps indexed image pixels into RGBA", () => {
    const palette = new Uint8Array(1024);
    palette.set([10, 20, 30, 40], 4);
    palette.set([50, 60, 70, 80], 8);
    expect(Array.from(expandIndexedPixels(new Uint8Array([1, 2]), palette))).toEqual([10, 20, 30, 40, 50, 60, 70, 80]);
  });
});
