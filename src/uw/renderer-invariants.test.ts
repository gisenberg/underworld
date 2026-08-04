import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { HEIGHT_SCALE, MAP_SIZE, TileType, type Level, type Tile } from "./formats";
import { buildLevelMeshes } from "./geometry";
import { sourceTerrainTexelAddress } from "./lighting";

// Motion invariants for the terrain renderer. These exist because the visible
// symptom of a texture-mapping defect - a surface that bows, swims, changes
// phase, or flips while the camera moves - can come from several unrelated
// mechanisms, and a screenshot cannot tell them apart. Each invariant below
// isolates one of them and holds for every camera pose by construction.

function tile(type: TileType, floorHeight = 0): Tile {
  return {
    type,
    floorHeight,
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

function levelWith(tiles: Map<string, Tile>): Level {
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
  for (const [key, value] of tiles) {
    const [x, y] = key.split(",").map(Number);
    level.tiles[y! * MAP_SIZE + x!] = value;
  }
  return level;
}

interface Triangle {
  positions: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  uvs: [THREE.Vector2, THREE.Vector2, THREE.Vector2];
}

function trianglesOf(mesh: THREE.Mesh): Triangle[] {
  const positions = mesh.geometry.getAttribute("position");
  const uvs = mesh.geometry.getAttribute("uv");
  const triangles: Triangle[] = [];
  for (let base = 0; base < positions.count; base += 3) {
    triangles.push({
      positions: [0, 1, 2].map((offset) => new THREE.Vector3(
        positions.getX(base + offset),
        positions.getY(base + offset),
        positions.getZ(base + offset),
      )) as Triangle["positions"],
      uvs: [0, 1, 2].map((offset) => new THREE.Vector2(
        uvs.getX(base + offset),
        uvs.getY(base + offset),
      )) as Triangle["uvs"],
    });
  }
  return triangles;
}

/**
 * Interpolates the source UV at a world ground position, using the horizontal
 * barycentric weights. Returns undefined when the point lies outside the
 * triangle by more than the tolerance.
 */
function uvAtGround(
  triangle: Triangle,
  worldX: number,
  mapY: number,
  tolerance = 1e-9,
): THREE.Vector2 | undefined {
  const [a, b, c] = triangle.positions;
  // Geometry stores world Z as the negated map Y.
  const ax = a.x - worldX;
  const az = a.z + mapY;
  const bx = b.x - worldX;
  const bz = b.z + mapY;
  const cx = c.x - worldX;
  const cz = c.z + mapY;
  const area = (b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z);
  if (Math.abs(area) < 1e-12) return undefined;
  const weightA = (bx * cz - cx * bz) / area;
  const weightB = (cx * az - ax * cz) / area;
  const weightC = (ax * bz - bx * az) / area;
  if (weightA < -tolerance || weightB < -tolerance || weightC < -tolerance) return undefined;
  return new THREE.Vector2(
    triangle.uvs[0].x * weightA + triangle.uvs[1].x * weightB + triangle.uvs[2].x * weightC,
    triangle.uvs[0].y * weightA + triangle.uvs[1].y * weightB + triangle.uvs[2].y * weightC,
  );
}

function floorMesh(level: Level): THREE.Mesh {
  const texture = new THREE.Texture();
  const meshes = buildLevelMeshes(level, [texture], [texture]);
  const mesh = meshes.group.children.find((child) => child.name.startsWith("f:"));
  if (!mesh) throw new Error("The level produced no floor geometry");
  return mesh as THREE.Mesh;
}

describe("terrain renderer motion invariants", () => {
  it("anchors floor UVs to world position, not to the camera", () => {
    // The source floor UV orientation is world-fixed and follows the cardinal
    // corner table. Because the geometry carries the UVs, a camera rotation
    // cannot reorient a tile: the UV at a world point is the tile-local
    // fraction of that point and nothing else. A cardinal boundary crossing
    // that swapped a tile's orientation would break this.
    const level = levelWith(new Map(
      [[8, 8], [9, 8], [8, 9], [9, 9]].map(([x, y]) => [`${x},${y}`, tile(TileType.Open)]),
    ));
    const triangles = trianglesOf(floorMesh(level));

    for (const tileX of [8, 9]) {
      for (const tileY of [8, 9]) {
        for (const fractionX of [0.02, 0.25, 0.5, 0.75, 0.98]) {
          for (const fractionY of [0.02, 0.25, 0.5, 0.75, 0.98]) {
            const worldX = tileX + fractionX;
            const mapY = tileY + fractionY;
            const found = triangles
              .map((triangle) => uvAtGround(triangle, worldX, mapY))
              .filter((uv): uv is THREE.Vector2 => uv !== undefined);
            expect(found.length).toBeGreaterThan(0);
            for (const uv of found) {
              expect(uv.x).toBeCloseTo(fractionX, 10);
              expect(uv.y).toBeCloseTo(fractionY, 10);
            }
          }
        }
      }
    }
  });

  it("keeps both triangles of a tile in agreement along their shared diagonal", () => {
    // Three.js rasterizes two triangles where the source submits one quad. If
    // the two disagree anywhere on the shared edge, a seam appears along the
    // tile diagonal and moves with the camera.
    const level = levelWith(new Map([["8,8", tile(TileType.Open)]]));
    const triangles = trianglesOf(floorMesh(level));
    expect(triangles).toHaveLength(2);

    for (let step = 0; step <= 32; step += 1) {
      const fraction = step / 32;
      const worldX = 8 + fraction;
      const mapY = 8 + fraction;
      const first = uvAtGround(triangles[0]!, worldX, mapY, 1e-6);
      const second = uvAtGround(triangles[1]!, worldX, mapY, 1e-6);
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      expect(first!.x).toBeCloseTo(second!.x, 10);
      expect(first!.y).toBeCloseTo(second!.y, 10);
      expect(sourceTerrainTexelAddress(first!.x, 32, "u"))
        .toBe(sourceTerrainTexelAddress(second!.x, 32, "u"));
      expect(sourceTerrainTexelAddress(first!.y, 32, "v"))
        .toBe(sourceTerrainTexelAddress(second!.y, 32, "v"));
    }
  });

  it("keeps a stationary world point on one texel under camera translation", () => {
    // The addressed texel is a function of the world point alone. Sampling the
    // same point after any camera movement must land on the same texel, so a
    // texture cannot swim or change phase while the world holds still.
    const level = levelWith(new Map(
      [[8, 8], [9, 8]].map(([x, y]) => [`${x},${y}`, tile(TileType.Open)]),
    ));
    const triangles = trianglesOf(floorMesh(level));
    const worldX = 8.3125;
    const mapY = 8.6875;
    const addresses = new Set<string>();
    for (const triangle of triangles) {
      const uv = uvAtGround(triangle, worldX, mapY);
      if (!uv) continue;
      addresses.add(
        `${sourceTerrainTexelAddress(uv.x, 32, "u")},${sourceTerrainTexelAddress(uv.y, 32, "v")}`,
      );
    }
    // 0.3125 * (32 - 1/256) truncates to column 9, and 0.6875 * (32 - 1/32)
    // truncates to row 21.
    expect(addresses).toEqual(new Set(["9,21"]));
  });

  it("advances the addressed texel monotonically and never by more than one", () => {
    // A rounding mismatch shows up as the sampled texel jumping while the
    // surface slides smoothly. Across a tile the address must rise one step at
    // a time and cover every texel of the texture exactly once.
    for (const size of [16, 32, 64]) {
      for (const axis of ["u", "v"] as const) {
        const seen: number[] = [];
        let previous = -1;
        for (let step = 0; step <= size * 16; step += 1) {
          const address = sourceTerrainTexelAddress(step / (size * 16), size, axis);
          expect(address - previous).toBeLessThanOrEqual(1);
          expect(address).toBeGreaterThanOrEqual(previous);
          if (address !== previous) seen.push(address);
          previous = address;
        }
        expect(seen).toEqual(Array.from({ length: size }, (_, index) => index));
      }
    }
  });

  it("does not reorient a diagonal tile relative to its square neighbour", () => {
    // Diagonal tiles submit a triangle instead of a quad. The surviving corners
    // must keep the same world-anchored UVs, or the texture visibly flips where
    // a diagonal meets an open tile.
    const level = levelWith(new Map([
      ["8,8", tile(TileType.Open)],
      ["9,8", tile(TileType.DiagonalSE)],
      ["10,8", tile(TileType.DiagonalSW)],
      ["11,8", tile(TileType.DiagonalNW)],
      ["12,8", tile(TileType.DiagonalNE)],
    ]));
    const triangles = trianglesOf(floorMesh(level));

    for (const tileX of [8, 9, 10, 11, 12]) {
      for (const fractionX of [0.1, 0.4, 0.6, 0.9]) {
        for (const fractionY of [0.1, 0.4, 0.6, 0.9]) {
          const uv = triangles
            .map((triangle) => uvAtGround(triangle, tileX + fractionX, 8 + fractionY))
            .find((value): value is THREE.Vector2 => value !== undefined);
          // Half of each diagonal tile is solid, so a point may be uncovered.
          if (!uv) continue;
          expect(uv.x).toBeCloseTo(fractionX, 10);
          expect(uv.y).toBeCloseTo(fractionY, 10);
        }
      }
    }
  });

  it("keeps a sloped tile's UVs anchored to the horizontal footprint", () => {
    // Slopes raise two corners. The source still assigns the tile's four
    // corner coordinates, so the UV must stay tied to the horizontal footprint
    // rather than stretching with the slope's longer surface.
    const level = levelWith(new Map([
      ["8,8", tile(TileType.SlopeN)],
      ["8,9", tile(TileType.Open, 8)],
    ]));
    const mesh = floorMesh(level);
    const triangles = trianglesOf(mesh);
    const sloped = triangles.filter((triangle) =>
      triangle.positions.some((position) => position.x >= 8 && position.x <= 9 &&
        position.z <= -8 && position.z >= -9));
    expect(sloped.length).toBeGreaterThan(0);

    for (const fractionX of [0.25, 0.75]) {
      for (const fractionY of [0.25, 0.75]) {
        const uv = sloped
          .map((triangle) => uvAtGround(triangle, 8 + fractionX, 8 + fractionY))
          .find((value): value is THREE.Vector2 => value !== undefined);
        expect(uv).toBeDefined();
        expect(uv!.x).toBeCloseTo(fractionX, 10);
        expect(uv!.y).toBeCloseTo(fractionY, 10);
      }
    }
    // The raised edge really is raised, so this is not a flat tile in disguise.
    const heights = new Set(sloped.flatMap((triangle) =>
      triangle.positions.map((position) => position.y)));
    expect(heights).toEqual(new Set([0, 8 * HEIGHT_SCALE]));
  });
});
