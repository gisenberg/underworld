import * as THREE from "three";
import type { ProjectileTrapEvent } from "./activation";
import type { CritterTextureFrame, CritterTextures } from "./assets";
import type { ObjectProperties } from "./game-data";
import { SkillRollResult, criticalDamage, flankingBonus, skillRoll } from "./combat";
import { UW1_MODEL_BY_ITEM, type BuiltInModel } from "./models";
import {
  CEILING_HEIGHT,
  HEIGHT_SCALE,
  floorHeightAt,
  isPointOpen,
  tileAt,
  type Level,
  type LevelObject,
} from "./formats";

const DOOR_FIRST = 0x140;
const DOOR_LAST = 0x14f;
const PORTCULLIS_STYLE = 6;
const SECRET_DOOR_STYLE = 7;
const PILLAR_ID = 0x160;
const BRIDGE_ID = 0x164;
const DOOR_WIDTH = 2 / 3;
const DOOR_HEIGHT = 7 / 8;
const DOOR_TRAVEL_SECONDS = 1.3;
const PORTCULLIS_LIFT = 11 / 12;
const OBJECT_SIZE = 0.25;
const DECAL_SIZE = 1 / 8;
const INTERACTION_REACH = 1.5;

export interface WorldTarget {
  object: LevelObject;
  distance: number;
}

export interface WorldObjectAssets {
  objectTextures: Array<THREE.Texture | null>;
  doorTextures: Array<THREE.Texture | null>;
  decalTextures: Array<THREE.Texture | null>;
  modelTextures: Array<THREE.Texture | null>;
  wallTextures: THREE.Texture[];
  floorTextures: THREE.Texture[];
  critterTextures: Map<number, CritterTextures>;
  builtInModels: BuiltInModel[];
  palette: Uint8Array;
  specificObjectProperties?: ObjectProperties;
}

export interface WorldObjectCallbacks {
  damagePlayer(damage: number, poisonDamage: number, equipmentDamage: number): void;
  damagePlayerWeapon?(equipmentDamage: number): void;
  playerDefense?(): number;
  playerDetectionModifier?(): number;
  worldChanged?(): void;
  critterKilled?(experience: number, object: LevelObject): void;
  talkToNpc?(object: LevelObject): void;
}

interface MapPoint {
  x: number;
  y: number;
}

interface MapSegment {
  start: MapPoint;
  end: MapPoint;
}

interface DoorRuntime {
  object: LevelObject;
  pivot: THREE.Group;
  leaf: THREE.Object3D;
  pickables: THREE.Object3D[];
  frameSegments: MapSegment[];
  hinge: MapPoint;
  closedAngle: number;
  openingSign: number;
  floorHeight: number;
  portcullis: boolean;
  openness: number;
  target: number;
}

interface CritterRuntime {
  object: LevelObject;
  sprite: THREE.Sprite;
  critter: CritterTextures;
  animationSlot: number;
  sequence: number[];
  framePosition: number;
  elapsed: number;
  displayedFrame: number;
  health: number;
  dyingRemaining?: number;
  attackCooldown: number;
  attackImpactRemaining?: number;
  rangedImpactRemaining?: number;
  pendingRangedAttack?: CritterRangedAttack;
  attackProfile: number;
  path: MapPoint[];
  pathTargetX: number;
  pathTargetY: number;
  repathRemaining: number;
  wanderTarget?: MapPoint;
  wanderWait: number;
}

interface ProjectileRuntime {
  object: LevelObject;
  roots: THREE.Object3D[];
  velocity: THREE.Vector3;
  remaining: number;
  damage?: number;
  attackScore?: number;
  targetsPlayer?: boolean;
  poisonDamage?: number;
  equipmentDamage?: number;
}

interface CritterRangedAttack {
  itemId: number;
  damage: number;
  attackScore?: number;
  poisonDamage: number;
  equipmentDamage: number;
}

const RANGED_CRITTERS = new Set([0x46, 0x47, 0x4c, 0x4d, 0x4e]);
const HARDCODED_MAGIC_CRITTERS = new Set([
  0x45, 0x4b, 0x51, 0x66, 0x67, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x73, 0x78, 0x7a, 0x7b,
]);

export function critterAttackKind(
  itemId: number,
  spells: readonly number[],
): "magic" | "ranged" | "melee" {
  if (HARDCODED_MAGIC_CRITTERS.has(itemId) || spells.some((spell) => spell > 0)) return "magic";
  if (RANGED_CRITTERS.has(itemId)) return "ranged";
  return "melee";
}

function objectName(object: LevelObject): string {
  return `object ${object.listIndex.toString(16).padStart(3, "0")} item ${object.itemId.toString(16).padStart(3, "0")}`;
}

function objectPosition(object: LevelObject): THREE.Vector3 {
  return new THREE.Vector3(
    object.tileX + (object.x + 1) / 8,
    object.z * HEIGHT_SCALE,
    -(object.tileY + (object.y + 1) / 8),
  );
}

function findTilePath(
  level: Level,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  category: number,
): MapPoint[] {
  if (startX === targetX && startY === targetY) return [];
  const targetTile = tileAt(level, targetX, targetY);
  const canEnter = (tile: ReturnType<typeof tileAt>): boolean => {
    if (!tile || !isPointOpen(tile, 0.5, 0.5)) return false;
    if (category === 3) return tile.isWater;
    if (category === 0 || category === 2) return true;
    return !tile.isWater && !tile.isLava;
  };
  if (!canEnter(targetTile)) return [];
  const predecessors = new Int16Array(64 * 64);
  predecessors.fill(-1);
  const queue = new Int16Array(64 * 64);
  const start = startY * 64 + startX;
  const target = targetY * 64 + targetX;
  let queueStart = 0;
  let queueEnd = 1;
  queue[0] = start;
  predecessors[start] = start;

  while (queueStart < queueEnd && predecessors[target] === -1) {
    const current = queue[queueStart++]!;
    const x = current & 63;
    const y = current >> 6;
    const currentTile = tileAt(level, x, y)!;
    const currentHeight = floorHeightAt(currentTile, 0.5, 0.5);
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
      const nextX = x + dx;
      const nextY = y + dy;
      const next = nextY * 64 + nextX;
      if (nextX < 0 || nextY < 0 || nextX >= 64 || nextY >= 64 || predecessors[next] !== -1) continue;
      const nextTile = tileAt(level, nextX, nextY);
      if (!canEnter(nextTile)) continue;
      if (category !== 0 && category !== 2 &&
        Math.abs(floorHeightAt(nextTile!, 0.5, 0.5) - currentHeight) > 16) continue;
      predecessors[next] = current;
      queue[queueEnd++] = next;
    }
  }
  if (predecessors[target] === -1) return [];
  const path: MapPoint[] = [];
  for (let current = target; current !== start; current = predecessors[current]!) {
    path.push({ x: (current & 63) + 0.5, y: (current >> 6) + 0.5 });
  }
  path.reverse();
  return path;
}

function basicMaterial(texture: THREE.Texture, transparent: boolean): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    map: texture,
    transparent,
    alphaTest: transparent ? 0.1 : 0,
    depthWrite: true,
    fog: true,
    side: THREE.DoubleSide,
  });
}

function quadGeometry(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  u0 = 0,
  u1 = 1,
  v0 = 0,
  v1 = 1,
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute([
      x0, y0, 0,
      x1, y0, 0,
      x1, y1, 0,
      x0, y0, 0,
      x1, y1, 0,
      x0, y1, 0,
    ], 3),
  );
  geometry.setAttribute(
    "uv",
    new THREE.Float32BufferAttribute([
      u0, v0,
      u1, v0,
      u1, v1,
      u0, v0,
      u1, v1,
      u0, v1,
    ], 2),
  );
  geometry.computeBoundingSphere();
  return geometry;
}

