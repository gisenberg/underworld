import * as THREE from "three";
import {
  CEILING_HEIGHT,
  HEIGHT_SCALE,
  MAP_SIZE,
  TileType,
  tileAt,
  type Level,
  type Tile,
} from "./formats";

type Side = "left" | "right" | "front" | "back";
type Point = [x: number, y: number, height: number];

interface Bucket {
  positions: number[];
  uvs: number[];
  sourceTiles: number[];
  sourceFaces: number[];
  sourceCeilings: number[];
  sourceWallEndpoints: number[];
  sourceWallHeights: number[];
  sourceRasterPolygons: number[];
}

interface WallRasterQuad {
  endpoints: [x0: number, mapY0: number, x1: number, mapY1: number];
  heights: [bottom0: number, bottom1: number, top1: number, top0: number];
  polygonMode?: number;
}

export interface LevelMeshes {
  group: THREE.Group;
  triangleCount: number;
}

function bucketFor(buckets: Map<string, Bucket>, key: string): Bucket {
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = {
      positions: [],
      uvs: [],
      sourceTiles: [],
      sourceFaces: [],
      sourceCeilings: [],
      sourceWallEndpoints: [],
      sourceWallHeights: [],
      sourceRasterPolygons: [],
    };
    buckets.set(key, bucket);
  }
  return bucket;
}

function appendTriangle(
  bucket: Bucket,
  a: Point,
  b: Point,
  c: Point,
  uvA: [number, number],
  uvB: [number, number],
  uvC: [number, number],
  tileX: number,
  tileY: number,
  sourceFace = 0,
  wallRasterQuad?: WallRasterQuad,
  sourceCeiling = 0,
): void {
  for (const [x, mapY, height] of [a, b, c]) {
    bucket.positions.push(x, height * HEIGHT_SCALE, -mapY);
  }
  bucket.uvs.push(...uvA, ...uvB, ...uvC);
  bucket.sourceTiles.push(tileX, tileY, tileX, tileY, tileX, tileY);
  bucket.sourceFaces.push(sourceFace, sourceFace, sourceFace);
  bucket.sourceCeilings.push(sourceCeiling, sourceCeiling, sourceCeiling);
  const endpoints = wallRasterQuad?.endpoints ?? [0, 0, 0, 0];
  const heights = wallRasterQuad?.heights ?? [0, 0, 0, 0];
  bucket.sourceWallEndpoints.push(...endpoints, ...endpoints, ...endpoints);
  bucket.sourceWallHeights.push(...heights, ...heights, ...heights);
  const sourceRasterPolygon = wallRasterQuad ? wallRasterQuad.polygonMode ?? 1 : 0;
  bucket.sourceRasterPolygons.push(sourceRasterPolygon, sourceRasterPolygon, sourceRasterPolygon);
}

function appendQuad(
  bucket: Bucket,
  a: Point,
  b: Point,
  c: Point,
  d: Point,
  uvA: [number, number] = [0, 0],
  uvB: [number, number] = [1, 0],
  uvC: [number, number] = [1, 1],
  uvD: [number, number] = [0, 1],
  tileX = 0,
  tileY = 0,
  sourceFace = 0,
  wallRasterQuad?: WallRasterQuad,
  sourceCeiling = 0,
): void {
  appendTriangle(bucket, a, b, c, uvA, uvB, uvC, tileX, tileY, sourceFace, wallRasterQuad, sourceCeiling);
  appendTriangle(bucket, a, c, d, uvA, uvC, uvD, tileX, tileY, sourceFace, wallRasterQuad, sourceCeiling);
}

