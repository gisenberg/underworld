import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAP_SIZE,
  parseLevel,
  parseTerrainTypes,
  TileType,
  type Level,
  type Tile,
} from "./formats";
import { parsePaletteLighting, type ShadeProfile } from "./lighting";
import {
  sourceCameraYawRaw,
  sourceTerrainFaceVisible,
  sourceTerrainRemapFaceFlags,
  sourceTileVisibility,
  sourceTileVisibilityWithProjectionOverlap,
} from "./visibility";

function tile(type: TileType = TileType.Open): Tile {
  return {
    type,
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

function level(): Level {
  return {
    index: 0,
    tiles: Array.from({ length: MAP_SIZE * MAP_SIZE }, () => tile()),
    objects: [],
    objectTable: [],
    wallTextureMap: [],
    floorTextureMap: [],
    doorTextureMap: [],
    automap: new Uint8Array(MAP_SIZE * MAP_SIZE),
    mapNotes: [],
  };
}

const profile: ShadeProfile = {
  shading: 1,
  startingLevel: 0,
  startDistance: 0,
  viewingDistance: 7,
  flatFillCutoff: 16,
  reducedTextureCutoff: 0,
  levels: Uint8Array.from({ length: 16 }, (_, index) => index > 7 ? 15 : index),
};

function visible(result: ReturnType<typeof sourceTileVisibility>, x: number, y: number): boolean {
  return result.visibleTiles[y * MAP_SIZE + x] !== 0;
}

describe("source tile visibility", () => {
  it("converts Three.js yaw to the executable's signed heading", () => {
    expect(sourceCameraYawRaw(0)).toBe(0);
    expect(sourceCameraYawRaw(-Math.PI / 2)).toBe(0x4000);
    expect(sourceCameraYawRaw(Math.PI / 2)).toBe(-0x4000);
  });

  it("submits the forward FOV but not tiles behind the camera", () => {
    const result = sourceTileVisibility(level(), profile, 32.5, 32.5, 0);
    expect(result.cardinal).toBe(0);
    expect(visible(result, 32, 32)).toBe(true);
    expect(visible(result, 32, 33)).toBe(true);
    expect(visible(result, 32, 39)).toBe(true);
    expect(visible(result, 32, 31)).toBe(false);
    expect(visible(result, 39, 32)).toBe(false);
    expect(result.tileFlags[32 * MAP_SIZE + 32]).toBe(0x80);
    expect(result.tileShades[32 * MAP_SIZE + 32]).toBe(0);
    expect(result.tileShades[33 * MAP_SIZE + 32]).toBe(1);
    expect(result.tileShades[31 * MAP_SIZE + 32]).toBe(15);
  });

  it("stops tile submission behind a solid wall", () => {
    const fixture = level();
    for (let x = 0; x < MAP_SIZE; x += 1) fixture.tiles[34 * MAP_SIZE + x] = tile(TileType.Solid);
    const result = sourceTileVisibility(fixture, profile, 32.5, 32.5, 0);
    expect(visible(result, 32, 33)).toBe(true);
    expect(visible(result, 32, 35)).toBe(false);
    expect(visible(result, 32, 36)).toBe(false);
    expect(result.tileFlags[35 * MAP_SIZE + 32]).toBe(0);
  });

  it("rotates the source workspace at cardinal headings", () => {
    const fixture = level();
    const north = sourceTileVisibility(fixture, profile, 32.5, 32.5, 0);
    const east = sourceTileVisibility(fixture, profile, 32.5, 32.5, -Math.PI / 2);
    expect(visible(north, 32, 36)).toBe(true);
    expect(visible(east, 36, 32)).toBe(true);
    expect(visible(east, 32, 36)).toBe(false);
    expect(sourceTerrainFaceVisible(0xa0, 2, 0)).toBe(true);
    expect(sourceTerrainFaceVisible(0xa0, 2, 2)).toBe(false);
    expect(sourceTerrainFaceVisible(0x88, 1, 0)).toBe(true);
    expect(sourceTerrainFaceVisible(0xc4, 5, 0)).toBe(true);
    expect(sourceTerrainFaceVisible(sourceTerrainRemapFaceFlags(0xc4, 0, 3), 5, 3)).toBe(true);
  });

  it("keeps the outgoing diagonal face through the cardinal projection overlap", () => {
    const data = "original/UW/DATA";
    const exactLevel = parseLevel(
      new Uint8Array(readFileSync(`${data}/LEV.ARK`)),
      0,
      parseTerrainTypes(new Uint8Array(readFileSync(`${data}/TERRAIN.DAT`))),
    );
    const lighting = parsePaletteLighting(
      new Uint8Array(readFileSync(`${data}/LIGHT.DAT`)),
      new Uint8Array(readFileSync(`${data}/SHADES.DAT`)),
      new Uint8Array(readFileSync(`${data}/MONO.DAT`)),
      new Uint8Array(readFileSync(`${data}/XFER.DAT`)),
    );
    const before = sourceTileVisibilityWithProjectionOverlap(
      exactLevel,
      lighting.profiles[0]!,
      32.5,
      2.5,
      0.784,
    );
    const after = sourceTileVisibilityWithProjectionOverlap(
      exactLevel,
      lighting.profiles[0]!,
      32.5,
      2.5,
      0.787,
    );
    const diagonalTile = 3 * MAP_SIZE + 30;
    expect(sourceTerrainFaceVisible(before.tileFlags[diagonalTile]!, 5, before.cardinal)).toBe(true);
    expect(sourceTerrainFaceVisible(after.tileFlags[diagonalTile]!, 5, after.cardinal)).toBe(true);
  });

  it("terminates the LOS workspace at the selected profile's darkness row", () => {
    const shortProfile: ShadeProfile = {
      ...profile,
      viewingDistance: 3,
      levels: Uint8Array.from({ length: 16 }, (_, index) => index > 3 ? 15 : index),
    };
    const result = sourceTileVisibility(level(), shortProfile, 32.5, 32.5, 0);
    expect(visible(result, 32, 35)).toBe(true);
    expect(visible(result, 32, 36)).toBe(false);
    expect(result.distance).toBe(3);
  });

  it("matches the native slope-boundary workspace at the untouched start pose", () => {
    const data = "original/UW/DATA";
    const exactLevel = parseLevel(
      new Uint8Array(readFileSync(`${data}/LEV.ARK`)),
      0,
      parseTerrainTypes(new Uint8Array(readFileSync(`${data}/TERRAIN.DAT`))),
    );
    const lighting = parsePaletteLighting(
      new Uint8Array(readFileSync(`${data}/LIGHT.DAT`)),
      new Uint8Array(readFileSync(`${data}/SHADES.DAT`)),
      new Uint8Array(readFileSync(`${data}/MONO.DAT`)),
      new Uint8Array(readFileSync(`${data}/XFER.DAT`)),
    );
    const result = sourceTileVisibility(exactLevel, lighting.profiles[0]!, 32.5, 2.5, 0);

    expect([...result.shadeData.slice(96, 100)]).toEqual([0x8d, 0x1b, 0xa5, 0x4b]);
    expect(createHash("sha256").update(result.shadeData).digest("hex")).toBe(
      "97c016310dce0612cb3cd4e5f3982b58e6b2f6a8f1c48b93d6752714e346916c",
    );
  });

  it("matches the native Light-profile workspace at the untouched start pose", () => {
    const data = "original/UW/DATA";
    const exactLevel = parseLevel(
      new Uint8Array(readFileSync(`${data}/LEV.ARK`)),
      0,
      parseTerrainTypes(new Uint8Array(readFileSync(`${data}/TERRAIN.DAT`))),
    );
    const lighting = parsePaletteLighting(
      new Uint8Array(readFileSync(`${data}/LIGHT.DAT`)),
      new Uint8Array(readFileSync(`${data}/SHADES.DAT`)),
      new Uint8Array(readFileSync(`${data}/MONO.DAT`)),
      new Uint8Array(readFileSync(`${data}/XFER.DAT`)),
    );
    const result = sourceTileVisibility(exactLevel, lighting.profiles[3]!, 32.5, 2.5, 0);

    expect(createHash("sha256").update(result.shadeData).digest("hex")).toBe(
      "f67c50b5816e3c5cabf5aa4041e77acce6b731309040c5ca3f4e6b5986f5a412",
    );
  });
});