function headingAngle(heading: number): number {
  switch (heading & 7) {
    case 0: return 0;
    case 1: return -Math.PI / 4;
    case 2: return -Math.PI / 2;
    case 3: return -3 * Math.PI / 4;
    case 4: return Math.PI;
    case 5: return 3 * Math.PI / 4;
    case 6: return Math.PI / 2;
    case 7: return Math.PI / 4;
    default: return 0;
  }
}

function along(center: MapPoint, angle: number, distance: number): MapPoint {
  return {
    x: center.x + Math.cos(angle) * distance,
    y: center.y + Math.sin(angle) * distance,
  };
}

function pointSegmentDistance(point: MapPoint, segment: MapSegment): number {
  const dx = segment.end.x - segment.start.x;
  const dy = segment.end.y - segment.start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(point.x - segment.start.x, point.y - segment.start.y);
  const amount = THREE.MathUtils.clamp(
    ((point.x - segment.start.x) * dx + (point.y - segment.start.y) * dy) / lengthSquared,
    0,
    1,
  );
  return Math.hypot(
    point.x - (segment.start.x + dx * amount),
    point.y - (segment.start.y + dy * amount),
  );
}

export function hasTileLineOfSight(
  level: Level,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
): boolean {
  const distance = Math.hypot(endX - startX, endY - startY);
  const steps = Math.max(1, Math.ceil(distance / 0.05));
  for (let step = 1; step < steps; step += 1) {
    const amount = step / steps;
    const worldX = startX + (endX - startX) * amount;
    const mapY = startY + (endY - startY) * amount;
    const tileX = Math.floor(worldX);
    const tileY = Math.floor(mapY);
    const tile = tileAt(level, tileX, tileY);
    if (!tile || !isPointOpen(tile, worldX - tileX, mapY - tileY)) return false;
  }
  return true;
}

function isDoor(object: LevelObject): boolean {
  return object.itemId >= DOOR_FIRST && object.itemId <= DOOR_LAST;
}

function isDecal(object: LevelObject): boolean {
  return (
    (object.itemId >= 0x170 && object.itemId <= 0x17f) ||
    object.itemId === 0x161 ||
    object.itemId === 0x162 ||
    object.itemId === 0x166
  );
}

function isTmapObject(object: LevelObject): boolean {
  return object.itemId === 0x16e || object.itemId === 0x16f;
}

function addOrdinarySprite(
  group: THREE.Group,
  object: LevelObject,
  objectTextures: Array<THREE.Texture | null>,
): void {
  let graphicId = object.itemId;
  if (graphicId >= 0xe8 && graphicId < 0x100) graphicId = 0xe0;
  const texture = objectTextures[graphicId];
  if (!texture) return;

  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    alphaTest: 0.1,
    depthWrite: true,
    fog: true,
  });
  const sprite = new THREE.Sprite(material);
  sprite.center.set(0.5, 0);
  sprite.scale.set(OBJECT_SIZE, OBJECT_SIZE, 1);
  sprite.position.copy(objectPosition(object));
  sprite.name = objectName(object);
  sprite.userData.object = object;
  group.add(sprite);
}

function usableSequence(critter: CritterTextures, slot: number): number[] | undefined {
  const sequence = critter.animations[slot]?.filter((frame) => frame !== 0xff && frame < critter.frames.length);
  return sequence && sequence.length > 0 ? sequence : undefined;
}

function fallbackSequence(critter: CritterTextures, preferredSlot: number): { slot: number; sequence: number[] } | undefined {
  for (const slot of [preferredSlot, 0x24, 0, ...critter.animations.keys()]) {
    const sequence = usableSequence(critter, slot);
    if (sequence) return { slot, sequence };
  }
  return undefined;
}

function applyCritterFrame(runtime: CritterRuntime, frameIndex: number): void {
  if (frameIndex === runtime.displayedFrame) return;
  const frame: CritterTextureFrame | undefined = runtime.critter.frames[frameIndex];
  if (!frame) return;
  const material = runtime.sprite.material;
  material.map = frame.texture;
  material.needsUpdate = true;
  runtime.sprite.center.set(
    frame.width === 0 ? 0.5 : frame.hotspotX / frame.width,
    (frame.height === 0 ? 0 : 1 - frame.hotspotY / frame.height) - (runtime.object.itemId === 0x40 ? 0.25 : 0),
  );
  runtime.displayedFrame = frameIndex;
}

function addCritter(
  group: THREE.Group,
  object: LevelObject,
  assets: WorldObjectAssets,
): CritterRuntime | undefined {
  const critter = assets.critterTextures.get(object.itemId - 0x40);
  if (!critter) return undefined;
  const selected = fallbackSequence(critter, 0x24);
  if (!selected) return undefined;
  const firstFrame = critter.frames[selected.sequence[0]!];
  if (!firstFrame) return undefined;

  const material = new THREE.SpriteMaterial({
    map: firstFrame.texture,
    transparent: true,
    alphaTest: 0.1,
    depthWrite: true,
    fog: true,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(0.8, 0.88, 1);
  sprite.position.copy(objectPosition(object));
  sprite.name = objectName(object);
  sprite.userData.object = object;
  group.add(sprite);

  const runtime: CritterRuntime = {
    object,
    sprite,
    critter,
    animationSlot: selected.slot,
    sequence: selected.sequence,
    framePosition: 0,
    elapsed: 0,
    displayedFrame: -1,
    health: object.mobile?.hitPoints ||
      assets.specificObjectProperties?.critters[object.itemId - 0x40]?.vitality || 1,
    attackCooldown: 0,
    attackProfile: 0,
    path: [],
    pathTargetX: -1,
    pathTargetY: -1,
    repathRemaining: 0,
    wanderWait: 0,
  };
  applyCritterFrame(runtime, selected.sequence[0]!);
  return runtime;
}

function idleSlotForViewer(runtime: CritterRuntime, camera: THREE.Camera): number {
  const mapX = runtime.sprite.position.x;
  const mapY = -runtime.sprite.position.z;
  const viewerAngle = Math.atan2(-camera.position.z - mapY, camera.position.x - mapX);
  const facingAngle = Math.PI / 2 + runtime.object.heading * Math.PI / 4;
  const relativeAngle = Math.atan2(
    Math.sin(viewerAngle - facingAngle),
    Math.cos(viewerAngle - facingAngle),
  );
  const direction = (Math.round(relativeAngle / (Math.PI / 4)) + 8) % 8;
  return [0x24, 0x25, 0x26, 0x27, 0x20, 0x21, 0x22, 0x23][direction]!;
}

function addDecal(group: THREE.Group, object: LevelObject, assets: WorldObjectAssets): void {
  let texture: THREE.Texture | null | undefined;
  if (object.itemId === 0x161) texture = assets.modelTextures[object.flags + 4];
  else if (object.itemId === 0x162) texture = assets.modelTextures[object.flags + 12];
  else if (object.itemId === 0x166) texture = assets.modelTextures[(object.flags & 7) + 20];
  else texture = assets.decalTextures[object.itemId & 0x0f];
  if (!texture) return;

  let x = object.tileX;
  let mapY = object.tileY;
  switch (object.heading & 7) {
    case 0: x += object.x / 8; mapY += 0.998; break;
    case 2: x += 0.998; mapY += object.y / 8; break;
    case 4: x += object.x / 8; mapY += 0.002; break;
    case 6: x += 0.002; mapY += object.y / 8; break;
    default: x += object.x / 8; mapY += object.y / 8; break;
  }
  const angle = headingAngle(object.heading);
  x += Math.cos(angle) * DECAL_SIZE / 2;
  mapY += Math.sin(angle) * DECAL_SIZE / 2;

  const mesh = new THREE.Mesh(
    quadGeometry(-DECAL_SIZE / 2, DECAL_SIZE / 2, 0, DECAL_SIZE),
    basicMaterial(texture, true),
  );
  mesh.position.set(x, object.z * HEIGHT_SCALE, -mapY);
  mesh.rotation.y = angle;
  mesh.name = objectName(object);
  mesh.userData.object = object;
  mesh.renderOrder = 1;
  group.add(mesh);
}

function addTmapObject(group: THREE.Group, level: Level, object: LevelObject, assets: WorldObjectAssets): void {
  const mappingIndex = object.owner < level.wallTextureMap.length ? object.owner : 0;
  const texture = assets.wallTextures[level.wallTextureMap[mappingIndex]!];
  if (!texture) return;

  const xFraction = object.x > 4 ? object.x + 1 : object.x;
  const yFraction = object.y > 4 ? object.y + 1 : object.y;
  const mesh = new THREE.Mesh(
    quadGeometry(-0.5, 0.5, 0, 1),
    basicMaterial(texture, false),
  );
  mesh.position.set(
    object.tileX + xFraction / 8,
    object.z * HEIGHT_SCALE,
    -(object.tileY + yFraction / 8),
  );
  mesh.rotation.y = headingAngle(object.heading);
  mesh.name = objectName(object);
  mesh.userData.object = object;
  mesh.renderOrder = 1;
  group.add(mesh);
}

function addPillar(group: THREE.Group, level: Level, object: LevelObject, assets: WorldObjectAssets): void {
  const texture = assets.modelTextures[object.flags & 3];
  const tile = tileAt(level, object.tileX, object.tileY);
  if (!texture || !tile) return;
  const floor = tile.floorHeight * HEIGHT_SCALE;
  const height = CEILING_HEIGHT * HEIGHT_SCALE - floor;
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, height, 0.05),
    basicMaterial(texture, true),
  );
  const position = objectPosition(object);
  mesh.position.set(position.x, floor + height / 2, position.z);
  mesh.name = objectName(object);
  mesh.userData.object = object;
  group.add(mesh);
}

