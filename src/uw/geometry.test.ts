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
      expect(sourceTiles.count).toBe(positions.count);
      for (let vertex = 0; vertex < sourceTiles.count; vertex += 1) {
        expect(sourceTiles.getX(vertex)).toBe(sourceX);
        expect(sourceTiles.getY(vertex)).toBe(sourceY);
      }
    }
  });
});
