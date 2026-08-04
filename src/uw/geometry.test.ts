import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { MAP_SIZE, TileType, type Level, type Tile } from "./formats";
import { buildLevelMeshes } from "./geometry";

function tile(type: TileType): Tile {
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

describe("UW1 level geometry", () => {
  it("keeps the owning source tile on every duplicated dungeon vertex", () => {
    const level: Level = {
      index: 0,
      tiles: Array.from({ length: MAP_SIZE * MAP_SIZE }, () => tile(TileType.Solid)),
      objects: [],
      objectTable: [],
      wallTextureMap: [0],
      floorTextureMap: [0],
      doorTextureMap: [],
      automap: new Uint8Array(MAP_SIZE * MAP_SIZE),
      mapNotes: [],
    };
    const sourceX = 10;
    const sourceY = 20;
    level.tiles[sourceY * MAP_SIZE + sourceX] = tile(TileType.Open);
    const texture = new THREE.Texture();
    const meshes = buildLevelMeshes(level, [texture], [texture]);

    expect(meshes.group.children).toHaveLength(3);
    for (const child of meshes.group.children) {
      const geometry = (child as THREE.Mesh).geometry;
      const positions = geometry.getAttribute("position");
      const sourceTiles = geometry.getAttribute("sourceTile");
      const sourceFaces = geometry.getAttribute("sourceFace");
      const sourceCeilings = geometry.getAttribute("sourceCeiling");
      const sourceWallEndpoints = geometry.getAttribute("sourceWallEndpoints");
      const sourceWallHeights = geometry.getAttribute("sourceWallHeights");
      const sourceRasterPolygon = geometry.getAttribute("sourceRasterPolygon");
      expect(sourceTiles.count).toBe(positions.count);
      expect(sourceFaces.count).toBe(positions.count);
      expect(sourceCeilings.count).toBe(positions.count);
      expect(sourceWallEndpoints.count).toBe(positions.count);
      expect(sourceWallHeights.count).toBe(positions.count);
      expect(sourceRasterPolygon.count).toBe(positions.count);
      for (let vertex = 0; vertex < sourceTiles.count; vertex += 1) {
        expect(sourceTiles.getX(vertex)).toBe(sourceX);
        expect(sourceTiles.getY(vertex)).toBe(sourceY);
      }
      if (child.name.startsWith("w:")) {
        expect(new Set(Array.from({ length: sourceCeilings.count }, (_, vertex) =>
          sourceCeilings.getX(vertex)))).toEqual(new Set([0]));
        expect(new Set(Array.from({ length: sourceFaces.count }, (_, vertex) =>
          sourceFaces.getX(vertex)))).toEqual(new Set([1, 2, 3, 4]));
        expect(Array.from({ length: sourceWallHeights.count }, (_, vertex) =>
          sourceWallHeights.getZ(vertex)).some((height) => height === 4)).toBe(true);
        expect(Array.from({ length: sourceRasterPolygon.count }, (_, vertex) =>
          sourceRasterPolygon.getX(vertex)).some((value) => value === 1)).toBe(true);
      } else {
        const expectedCeiling = child.name.startsWith("c:") ? 1 : 0;
        for (let vertex = 0; vertex < sourceFaces.count; vertex += 1) {
          expect(sourceFaces.getX(vertex)).toBe(0);
          expect(sourceCeilings.getX(vertex)).toBe(expectedCeiling);
          expect(sourceRasterPolygon.getX(vertex)).toBe(1);
        }
        if (expectedCeiling === 1) {
          const uvs = geometry.getAttribute("uv");
          expect(Array.from({ length: 6 }, (_, vertex) => [
            uvs.getX(vertex),
            uvs.getY(vertex),
          ])).toEqual([
            [0, 0], [0, 1], [1, 1],
            [0, 0], [1, 1], [1, 0],
          ]);
        }
      }
    }
  });

  it("marks every diagonal horizontal triangle for complete-polygon software shading", () => {
    const level: Level = {
      index: 0,
      tiles: Array.from({ length: MAP_SIZE * MAP_SIZE }, () => tile(TileType.Solid)),
      objects: [],
      objectTable: [],
      wallTextureMap: [0],
      floorTextureMap: [0],
      doorTextureMap: [],
      automap: new Uint8Array(MAP_SIZE * MAP_SIZE),
      mapNotes: [],
    };
    const expectedModes = new Map([
      ["10,20", 2],
      ["11,20", 3],
      ["12,20", 4],
      ["13,20", 5],
    ]);
    for (const [offset, type] of [
      TileType.DiagonalSE,
      TileType.DiagonalSW,
      TileType.DiagonalNW,
      TileType.DiagonalNE,
    ].entries()) {
      level.tiles[20 * MAP_SIZE + 10 + offset] = tile(type);
    }

    const texture = new THREE.Texture();
    const meshes = buildLevelMeshes(level, [texture], [texture]);
    for (const child of meshes.group.children.filter((node) =>
      node.name.startsWith("f:") || node.name.startsWith("c:"))) {
      const geometry = (child as THREE.Mesh).geometry;
      const sourceTiles = geometry.getAttribute("sourceTile");
      const sourceRasterPolygon = geometry.getAttribute("sourceRasterPolygon");
      const counts = new Map<string, number>();
      for (let vertex = 0; vertex < sourceTiles.count; vertex += 1) {
        const key = `${sourceTiles.getX(vertex)},${sourceTiles.getY(vertex)}`;
        expect(sourceRasterPolygon.getX(vertex)).toBe(expectedModes.get(key));
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      expect(counts).toEqual(new Map([...expectedModes.keys()].map((key) => [key, 3])));
    }
  });
});