function addBridge(group: THREE.Group, level: Level, object: LevelObject, assets: WorldObjectAssets): void {
  const textureSelector = (object.enchanted ? 8 : 0) | object.flags;
  const texture = textureSelector < 2
    ? assets.modelTextures[30 + textureSelector]
    : assets.floorTextures[level.floorTextureMap[textureSelector - 2] ?? level.floorTextureMap[0]!];
  if (!texture) return;
  const thickness = 0.062;
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, thickness, 1),
    basicMaterial(texture, textureSelector < 2),
  );
  mesh.position.set(
    object.tileX + 0.5,
    object.z * HEIGHT_SCALE + thickness / 2,
    -(object.tileY + 0.5),
  );
  mesh.name = objectName(object);
  mesh.userData.object = object;
  group.add(mesh);
}

function addBuiltInModel(
  group: THREE.Group,
  object: LevelObject,
  model: BuiltInModel | undefined,
  palette: Uint8Array,
): boolean {
  if (!model || model.triangles.length === 0 || palette.length !== 256 * 4) return false;
  const buckets = new Map<number, number[]>();
  for (const triangle of model.triangles) {
    let positions = buckets.get(triangle.colorIndex);
    if (!positions) {
      positions = [];
      buckets.set(triangle.colorIndex, positions);
    }
    for (const vertex of triangle.vertices) positions.push(vertex.x, vertex.z, -vertex.y);
  }

  const modelGroup = new THREE.Group();
  for (const [colorIndex, positions] of buckets) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    const paletteOffset = colorIndex * 4;
    const material = new THREE.MeshLambertMaterial({
      color: new THREE.Color(
        palette[paletteOffset]! / 255,
        palette[paletteOffset + 1]! / 255,
        palette[paletteOffset + 2]! / 255,
      ),
      fog: true,
      side: THREE.DoubleSide,
      flatShading: true,
    });
    modelGroup.add(new THREE.Mesh(geometry, material));
  }
  modelGroup.position.copy(objectPosition(object));
  modelGroup.rotation.y = object.heading * Math.PI / 4;
  modelGroup.name = objectName(object);
  modelGroup.userData.object = object;
  group.add(modelGroup);
  return true;
}

function addFramePiece(
  frame: THREE.Group,
  material: THREE.Material,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
): void {
  if (y1 <= y0) return;
  frame.add(new THREE.Mesh(quadGeometry(x0, x1, y0, y1, u0, u1, v0, v1), material));
}

function buildPortcullisLeaf(): { leaf: THREE.Group; pickables: THREE.Mesh[] } {
  const leaf = new THREE.Group();
  const pickables: THREE.Mesh[] = [];
  const material = new THREE.MeshBasicMaterial({ color: 0x777b78, fog: true });
  const radius = 0.025;

  for (const x of [-DOOR_WIDTH / 3, 0, DOOR_WIDTH / 3]) {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, DOOR_HEIGHT, 6), material);
    bar.position.set(x, DOOR_HEIGHT / 2, 0);
    leaf.add(bar);
    pickables.push(bar);
  }
  for (const y of [DOOR_HEIGHT / 8, 3 * DOOR_HEIGHT / 8, 5 * DOOR_HEIGHT / 8, 7 * DOOR_HEIGHT / 8]) {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, DOOR_WIDTH, 6), material);
    bar.position.set(0, y, 0);
    bar.rotation.z = Math.PI / 2;
    leaf.add(bar);
    pickables.push(bar);
  }
  return { leaf, pickables };
}