function edge(tile: Tile, side: Side, x: number, y: number): [Point, Point] {
  let first: Point;
  let second: Point;
  switch (side) {
    case "left":
      first = [x, y, tile.floorHeight];
      second = [x, y + 1, tile.floorHeight];
      break;
    case "right":
      first = [x + 1, y, tile.floorHeight];
      second = [x + 1, y + 1, tile.floorHeight];
      break;
    case "front":
      first = [x, y + 1, tile.floorHeight];
      second = [x + 1, y + 1, tile.floorHeight];
      break;
    case "back":
      first = [x, y, tile.floorHeight];
      second = [x + 1, y, tile.floorHeight];
      break;
  }

  const slope = 8;
  if (side === "left") {
    if (tile.type === TileType.SlopeW || tile.type === TileType.SlopeS) first[2] += slope;
    if (tile.type === TileType.SlopeW || tile.type === TileType.SlopeN) second[2] += slope;
    if (tile.type === TileType.DiagonalSE || tile.type === TileType.DiagonalNE) first[2] = second[2] = CEILING_HEIGHT;
  } else if (side === "right") {
    if (tile.type === TileType.SlopeE || tile.type === TileType.SlopeS) first[2] += slope;
    if (tile.type === TileType.SlopeE || tile.type === TileType.SlopeN) second[2] += slope;
    if (tile.type === TileType.DiagonalSW || tile.type === TileType.DiagonalNW) first[2] = second[2] = CEILING_HEIGHT;
  } else if (side === "front") {
    if (tile.type === TileType.SlopeN || tile.type === TileType.SlopeW) first[2] += slope;
    if (tile.type === TileType.SlopeN || tile.type === TileType.SlopeE) second[2] += slope;
    if (tile.type === TileType.DiagonalSE || tile.type === TileType.DiagonalSW) first[2] = second[2] = CEILING_HEIGHT;
  } else {
    if (tile.type === TileType.SlopeS || tile.type === TileType.SlopeW) first[2] += slope;
    if (tile.type === TileType.SlopeS || tile.type === TileType.SlopeE) second[2] += slope;
    if (tile.type === TileType.DiagonalNW || tile.type === TileType.DiagonalNE) first[2] = second[2] = CEILING_HEIGHT;
  }

  return [first, second];
}

function neighbor(level: Level, side: Side, x: number, y: number): [Tile | undefined, number, number, Side] {
  switch (side) {
    case "left":
      return [tileAt(level, x - 1, y), x - 1, y, "right"];
    case "right":
      return [tileAt(level, x + 1, y), x + 1, y, "left"];
    case "front":
      return [tileAt(level, x, y + 1), x, y + 1, "back"];
    case "back":
      return [tileAt(level, x, y - 1), x, y - 1, "front"];
  }
}

function sideIsAbsentOnDiagonal(type: TileType, side: Side): boolean {
  return (
    (type === TileType.DiagonalSE && (side === "left" || side === "front")) ||
    (type === TileType.DiagonalSW && (side === "right" || side === "front")) ||
    (type === TileType.DiagonalNW && (side === "right" || side === "back")) ||
    (type === TileType.DiagonalNE && (side === "left" || side === "back"))
  );
}

function appendWall(
  bucket: Bucket,
  bottomA: Point,
  bottomB: Point,
  topA: number,
  topB: number,
  tileX: number,
  tileY: number,
  sourceFace: number,
): void {
  const vA = (CEILING_HEIGHT - bottomA[2]) / 32;
  const vB = (CEILING_HEIGHT - bottomB[2]) / 32;
  const vTopB = (CEILING_HEIGHT - topB) / 32;
  const vTopA = (CEILING_HEIGHT - topA) / 32;
  appendQuad(
    bucket,
    bottomA,
    bottomB,
    [bottomB[0], bottomB[1], topB],
    [bottomA[0], bottomA[1], topA],
    [0, vA],
    [1, vB],
    [1, vTopB],
    [0, vTopA],
    tileX,
    tileY,
    sourceFace,
    {
      endpoints: [bottomA[0], bottomA[1], bottomB[0], bottomB[1]],
      heights: [
        bottomA[2] * HEIGHT_SCALE,
        bottomB[2] * HEIGHT_SCALE,
        topB * HEIGHT_SCALE,
        topA * HEIGHT_SCALE,
      ],
    },
  );
}