function buildDoor(
  group: THREE.Group,
  level: Level,
  object: LevelObject,
  assets: WorldObjectAssets,
): DoorRuntime | undefined {
  const tile = tileAt(level, object.tileX, object.tileY);
  if (!tile) return undefined;

  const style = object.itemId & 7;
  const wallTexture = assets.wallTextures[tile.wallTexture];
  const doorTexture = style === SECRET_DOOR_STYLE
      ? wallTexture
      : assets.doorTextures[level.doorTextureMap[style]!];
  if (!wallTexture || (style !== PORTCULLIS_STYLE && !doorTexture)) return undefined;

  const closedAngle = headingAngle(object.heading & 6);
  const frameCenter: MapPoint = (object.heading & 2) === 0
    ? { x: object.tileX + 0.5, y: object.tileY + (object.y + 1) / 8 }
    : { x: object.tileX + (object.x + 1) / 8, y: object.tileY + 0.5 };
  const floorHeight = tile.floorHeight * HEIGHT_SCALE;
  const bridge = level.objects.find((candidate) => (
    candidate.itemId === BRIDGE_ID &&
    candidate.tileX === object.tileX &&
    candidate.tileY === object.tileY
  ));
  const baseHeight = bridge ? bridge.z * HEIGHT_SCALE : floorHeight;
  const ceiling = CEILING_HEIGHT * HEIGHT_SCALE;

  const frame = new THREE.Group();
  frame.position.set(frameCenter.x, baseHeight, -frameCenter.y);
  frame.rotation.y = closedAngle;
  frame.name = `${objectName(object)} frame`;
  const frameMaterial = basicMaterial(wallTexture, false);
  const frameHeight = ceiling - baseHeight;
  addFramePiece(frame, frameMaterial, -0.5, -DOOR_WIDTH / 2, 0, frameHeight, 0, 1 / 6, 0, frameHeight);
  addFramePiece(frame, frameMaterial, DOOR_WIDTH / 2, 0.5, 0, frameHeight, 5 / 6, 1, 0, frameHeight);
  addFramePiece(
    frame,
    frameMaterial,
    -DOOR_WIDTH / 2,
    DOOR_WIDTH / 2,
    DOOR_HEIGHT,
    frameHeight,
    1 / 6,
    5 / 6,
    DOOR_HEIGHT,
    frameHeight,
  );
  group.add(frame);

  const portcullis = style === PORTCULLIS_STYLE;
  const hinge = portcullis ? frameCenter : along(frameCenter, closedAngle, -DOOR_WIDTH / 2);
  const pivot = new THREE.Group();
  pivot.position.set(hinge.x, baseHeight, -hinge.y);
  pivot.rotation.y = closedAngle;
  pivot.name = `${objectName(object)} leaf`;
  const portcullisParts = portcullis ? buildPortcullisLeaf() : undefined;
  const leaf = portcullisParts?.leaf ?? new THREE.Mesh(
    quadGeometry(0, DOOR_WIDTH, 0, DOOR_HEIGHT),
    basicMaterial(doorTexture!, style !== SECRET_DOOR_STYLE),
  );
  const pickables = portcullisParts?.pickables ?? [leaf];
  leaf.name = objectName(object);
  leaf.userData.object = object;
  pivot.add(leaf);
  group.add(pivot);

  const openInitially = object.itemId >= DOOR_FIRST + 8 ? 1 : 0;
  const openingSign = object.doorDirection ? -1 : 1;
  if (portcullis) leaf.position.y = openInitially * PORTCULLIS_LIFT;
  else pivot.rotation.y = closedAngle + openInitially * openingSign * Math.PI / 2;

  const leftEdge = along(frameCenter, closedAngle, -0.5);
  const leftOpening = along(frameCenter, closedAngle, -DOOR_WIDTH / 2);
  const rightOpening = along(frameCenter, closedAngle, DOOR_WIDTH / 2);
  const rightEdge = along(frameCenter, closedAngle, 0.5);
  return {
    object,
    pivot,
    leaf,
    pickables,
    frameSegments: [
      { start: leftEdge, end: leftOpening },
      { start: rightOpening, end: rightEdge },
    ],
    hinge,
    closedAngle,
    openingSign,
    floorHeight: baseHeight,
    portcullis,
    openness: openInitially,
    target: openInitially,
  };
}

export class WorldObjects {
  readonly group = new THREE.Group();
  private readonly doors: DoorRuntime[] = [];
  private readonly critters: CritterRuntime[] = [];
  private readonly projectiles: ProjectileRuntime[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly rootsByObject = new Map<LevelObject, THREE.Object3D[]>();
  private readonly doorByObject = new Map<LevelObject, DoorRuntime>();
  private readonly removedObjects = new Set<LevelObject>();
  private nextDynamicObjectIndex = -1;

  constructor(
    private readonly level: Level,
    private readonly assets: WorldObjectAssets,
    private readonly callbacks?: WorldObjectCallbacks,
  ) {
    this.group.name = `Ultima Underworld level ${level.index + 1} objects`;
    for (const object of level.objects) {
      if (object.hidden) continue;
      const firstChild = this.group.children.length;
      if (isDoor(object)) {
        const door = buildDoor(this.group, level, object, assets);
        if (door) {
          for (const pickable of door.pickables) pickable.userData.door = door;
          this.doors.push(door);
          this.doorByObject.set(object, door);
        }
      } else if (object.itemId >= 0x40 && object.itemId < 0x80) {
        const critter = addCritter(this.group, object, assets);
        if (critter) this.critters.push(critter);
      } else if (isDecal(object)) {
        addDecal(this.group, object, assets);
      } else if (isTmapObject(object)) {
        addTmapObject(this.group, level, object, assets);
      } else if (object.itemId === PILLAR_ID) {
        addPillar(this.group, level, object, assets);
      } else if (object.itemId === BRIDGE_ID) {
        addBridge(this.group, level, object, assets);
      } else {
        const modelIndex = UW1_MODEL_BY_ITEM.get(object.itemId);
        const renderedModel = modelIndex === undefined
          ? false
          : addBuiltInModel(this.group, object, assets.builtInModels[modelIndex], assets.palette);
        if (!renderedModel) addOrdinarySprite(this.group, object, assets.objectTextures);
      }
      const roots = this.group.children.slice(firstChild);
      for (const root of roots) root.userData.object = object;
      if (roots.length > 0) this.rootsByObject.set(object, roots);
    }
  }

  get doorCount(): number {
    return this.doors.length;
  }

  get critterCount(): number {
    return this.critters.filter((critter) => !this.removedObjects.has(critter.object)).length;
  }

  get projectileCount(): number {
    return this.projectiles.length;
  }

  affectCrittersInRadius(
    worldX: number,
    mapY: number,
    radius: number,
    effect: (object: LevelObject) => void,
  ): void {
    for (const critter of this.critters) {
      if (this.removedObjects.has(critter.object)) continue;
      if (Math.hypot(critter.sprite.position.x - worldX, -critter.sprite.position.z - mapY) <= radius) {
        effect(critter.object);
      }
    }
  }

  revealNearby(worldX: number, mapY: number, radius: number): number {
    let revealed = 0;
    for (const object of this.level.objects) {
      if (!object.hidden || Math.hypot(object.tileX + 0.5 - worldX, object.tileY + 0.5 - mapY) > radius) continue;
      object.hidden = false;
      const firstChild = this.group.children.length;
      addOrdinarySprite(this.group, object, this.assets.objectTextures);
      const roots = this.group.children.slice(firstChild);
      for (const root of roots) root.userData.object = object;
      if (roots.length > 0) this.rootsByObject.set(object, roots);
      revealed += 1;
    }
    return revealed;
  }

  update(deltaSeconds: number, camera?: THREE.Camera): void {
    const amount = Math.min(deltaSeconds, 0.05) / DOOR_TRAVEL_SECONDS;
    for (const door of this.doors) {
      if (door.openness === door.target) continue;
      door.openness = door.target > door.openness
        ? Math.min(door.target, door.openness + amount)
        : Math.max(door.target, door.openness - amount);
      if (door.portcullis) {
        door.leaf.position.y = door.openness * PORTCULLIS_LIFT;
      } else {
        door.pivot.rotation.y = door.closedAngle + door.openness * door.openingSign * Math.PI / 2;
      }
    }

    const projectileDelta = Math.min(deltaSeconds, 0.05);
    for (let index = this.projectiles.length - 1; index >= 0; index -= 1) {
      const projectile = this.projectiles[index]!;
      projectile.remaining -= projectileDelta;
      let valid = projectile.remaining > 0;
      for (const root of projectile.roots) {
        root.position.addScaledVector(projectile.velocity, projectileDelta);
        const tile = tileAt(this.level, Math.floor(root.position.x), Math.floor(-root.position.z));
        if (!tile || !isPointOpen(tile, root.position.x - Math.floor(root.position.x), -root.position.z - Math.floor(-root.position.z))) {
          valid = false;
        }
        if (projectile.damage !== undefined) {
          const struck = this.critters.find((critter) => (
            !this.removedObjects.has(critter.object) &&
            critter.sprite.position.distanceTo(root.position) <= 0.4
          ));
          if (struck) {
            const result = this.attackObject(struck.object, projectile.damage, projectile.attackScore);
            if (result.killed) this.callbacks?.worldChanged?.();
            valid = false;
          }
        }
        if (valid && projectile.targetsPlayer && camera && root.position.distanceTo(camera.position) <= 0.45) {
          const rollScore = projectile.attackScore === undefined
            ? 29
            : projectile.attackScore - (this.callbacks?.playerDefense?.() ?? 0) + Math.floor(Math.random() * 30);
          if (rollScore >= 16) {
            this.callbacks?.damagePlayer(
              projectile.damage ?? 1,
              projectile.poisonDamage ?? 0,
              projectile.equipmentDamage ?? 0,
            );
          }
          valid = false;
        }
      }
      if (!valid) {
        for (const root of projectile.roots) this.group.remove(root);
        this.rootsByObject.delete(projectile.object);
        this.projectiles.splice(index, 1);
      }
    }

    if (!camera) return;
    for (const critter of this.critters) {
      if (critter.dyingRemaining !== undefined) {
        critter.dyingRemaining -= deltaSeconds;
        critter.elapsed += Math.min(deltaSeconds, 0.1);
        while (critter.elapsed >= 1 / 3 && critter.framePosition < critter.sequence.length - 1) {
          critter.elapsed -= 1 / 3;
          critter.framePosition += 1;
          applyCritterFrame(critter, critter.sequence[critter.framePosition]!);
        }
        if (critter.dyingRemaining <= 0) this.finishCritterDeath(critter);
        continue;
      }
      const moving = this.updateCritterBehavior(critter, camera, deltaSeconds);
      if (critter.attackImpactRemaining !== undefined) {
        this.advanceCritterAnimation(critter, deltaSeconds, false);
        continue;
      }
      if (critter.rangedImpactRemaining !== undefined) {
        this.advanceCritterAnimation(critter, deltaSeconds, false);
        continue;
      }
      const idleSlot = idleSlotForViewer(critter, camera);
      const desiredSlot = moving ? 0x80 + idleSlot - 0x20 : idleSlot;
      if (desiredSlot !== critter.animationSlot) {
        const selected = fallbackSequence(critter.critter, desiredSlot);
        if (selected && selected.slot !== critter.animationSlot) {
          critter.animationSlot = selected.slot;
          critter.sequence = selected.sequence;
          critter.framePosition = 0;
          critter.elapsed = 0;
          applyCritterFrame(critter, selected.sequence[0]!);
        }
      }

      this.advanceCritterAnimation(critter, deltaSeconds, true);
    }
  }

  private advanceCritterAnimation(critter: CritterRuntime, deltaSeconds: number, loop: boolean): void {
    critter.elapsed += Math.min(deltaSeconds, 0.1);
    while (critter.elapsed >= 1 / 3) {
      critter.elapsed -= 1 / 3;
      critter.framePosition = loop
        ? (critter.framePosition + 1) % critter.sequence.length
        : Math.min(critter.framePosition + 1, critter.sequence.length - 1);
      applyCritterFrame(critter, critter.sequence[critter.framePosition]!);
    }
  }

  private updateCritterBehavior(
    critter: CritterRuntime,
    camera: THREE.Camera,
    deltaSeconds: number,
  ): boolean {
    const mobile = critter.object.mobile;
    const property = this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40];
    if (!mobile || !property || this.removedObjects.has(critter.object)) return false;
    critter.attackCooldown = Math.max(0, critter.attackCooldown - deltaSeconds);
    const dx = camera.position.x - critter.sprite.position.x;
    const dz = camera.position.z - critter.sprite.position.z;
    const distance = Math.hypot(dx, dz);
    const lineOfSight = this.hasLineOfSight(
      critter.sprite.position.x,
      -critter.sprite.position.z,
      camera.position.x,
      -camera.position.z,
    );
    if (
      mobile.attitude === 0 && distance <= 6 * (this.callbacks?.playerDetectionModifier?.() ?? 1) && lineOfSight &&
      mobile.goal !== 5 && mobile.goal !== 9
    ) {
      mobile.goal = 5;
      mobile.goalTarget = 1;
    }
    const combat = (mobile.goal === 5 || mobile.goal === 9) && mobile.goalTarget <= 3;

    if (mobile.goal === 10) {
      if (distance <= 1.5 && lineOfSight) this.callbacks?.talkToNpc?.(critter.object);
      return false;
    }

    if (critter.attackImpactRemaining !== undefined) {
      critter.attackImpactRemaining -= deltaSeconds;
      if (critter.attackImpactRemaining <= 0) {
        critter.attackImpactRemaining = undefined;
        if (distance <= 1.5 && lineOfSight) {
          const playerHeading = (Math.round(-camera.rotation.y / (Math.PI * 2) * 8) + 8) & 7;
          const attackScore = property.attackChanceToHit[critter.attackProfile]! +
            (property.equipmentDamage >> 1) + Math.floor(Math.random() * 5) + 7 +
            flankingBonus(critter.object.heading, playerHeading);
          const rollScore = attackScore - (this.callbacks?.playerDefense?.() ?? 0) +
            Math.floor(Math.random() * 30);
          if (rollScore < 16 && critter.object.itemId !== 0x7c) return false;
          const maximumDamage = Math.max(
            2,
            property.attackDamage[critter.attackProfile]! + Math.floor(property.strength / 5),
          );
          let damage = 2 + Math.floor(Math.random() * Math.max(1, maximumDamage - 1));
          if (rollScore >= 29 && Math.floor(Math.random() * 2) === 1) damage *= 2;
          this.callbacks?.damagePlayer(damage, property.poisonDamage, property.equipmentDamage);
        }
      }
      return false;
    }

    if (critter.rangedImpactRemaining !== undefined) {
      critter.rangedImpactRemaining -= deltaSeconds;
      if (critter.rangedImpactRemaining <= 0) {
        critter.rangedImpactRemaining = undefined;
        if (critter.pendingRangedAttack && distance <= 6 && lineOfSight) {
          this.launchCritterProjectile(critter, camera, critter.pendingRangedAttack);
        }
        critter.pendingRangedAttack = undefined;
      }
      return false;
    }

    const attackKind = critterAttackKind(critter.object.itemId, property.spells);
    if (combat && distance > 1 && distance <= 6 && lineOfSight && attackKind !== "melee") {
      if (critter.attackCooldown > 0) return false;
      const magicDamage = critter.object.itemId === 0x78
        ? 16
        : critter.object.itemId === 0x7b
          ? 8
          : 3;
      const ranged = this.assets.specificObjectProperties?.rangedWeapons[0];
      critter.pendingRangedAttack = attackKind === "magic"
        ? {
            itemId: critter.object.itemId === 0x78
              ? 0x14
              : critter.object.itemId === 0x7b
                ? 0x15
                : critter.object.itemId === 0x45
                  ? 0x16
                  : 0x17,
            damage: magicDamage,
            poisonDamage: critter.object.itemId === 0x45 ? Math.max(1, property.poisonDamage) : 0,
            equipmentDamage: 0,
          }
        : {
            itemId: ranged?.ammunitionItemId ?? 0x10,
            damage: ranged?.damage ?? 2,
            attackScore: property.dexterity,
            poisonDamage: property.poisonDamage,
            equipmentDamage: property.equipmentDamage,
          };
      const secondaryAttack = usableSequence(critter.critter, 4);
      const attack = secondaryAttack ?? usableSequence(critter.critter, 1);
      if (attack) {
        critter.animationSlot = secondaryAttack ? 4 : 1;
        critter.sequence = attack;
        critter.framePosition = 0;
        critter.elapsed = 0;
        applyCritterFrame(critter, attack[0]!);
      }
      critter.rangedImpactRemaining = 0.6;
      critter.attackCooldown = 2.4;
      return false;
    }

    if (combat && distance <= 1) {
      if (critter.attackCooldown > 0) return false;
      const probability = 1 + Math.floor(Math.random() * 99);
      let accumulated = 0;
      let profile = 0;
      for (let index = 0; index < property.attackProbability.length; index += 1) {
        accumulated += property.attackProbability[index]!;
        if (probability <= accumulated) {
          profile = index;
          break;
        }
      }
      critter.attackProfile = profile;
      const attack = usableSequence(critter.critter, 1 + profile);
      if (attack) {
        critter.animationSlot = 1 + profile;
        critter.sequence = attack;
        critter.framePosition = 0;
        critter.elapsed = 0;
        applyCritterFrame(critter, attack[0]!);
      }
      critter.attackImpactRemaining = 0.6;
      critter.attackCooldown = 1.6;
      return false;
    }

    if (combat && distance > 14 && critter.object.itemId !== 0x7c) {
      mobile.goal = 8;
      return false;
    }

    let targetX: number;
    let targetY: number;
    if (combat) {
      targetX = camera.position.x;
      targetY = -camera.position.z;
    } else if (mobile.goal === 3) {
      const targetObject = mobile.goalTarget <= 3
        ? undefined
        : this.level.objectTable[mobile.goalTarget];
      targetX = targetObject ? targetObject.tileX + (targetObject.x + 1) / 8 : camera.position.x;
      targetY = targetObject ? targetObject.tileY + (targetObject.y + 1) / 8 : -camera.position.z;
      if (Math.hypot(targetX - critter.sprite.position.x, targetY + critter.sprite.position.z) <= 0.9) {
        return false;
      }
    } else if ([0, 1, 7, 11, 12].includes(mobile.goal)) {
      targetX = mobile.homeX + 0.5;
      targetY = mobile.homeY + 0.5;
      if (Math.hypot(targetX - critter.sprite.position.x, targetY + critter.sprite.position.z) < 0.15) {
        return false;
      }
    } else if ([2, 4, 6, 8].includes(mobile.goal)) {
      if (critter.wanderWait > 0) {
        critter.wanderWait = Math.max(0, critter.wanderWait - deltaSeconds);
        return false;
      }
      if (!critter.wanderTarget) {
        const radius = mobile.goal === 6 ? 12 : 2;
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const tileX = mobile.homeX + Math.floor(Math.random() * (radius * 2 + 1)) - radius;
          const tileY = mobile.homeY + Math.floor(Math.random() * (radius * 2 + 1)) - radius;
          const tile = tileAt(this.level, tileX, tileY);
          const category = property.category;
          const categoryAllowsTile = category === 3
            ? tile?.isWater
            : category === 0 || category === 2
              ? true
              : tile && !tile.isWater && !tile.isLava;
          if (tile && isPointOpen(tile, 0.5, 0.5) && categoryAllowsTile) {
            critter.wanderTarget = { x: tileX + 0.5, y: tileY + 0.5 };
            break;
          }
        }
        if (!critter.wanderTarget) return false;
      }
      targetX = critter.wanderTarget.x;
      targetY = critter.wanderTarget.y;
      if (Math.hypot(targetX - critter.sprite.position.x, targetY + critter.sprite.position.z) < 0.15) {
        critter.wanderTarget = undefined;
        critter.wanderWait = mobile.goal === 6 ? 0 : 1 + Math.random() * 9;
        return false;
      }
    } else {
      return false;
    }
    return this.moveCritterToward(critter, targetX, targetY, property.movementSpeed, deltaSeconds);
  }

  private launchCritterProjectile(
    critter: CritterRuntime,
    camera: THREE.Camera,
    attack: CritterRangedAttack,
  ): LevelObject | undefined {
    const start = critter.sprite.position.clone();
    start.y += 0.5;
    const direction = camera.position.clone().sub(start).normalize();
    const mapY = -start.z;
    const tileX = Math.floor(start.x);
    const tileY = Math.floor(mapY);
    const object: LevelObject = {
      listIndex: this.nextDynamicObjectIndex--,
      itemId: attack.itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX,
      tileY,
      x: THREE.MathUtils.clamp(Math.round((start.x - tileX) * 8 - 1), 0, 7),
      y: THREE.MathUtils.clamp(Math.round((mapY - tileY) * 8 - 1), 0, 7),
      z: THREE.MathUtils.clamp(Math.round(start.y / HEIGHT_SCALE), 0, 127),
      heading: critter.object.heading,
      next: 0,
      owner: critter.object.listIndex,
      specialLink: 1,
      quality: 40,
      hidden: false,
      quantityFlag: true,
    };
    const firstChild = this.group.children.length;
    addOrdinarySprite(this.group, object, this.assets.objectTextures);
    const roots = this.group.children.slice(firstChild);
    if (roots.length === 0) return undefined;
    for (const root of roots) {
      root.userData.object = object;
      root.position.copy(start);
    }
    this.rootsByObject.set(object, roots);
    this.projectiles.push({
      object,
      roots,
      velocity: direction.multiplyScalar(3.5),
      remaining: 4,
      damage: attack.damage,
      attackScore: attack.attackScore,
      targetsPlayer: true,
      poisonDamage: attack.poisonDamage,
      equipmentDamage: attack.equipmentDamage,
    });
    return object;
  }

  private moveCritterToward(
    critter: CritterRuntime,
    targetX: number,
    targetY: number,
    movementSpeed: number,
    deltaSeconds: number,
  ): boolean {
    const currentTileX = Math.floor(critter.sprite.position.x);
    const currentTileY = Math.floor(-critter.sprite.position.z);
    const targetTileX = Math.floor(targetX);
    const targetTileY = Math.floor(targetY);
    critter.repathRemaining -= deltaSeconds;
    if (
      critter.repathRemaining <= 0 ||
      critter.pathTargetX !== targetTileX ||
      critter.pathTargetY !== targetTileY
    ) {
      critter.path = findTilePath(
        this.level,
        currentTileX,
        currentTileY,
        targetTileX,
        targetTileY,
        this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40]?.category ?? 1,
      );
      critter.pathTargetX = targetTileX;
      critter.pathTargetY = targetTileY;
      critter.repathRemaining = 0.5;
    }
    while (critter.path.length > 0) {
      const point = critter.path[0]!;
      if (Math.hypot(point.x - critter.sprite.position.x, point.y + critter.sprite.position.z) >= 0.1) break;
      critter.path.shift();
    }
    if (
      (currentTileX !== targetTileX || currentTileY !== targetTileY) &&
      critter.path.length === 0
    ) return false;
    const destination = critter.path[0] ?? { x: targetX, y: targetY };
    const dx = destination.x - critter.sprite.position.x;
    const dy = destination.y + critter.sprite.position.z;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) return false;
    const speed = 2 * movementSpeed / 12;
    const step = Math.min(deltaSeconds, 0.05) * speed;
    if (step <= 0) return false;
    const nextX = critter.sprite.position.x + dx / distance * Math.min(step, distance);
    const nextZ = critter.sprite.position.z - dy / distance * Math.min(step, distance);
    const mapY = -nextZ;
    const tileX = Math.floor(nextX);
    const tileY = Math.floor(mapY);
    const tile = tileAt(this.level, tileX, tileY);
    const localX = nextX - tileX;
    const localY = mapY - tileY;
    if (!tile || !isPointOpen(tile, localX, localY)) return false;
    const floor = floorHeightAt(tile, localX, localY) * HEIGHT_SCALE;
    if (Math.abs(floor - critter.sprite.position.y) > 0.5) return false;
    if (!this.canOccupy(nextX, mapY, floor, 0.18)) return false;
    critter.sprite.position.set(nextX, floor, nextZ);
    critter.object.tileX = tileX;
    critter.object.tileY = tileY;
    critter.object.x = THREE.MathUtils.clamp(Math.round(localX * 8 - 1), 0, 7);
    critter.object.y = THREE.MathUtils.clamp(Math.round(localY * 8 - 1), 0, 7);
    critter.object.z = Math.round(floor / HEIGHT_SCALE);
    critter.object.heading = (Math.round(Math.atan2(-dx, -dy) / (Math.PI / 4)) + 8) & 7;
    return true;
  }

  target(camera: THREE.PerspectiveCamera, maximumDistance = INTERACTION_REACH): WorldTarget | undefined {
    camera.updateMatrixWorld();
    this.group.updateMatrixWorld(true);
    this.raycaster.far = maximumDistance;
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
    const hits = this.raycaster.intersectObjects(this.group.children, true);
    for (const hit of hits) {
      let node: THREE.Object3D | null = hit.object;
      while (node && node !== this.group && !node.userData.object) node = node.parent;
      const object = node?.userData.object as LevelObject | undefined;
      if (object && !this.removedObjects.has(object)) {
        return { object, distance: hit.distance };
      }
    }
    return undefined;
  }

  use(camera: THREE.PerspectiveCamera): LevelObject | undefined {
    const target = this.target(camera);
    if (!target) return undefined;
    this.useObject(target.object);
    return target.object;
  }

  useObject(object: LevelObject): boolean {
    const door = this.doorByObject.get(object);
    if (!door) return false;
    this.setDoorOpen(object, door.target === 0);
    return true;
  }

  isDoorOpen(object: LevelObject): boolean | undefined {
    return this.doorByObject.get(object)?.target === 1;
  }

  setDoorOpen(object: LevelObject, open: boolean): boolean {
    const door = this.doorByObject.get(object);
    if (!door) return false;
    door.target = open ? 1 : 0;
    const encodedOpen = object.itemId >= DOOR_FIRST + 8;
    if (encodedOpen !== open) object.itemId += open ? 8 : -8;
    return true;
  }

  doorAtTile(tileX: number, tileY: number): LevelObject | undefined {
    return this.doors.find((door) => door.object.tileX === tileX && door.object.tileY === tileY)?.object;
  }

  refreshObject(object: LevelObject): void {
    const roots = this.rootsByObject.get(object);
    if (!roots) return;
    let texture: THREE.Texture | null | undefined;
    if (object.itemId >= 0x170 && object.itemId <= 0x17f) {
      texture = this.assets.decalTextures[object.itemId & 0x0f];
    } else if (object.itemId === 0x161) {
      texture = this.assets.modelTextures[object.flags + 4];
    } else if (object.itemId === 0x162) {
      texture = this.assets.modelTextures[object.flags + 12];
    }
    for (const root of roots) {
      root.traverse((node) => {
        if (node instanceof THREE.Sprite) {
          const spriteTexture = this.assets.objectTextures[object.itemId];
          if (spriteTexture) {
            node.material.map = spriteTexture;
            node.material.needsUpdate = true;
          }
          return;
        }
        if (!(node instanceof THREE.Mesh) || !texture) return;
        const materials = Array.isArray(node.material) ? node.material : [node.material];
        for (const material of materials) {
          if (material instanceof THREE.MeshBasicMaterial) {
            material.map = texture;
            material.needsUpdate = true;
          }
        }
      });
    }
  }

  interact(camera: THREE.PerspectiveCamera): LevelObject | undefined {
    return this.use(camera);
  }

  removeFromWorld(object: LevelObject): boolean {
    const roots = this.rootsByObject.get(object);
    if (!roots || this.removedObjects.has(object)) return false;
    for (const root of roots) root.visible = false;
    this.removedObjects.add(object);
    return true;
  }

  removedObjectIndices(): number[] {
    return [...this.removedObjects].map((object) => object.listIndex);
  }

  restoreRemovedObjectIndices(indices: readonly number[]): void {
    const removed = new Set(indices);
    for (const object of this.level.objects) {
      if (removed.has(object.listIndex)) this.removeFromWorld(object);
    }
  }

  dropObject(camera: THREE.PerspectiveCamera, object: LevelObject): boolean {
    const direction = new THREE.Vector3();
    camera.getWorldDirection(direction);
    direction.y = 0;
    if (direction.lengthSq() === 0) return false;
    direction.normalize();
    const worldX = camera.position.x + direction.x * 0.65;
    const worldZ = camera.position.z + direction.z * 0.65;
    const mapY = -worldZ;
    const tileX = Math.floor(worldX);
    const tileY = Math.floor(mapY);
    const tile = tileAt(this.level, tileX, tileY);
    const fractionX = worldX - tileX;
    const fractionY = mapY - tileY;
    if (!tile || !isPointOpen(tile, fractionX, fractionY)) return false;

    const oldPosition = object.tileX >= 0 ? objectPosition(object) : undefined;
    object.tileX = tileX;
    object.tileY = tileY;
    object.x = THREE.MathUtils.clamp(Math.round(fractionX * 8 - 1), 0, 7);
    object.y = THREE.MathUtils.clamp(Math.round(fractionY * 8 - 1), 0, 7);
    object.z = floorHeightAt(tile, fractionX, fractionY);
    object.next = 0;
    object.hidden = false;
    const newPosition = objectPosition(object);

    let roots = this.rootsByObject.get(object);
    if (roots) {
      if (oldPosition) {
        const offset = newPosition.clone().sub(oldPosition);
        for (const root of roots) root.position.add(offset);
      }
      for (const root of roots) root.visible = true;
    } else {
      const firstChild = this.group.children.length;
      addOrdinarySprite(this.group, object, this.assets.objectTextures);
      roots = this.group.children.slice(firstChild);
      for (const root of roots) root.userData.object = object;
      if (roots.length === 0) return false;
      this.rootsByObject.set(object, roots);
    }
    this.removedObjects.delete(object);
    return true;
  }

  createObject(template: LevelObject, tileX: number, tileY: number): LevelObject | undefined {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || !isPointOpen(tile, 0.5, 0.5)) return undefined;
    const object: LevelObject = {
      ...template,
      listIndex: this.nextDynamicObjectIndex--,
      tileX,
      tileY,
      x: 3,
      y: 3,
      z: floorHeightAt(tile, 0.5, 0.5),
      next: 0,
      hidden: false,
      mobile: template.mobile ? { ...template.mobile } : undefined,
    };
    const firstChild = this.group.children.length;
    if (object.itemId >= 0x40 && object.itemId < 0x80) {
      const critter = addCritter(this.group, object, this.assets);
      if (critter) this.critters.push(critter);
    } else {
      const modelIndex = UW1_MODEL_BY_ITEM.get(object.itemId);
      const renderedModel = modelIndex === undefined
        ? false
        : addBuiltInModel(this.group, object, this.assets.builtInModels[modelIndex], this.assets.palette);
      if (!renderedModel) addOrdinarySprite(this.group, object, this.assets.objectTextures);
    }
    const roots = this.group.children.slice(firstChild);
    if (roots.length === 0) return undefined;
    for (const root of roots) root.userData.object = object;
    this.rootsByObject.set(object, roots);
    this.level.objects.push(object);
    return object;
  }

  launchProjectile(event: ProjectileTrapEvent): LevelObject | undefined {
    const object: LevelObject = {
      listIndex: this.nextDynamicObjectIndex--,
      itemId: event.itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: event.tileX,
      tileY: event.tileY,
      x: event.offsetX,
      y: event.offsetY,
      z: event.height,
      heading: event.heading,
      next: 0,
      owner: 0,
      specialLink: 1,
      quality: 0,
      hidden: false,
      quantityFlag: true,
    };
    const firstChild = this.group.children.length;
    addOrdinarySprite(this.group, object, this.assets.objectTextures);
    const roots = this.group.children.slice(firstChild);
    if (roots.length === 0) return undefined;
    const angle = headingAngle(event.heading);
    const speed = Math.max(1.5, event.force * 0.2);
    for (const root of roots) root.userData.object = object;
    this.rootsByObject.set(object, roots);
    this.projectiles.push({
      object,
      roots,
      velocity: new THREE.Vector3(Math.cos(angle) * speed, 0, -Math.sin(angle) * speed),
      remaining: 4,
    });
    return object;
  }

  launchPlayerProjectile(
    camera: THREE.PerspectiveCamera,
    itemId: number,
    damage: number,
    charge = 100,
    attackScore?: number,
  ): LevelObject | undefined {
    const direction = camera.getWorldDirection(new THREE.Vector3()).normalize();
    const start = camera.position.clone().addScaledVector(direction, 0.4);
    const mapY = -start.z;
    const tileX = Math.floor(start.x);
    const tileY = Math.floor(mapY);
    const object: LevelObject = {
      listIndex: this.nextDynamicObjectIndex--,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX,
      tileY,
      x: THREE.MathUtils.clamp(Math.round((start.x - tileX) * 8 - 1), 0, 7),
      y: THREE.MathUtils.clamp(Math.round((mapY - tileY) * 8 - 1), 0, 7),
      z: THREE.MathUtils.clamp(Math.round(start.y / HEIGHT_SCALE), 0, 127),
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: 1,
      quality: 40,
      hidden: false,
      quantityFlag: true,
    };
    const firstChild = this.group.children.length;
    addOrdinarySprite(this.group, object, this.assets.objectTextures);
    const roots = this.group.children.slice(firstChild);
    if (roots.length === 0) return undefined;
    for (const root of roots) {
      root.userData.object = object;
      root.position.copy(start);
    }
    this.rootsByObject.set(object, roots);
    this.projectiles.push({
      object,
      roots,
      velocity: direction.multiplyScalar(Math.max(1.5, 8 * charge / 100)),
      remaining: 4,
      damage: Math.max(1, Math.floor(damage * charge / 100)),
      attackScore,
    });
    return object;
  }

  attackObject(object: LevelObject, damage: number, attackScore?: number): {
    hit: boolean;
    killed: boolean;
    remainingVitality: number;
  } {
    const critter = this.critters.find((candidate) => candidate.object === object);
    if (!critter || this.removedObjects.has(object)) {
      return { hit: false, killed: false, remainingVitality: 0 };
    }
    const mobile = object.mobile;
    if (mobile && mobile.goal !== 15) {
      mobile.attitude = 0;
      mobile.goal = 5;
      mobile.goalTarget = 1;
      const attackedType = this.assets.specificObjectProperties
        ?.critters[object.itemId - 0x40]?.generalTypeStringIndex;
      for (const ally of this.critters) {
        if (ally === critter || !ally.object.mobile || ally.object.mobile.goal === 15) continue;
        if (ally.object.mobile.whoAmI === 27) continue;
        const allyType = this.assets.specificObjectProperties
          ?.critters[ally.object.itemId - 0x40]?.generalTypeStringIndex;
        if (allyType !== attackedType || ally.sprite.position.distanceTo(critter.sprite.position) > 8) continue;
        ally.object.mobile.attitude = 0;
        ally.object.mobile.goal = 5;
        ally.object.mobile.goalTarget = 1;
      }
    }
    const property = this.assets.specificObjectProperties?.critters[object.itemId - 0x40];
    const rollResult = attackScore === undefined
      ? SkillRollResult.Success
      : skillRoll(attackScore, property?.defense ?? 0);
    if (rollResult === SkillRollResult.Failure || rollResult === SkillRollResult.CriticalFailure) {
      if (rollResult === SkillRollResult.CriticalFailure) {
        this.callbacks?.damagePlayerWeapon?.(property?.equipmentDamage ?? 0);
      }
      return { hit: false, killed: false, remainingVitality: critter.health };
    }
    const appliedDamage = Math.max(1, Math.floor(criticalDamage(damage, rollResult)));
    if (object.itemId !== 0x7c) critter.health = Math.max(0, critter.health - appliedDamage);
    if (object.mobile) object.mobile.hitPoints = critter.health;
    if (critter.health > 0 && critter.health < 5 && Math.floor(Math.random() * 5) >= 4 && object.mobile) {
      object.mobile.goal = 6;
    }
    if (critter.health === 0) {
      this.removedObjects.add(object);
      this.callbacks?.critterKilled?.(property?.experience ?? 0, object);
      const death = usableSequence(critter.critter, 0x0c);
      if (death) {
        critter.animationSlot = 0x0c;
        critter.sequence = death;
        critter.framePosition = 0;
        critter.elapsed = 0;
        critter.dyingRemaining = 0.8;
        applyCritterFrame(critter, death[0]!);
      } else {
        this.finishCritterDeath(critter);
      }
    }
    return { hit: true, killed: critter.health === 0, remainingVitality: critter.health };
  }

  private finishCritterDeath(critter: CritterRuntime): void {
    if (critter.dyingRemaining === Number.NEGATIVE_INFINITY) return;
    critter.dyingRemaining = Number.NEGATIVE_INFINITY;
    for (const root of this.rootsByObject.get(critter.object) ?? []) root.visible = false;
    const property = this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40];
    if (!property) return;
    const createDrop = (itemId: number, quality: number, quantity: number): void => {
      this.createObject({
        ...critter.object,
        itemId,
        quality,
        owner: 0,
        specialLink: quantity,
        quantityFlag: quantity > 1,
        hidden: false,
        mobile: undefined,
      }, critter.object.tileX, critter.object.tileY);
    };
    if (property.remainsItemId !== undefined) createDrop(property.remainsItemId, 0, 1);
    if (critter.object.itemId === 0x40) return;
    for (const itemId of property.lootItemIds) {
      const quantity = itemId === 0x10 ? 1 + Math.floor(Math.random() * 9) : 1;
      createDrop(itemId, 1 + Math.floor(Math.random() * 40), quantity);
    }
  }

  canOccupy(worldX: number, mapY: number, floorHeight: number, radius: number): boolean {
    const point = { x: worldX, y: mapY };
    for (const door of this.doors) {
      if (Math.abs(door.floorHeight - floorHeight) > 0.35) continue;
      for (const frameSegment of door.frameSegments) {
        if (pointSegmentDistance(point, frameSegment) < radius + 0.02) return false;
      }

      if (door.portcullis) {
        if (door.openness >= 0.8) continue;
        const center = door.hinge;
        const segment = {
          start: along(center, door.closedAngle, -DOOR_WIDTH / 2),
          end: along(center, door.closedAngle, DOOR_WIDTH / 2),
        };
        if (pointSegmentDistance(point, segment) < radius + 0.02) return false;
      } else {
        const angle = door.closedAngle + door.openness * door.openingSign * Math.PI / 2;
        const segment = { start: door.hinge, end: along(door.hinge, angle, DOOR_WIDTH) };
        if (pointSegmentDistance(point, segment) < radius + 0.02) return false;
      }
    }
    return true;
  }

  hasLineOfSight(startX: number, startY: number, endX: number, endY: number): boolean {
    if (!hasTileLineOfSight(this.level, startX, startY, endX, endY)) return false;
    const distance = Math.hypot(endX - startX, endY - startY);
    const steps = Math.max(1, Math.ceil(distance / 0.05));
    for (let step = 1; step < steps; step += 1) {
      const amount = step / steps;
      const worldX = startX + (endX - startX) * amount;
      const mapY = startY + (endY - startY) * amount;
      const tileX = Math.floor(worldX);
      const tileY = Math.floor(mapY);
      const tile = tileAt(this.level, tileX, tileY);
      if (!tile) return false;
      const floor = floorHeightAt(tile, worldX - tileX, mapY - tileY) * HEIGHT_SCALE;
      if (!this.canOccupy(worldX, mapY, floor, 0.01)) return false;
    }
    return true;
  }
}