function appendFloorAndCeiling(buckets: Map<string, Bucket>, tile: Tile, x: number, y: number): void {
  const floor = bucketFor(buckets, `f:${tile.floorTexture}`);
  const ceiling = bucketFor(buckets, `c:${tile.ceilingTexture}`);
  const h = tile.floorHeight;
  const hs = h + 8;
  const sw: Point = [x, y, h];
  const se: Point = [x + 1, y, h];
  const ne: Point = [x + 1, y + 1, h];
  const nw: Point = [x, y + 1, h];
  const ceilingRasterQuad: WallRasterQuad = {
    endpoints: [x, y, x + 1, y + 1],
    heights: [
      CEILING_HEIGHT * HEIGHT_SCALE,
      CEILING_HEIGHT * HEIGHT_SCALE,
      CEILING_HEIGHT * HEIGHT_SCALE,
      CEILING_HEIGHT * HEIGHT_SCALE,
    ],
  };

  if (tile.type === TileType.SlopeN) {
    ne[2] = nw[2] = hs;
  } else if (tile.type === TileType.SlopeS) {
    sw[2] = se[2] = hs;
  } else if (tile.type === TileType.SlopeE) {
    se[2] = ne[2] = hs;
  } else if (tile.type === TileType.SlopeW) {
    sw[2] = nw[2] = hs;
  }

  const floorRasterQuad: WallRasterQuad = {
    endpoints: [x, y, x + 1, y + 1],
    heights: [
      sw[2] * HEIGHT_SCALE,
      se[2] * HEIGHT_SCALE,
      ne[2] * HEIGHT_SCALE,
      nw[2] * HEIGHT_SCALE,
    ],
  };

  if (tile.type === TileType.DiagonalSE) {
    floorRasterQuad.polygonMode = 2;
    ceilingRasterQuad.polygonMode = 2;
    appendTriangle(floor, sw, se, ne, [0, 0], [1, 0], [1, 1], x, y, 0, floorRasterQuad);
    appendTriangle(
      ceiling,
      [x, y, CEILING_HEIGHT],
      [x + 1, y + 1, CEILING_HEIGHT],
      [x + 1, y, CEILING_HEIGHT],
      [0, 0],
      [1, 1],
      [1, 0],
      x,
      y,
      0,
      ceilingRasterQuad,
      1,
    );
  } else if (tile.type === TileType.DiagonalSW) {
    floorRasterQuad.polygonMode = 3;
    ceilingRasterQuad.polygonMode = 3;
    appendTriangle(floor, sw, se, nw, [0, 0], [1, 0], [0, 1], x, y, 0, floorRasterQuad);
    appendTriangle(
      ceiling,
      [x, y, CEILING_HEIGHT],
      [x, y + 1, CEILING_HEIGHT],
      [x + 1, y, CEILING_HEIGHT],
      [0, 0],
      [0, 1],
      [1, 0],
      x,
      y,
      0,
      ceilingRasterQuad,
      1,
    );
  } else if (tile.type === TileType.DiagonalNW) {
    floorRasterQuad.polygonMode = 4;
    ceilingRasterQuad.polygonMode = 4;
    appendTriangle(floor, sw, ne, nw, [0, 0], [1, 1], [0, 1], x, y, 0, floorRasterQuad);
    appendTriangle(
      ceiling,
      [x, y, CEILING_HEIGHT],
      [x, y + 1, CEILING_HEIGHT],
      [x + 1, y + 1, CEILING_HEIGHT],
      [0, 0],
      [0, 1],
      [1, 1],
      x,
      y,
      0,
      ceilingRasterQuad,
      1,
    );
  } else if (tile.type === TileType.DiagonalNE) {
    floorRasterQuad.polygonMode = 5;
    ceilingRasterQuad.polygonMode = 5;
    appendTriangle(floor, nw, se, ne, [0, 1], [1, 0], [1, 1], x, y, 0, floorRasterQuad);
    appendTriangle(
      ceiling,
      [x, y + 1, CEILING_HEIGHT],
      [x + 1, y + 1, CEILING_HEIGHT],
      [x + 1, y, CEILING_HEIGHT],
      [0, 1],
      [1, 1],
      [1, 0],
      x,
      y,
      0,
      ceilingRasterQuad,
      1,
    );
  } else {
    appendQuad(
      floor,
      sw,
      se,
      ne,
      nw,
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      x,
      y,
      0,
      floorRasterQuad,
    );
    appendQuad(
      ceiling,
      [x, y, CEILING_HEIGHT],
      [x, y + 1, CEILING_HEIGHT],
      [x + 1, y + 1, CEILING_HEIGHT],
      [x + 1, y, CEILING_HEIGHT],
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
      x,
      y,
      0,
      ceilingRasterQuad,
      1,
    );
  }
}

function appendTileWalls(buckets: Map<string, Bucket>, level: Level, tile: Tile, x: number, y: number): void {
  const walls = bucketFor(buckets, `w:${tile.wallTexture}`);
  if (tile.type === TileType.DiagonalSE) {
    appendWall(
      walls,
      [x, y, tile.floorHeight],
      [x + 1, y + 1, tile.floorHeight],
      CEILING_HEIGHT,
      CEILING_HEIGHT,
      x,
      y,
      5,
    );
  }
  if (tile.type === TileType.DiagonalSW) {
    appendWall(
      walls,
      [x, y + 1, tile.floorHeight],
      [x + 1, y, tile.floorHeight],
      CEILING_HEIGHT,
      CEILING_HEIGHT,
      x,
      y,
      5,
    );
  }
  if (tile.type === TileType.DiagonalNW) {
    appendWall(
      walls,
      [x + 1, y + 1, tile.floorHeight],
      [x, y, tile.floorHeight],
      CEILING_HEIGHT,
      CEILING_HEIGHT,
      x,
      y,
      5,
    );
  }
  if (tile.type === TileType.DiagonalNE) {
    appendWall(
      walls,
      [x + 1, y, tile.floorHeight],
      [x, y + 1, tile.floorHeight],
      CEILING_HEIGHT,
      CEILING_HEIGHT,
      x,
      y,
      5,
    );
  }

  for (const side of ["left", "right", "front", "back"] as const) {
    if (sideIsAbsentOnDiagonal(tile.type, side)) continue;
    const [bottomA, bottomB] = edge(tile, side, x, y);
    const [adjacent, adjacentX, adjacentY, adjacentSide] = neighbor(level, side, x, y);
    let topA = CEILING_HEIGHT;
    let topB = CEILING_HEIGHT;

    if (adjacent && adjacent.type !== TileType.Solid) {
      const [adjacentA, adjacentB] = edge(adjacent, adjacentSide, adjacentX, adjacentY);
      topA = adjacentA[2];
      topB = adjacentB[2];
      if (topA === CEILING_HEIGHT && topB === CEILING_HEIGHT) {
        topA = topB = CEILING_HEIGHT;
      }
      if (topA < bottomA[2] || topB < bottomB[2]) continue;
    }

    if (bottomA[2] === topA && bottomB[2] === topB) continue;
    const sourceFace = side === "left" ? 1 : side === "right" ? 2 : side === "front" ? 3 : 4;
    appendWall(walls, bottomA, bottomB, topA, topB, x, y, sourceFace);
  }
}

export function buildLevelMeshes(
  level: Level,
  wallTextures: THREE.Texture[],
  floorTextures: THREE.Texture[],
): LevelMeshes {
  const buckets = new Map<string, Bucket>();

  for (let y = 0; y < MAP_SIZE; y += 1) {
    for (let x = 0; x < MAP_SIZE; x += 1) {
      const tile = tileAt(level, x, y)!;
      if (tile.type === TileType.Solid) continue;
      appendTileWalls(buckets, level, tile, x, y);
      appendFloorAndCeiling(buckets, tile, x, y);
    }
  }

  const group = new THREE.Group();
  group.name = `Ultima Underworld level ${level.index + 1}`;
  let triangleCount = 0;

  for (const [key, bucket] of buckets) {
    if (bucket.positions.length === 0) continue;
    const [kind, encodedIndex] = key.split(":");
    const textureIndex = Number(encodedIndex);
    const texture = kind === "w" ? wallTextures[textureIndex] : floorTextures[textureIndex];
    if (!texture) {
      throw new Error(`Level references missing ${kind === "w" ? "wall" : "floor"} texture ${textureIndex}`);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(bucket.positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(bucket.uvs, 2));
    geometry.setAttribute("sourceTile", new THREE.Float32BufferAttribute(bucket.sourceTiles, 2));
    geometry.setAttribute("sourceFace", new THREE.Float32BufferAttribute(bucket.sourceFaces, 1));
    geometry.setAttribute(
      "sourceCeiling",
      new THREE.Float32BufferAttribute(bucket.sourceCeilings, 1),
    );
    geometry.setAttribute(
      "sourceWallEndpoints",
      new THREE.Float32BufferAttribute(bucket.sourceWallEndpoints, 4),
    );
    geometry.setAttribute(
      "sourceWallHeights",
      new THREE.Float32BufferAttribute(bucket.sourceWallHeights, 4),
    );
    geometry.setAttribute(
      "sourceRasterPolygon",
      new THREE.Float32BufferAttribute(bucket.sourceRasterPolygons, 1),
    );
    geometry.computeBoundingSphere();
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      fog: true,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = key;
    group.add(mesh);
    triangleCount += bucket.positions.length / 9;
  }

  return { group, triangleCount };
}

export function setLevelCeilingsVisible(meshes: LevelMeshes, visible: boolean): void {
  for (const child of meshes.group.children) {
    if (child.name.startsWith("c:")) child.visible = visible;
  }
}
