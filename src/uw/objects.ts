import * as THREE from "three";
import type { ProjectileTrapEvent } from "./activation";
import type { CritterTextureFrame, CritterTextures } from "./assets";
import {
  containerContents,
  sourceScaledDamage,
  type CommonObjectProperty,
  type CritterProperty,
  type ObjectProperties,
  type RangedProjectileProperty,
} from "./game-data";
import { SkillRollResult, criticalDamage, flankingBonus, skillRoll } from "./combat";
import { UW1_MODEL_BY_ITEM, type BuiltInModel } from "./models";
import {
  injectSourceModelVisibility,
  SOURCE_MODEL_VISIBILITY_KEY,
} from "./model-shader";
import {
  sourceRandomMask,
  sourceRandomInteger,
  sourceRandomModulo,
  type SourceRandomFunction,
} from "./rng";
import {
  CEILING_HEIGHT,
  HEIGHT_SCALE,
  TileType,
  allocateLevelObjectIndex,
  floorHeightAt,
  isPointOpen,
  linkLevelObjectToTile,
  registerLevelObject,
  releaseLevelObject,
  tileAt,
  unlinkLevelObject,
  type GraphicFrame,
  type Level,
  type LevelObject,
  type Tile,
} from "./formats";
import { SOURCE_PIT_HZ, SOURCE_PLAYER_STATUS_TICK_SECONDS } from "./player";

const DOOR_FIRST = 0x140;
const DOOR_LAST = 0x14f;
const MOVING_DOOR_ID = 0x1cf;
const PORTCULLIS_STYLE = 6;
const SECRET_DOOR_STYLE = 7;
const PILLAR_ID = 0x160;
const BRIDGE_ID = 0x164;
const DOOR_WIDTH = 1 / 2;
const DOOR_HEIGHT = 13 / 16;
const DOOR_GROUND_OVERLAP = 1 / 256;
const BRIDGE_HEIGHT = 1 / 16;
const DOOR_FRAME_SECONDS = 64 / SOURCE_PIT_HZ;
const DOOR_OPEN_ANGLE = 5 * 0x1000 * Math.PI * 2 / 0x10000;
const PORTCULLIS_LIFT = 4 * 0x30 / 0x100;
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
  animoTextures?: Array<THREE.Texture | null>;
  animoFrames?: Array<GraphicFrame | null>;
  specificObjectProperties?: ObjectProperties;
  objectProperties?: readonly CommonObjectProperty[];
}

export interface WorldObjectCallbacks {
  damagePlayer(
    damage: number,
    poisonDamage: number,
    equipmentDamage: number,
    damageType?: number,
    poisonToughness?: number,
  ): void;
  damagePlayerWeapon?(equipmentDamage: number): void;
  playerDefense?(bodyPart?: number): number;
  playerToughness?(bodyPart: number): number;
  playerVisibilityScore?(): number;
  playerQuietnessScore?(): number;
  playerPosition?(): { worldX: number; mapY: number; height: number };
  worldChanged?(): void;
  critterDied?(object: LevelObject): void;
  critterFatalHit?(object: LevelObject): number | undefined;
  critterKilled?(experience: number, object: LevelObject): void;
  projectileHitObject?(projectile: LevelObject, target: LevelObject): boolean;
  projectileLanded?(object: LevelObject): void;
  objectSurvivesFluid?(object: LevelObject): boolean;
  objectBroken?(object: LevelObject): void;
  objectUnlocked?(object: LevelObject): void;
  talkToNpc?(object: LevelObject): void;
  playSoundAt?(soundId: number, object: LevelObject): void;
  combatMusic?(theme: 5 | 6 | 7): void;
  sleepPathTile?(critter: LevelObject, tileX: number, tileY: number): void;
  critterMoved?(critter: LevelObject, worldX: number, mapY: number, height: number): void;
  applyPlayerSpellEffect?(effect: string, duration: number): void;
  dispelPlayerHunger?(): void;
  tybalOrbDestroyed?(): boolean;
  shakePlayer?(sourceTicks: number): void;
  random?(): number;
}

export function sourceProjectileTileDamage(
  itemId: number,
  random: () => number = Math.random,
): number {
  if (itemId !== 0x15) return 0;
  let damage = 10;
  for (let roll = 0; roll < 10; roll += 1) damage += sourceRandomModulo(random, 6);
  return damage;
}

export interface MapPoint {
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
  hinge: MapPoint;
  closedAngle: number;
  openingSign: number;
  floorHeight: number;
  portcullis: boolean;
  style: number;
  openness: number;
  target: number;
  frameCount: number;
  frameElapsed: number;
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
  accumulatedDamage: number;
  dyingRemaining?: number;
  attackCooldown: number;
  attackAnimationRemaining?: number;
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
  awarenessRemaining: number;
  doorAttemptRemaining: number;
  updateRemaining: number;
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
  damageType?: number;
  falling?: boolean;
  persistOnStop?: boolean;
  rollMissileDamage?: boolean;
  playerMissileSkill?: number;
  sourceContinuousCoordinates?: boolean;
}

interface AnimoRuntime {
  sprite: THREE.Sprite;
  startFrame: number;
  frameCount: number;
  framePosition: number;
  elapsed: number;
}

interface CritterProjectileAttack {
  kind: "projectile";
  itemId: number;
  damage: number;
  motionType: number;
  attackScore?: number;
  poisonDamage: number;
  equipmentDamage: number;
  damageType: number;
}

interface CritterSpellAttack {
  kind: "spell";
  spellIndex: number;
}

type CritterRangedAttack = CritterProjectileAttack | CritterSpellAttack;

const RANGED_CRITTERS = new Set([0x4d, 0x4e]);
const SOURCE_ACTIVE_MOBILE_TICK_SECONDS = 1 / 4;
const ANIMO_FRAME_SECONDS = 0.16;
const ANIMO_PIXEL_SCALE = 0.02;

export function sourceCritterRangedProjectileItemId(property: CritterProperty): number {
  return 0x10 + ((property.weaponLootItemIds[0] ?? 0x10) & 0x0f);
}

export function sourceCritterProjectileAttack(
  itemId: number,
  projectiles: readonly RangedProjectileProperty[],
): Omit<CritterProjectileAttack, "kind" | "attackScore" | "poisonDamage" | "equipmentDamage"> {
  const projectile = projectiles[(itemId - 0x10) & 0x0f];
  return {
    itemId,
    damage: projectile?.damage ?? 1,
    motionType: projectile?.motionType ?? 15,
    damageType: (-(projectile?.damageType ?? 0)) & 0xff,
  };
}

export function sourceProjectileSpeedTilesPerSecond(motionType: number): number {
  return (Math.max(0, motionType & 0x7f) * 47) / 256;
}

function sourceObjectCullingTest(
  object: LevelObject,
  properties: readonly CommonObjectProperty[],
  cullingRange: number,
): boolean {
  if (object.doorDirection) return true;
  const quantity = object.quantityFlag && (object.specialLink & 0x200) === 0
    ? object.specialLink - 1
    : 0;
  return (properties[object.itemId]?.cullingPriority ?? 0) + Math.trunc(quantity / 2) > cullingRange;
}

export function sourceFluidObjectSurvives(
  object: LevelObject,
  properties: readonly CommonObjectProperty[],
  objectTable: readonly (LevelObject | undefined)[],
  random: () => number = Math.random,
): boolean {
  const cullingRange = 0x0a + sourceRandomModulo(random, 3);
  if (sourceObjectCullingTest(object, properties, cullingRange)) return true;
  if (object.quantityFlag || object.specialLink === 0) {
    return sourceRandomModulo(random, 10) >= cullingRange;
  }
  const visited = new Set<number>();
  const chainSurvives = (head: number): boolean => {
    let index = head;
    while (index > 0 && index < objectTable.length && !visited.has(index)) {
      visited.add(index);
      const child = objectTable[index];
      if (!child) return false;
      if (sourceObjectCullingTest(child, properties, cullingRange)) return true;
      if (!child.quantityFlag && child.specialLink !== 0 && chainSurvives(child.specialLink)) return true;
      index = child.next;
    }
    return false;
  };
  if (chainSurvives(object.specialLink)) return true;
  return sourceRandomModulo(random, 10) >= cullingRange;
}

export function sourceProjectileObjectSurvivesLanding(
  object: LevelObject,
  properties: readonly CommonObjectProperty[],
  objectTable: readonly (LevelObject | undefined)[],
  water: boolean,
  random: () => number = Math.random,
): boolean {
  const priority = water ? 8 : properties[object.itemId]?.projectileCullingPriority ?? 0;
  if (priority <= 0 || priority > 8) return true;
  if (sourceRandomMask(random, 7) >= priority) return true;
  return sourceFluidObjectSurvives(object, properties, objectTable, random);
}

export function sourceProjectileWithinVerticalBounds(
  bottomRaw: number,
  heightRaw: number,
  floorRaw: number,
): boolean {
  return bottomRaw >= floorRaw && bottomRaw + Math.max(1, heightRaw) <= CEILING_HEIGHT;
}

export function sourceCritterSpellChoice(
  spells: readonly number[],
  spellPower: number,
  caster: boolean,
  random: () => number = Math.random,
): number | undefined {
  const third = spells[2] ?? -1;
  if (third >= 0 && sourceRandomModulo(random, 0x100) < spellPower) return third;
  if (!caster) return undefined;
  if (sourceRandomModulo(random, 0x80) >= spellPower) return undefined;
  const slot = sourceRandomModulo(random, 0x10) >= 0x0b ? 1 : 0;
  const spell = spells[slot] ?? -1;
  return spell >= 0 ? spell : undefined;
}

function sourceDiceRoll(count: number, sides: number, random: () => number = Math.random): number {
  let result = count;
  for (let roll = 0; roll < count; roll += 1) result += sourceRandomModulo(random, sides);
  return result;
}

function sourceRandomRange(limit: number, random: () => number): number {
  return limit > 0 ? sourceRandomModulo(random, limit) : 0;
}

export interface SourceCritterLootDrop {
  itemId: number;
  quality: number;
  quantity: number;
}

export function sourceObjectUsesQuantity(stackable: number | undefined, quantity: number): boolean {
  return stackable === 0 || stackable === 2 || (stackable === undefined && quantity > 1);
}

export function sourceRandomLootQuality(
  levelIndex: number,
  random: () => number = Math.random,
): number {
  if (sourceRandomRange(2, random) === 0) return 1 + sourceRandomRange(0x3f, random);
  const levelScale = (levelIndex + 1) << 2;
  return (sourceRandomRange(levelScale, random) + levelScale) & 0x3f;
}

export function sourceCritterLootDrops(
  property: CritterProperty,
  commonProperties: readonly CommonObjectProperty[],
  levelIndex: number,
  random: () => number = Math.random,
): SourceCritterLootDrop[] {
  const drops: SourceCritterLootDrop[] = [];
  const world = levelIndex + 1;

  if (sourceRandomRange(16, random) < property.valuableLootProbability) {
    const typeRange = Math.max(1, 40 - world * 3);
    const typeOffset = 33 - world * 3;
    const valuableType = Math.max(0, sourceRandomRange(typeRange, random) - typeOffset);
    const itemId = 0xa0 + valuableType;
    const monetaryValue = Math.max(1, commonProperties[itemId]?.monetaryValue ?? 0);
    let adjustedValue = monetaryValue;
    if (monetaryValue >= 12) adjustedValue = 0xbc + (monetaryValue << 3);
    else if (monetaryValue >= 8) adjustedValue = 0xec + (monetaryValue << 2);
    else if (monetaryValue >= 4) adjustedValue = 0xfc + (valuableType << 1);

    let quantity = 0;
    if (property.valuableLootMultiple < adjustedValue) {
      if ((property.valuableLootMultiple << 2) < sourceRandomRange(adjustedValue, random)) quantity = 1;
    } else {
      const diceRange = Math.floor((property.valuableLootMultiple << 2) / adjustedValue) << 1;
      quantity = sourceDiceRoll(4, diceRange, random) >> 2;
    }
    if (quantity > 0) drops.push({ itemId, quality: 0x28, quantity });
  }

  if (sourceRandomRange(16, random) < property.foodLoot.probability) {
    drops.push({ itemId: property.foodLoot.itemId, quality: 0x28, quantity: 1 });
  }

  for (const itemId of property.weaponLootItemIds) {
    const quality = sourceRandomLootQuality(levelIndex, random);
    const quantity = itemId === 0x10 ? 4 + sourceRandomRange(8, random) : 1;
    drops.push({ itemId, quality, quantity });
  }

  for (const loot of property.otherLoot) {
    if (sourceRandomRange(16, random) >= loot.probability) continue;
    const randomQuality = sourceRandomLootQuality(levelIndex, random);
    const quality = commonProperties[loot.itemId]?.qualityType === 0x0f ? 0x40 : randomQuality;
    drops.push({ itemId: loot.itemId, quality, quantity: 1 });
  }
  return drops;
}

export function sourceCritterLightDuration(random: () => number = Math.random): number {
  return sourceDiceRoll(3, 24, random) * SOURCE_PLAYER_STATUS_TICK_SECONDS;
}

export type SourceCritterPlayerUtilitySpell =
  | { effect: "light"; duration: number }
  | { effect: "dispel-hunger" };

export function sourceCritterPlayerUtilitySpell(
  spellIndex: number,
  random: () => number = Math.random,
): SourceCritterPlayerUtilitySpell | undefined {
  if (spellIndex === 0) return { effect: "light", duration: sourceCritterLightDuration(random) };
  if (spellIndex === 50) return { effect: "dispel-hunger" };
  return undefined;
}

export function sourceCritterMagicAllowed(
  levelIndex: number,
  generalTypeStringIndex: number,
  tybalOrbDestroyed: boolean,
  tileMagicDisabled: boolean,
): boolean {
  if (tileMagicDisabled) return false;
  if (levelIndex === 8) return false;
  return levelIndex !== 6 || generalTypeStringIndex !== 0x13 || tybalOrbDestroyed;
}

export function sourceCritterSeesTarget(
  sightDetectionRange: number,
  targetVisibility: number,
  tileDeltaX: number,
  tileDeltaY: number,
  heading: number,
  lineOfSight: boolean,
): boolean {
  if (!lineOfSight) return false;
  const range = Math.floor(sightDetectionRange * targetVisibility / 16);
  if (tileDeltaX * tileDeltaX + tileDeltaY * tileDeltaY >= range * range) return false;
  if (tileDeltaX === 0 && tileDeltaY === 0) return true;
  const targetHeading = sourceVectorHeading(tileDeltaX, tileDeltaY);
  const relativeHeading = (targetHeading - heading + 8) & 7;
  return relativeHeading === 0 || relativeHeading === 1 || relativeHeading === 7;
}

export function sourceCritterDetectsTarget(
  noiseDetectionRange: number,
  sightDetectionRange: number,
  targetQuietness: number,
  targetVisibility: number,
  tileDeltaX: number,
  tileDeltaY: number,
  heading: number,
  lineOfSight: boolean,
): boolean {
  return sourceCritterTargetAwareness(
    noiseDetectionRange,
    sightDetectionRange,
    targetQuietness,
    targetVisibility,
    tileDeltaX,
    tileDeltaY,
    heading,
    lineOfSight,
  ) === "aware";
}

export type SourceCritterTargetAwareness = "aware" | "lost" | "uncertain";

export function sourceCritterTargetAwareness(
  noiseDetectionRange: number,
  sightDetectionRange: number,
  targetQuietness: number,
  targetVisibility: number,
  tileDeltaX: number,
  tileDeltaY: number,
  heading: number,
  lineOfSight: boolean,
): SourceCritterTargetAwareness {
  const distanceSquared = tileDeltaX * tileDeltaX + tileDeltaY * tileDeltaY;
  const noiseScore = Math.floor(noiseDetectionRange * targetQuietness / 16) ** 2;
  if (Math.floor(noiseScore / 4) >= distanceSquared) return "aware";
  if (sourceCritterSeesTarget(
    sightDetectionRange,
    targetVisibility,
    tileDeltaX,
    tileDeltaY,
    heading,
    lineOfSight,
  )) return "aware";
  return noiseScore * 4 < distanceSquared ? "lost" : "uncertain";
}

export function sourceCritterChecksAwareness(
  awarenessCheckProbability: number,
  random: () => number = Math.random,
): boolean {
  return sourceRandomModulo(random, 16) < awarenessCheckProbability;
}

export function sourceCritterRetaliates(passive: boolean, goal: number): boolean {
  return !passive && goal !== 15;
}

export function sourceCritterUnlocksDoor(
  doorOpenSkill: number,
  lockDifficulty: number,
  random: () => number = Math.random,
): boolean {
  if (lockDifficulty === 0x0f || (lockDifficulty === 0x0e && doorOpenSkill < 0x20)) return false;
  const result = skillRoll(doorOpenSkill, lockDifficulty * 3, random);
  return result === SkillRollResult.Success || result === SkillRollResult.CriticalSuccess;
}

export function sourceMeleeImpactSound(
  attackerSoundClass: number,
  defenderSoundClass: number,
): 7 | 8 {
  return attackerSoundClass === 1 && defenderSoundClass === 1 ? 7 : 8;
}

export interface SourceMeleeHitAnimo {
  animationClass: 0 | 11;
  frameOffset: number;
  heightMultiplier: number;
}

export function sourceMeleeHitAnimos(
  bleedType: number,
  appliedDamage: number,
  bodyPart: number,
  critical: boolean,
  playerSource: boolean,
  random: () => number = Math.random,
): SourceMeleeHitAnimo[] {
  if (bleedType === 0 || appliedDamage <= 0) return [];
  const frameOffset = Math.min(3, Math.floor(appliedDamage / 4));
  const heightMultiplier = [5, 3, 1, 7][bodyPart & 3]!;
  const animos: SourceMeleeHitAnimo[] = [{ animationClass: 0, frameOffset, heightMultiplier }];
  if (critical && playerSource) {
    animos.push({
      animationClass: 11,
      frameOffset,
      heightMultiplier: heightMultiplier + sourceRandomMask(random, 1) * 5 - 2,
    });
  }
  return animos;
}

export function sourcePlayerWeaponStrikesDoor(
  doorFlags: number,
  random: SourceRandomFunction = Math.random,
): boolean {
  const roll = Math.floor(sourceRandomInteger(random) * 12 / 0x8000);
  return roll < (doorFlags & 7) * 2;
}

const SOURCE_NPC_SWING_CHARGES = [
  0x32, 0x3c, 0x46, 0x50, 0x5a, 0x64, 0x6e, 0x78,
  0x82, 0x8c, 0x9b, 0xaa, 0xb9, 0xcd, 0xe6, 0xff,
] as const;

export function sourceCritterMeleeHit(
  maximumDamage: number,
  swingChargeIndex: number,
  flankingDamage: number,
  critical: boolean,
  random: () => number = Math.random,
): { damage: number; equipmentDamage: number } {
  let adjustedMaximum = Math.max(2, maximumDamage);
  if (critical) adjustedMaximum *= (48 + sourceRandomModulo(random, 30)) >> 5;
  const equipmentDamage = critical ? sourceDiceRoll(2, 4, random) : 0;
  const quotient = Math.floor(adjustedMaximum / 6);
  const remainder = adjustedMaximum % 6;
  const rolledDamage = sourceDiceRoll(quotient, 6, random) +
    (remainder === 0 ? 0 : sourceDiceRoll(1, remainder, random));
  const charge = SOURCE_NPC_SWING_CHARGES[swingChargeIndex & 0x0f]!;
  return {
    damage: (rolledDamage * charge >> 7) + flankingDamage,
    equipmentDamage,
  };
}

export function sourceCritterMeleeDecision(
  swingChargeIndex: number,
  random: () => number = Math.random,
): { attack: boolean; swingChargeIndex: number } {
  if (sourceRandomModulo(random, 4) === 0) {
    return { attack: true, swingChargeIndex: swingChargeIndex & 0x0f };
  }
  return { attack: false, swingChargeIndex: Math.min(0x0f, (swingChargeIndex & 0x0f) + 1) };
}

export function sourceCritterChoosesMeleeRange(
  goal: number,
  horizontalRawSquared: number,
  sameTile: boolean,
  floorHeightDifferenceRaw: number,
  flier: boolean,
): boolean {
  if (goal === 9) return horizontalRawSquared < 0x90 || sameTile;
  return (horizontalRawSquared < 0x64 || sameTile) &&
    (floorHeightDifferenceRaw < 4 || flier);
}

export function sourceCritterTalkDecision(
  horizontalRawSquared: number,
  playerHeading: number,
  npcToPlayerHeading: number,
  clearTarget: boolean,
): "wait" | "turn" | "talk" {
  if (!clearTarget || horizontalRawSquared >= 0x190) return "wait";
  const relativeHeading = ((playerHeading & 7) + 8 - (npcToPlayerHeading & 7)) & 7;
  return horizontalRawSquared < 0x90 && relativeHeading >= 3 && relativeHeading <= 5
    ? "talk"
    : "turn";
}

export function sourceFineHeadingVector(totalHeading: number): { x: number; mapY: number } {
  const angle = (totalHeading & 0xff) * Math.PI * 2 / 256;
  return { x: Math.sin(angle), mapY: Math.cos(angle) };
}

export function sourceHeadingRawOffset(
  totalHeading: number,
  distanceRaw: number,
): { x: number; mapY: number } {
  const vector = sourceFineHeadingVector(totalHeading);
  const scaleComponent = (component: number): number => {
    const lookupValue = Math.round(component * 0x7fff);
    let result = Math.trunc(Math.trunc(lookupValue / 0x80) * distanceRaw / 0x100);
    if (result > 0) result += 1;
    else if (result < 0) result -= 1;
    return result;
  };
  return { x: scaleComponent(vector.x), mapY: scaleComponent(vector.mapY) };
}

export function sourceSpellPlacement(
  worldX: number,
  mapY: number,
  cameraYaw: number,
  deviation: number,
  distanceRaw: number,
): {
  heading: number;
  rawX: number;
  rawY: number;
  tileX: number;
  tileY: number;
  x: number;
  y: number;
} {
  const cameraHeading = Math.round(-cameraYaw / (Math.PI * 2) * 0x100) & 0xff;
  const heading = sourceSpellFineHeading(cameraHeading, deviation);
  const offset = sourceHeadingRawOffset(heading, Math.trunc(distanceRaw));
  const rawX = Math.floor(worldX * 8) + offset.x;
  const rawY = Math.floor(mapY * 8) + offset.mapY;
  return {
    heading,
    rawX,
    rawY,
    tileX: rawX >> 3,
    tileY: rawY >> 3,
    x: rawX & 7,
    y: rawY & 7,
  };
}

export function sourceSpellFineHeading(baseHeading: number, deviation: number): number {
  return ((Math.trunc(baseHeading) + Math.trunc(deviation)) & 0xffff) % 0xff;
}

export function sourceVectorHeading(xVector: number, yVector: number): number {
  const twiceX = xVector * 2;
  const twiceY = yVector * 2;
  if (yVector <= twiceX) {
    if (xVector <= -twiceY) return yVector <= -twiceX ? 4 : 3;
    return xVector <= twiceY ? 1 : 2;
  }
  if (xVector <= -twiceY) return xVector <= twiceY ? 6 : 5;
  return yVector <= -twiceX ? 7 : 0;
}

export function sourceDetectionHeading(xVector: number, yVector: number): number {
  if (Math.abs(xVector) <= Math.abs(yVector)) {
    if (Math.abs(xVector) <= Math.trunc(Math.abs(yVector) / 2)) {
      if (xVector >= 0) return yVector >= 0 ? 1 : 3;
      return yVector <= 0 ? 5 : 7;
    }
    return yVector <= 0 ? 4 : 0;
  }
  return xVector <= 0 ? 6 : 2;
}

export function sourceDetectMonsterWithinRange(
  xVector: number,
  yVector: number,
  rangeExclusive: number,
): boolean {
  return Math.abs(Math.trunc(xVector)) < rangeExclusive &&
    Math.abs(Math.trunc(yVector)) < rangeExclusive;
}

export function sourceDirectionalSpellTiles(
  playerTileX: number,
  playerTileY: number,
  totalHeading: number,
): Array<{ tileX: number; tileY: number }> {
  const offset = sourceHeadingRawOffset(totalHeading, 4);
  const centerX = Math.trunc(playerTileX) + offset.x;
  const centerY = Math.trunc(playerTileY) + offset.mapY;
  const tiles: Array<{ tileX: number; tileY: number }> = [];
  for (let tileX = centerX - 2; tileX <= centerX + 3; tileX += 1) {
    for (let tileY = centerY - 2; tileY <= centerY + 3; tileY += 1) {
      tiles.push({ tileX, tileY });
    }
  }
  return tiles;
}

function visitSourceSpellTileSelections(
  playerTileX: number,
  playerTileY: number,
  totalHeading: number,
  distance: number,
  radius: number,
  maximum: number,
  isOpen: (tileX: number, tileY: number) => boolean,
  random: () => number,
  selected: (tileX: number, tileY: number) => void,
): void {
  const offset = sourceHeadingRawOffset(totalHeading, distance);
  const centerX = Math.trunc(playerTileX) + offset.x;
  const centerY = Math.trunc(playerTileY) + offset.mapY;
  let minimumX = centerX - radius;
  let minimumY = centerY - radius;
  let xSpan = radius * 2 + 1;
  let ySpan = radius * 2 + 1;
  if (minimumX >= 64 || minimumX + xSpan < 0 || minimumY >= 64 || minimumY + ySpan < 0) {
    return;
  }
  if (minimumX < 0) {
    xSpan += minimumX;
    minimumX = 0;
  } else if (minimumX + xSpan >= 64) {
    xSpan -= minimumX + xSpan - 64;
  }
  if (minimumY < 0) {
    ySpan += minimumY;
    minimumY = 0;
  } else if (minimumY + ySpan >= 64) {
    ySpan -= minimumY + ySpan - 64;
  }
  if (xSpan <= 0 || ySpan <= 0) return;
  const maximumX = minimumX + xSpan;
  const maximumY = minimumY + ySpan;
  const divisor = xSpan * ySpan + 3;
  let remaining = Math.max(0, Math.trunc(maximum));
  for (let pass = 0; pass < 5 && remaining > 0; pass += 1) {
    for (let tileX = minimumX; tileX <= maximumX && remaining > 0; tileX += 1) {
      for (let tileY = minimumY; tileY <= maximumY && remaining > 0; tileY += 1) {
        if (tileX >= 64 || tileY >= 64 || !isOpen(tileX, tileY)) continue;
        if (sourceRandomModulo(random, divisor) >= remaining) continue;
        selected(tileX, tileY);
        remaining -= 1;
      }
    }
  }
}

export function sourceClass6SpellTileSelections(
  playerTileX: number,
  playerTileY: number,
  totalHeading: number,
  maximum: number,
  isOpen: (tileX: number, tileY: number) => boolean,
  random: () => number = Math.random,
): Array<{ tileX: number; tileY: number }> {
  const result: Array<{ tileX: number; tileY: number }> = [];
  visitSourceSpellTileSelections(
    playerTileX,
    playerTileY,
    totalHeading,
    4,
    2,
    maximum,
    isOpen,
    random,
    (tileX, tileY) => result.push({ tileX, tileY }),
  );
  return result;
}

export function sourceTremorTileSelections(
  playerTileX: number,
  playerTileY: number,
  totalHeading: number,
  maximum: number,
  isOpen: (tileX: number, tileY: number) => boolean,
  random: () => number = Math.random,
): Array<{ tileX: number; tileY: number }> {
  const result: Array<{ tileX: number; tileY: number }> = [];
  visitSourceSpellTileSelections(
    playerTileX,
    playerTileY,
    totalHeading,
    5,
    3,
    maximum,
    isOpen,
    random,
    (tileX, tileY) => result.push({ tileX, tileY }),
  );
  return result;
}

export function sourceNpcMeleeStrikeVolume(
  attackerX: number,
  attackerY: number,
  attackerZRaw: number,
  attackerHeightRaw: number,
  totalHeading: number,
  swingType: number,
  defenderX: number,
  defenderY: number,
  defenderZRaw: number,
  defenderHeightRaw: number,
  defenderRadiusRaw: number,
  attackerRadiusRaw = 2,
): { hit: boolean; bottomRaw: number; topRaw: number } {
  const strikeOffset = sourceHeadingRawOffset(totalHeading, (attackerRadiusRaw & 7) + 3);
  const strikeX = attackerX + strikeOffset.x / 8;
  const strikeY = attackerY + strikeOffset.mapY / 8;
  const bottomRaw = attackerZRaw + Math.trunc(
    attackerHeightRaw * Math.trunc((swingType & 0xff) / 3) / 3,
  );
  const topRaw = bottomRaw + 20;
  const horizontalHit = Math.hypot(defenderX - strikeX, defenderY - strikeY) <=
    ((attackerRadiusRaw & 7) + 1 + defenderRadiusRaw) / 8;
  const verticalHit = defenderZRaw < topRaw && defenderZRaw + defenderHeightRaw > bottomRaw;
  return { hit: horizontalHit && verticalHit, bottomRaw, topRaw };
}

export interface SourceNpcMeleeStrikeCandidate<T> {
  value: T;
  x: number;
  y: number;
  zRaw: number;
  heightRaw: number;
  radiusRaw: number;
}

export function sourceSweptProjectileCollision(
  start: { xRaw: number; yRaw: number; zRaw: number },
  end: { xRaw: number; yRaw: number; zRaw: number },
  projectileRadiusRaw: number,
  projectileHeightRaw: number,
  target: { xRaw: number; yRaw: number; zRaw: number; radiusRaw: number; heightRaw: number },
): { amount: number; bottomRaw: number; topRaw: number } | undefined {
  const deltaX = end.xRaw - start.xRaw;
  const deltaY = end.yRaw - start.yRaw;
  const segmentLengthSquared = deltaX * deltaX + deltaY * deltaY;
  const amount = segmentLengthSquared === 0
    ? 0
    : THREE.MathUtils.clamp(
      ((target.xRaw - start.xRaw) * deltaX + (target.yRaw - start.yRaw) * deltaY) /
        segmentLengthSquared,
      0,
      1,
    );
  const projectileX = start.xRaw + deltaX * amount;
  const projectileY = start.yRaw + deltaY * amount;
  const bottomRaw = start.zRaw + (end.zRaw - start.zRaw) * amount;
  const topRaw = bottomRaw + Math.max(1, projectileHeightRaw);
  if (topRaw <= target.zRaw || bottomRaw >= target.zRaw + Math.max(1, target.heightRaw)) return undefined;
  const separationX = target.xRaw - projectileX;
  const separationY = target.yRaw - projectileY;
  const combinedRadius = Math.max(1, projectileRadiusRaw) + Math.max(0, target.radiusRaw);
  if (separationX * separationX + separationY * separationY > combinedRadius * combinedRadius) return undefined;
  return { amount, bottomRaw, topRaw };
}

export function sourceClosestNpcMeleeStrike<T>(
  attackerX: number,
  attackerY: number,
  attackerZRaw: number,
  attackerHeightRaw: number,
  totalHeading: number,
  swingType: number,
  candidates: readonly SourceNpcMeleeStrikeCandidate<T>[],
  attackerRadiusRaw = 2,
): { value: T; bottomRaw: number; topRaw: number } | undefined {
  let closest: { value: T; bottomRaw: number; topRaw: number } | undefined;
  let closestDistanceSquared = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const strike = sourceNpcMeleeStrikeVolume(
      attackerX,
      attackerY,
      attackerZRaw,
      attackerHeightRaw,
      totalHeading,
      swingType,
      candidate.x,
      candidate.y,
      candidate.zRaw,
      candidate.heightRaw,
      candidate.radiusRaw,
      attackerRadiusRaw,
    );
    if (!strike.hit) continue;
    const distanceSquared = ((candidate.x - attackerX) * 8) ** 2 +
      ((candidate.y - attackerY) * 8) ** 2;
    if (distanceSquared >= closestDistanceSquared) continue;
    closestDistanceSquared = distanceSquared;
    closest = { value: candidate.value, bottomRaw: strike.bottomRaw, topRaw: strike.topRaw };
  }
  return closest;
}

export function sourceMobileTickSeconds(projectileSpeed: number | undefined): number {
  return Math.max(1, (projectileSpeed ?? 4) & 7) / 16;
}

export function sourceInitialMobileDelay(nextFrame: number | undefined): number {
  return ((nextFrame ?? 0) & 0x0f) / 16 + 1 / 16;
}

export function sourceCritterAttackTiming(
  frameCount: number,
  tickSeconds = SOURCE_ACTIVE_MOBILE_TICK_SECONDS,
): {
  impactSeconds: number;
  animationSeconds: number;
  nextDecisionSeconds: number;
} {
  const frames = Math.max(1, Math.floor(frameCount));
  const impactFrame = Math.min(4, frames - 1);
  return {
    impactSeconds: (impactFrame + 1) * tickSeconds,
    animationSeconds: frames * tickSeconds,
    nextDecisionSeconds: (frames + 1) * tickSeconds,
  };
}

export function sourceCritterToughness(
  toughness: readonly number[],
  bodyPart: number,
  powerful: boolean,
): number {
  let value = toughness[bodyPart & 3] ?? 0;
  if (value === -1) value = toughness[0] ?? 0;
  return powerful ? Math.floor(value * 5 / 3) : value;
}

export function sourceBodyPartHit(
  defenderZ: number,
  defenderTop: number,
  attackerZ: number,
  attackerTop: number,
  random: () => number = Math.random,
): number {
  const defenderMiddle = (defenderZ + defenderTop) >> 1;
  const attackerMiddle = (attackerZ + attackerTop) >> 1;
  if (defenderZ + 1 > attackerMiddle) return 2;
  if (defenderTop - 1 < attackerZ) return 3;
  if (attackerMiddle >= defenderMiddle) {
    if (sourceRandomModulo(random, 3) === 0) return 3;
  } else if (sourceRandomModulo(random, 2) !== 0) {
    return 2;
  }
  return sourceRandomModulo(random, 3) === 0 ? 1 : 0;
}

export function sourceCritterWithdraws(
  maximumHealth: number,
  currentHealth: number,
  morale: number,
  accumulatedDamage: number,
  random: () => number = Math.random,
): boolean {
  if ((maximumHealth * 3 >> 2) < currentHealth) return false;
  if ((maximumHealth >> 3) > currentHealth) return false;
  if ((maximumHealth >> 1) < accumulatedDamage) return true;
  if (maximumHealth === 0) return false;
  const healthScore = sourceRandomModulo(random, 4) + Math.floor(currentHealth * 16 / maximumHealth);
  return 15 - morale >= healthScore;
}

export function sourceMissileDamage(
  maximumDamage: number,
  random: () => number = Math.random,
): number {
  const adjustedMaximum = Math.max(2, maximumDamage);
  const quotient = Math.floor(adjustedMaximum / 6);
  const remainder = adjustedMaximum % 6;
  return sourceDiceRoll(quotient, 6, random) +
    (remainder === 0 ? 0 : sourceDiceRoll(1, remainder, random));
}

export function sourcePlayerMissileMaximumDamage(
  baseDamage: number,
  missileSkill: number,
  random: () => number = Math.random,
): number {
  let multiplier = (missileSkill << 3) + 0xc0;
  const result = skillRoll(missileSkill, 0x0a, random);
  if (result === SkillRollResult.CriticalFailure) multiplier -= 0x80;
  if (result === SkillRollResult.CriticalSuccess) multiplier += 0xc0;
  return Math.max(0, baseDamage * multiplier >> 8);
}

export function sourceCritterGoal6Speed(
  movementSpeed: number,
  alternateMovementSpeed: number,
  tileDistanceSquared: number,
): number {
  if (tileDistanceSquared <= 3) return Math.ceil(alternateMovementSpeed / 2);
  if (tileDistanceSquared >= 0x40) return alternateMovementSpeed;
  return movementSpeed;
}

export function sourceCritterOutsideTravelRange(
  tileX: number,
  tileY: number,
  destinationTileX: number,
  destinationTileY: number,
  travelRange: number,
): boolean {
  const deltaX = destinationTileX - tileX;
  const deltaY = destinationTileY - tileY;
  return deltaX * deltaX + deltaY * deltaY > travelRange * travelRange;
}

export function sourceSummonedCritterItemId(
  critters: readonly CritterProperty[],
  monsterLevel: number,
  random: () => number = Math.random,
): number | undefined {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const itemId = 0x40 + (sourceRandomModulo(random, Math.max(2, monsterLevel)) & 0x3f);
    const property = critters[itemId - 0x40];
    if (!property || property.vitality === 0 || property.swimmer || property.summonExcluded ||
      itemId === 0x7b || itemId === 0x7c) continue;
    return itemId;
  }
  return undefined;
}

export function critterAttackKind(
  itemId: number,
  spells: readonly number[],
  spellPower = spells.some((spell) => spell > 0) ? 1 : 0,
): "magic" | "ranged" | "melee" {
  if (spellPower > 0) return "magic";
  if (RANGED_CRITTERS.has(itemId)) return "ranged";
  return "melee";
}

export function critterFootstepSound(category: number, animationFrame: number): number | undefined {
  if ((animationFrame & 1) === 0) return undefined;
  if (category === 1) return (animationFrame & 3) === 1 ? 1 : 2;
  if (category === 2) return 23;
  if (category === 3) return 5;
  if (category === 4) return 14;
  if (category === 5) return 13;
  return undefined;
}

function objectName(object: LevelObject): string {
  return `object ${object.listIndex.toString(16).padStart(3, "0")} item ${object.itemId.toString(16).padStart(3, "0")}`;
}

function objectPosition(object: LevelObject): THREE.Vector3 {
  return new THREE.Vector3(
    object.tileX + (object.x + 0.5) / 8,
    object.z * HEIGHT_SCALE,
    -(object.tileY + (object.y + 0.5) / 8),
  );
}

export function sourceCritterCanEnterFluidTile(
  swimmer: boolean,
  flier: boolean,
  water: boolean,
  lava: boolean,
): boolean {
  if (flier) return true;
  if (swimmer) return water;
  return !water && !lava;
}

export function sourceSleepResetTilePosition(tileType: TileType): {
  rawX: number;
  rawY: number;
} | undefined {
  switch (tileType) {
    case TileType.Solid:
      return undefined;
    case TileType.DiagonalSE:
    case TileType.DiagonalNW:
      return { rawX: 6, rawY: 1 };
    case TileType.DiagonalSW:
      return { rawX: 1, rawY: 1 };
    case TileType.DiagonalNE:
      return { rawX: 6, rawY: 6 };
    default:
      return { rawX: 4, rawY: 4 };
  }
}

const SOURCE_TILE_TRAVERSAL_FLAGS = [
  0x1e, 0x00, 0x13, 0x15, 0x0b, 0x0d, 0x20, 0x20, 0x20, 0x20,
] as const;

export function sourceCardinalTileTraversal(
  current: Tile,
  next: Tile,
  deltaX: number,
  deltaY: number,
): boolean {
  const currentFlags = SOURCE_TILE_TRAVERSAL_FLAGS[current.type] ?? 0x1e;
  const nextFlags = SOURCE_TILE_TRAVERSAL_FLAGS[next.type] ?? 0x1e;
  if (deltaX > 0 && ((nextFlags & 0x02) !== 0 || (currentFlags & 0x04) !== 0)) return false;
  if (deltaX < 0 && ((nextFlags & 0x04) !== 0 || (currentFlags & 0x02) !== 0)) return false;
  if (deltaY > 0 && ((nextFlags & 0x08) !== 0 || (currentFlags & 0x10) !== 0)) return false;
  if (deltaY < 0 && ((nextFlags & 0x10) !== 0 || (currentFlags & 0x08) !== 0)) return false;
  return true;
}

export function sourceFindTilePath(
  level: Level,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  swimmer: boolean,
  flier: boolean,
): MapPoint[] {
  if (startX === targetX && startY === targetY) return [];
  if (
    startX < 0 || startY < 0 || targetX < 0 || targetY < 0 ||
    startX >= 64 || startY >= 64 || targetX >= 64 || targetY >= 64
  ) return [];
  const targetTile = tileAt(level, targetX, targetY);
  const canEnter = (tile: ReturnType<typeof tileAt>): boolean => {
    if (!tile || !isPointOpen(tile, 0.5, 0.5)) return false;
    return sourceCritterCanEnterFluidTile(swimmer, flier, tile.isWater, tile.isLava);
  };
  if (!canEnter(targetTile)) return [];
  const predecessors = new Int16Array(64 * 64);
  predecessors.fill(-1);
  const depths = new Int8Array(64 * 64);
  depths.fill(-1);
  const queue = new Int16Array(64 * 64);
  const start = startY * 64 + startX;
  const target = targetY * 64 + targetX;
  const minimumX = Math.max(0, Math.min(startX, targetX) - 5);
  const maximumX = Math.min(63, Math.max(startX, targetX) + 5);
  const minimumY = Math.max(0, Math.min(startY, targetY) - 5);
  const maximumY = Math.min(63, Math.max(startY, targetY) + 5);
  let queueStart = 0;
  let queueEnd = 1;
  queue[0] = start;
  predecessors[start] = start;
  depths[start] = 0;

  while (queueStart < queueEnd && predecessors[target] === -1) {
    const current = queue[queueStart++]!;
    const x = current & 63;
    const y = current >> 6;
    const depth = depths[current]!;
    if (depth >= 32) continue;
    const currentTile = tileAt(level, x, y)!;
    const currentHeight = floorHeightAt(currentTile, 0.5, 0.5);
    for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]] as const) {
      const nextX = x + dx;
      const nextY = y + dy;
      const next = nextY * 64 + nextX;
      if (
        nextX < minimumX || nextX > maximumX || nextY < minimumY || nextY > maximumY ||
        predecessors[next] !== -1
      ) continue;
      const nextTile = tileAt(level, nextX, nextY);
      if (!canEnter(nextTile)) continue;
      if (!sourceCardinalTileTraversal(currentTile, nextTile!, dx, dy)) continue;
      if (!flier &&
        Math.abs(floorHeightAt(nextTile!, 0.5, 0.5) - currentHeight) > 16) continue;
      predecessors[next] = current;
      depths[next] = depth + 1;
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

function basicMaterial(texture: THREE.Texture, cutout: boolean): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    map: texture,
    // Source art is binary indexed transparency. Keeping cutouts in the
    // opaque queue makes the colour, palette-index, and shade passes share
    // identical depth ordering while alphaTest still removes index zero.
    transparent: false,
    alphaTest: cutout ? 0.1 : 0,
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
  const normalized = ((heading % 8) + 8) % 8;
  return -normalized * Math.PI / 4;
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

function segmentIntersectsBounds(
  segment: MapSegment,
  bounds: { minimumX: number; maximumX: number; minimumY: number; maximumY: number },
): boolean {
  let minimumAmount = 0;
  let maximumAmount = 1;
  const dx = segment.end.x - segment.start.x;
  const dy = segment.end.y - segment.start.y;
  const clip = (start: number, delta: number, minimum: number, maximum: number): boolean => {
    if (delta === 0) return start >= minimum && start <= maximum;
    let entry = (minimum - start) / delta;
    let exit = (maximum - start) / delta;
    if (entry > exit) [entry, exit] = [exit, entry];
    minimumAmount = Math.max(minimumAmount, entry);
    maximumAmount = Math.min(maximumAmount, exit);
    return minimumAmount <= maximumAmount;
  };
  return clip(segment.start.x, dx, bounds.minimumX, bounds.maximumX) &&
    clip(segment.start.y, dy, bounds.minimumY, bounds.maximumY);
}

export function sourceCollisionTangentYaw(
  tangentX: number,
  tangentY: number,
  motionX: number,
  motionY: number,
): number | undefined {
  if (tangentX === 0 && tangentY === 0) return undefined;
  const direction = tangentX * motionX + tangentY * motionY < 0 ? -1 : 1;
  return Math.atan2(-tangentX * direction, tangentY * direction);
}

export function sourceObjectHorizontalCollisionBounds(
  object: Pick<LevelObject, "tileX" | "tileY" | "x" | "y">,
  radiusRaw: number,
): { minimumX: number; maximumX: number; minimumY: number; maximumY: number } {
  if (radiusRaw === 4) {
    return {
      minimumX: object.tileX * 8,
      maximumX: object.tileX * 8 + 7,
      minimumY: object.tileY * 8,
      maximumY: object.tileY * 8 + 7,
    };
  }
  const centerX = object.tileX * 8 + object.x;
  const centerY = object.tileY * 8 + object.y;
  return {
    minimumX: centerX - radiusRaw,
    maximumX: centerX + radiusRaw,
    minimumY: centerY - radiusRaw,
    maximumY: centerY + radiusRaw,
  };
}

export function sourceHorizontalCollisionVolumesOverlap(
  worldX: number,
  mapY: number,
  moverRadiusRaw: number,
  bounds: ReturnType<typeof sourceObjectHorizontalCollisionBounds>,
): boolean {
  const moverX = worldX * 8;
  const moverY = mapY * 8;
  return moverX + moverRadiusRaw >= bounds.minimumX &&
    moverX - moverRadiusRaw <= bounds.maximumX &&
    moverY + moverRadiusRaw >= bounds.minimumY &&
    moverY - moverRadiusRaw <= bounds.maximumY;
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
  return (object.itemId >= DOOR_FIRST && object.itemId <= DOOR_LAST) || object.itemId === MOVING_DOOR_ID;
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
  return object.itemId === 0x16d || object.itemId === 0x16e || object.itemId === 0x16f;
}

export function sourceObjectUsesTileShade(itemId: number): boolean {
  void itemId;
  return false;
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
    transparent: false,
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

export function sourceTextureHitIsOpaque(
  texture: THREE.Texture,
  uv: THREE.Vector2,
  alphaTest = 0.1,
): boolean {
  const image = texture.image as {
    data?: ArrayLike<number>;
    width?: number;
    height?: number;
  } | undefined;
  const data = image?.data;
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (!data || width <= 0 || height <= 0 || data.length < width * height * 4) return true;
  const x = THREE.MathUtils.clamp(Math.floor(uv.x * width), 0, width - 1);
  const textureV = texture.flipY ? 1 - uv.y : uv.y;
  const y = THREE.MathUtils.clamp(Math.floor(textureV * height), 0, height - 1);
  return (data[(y * width + x) * 4 + 3] ?? 255) / 255 >= alphaTest;
}

function rayHitPassesAlphaTest(hit: THREE.Intersection): boolean {
  const material = (hit.object as THREE.Mesh | THREE.Sprite).material;
  if (!material || Array.isArray(material) || material.alphaTest <= 0 || !hit.uv) return true;
  const texture = (material as THREE.Material & { map?: THREE.Texture | null }).map;
  return !texture || sourceTextureHitIsOpaque(texture, hit.uv, material.alphaTest);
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
    transparent: false,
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
    framePosition: Math.min(object.mobile?.animationFrame ?? 0, selected.sequence.length - 1),
    elapsed: 0,
    displayedFrame: -1,
    health: object.mobile?.hitPoints ||
      assets.specificObjectProperties?.critters[object.itemId - 0x40]?.vitality || 1,
    accumulatedDamage: 0,
    attackCooldown: 0,
    attackProfile: 0,
    path: [],
    pathTargetX: -1,
    pathTargetY: -1,
    repathRemaining: 0,
    wanderWait: 0,
    awarenessRemaining: 0,
    doorAttemptRemaining: 0,
    updateRemaining: sourceInitialMobileDelay(object.mobile?.nextFrame),
  };
  applyCritterFrame(runtime, selected.sequence[runtime.framePosition]!);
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

  const modelIndex = object.itemId === 0x161
    ? 0x10
    : object.itemId === 0x162
      ? 0x11
      : object.itemId === 0x166
        ? 0x12
        : 0x14;
  if (addMappedBuiltInModel(
    group,
    object,
    assets.builtInModels[modelIndex],
    texture,
    assets,
    { terrainShadedObject: true },
    wallAnchoredPosition(object),
  )) return;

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
  const tmapTile = tileAt(level, object.tileX, object.tileY);
  if (addMappedBuiltInModel(
    group,
    object,
    assets.builtInModels[0x16],
    texture,
    assets,
    { terrainShadedObject: true },
    wallAnchoredPosition(object),
    tmapTile
      ? {
          base: tmapTile.floorHeight * HEIGHT_SCALE,
          top: CEILING_HEIGHT * HEIGHT_SCALE,
        }
      : undefined,
  )) return;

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
  if (addMappedBuiltInModel(
    group,
    object,
    assets.builtInModels[0x0a],
    texture,
    assets,
    { variableCeilingHeight: CEILING_HEIGHT * HEIGHT_SCALE - object.z * HEIGHT_SCALE },
  )) return;
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.125, height, 0.125),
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
  const exactBridge = buildBuiltInModelGroup(assets.builtInModels[0x02], assets, {
    mappedTextureOverride: texture,
    mappedTextureTransparent: textureSelector < 2,
  });
  const bridge = exactBridge ?? new THREE.Mesh(
    new THREE.BoxGeometry(1, BRIDGE_HEIGHT, 1),
    basicMaterial(texture, textureSelector < 2),
  );
  bridge.position.set(
    object.tileX + 0.5,
    object.z * HEIGHT_SCALE + (exactBridge ? 0 : BRIDGE_HEIGHT / 2),
    -(object.tileY + 0.5),
  );
  bridge.name = objectName(object);
  bridge.userData.object = object;
  group.add(bridge);
}

export function sourcePaletteColour(palette: Uint8Array, colourIndex: number): THREE.Color {
  const offset = (colourIndex & 0xff) * 4;
  return new THREE.Color().setRGB(
    palette[offset]! / 255,
    palette[offset + 1]! / 255,
    palette[offset + 2]! / 255,
    THREE.SRGBColorSpace,
  );
}

export function sourceBuiltInModelTextureIndex(modelIndex: number, objectFlags: number): number | undefined {
  if (modelIndex === 0x13) return 28 + (objectFlags % 2);
  return undefined;
}

interface BuiltInModelRenderOptions {
  mappedTextureIndex?: number;
  mappedTextureOverride?: THREE.Texture;
  mappedTextureTransparent?: boolean;
  variableCeilingHeight?: number;
  /**
   * Marks the mapped materials so the palette-index pass shades them per
   * fragment with the terrain camera-shade function. Wall-mounted decals need
   * this to match the wall behind them exactly; a single per-object level
   * lands a band brighter or darker.
   */
  terrainShadedObject?: boolean;
}

function buildBuiltInModelGroup(
  model: BuiltInModel | undefined,
  assets: Pick<WorldObjectAssets, "modelTextures" | "palette">,
  options: BuiltInModelRenderOptions = {},
): THREE.Group | undefined {
  if (!model || model.triangles.length === 0 || assets.palette.length !== 256 * 4) return undefined;
  const buckets = new Map<string, {
    colorIndex: number;
    mapped: boolean;
    positions: number[];
    uvs: number[];
    shades: number[];
    vertexShaded: boolean;
    planeNormals: number[];
    planePoints: number[];
    planeEnabled: number[];
    planeSides: number[];
    planeVisibility: boolean;
  }>();
  const verticalOrigin = model.origin[2] - model.extents[1] / 2;
  for (const triangle of model.triangles) {
    const mapped = triangle.faceKind !== "palette";
    const key = mapped
      ? `mapped:${triangle.textureNumber ?? -1}`
      : `palette:${triangle.colorIndex}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        colorIndex: triangle.colorIndex,
        mapped,
        positions: [],
        uvs: [],
        shades: [],
        vertexShaded: false,
        planeNormals: [],
        planePoints: [],
        planeEnabled: [],
        planeSides: [],
        planeVisibility: false,
      };
      buckets.set(key, bucket);
    }
    for (const vertex of triangle.vertices) {
      const verticalPosition = vertex.variableCeiling && options.variableCeilingHeight !== undefined
        ? options.variableCeilingHeight
        : vertex.z - verticalOrigin;
      bucket.positions.push(
        vertex.x - model.origin[0],
        verticalPosition,
        -(vertex.y - model.origin[1]),
      );
      // Model UVs put V zero at the top of the source bitmap, while these
      // textures are uploaded with flipY enabled, which puts texture V one at
      // the bitmap's first row. Pushing V unflipped rendered every mapped
      // model texture upside down, which showed a door bitmap's transparent
      // top margin as a gap along the floor.
      bucket.uvs.push(vertex.u, 1 - vertex.v);
      const shade = vertex.shadeDark ?? 0;
      bucket.shades.push(shade);
      if (shade !== 0) bucket.vertexShaded = true;
      const visibilityPlane = triangle.visibilityPlanes?.at(-1);
      if (visibilityPlane) {
        bucket.planeNormals.push(
          visibilityPlane.normal[0],
          visibilityPlane.normal[2],
          -visibilityPlane.normal[1],
        );
        bucket.planePoints.push(
          -visibilityPlane.offset[0] - model.origin[0],
          -visibilityPlane.offset[2] - verticalOrigin,
          visibilityPlane.offset[1] + model.origin[1],
        );
        bucket.planeEnabled.push(1);
        bucket.planeSides.push(visibilityPlane.visibleSide);
        bucket.planeVisibility = true;
      } else {
        bucket.planeNormals.push(0, 0, 0);
        bucket.planePoints.push(0, 0, 0);
        bucket.planeEnabled.push(0);
        bucket.planeSides.push(1);
      }
    }
  }

  const modelGroup = new THREE.Group();
  for (const bucket of buckets.values()) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(bucket.positions, 3));
    if (bucket.mapped) geometry.setAttribute("uv", new THREE.Float32BufferAttribute(bucket.uvs, 2));
    if (bucket.vertexShaded) {
      geometry.setAttribute("sourcePaletteShade", new THREE.Float32BufferAttribute(bucket.shades, 1));
    }
    if (bucket.planeVisibility) {
      geometry.setAttribute("sourceModelPlaneNormal", new THREE.Float32BufferAttribute(bucket.planeNormals, 3));
      geometry.setAttribute("sourceModelPlanePoint", new THREE.Float32BufferAttribute(bucket.planePoints, 3));
      geometry.setAttribute("sourceModelPlaneEnabled", new THREE.Float32BufferAttribute(bucket.planeEnabled, 1));
      geometry.setAttribute("sourceModelPlaneSide", new THREE.Float32BufferAttribute(bucket.planeSides, 1));
    }
    geometry.computeBoundingSphere();
    const texture = bucket.mapped
      ? options.mappedTextureOverride ?? (
          options.mappedTextureIndex === undefined ? undefined : assets.modelTextures[options.mappedTextureIndex]
        )
      : undefined;
    const material = texture
      ? basicMaterial(texture, options.mappedTextureTransparent ?? true)
      : new THREE.MeshBasicMaterial({
        color: sourcePaletteColour(assets.palette, bucket.colorIndex),
        fog: true,
        side: THREE.DoubleSide,
      });
    if (!texture) material.userData.sourcePaletteIndex = bucket.colorIndex;
    if (texture && options.terrainShadedObject) material.userData.sourceTerrainShadedObject = true;
    if (bucket.vertexShaded) material.userData.sourcePaletteVertexShade = true;
    if (bucket.planeVisibility) {
      material.userData[SOURCE_MODEL_VISIBILITY_KEY] = true;
      material.onBeforeCompile = injectSourceModelVisibility;
      material.customProgramCacheKey = () => "source-model-plane-visibility-v1";
      material.needsUpdate = true;
    }
    modelGroup.add(new THREE.Mesh(geometry, material));
  }
  return modelGroup;
}

function addBuiltInModel(
  group: THREE.Group,
  object: LevelObject,
  model: BuiltInModel | undefined,
  assets: Pick<WorldObjectAssets, "modelTextures" | "palette">,
): boolean {
  const modelGroup = buildBuiltInModelGroup(
    model,
    assets,
    { mappedTextureIndex: model ? sourceBuiltInModelTextureIndex(model.index, object.flags) : undefined },
  );
  if (!modelGroup) return false;
  modelGroup.position.copy(objectPosition(object));
  modelGroup.rotation.y = headingAngle(object.heading);
  modelGroup.name = objectName(object);
  modelGroup.userData.object = object;
  group.add(modelGroup);
  return true;
}

/**
 * Anchor for a wall-mounted quad object. The packed object position places
 * the plane up to a sixteenth of a tile away from the wall it decorates,
 * which reads as a floating panel with parallax. The cardinal heading names
 * the wall, so the wall-normal axis snaps to just inside that tile edge, the
 * same plane the sprite-quad fallback path always used.
 */
function wallAnchoredPosition(object: LevelObject): THREE.Vector3 {
  const position = objectPosition(object);
  switch (object.heading & 7) {
    case 0: position.z = -(object.tileY + 0.998); break;
    case 2: position.x = object.tileX + 0.998; break;
    case 4: position.z = -(object.tileY + 0.002); break;
    case 6: position.x = object.tileX + 0.002; break;
    default: break;
  }
  return position;
}

function addMappedBuiltInModel(
  group: THREE.Group,
  object: LevelObject,
  model: BuiltInModel | undefined,
  texture: THREE.Texture,
  assets: Pick<WorldObjectAssets, "modelTextures" | "palette">,
  options: Omit<BuiltInModelRenderOptions, "mappedTextureOverride"> = {},
  position?: THREE.Vector3,
  verticalSpan?: { base: number; top: number },
): boolean {
  const modelGroup = buildBuiltInModelGroup(model, assets, {
    ...options,
    mappedTextureOverride: texture,
  });
  if (!modelGroup) return false;
  modelGroup.position.copy(position ?? objectPosition(object));
  if (verticalSpan) {
    // The special tmap panel is a unit-height quad. UnderworldGodot sizes it
    // to the full floor-to-ceiling wall band, which makes its single texture
    // line up with the wall texture behind it, so it is stretched over the
    // owning tile's wall span rather than pinned one unit tall at the packed
    // object height.
    modelGroup.position.y = verticalSpan.base;
    modelGroup.scale.y = Math.max(0.0625, verticalSpan.top - verticalSpan.base);
  }
  modelGroup.rotation.y = headingAngle(object.heading);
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

function buildPortcullisFallback(palette: Uint8Array): THREE.Group {
  const leaf = new THREE.Group();
  const paletteIndex = 0x68;
  const material = new THREE.MeshBasicMaterial({ color: sourcePaletteColour(palette, paletteIndex), fog: true });
  material.userData.sourcePaletteIndex = paletteIndex;
  const radius = 0.025;

  for (const x of [-DOOR_WIDTH / 3, 0, DOOR_WIDTH / 3]) {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, DOOR_HEIGHT, 6), material);
    bar.position.set(x, DOOR_HEIGHT / 2, 0);
    leaf.add(bar);
  }
  for (const y of [DOOR_HEIGHT / 8, 3 * DOOR_HEIGHT / 8, 5 * DOOR_HEIGHT / 8, 7 * DOOR_HEIGHT / 8]) {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, DOOR_WIDTH, 6), material);
    bar.position.set(0, y, 0);
    bar.rotation.z = Math.PI / 2;
    leaf.add(bar);
  }
  return leaf;
}

function buildDoor(
  group: THREE.Group,
  level: Level,
  object: LevelObject,
  assets: WorldObjectAssets,
): DoorRuntime | undefined {
  const tile = tileAt(level, object.tileX, object.tileY);
  if (!tile) return undefined;

  const moving = object.itemId === MOVING_DOOR_ID;
  const style = moving ? object.owner & 7 : object.itemId & 7;
  const wallTexture = assets.wallTextures[tile.wallTexture];
  const doorTexture = style === SECRET_DOOR_STYLE
      ? wallTexture
      : assets.doorTextures[level.doorTextureMap[style]!];
  if (!wallTexture || (style !== PORTCULLIS_STYLE && !doorTexture)) return undefined;

  const closedAngle = headingAngle(object.heading & 6);
  const frameCenter: MapPoint = (object.heading & 2) === 0
    ? { x: object.tileX + 0.5, y: object.tileY + (object.y + 1) / 8 }
    : { x: object.tileX + (object.x + 1) / 8, y: object.tileY + 0.5 };
  // Door tiles are commonly solid map placeholders whose floor height does
  // not match the traversable threshold. The renderer uses the door record's
  // packed Z, which also moves with the record when terrain traps carry it.
  const baseHeight = object.z * HEIGHT_SCALE;
  const renderedBaseHeight = baseHeight - DOOR_GROUND_OVERLAP;
  const ceiling = CEILING_HEIGHT * HEIGHT_SCALE;

  const frameHeight = ceiling - renderedBaseHeight;
  const exactFrame = buildBuiltInModelGroup(assets.builtInModels[0x01], assets, {
    mappedTextureOverride: wallTexture,
    mappedTextureTransparent: false,
    variableCeilingHeight: frameHeight,
  });
  const frame = exactFrame ?? new THREE.Group();
  frame.position.set(frameCenter.x, renderedBaseHeight, -frameCenter.y);
  frame.rotation.y = closedAngle;
  frame.name = `${objectName(object)} frame`;
  if (!exactFrame) {
    const frameMaterial = basicMaterial(wallTexture, false);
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
  }
  group.add(frame);

  const portcullis = style === PORTCULLIS_STYLE;
  const hinge = portcullis ? frameCenter : along(frameCenter, closedAngle, -DOOR_WIDTH / 2);
  const pivot = new THREE.Group();
  pivot.position.set(hinge.x, renderedBaseHeight, -hinge.y);
  pivot.rotation.y = closedAngle;
  pivot.name = `${objectName(object)} leaf`;
  const exactLeaf = buildBuiltInModelGroup(
    assets.builtInModels[portcullis ? 0x0c : style === SECRET_DOOR_STYLE ? 0x0f : 0x0e],
    assets,
    portcullis
      ? { variableCeilingHeight: DOOR_HEIGHT }
      : {
          mappedTextureOverride: doorTexture ?? undefined,
          mappedTextureTransparent: style !== SECRET_DOOR_STYLE,
        },
  );
  if (exactLeaf && !portcullis) exactLeaf.position.x = DOOR_WIDTH / 2;
  const leaf = exactLeaf ?? (portcullis
    ? buildPortcullisFallback(assets.palette)
    : new THREE.Mesh(
        quadGeometry(0, DOOR_WIDTH, 0, DOOR_HEIGHT),
        basicMaterial(doorTexture!, style !== SECRET_DOOR_STYLE),
      ));
  const pickables: THREE.Object3D[] = [];
  leaf.traverse((node) => {
    if (node instanceof THREE.Mesh) pickables.push(node);
  });
  leaf.name = objectName(object);
  leaf.userData.object = object;
  pivot.add(leaf);
  group.add(pivot);

  const frameCount = portcullis ? 4 : 5;
  const openInitially = moving
    ? Math.max(0, Math.min(frameCount, object.flags)) / frameCount
    : object.itemId >= DOOR_FIRST + 8 ? 1 : 0;
  const targetInitially = moving ? (object.enchanted ? 0 : 1) : openInitially;
  const openingSign = object.doorDirection ? -1 : 1;
  if (portcullis) leaf.position.y = openInitially * PORTCULLIS_LIFT;
  else pivot.rotation.y = closedAngle + openInitially * openingSign * DOOR_OPEN_ANGLE;

  return {
    object,
    pivot,
    leaf,
    pickables,
    hinge,
    closedAngle,
    openingSign,
    floorHeight: baseHeight,
    portcullis,
    style,
    openness: openInitially,
    target: targetInitially,
    frameCount,
    frameElapsed: 0,
  };
}

export class WorldObjects {
  readonly group = new THREE.Group();
  private readonly doors: DoorRuntime[] = [];
  private readonly critters: CritterRuntime[] = [];
  private readonly projectiles: ProjectileRuntime[] = [];
  private readonly animos: AnimoRuntime[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly rootsByObject = new Map<LevelObject, THREE.Object3D[]>();
  private readonly doorByObject = new Map<LevelObject, DoorRuntime>();
  private readonly removedObjects = new Set<LevelObject>();
  private readonly nextRandom: SourceRandomFunction =
    (): number => this.callbacks?.random?.() ?? Math.random();

  constructor(
    private readonly level: Level,
    private readonly assets: WorldObjectAssets,
    private readonly callbacks?: WorldObjectCallbacks,
  ) {
    const source = callbacks?.random as SourceRandomFunction | undefined;
    if (source?.nextInteger) this.nextRandom.nextInteger = source.nextInteger;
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
          : addBuiltInModel(this.group, object, assets.builtInModels[modelIndex], assets);
        if (!renderedModel) addOrdinarySprite(this.group, object, assets.objectTextures);
      }
      const roots = this.group.children.slice(firstChild);
      for (const root of roots) {
        root.userData.object = object;
        root.userData.sourceTileShade = sourceObjectUsesTileShade(object.itemId);
      }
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

  get animoCount(): number {
    return this.animos.length;
  }

  spawnAnimoOnTiles(
    tiles: readonly { tileX: number; tileY: number }[],
    animationClass: number,
  ): number {
    const property = this.assets.specificObjectProperties?.animations[animationClass];
    if (!property || property.frameCount === 0) return 0;
    let created = 0;
    for (const { tileX, tileY } of tiles) {
      if (this.spawnAnimo(tileX, tileY, property.startFrame, property.frameCount)) created += 1;
    }
    return created;
  }

  spawnAnimoAtObject(
    object: LevelObject,
    animationClass: number,
    heightMultiplier = 2,
  ): boolean {
    const property = this.assets.specificObjectProperties?.animations[animationClass];
    if (!property || property.frameCount === 0) return false;
    const position = objectPosition(object);
    const heightStep = Math.max(1, (this.assets.objectProperties?.[object.itemId]?.height ?? 0) >> 3);
    return this.spawnAnimoAtPosition(
      position.x,
      -position.z,
      (object.z + heightStep * heightMultiplier) * HEIGHT_SCALE,
      property.startFrame,
      property.frameCount,
    );
  }

  private spawnAnimoFrameAtObject(
    object: LevelObject,
    animationClass: number,
    frameOffset: number,
    heightMultiplier: number,
  ): boolean {
    const property = this.assets.specificObjectProperties?.animations[animationClass];
    if (!property || property.frameCount === 0) return false;
    const offset = Math.max(0, Math.min(property.frameCount - 1, frameOffset));
    const position = objectPosition(object);
    const heightStep = Math.max(1, (this.assets.objectProperties?.[object.itemId]?.height ?? 0) >> 3);
    return this.spawnAnimoAtPosition(
      position.x,
      -position.z,
      (object.z + heightStep * heightMultiplier) * HEIGHT_SCALE,
      property.startFrame + offset,
      1,
    );
  }

  private spawnAnimo(
    tileX: number,
    tileY: number,
    startFrame: number,
    frameCount: number,
  ): boolean {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || tile.type === TileType.Solid) return false;
    return this.spawnAnimoAtPosition(
      tileX + 0.5,
      tileY + 0.5,
      floorHeightAt(tile, 0.5, 0.5) * HEIGHT_SCALE,
      startFrame,
      frameCount,
    );
  }

  private spawnAnimoAtPosition(
    worldX: number,
    mapY: number,
    height: number,
    startFrame: number,
    frameCount: number,
  ): boolean {
    const tileX = Math.floor(worldX);
    const tileY = Math.floor(mapY);
    const tile = tileAt(this.level, tileX, tileY);
    const texture = this.assets.animoTextures?.[startFrame];
    const frame = this.assets.animoFrames?.[startFrame];
    if (!tile || tile.type === TileType.Solid || !texture || !frame || frameCount <= 0) return false;
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: false,
      alphaTest: 0.1,
      depthWrite: true,
      fog: true,
    });
    const sprite = new THREE.Sprite(material);
    sprite.center.set(0.5, 0);
    sprite.scale.set(frame.width * ANIMO_PIXEL_SCALE, frame.height * ANIMO_PIXEL_SCALE, 1);
    sprite.position.set(worldX, height, -mapY);
    sprite.userData.sourceShadePosition = { worldX, mapY, height };
    sprite.name = `ANIMO.GR ${startFrame}-${startFrame + frameCount - 1}`;
    this.group.add(sprite);
    this.animos.push({ sprite, startFrame, frameCount, framePosition: 0, elapsed: 0 });
    return true;
  }

  spawnMagicProjectileImpact(
    itemId: number,
    worldX: number,
    mapY: number,
    height: number,
    random: () => number = this.nextRandom,
    playerSource = true,
  ): number {
    const animationClass = itemId === 0x14 ? 2 : itemId === 0x15 ? 5 : undefined;
    if (animationClass === undefined) return 0;
    const property = this.assets.specificObjectProperties?.animations[animationClass];
    if (!property || property.frameCount === 0) return 0;
    let created = Number(this.spawnAnimoAtPosition(
      worldX,
      mapY,
      height,
      property.startFrame,
      property.frameCount,
    ));
    if (itemId === 0x15 && created > 0) {
      const tileX = Math.floor(worldX);
      const tileY = Math.floor(mapY);
      for (const object of this.level.objects) {
        if (object.tileX !== tileX || object.tileY !== tileY || object.hidden || this.removedObjects.has(object)) continue;
        const damage = sourceProjectileTileDamage(itemId, random);
        const result = this.attackObject(object, damage, undefined, 0x0b, playerSource);
        if (result.killed) this.callbacks?.worldChanged?.();
      }
    }
    if (itemId !== 0x14) return created;
    const copies = 2 + sourceRandomModulo(random, 3);
    for (let index = 0; index < copies; index += 1) {
      const copyClass = 2 + sourceRandomModulo(random, 2);
      const copy = this.assets.specificObjectProperties?.animations[copyClass];
      if (!copy || copy.frameCount === 0) continue;
      const copyX = worldX + (sourceRandomModulo(random, 5) - 2) / 8;
      const copyY = mapY + (sourceRandomModulo(random, 5) - 2) / 8;
      const copyHeight = THREE.MathUtils.clamp(
        height + (-8 + sourceRandomModulo(random, 15)) * HEIGHT_SCALE,
        0,
        CEILING_HEIGHT * HEIGHT_SCALE,
      );
      if (this.spawnAnimoAtPosition(
        copyX,
        copyY,
        copyHeight,
        copy.startFrame,
        copy.frameCount,
      )) created += 1;
    }
    return created;
  }

  spawnMeleeWallImpact(worldX: number, mapY: number, height: number): boolean {
    const property = this.assets.specificObjectProperties?.animations[11];
    return property !== undefined && property.frameCount > 0 && this.spawnAnimoAtPosition(
      worldX,
      mapY,
      height,
      property.startFrame,
      property.frameCount,
    );
  }

  private applyAnimoFrame(animo: AnimoRuntime): void {
    const frameIndex = animo.startFrame + animo.framePosition;
    const texture = this.assets.animoTextures?.[frameIndex];
    const frame = this.assets.animoFrames?.[frameIndex];
    if (!texture || !frame) return;
    animo.sprite.material.map = texture;
    animo.sprite.material.needsUpdate = true;
    animo.sprite.scale.set(frame.width * ANIMO_PIXEL_SCALE, frame.height * ANIMO_PIXEL_SCALE, 1);
  }

  surfaceAt(
    worldX: number,
    mapY: number,
    terrainHeight: number,
    maximumHeight = Number.POSITIVE_INFINITY,
    moverRadius = 0,
  ): { height: number; bridge: boolean } {
    let height = terrainHeight;
    let bridge = false;
    for (const object of this.level.objects) {
      const property = this.assets.objectProperties?.[object.itemId];
      if (
        object.hidden || this.removedObjects.has(object) || !property?.isCollisionSurface ||
        property.height === 0 || property.radius === 0 ||
        this.projectiles.some((projectile) => projectile.object === object)
      ) continue;
      if (!sourceHorizontalCollisionVolumesOverlap(
        worldX,
        mapY,
        moverRadius * 8,
        sourceObjectHorizontalCollisionBounds(object, property.radius),
      )) continue;
      const top = (object.z + property.height) * HEIGHT_SCALE;
      if (top >= height && top <= maximumHeight) {
        height = top;
        bridge = true;
      }
    }
    return { height, bridge };
  }

  ascendingBaseHeightAt(
    worldX: number,
    mapY: number,
    currentBaseHeight: number,
    desiredBaseHeight: number,
    radius: number,
    moverItemId = 0x7f,
  ): number {
    if (desiredBaseHeight <= currentBaseHeight) return desiredBaseHeight;
    const moverHeight = (this.assets.objectProperties?.[moverItemId]?.height ?? 0x17) * HEIGHT_SCALE;
    const currentTop = currentBaseHeight + moverHeight;
    const desiredTop = desiredBaseHeight + moverHeight;
    let maximumBaseHeight = desiredBaseHeight;
    for (const object of this.level.objects) {
      if (
        object.hidden || this.removedObjects.has(object) || isDoor(object) ||
        (object.itemId >> 6) >= 6 ||
        this.projectiles.some((projectile) => projectile.object === object)
      ) continue;
      const property = this.assets.objectProperties?.[object.itemId];
      if (!property || property.noCollision || property.height === 0 || property.radius === 0) continue;
      const objectBottom = object.z * HEIGHT_SCALE;
      if (objectBottom < currentTop - 1e-6 || objectBottom > desiredTop) continue;
      const overlapsFootprint = sourceHorizontalCollisionVolumesOverlap(
        worldX,
        mapY,
        radius * 8,
        sourceObjectHorizontalCollisionBounds(object, property.radius),
      );
      if (!overlapsFootprint) continue;
      maximumBaseHeight = Math.min(maximumBaseHeight, objectBottom - moverHeight);
    }
    return Math.max(currentBaseHeight, maximumBaseHeight);
  }

  spawnTremor(
    camera: THREE.Camera,
    random: () => number = this.nextRandom,
  ): number {
    let remaining = 0;
    for (let die = 0; die < 8; die += 1) remaining += 1 + sourceRandomModulo(random, 3);
    const totalHeading = Math.round(-camera.rotation.y / (Math.PI * 2) * 0x100) & 0xff;
    let created = 0;
    visitSourceSpellTileSelections(
      Math.floor(camera.position.x),
      Math.floor(-camera.position.z),
      totalHeading,
      5,
      3,
      remaining,
      (tileX, tileY) => tileAt(this.level, tileX, tileY)?.type !== TileType.Solid,
      random,
      (tileX, tileY) => {
        const itemId = 0x154 + sourceRandomModulo(random, 3);
        if (this.spawnFallingObject(itemId, tileX, tileY, random)) {
          created += 1;
        }
      },
    );
    return created;
  }

  awareHostileNear(worldX: number, mapY: number, tileRadius = 2): boolean {
    return this.critters.some((critter) => {
      if (this.removedObjects.has(critter.object)) return false;
      const mobile = critter.object.mobile;
      if (!mobile || (mobile.hunger & 1) === 0 || ![4, 5, 9].includes(mobile.goal)) return false;
      return Math.abs(critter.object.tileX + 0.5 - worldX) <= tileRadius &&
        Math.abs(critter.object.tileY + 0.5 - mapY) <= tileRadius;
    });
  }

  awakenHostileForSleep(
    worldX: number,
    mapY: number,
    playerHeight: number,
    random: () => number = this.nextRandom,
  ): boolean {
    const playerTileX = Math.floor(worldX);
    const playerTileY = Math.floor(mapY);
    const candidates = [...this.critters].sort((left, right) =>
      left.object.tileX - right.object.tileX ||
      left.object.tileY - right.object.tileY ||
      left.object.listIndex - right.object.listIndex);
    for (const critter of candidates) {
      const object = critter.object;
      const mobile = object.mobile;
      const property = this.assets.specificObjectProperties?.critters[object.itemId - 0x40];
      const radius = this.assets.objectProperties?.[object.itemId]?.radius ?? 0;
      if (
        !mobile || !property || mobile.attitude !== 0 || this.removedObjects.has(object) ||
        Math.abs(object.tileX - playerTileX) > 8 || Math.abs(object.tileY - playerTileY) > 8
      ) continue;
      if (sourceRandomModulo(random, 2) === 0) continue;
      const deltaX = object.tileX - playerTileX;
      const deltaY = object.tileY - playerTileY;
      if (deltaX * deltaX + deltaY * deltaY > property.travelRange ** 2 * 3) continue;
      const path = sourceFindTilePath(
        this.level,
        object.tileX,
        object.tileY,
        playerTileX,
        playerTileY,
        property.swimmer,
        property.flier,
      );
      if (path.length < 2) continue;
      for (const point of path) {
        this.callbacks?.sleepPathTile?.(object, Math.floor(point.x), Math.floor(point.y));
      }
      if (this.removedObjects.has(object)) return false;
      const destination = path[path.length - 2]!;
      const tileX = Math.floor(destination.x);
      const tileY = Math.floor(destination.y);
      const tile = tileAt(this.level, tileX, tileY);
      if (!tile) continue;
      const height = floorHeightAt(tile, destination.x - tileX, destination.y - tileY) * HEIGHT_SCALE;
      if (!this.canOccupy(destination.x, destination.y, height, radius / 8, object)) continue;
      critter.sprite.position.set(destination.x, height, -destination.y);
      object.tileX = tileX;
      object.tileY = tileY;
      object.x = THREE.MathUtils.clamp(Math.round((destination.x - tileX) * 8 - 1), 0, 7);
      object.y = THREE.MathUtils.clamp(Math.round((destination.y - tileY) * 8 - 1), 0, 7);
      object.z = Math.round(height / HEIGHT_SCALE);
      object.heading = sourceVectorHeading(playerTileX - tileX, playerTileY - tileY);
      mobile.homeX = tileX;
      mobile.homeY = tileY;
      mobile.goal = 5;
      mobile.goalTarget = 1;
      mobile.targetX = playerTileX;
      mobile.targetY = playerTileY;
      mobile.targetZHeight = THREE.MathUtils.clamp(
        Math.floor(playerHeight / HEIGHT_SCALE / 8),
        0,
        0x0f,
      );
      mobile.hunger = (mobile.hunger & 0xfe) | 1;
      linkLevelObjectToTile(this.level, object);
      this.callbacks?.worldChanged?.();
      return true;
    }
    return false;
  }

  resetMobileObjectsAfterSleep(random: () => number = this.nextRandom): void {
    for (let index = this.projectiles.length - 1; index >= 0; index -= 1) {
      const projectile = this.projectiles[index]!;
      if (!this.settleProjectile(projectile, random)) {
        for (const root of projectile.roots) this.group.remove(root);
        this.rootsByObject.delete(projectile.object);
        this.removedObjects.add(projectile.object);
        releaseLevelObject(this.level, projectile.object);
      }
      this.projectiles.splice(index, 1);
    }
    const attitudeAdjustments = new Int8Array(0x40);
    for (const critter of this.critters) {
      const object = critter.object;
      const mobile = object.mobile;
      const property = this.assets.specificObjectProperties?.critters[object.itemId - 0x40];
      if (!mobile || !property || this.removedObjects.has(object)) continue;
      if (mobile.spawnedCritter) {
        this.deleteObject(object);
        continue;
      }
      critter.path = [];
      critter.pathTargetX = -1;
      critter.pathTargetY = -1;
      critter.repathRemaining = 0;
      critter.attackCooldown = 0;
      critter.attackAnimationRemaining = undefined;
      critter.rangedImpactRemaining = undefined;
      critter.accumulatedDamage = 0;
      critter.awarenessRemaining = 0;
      mobile.hunger &= 0x0c;
      object.heading = sourceRandomModulo(random, 8);
      if (critter.health < property.vitality && !mobile.statusFlag0200) {
        critter.health = Math.floor((critter.health + property.vitality) / 2);
        mobile.hitPoints = critter.health;
      }
      if (!mobile.active) {
        const generalType = property.generalTypeStringIndex & 0x3f;
        if (mobile.attitude === 0) {
          attitudeAdjustments[generalType] = attitudeAdjustments[generalType]! - 1;
        } else if (mobile.attitude === 3) {
          attitudeAdjustments[generalType] = attitudeAdjustments[generalType]! + 1;
        }
      }
      if (object.tileX === mobile.homeX && object.tileY === mobile.homeY) continue;
      const homeTile = tileAt(this.level, mobile.homeX, mobile.homeY);
      if (!homeTile) continue;
      const resetPosition = sourceSleepResetTilePosition(homeTile.type);
      if (!resetPosition) continue;
      const homeWorldX = mobile.homeX + (resetPosition.rawX + 1) / 8;
      const homeWorldY = mobile.homeY + (resetPosition.rawY + 1) / 8;
      const homeHeightRaw = property.flier
        ? (homeTile.floorHeight + 0x80) >> 1
        : homeTile.floorHeight;
      const homeHeight = homeHeightRaw * HEIGHT_SCALE;
      const radius = (this.assets.objectProperties?.[object.itemId]?.radius ?? 0) / 8;
      if (!this.canOccupy(homeWorldX, homeWorldY, homeHeight, radius, object)) continue;
      critter.sprite.position.set(homeWorldX, homeHeight, -homeWorldY);
      object.tileX = mobile.homeX;
      object.tileY = mobile.homeY;
      object.x = resetPosition.rawX;
      object.y = resetPosition.rawY;
      object.z = homeHeightRaw;
      linkLevelObjectToTile(this.level, object);
    }
    for (const critter of this.critters) {
      const object = critter.object;
      const mobile = object.mobile;
      const property = this.assets.specificObjectProperties?.critters[object.itemId - 0x40];
      if (!mobile || !property || mobile.active || this.removedObjects.has(object)) continue;
      const adjustment = attitudeAdjustments[property.generalTypeStringIndex & 0x3f]!;
      if (adjustment < 0) mobile.attitude = Math.max(0, mobile.attitude + adjustment);
      else if (adjustment > 0) mobile.attitude = Math.min(3, mobile.attitude + adjustment);
    }
    this.callbacks?.worldChanged?.();
  }

  closeAllDoors(): void {
    for (const door of this.doors) door.target = 0;
  }

  objectHeight(itemId: number): number {
    return this.assets.objectProperties?.[itemId]?.height ?? 0;
  }

  objectRadius(itemId: number): number {
    return this.assets.objectProperties?.[itemId]?.radius ?? 0;
  }

  crushObject(object: LevelObject): boolean {
    const attacked = this.attackObject(object, 0xff, undefined, 0, false);
    return attacked.hit && attacked.killed;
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

  affectObjectsInRadius(
    worldX: number,
    mapY: number,
    radius: number,
    effect: (object: LevelObject) => void,
  ): void {
    for (const object of [...this.level.objects]) {
      if (this.removedObjects.has(object)) continue;
      const position = objectPosition(object);
      if (Math.hypot(position.x - worldX, -position.z - mapY) <= radius) effect(object);
    }
  }

  detectMonsterActivity(
    worldX: number,
    mapY: number,
    rangeExclusive = 8,
    skillValue = 0x2d,
    random: () => number = this.nextRandom,
  ): number[] {
    const tileX = Math.floor(worldX);
    const tileY = Math.floor(mapY);
    const detections = new Array<number>(8).fill(0);
    for (const critter of this.critters) {
      if (this.removedObjects.has(critter.object)) continue;
      const xVector = critter.object.tileX - tileX;
      const yVector = critter.object.tileY - tileY;
      if (!sourceDetectMonsterWithinRange(xVector, yVector, rangeExclusive)) continue;
      const property = this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40];
      const roll = skillRoll(skillValue, 0x0f - (property?.stealthQuietness ?? 0), random);
      if (roll !== SkillRollResult.Success && roll !== SkillRollResult.CriticalSuccess) continue;
      detections[sourceDetectionHeading(xVector, yVector)]! += 1;
    }
    return detections;
  }

  firstCritterInSourceClass7Area(
    worldX: number,
    mapY: number,
    cameraYaw: number,
  ): LevelObject | undefined {
    return this.crittersInSourceDirectionalSpellArea(worldX, mapY, cameraYaw, 1)[0];
  }

  crittersInSourceDirectionalSpellArea(
    worldX: number,
    mapY: number,
    cameraYaw: number,
    maximum: number,
  ): LevelObject[] {
    const result: LevelObject[] = [];
    if (maximum <= 0) return result;
    const totalHeading = Math.round(-cameraYaw / (Math.PI * 2) * 0x100) & 0xff;
    for (const { tileX, tileY } of sourceDirectionalSpellTiles(
      Math.floor(worldX),
      Math.floor(mapY),
      totalHeading,
    )) {
      const tile = tileAt(this.level, tileX, tileY);
      if (!tile) continue;
      const visited = new Set<number>();
      let index = tile.objectList;
      while (index !== 0 && !visited.has(index)) {
        visited.add(index);
        const object = this.level.objectTable[index];
        if (!object) break;
        if ((object.itemId >> 6) === 1 && !this.removedObjects.has(object)) {
          result.push(object);
          if (result.length >= maximum) return result;
        }
        index = object.next;
      }
    }
    return result;
  }

  objectsInSourceDirectionalSpellArea(
    worldX: number,
    mapY: number,
    cameraYaw: number,
  ): LevelObject[] {
    const result: LevelObject[] = [];
    const totalHeading = Math.round(-cameraYaw / (Math.PI * 2) * 0x100) & 0xff;
    for (const { tileX, tileY } of sourceDirectionalSpellTiles(
      Math.floor(worldX),
      Math.floor(mapY),
      totalHeading,
    )) {
      const tile = tileAt(this.level, tileX, tileY);
      if (!tile) continue;
      const visited = new Set<number>();
      let index = tile.objectList;
      while (index !== 0 && !visited.has(index)) {
        visited.add(index);
        const object = this.level.objectTable[index];
        if (!object) break;
        if (!this.removedObjects.has(object)) result.push(object);
        index = object.next;
      }
    }
    return result;
  }

  sourceClass6SpellTileSelections(
    worldX: number,
    mapY: number,
    cameraYaw: number,
    maximum: number,
  ): Array<{ tileX: number; tileY: number }> {
    const totalHeading = Math.round(-cameraYaw / (Math.PI * 2) * 0x100) & 0xff;
    return sourceClass6SpellTileSelections(
      Math.floor(worldX),
      Math.floor(mapY),
      totalHeading,
      maximum,
      (tileX, tileY) => tileAt(this.level, tileX, tileY)?.type !== TileType.Solid,
      this.nextRandom,
    );
  }

  visitSourceClass6SpellTiles(
    worldX: number,
    mapY: number,
    cameraYaw: number,
    maximum: number,
    effect: (tileX: number, tileY: number) => void,
  ): void {
    const totalHeading = Math.round(-cameraYaw / (Math.PI * 2) * 0x100) & 0xff;
    visitSourceSpellTileSelections(
      Math.floor(worldX),
      Math.floor(mapY),
      totalHeading,
      4,
      2,
      maximum,
      (tileX, tileY) => tileAt(this.level, tileX, tileY)?.type !== TileType.Solid,
      this.nextRandom,
      effect,
    );
  }

  affectObjectsInSourceTile(
    tileX: number,
    tileY: number,
    effect: (object: LevelObject) => void,
  ): void {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile) return;
    const objects: LevelObject[] = [];
    const visited = new Set<number>();
    let index = tile.objectList;
    while (index !== 0 && !visited.has(index)) {
      visited.add(index);
      const object = this.level.objectTable[index];
      if (!object) break;
      if (!this.removedObjects.has(object)) objects.push(object);
      index = object.next;
    }
    for (const object of objects) effect(object);
  }

  affectCrittersOnTiles(
    tiles: readonly { tileX: number; tileY: number }[],
    effect: (object: LevelObject) => void,
  ): void {
    const locations = new Set(tiles.map(({ tileX, tileY }) => `${tileX},${tileY}`));
    for (const critter of this.critters) {
      if (this.removedObjects.has(critter.object)) continue;
      if (locations.has(`${critter.object.tileX},${critter.object.tileY}`)) effect(critter.object);
    }
  }

  affectObjectsOnTiles(
    tiles: readonly { tileX: number; tileY: number }[],
    effect: (object: LevelObject) => void,
  ): void {
    const locations = new Set(tiles.map(({ tileX, tileY }) => `${tileX},${tileY}`));
    for (const object of [...this.level.objects]) {
      if (this.removedObjects.has(object)) continue;
      if (locations.has(`${object.tileX},${object.tileY}`)) effect(object);
    }
  }

  removeCrittersByIdentity(identities: ReadonlySet<number>): number {
    let removed = 0;
    for (const critter of this.critters) {
      if (this.removedObjects.has(critter.object) || !critter.object.mobile ||
        !identities.has(critter.object.mobile.whoAmI)) continue;
      this.deleteObject(critter.object);
      removed += 1;
    }
    return removed;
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
    for (const door of this.doors) {
      if (door.openness === door.target) continue;
      door.frameElapsed += Math.max(0, deltaSeconds);
      while (door.frameElapsed >= DOOR_FRAME_SECONDS && door.openness !== door.target) {
        door.frameElapsed -= DOOR_FRAME_SECONDS;
        const currentFrame = Math.round(door.openness * door.frameCount);
        const nextFrame = door.target > door.openness ? currentFrame + 1 : currentFrame - 1;
        const nextOpenness = Math.max(0, Math.min(door.frameCount, nextFrame)) / door.frameCount;
        if (door.target === 0 && this.doorTransitionBlocked(door, nextOpenness)) {
          this.setDoorOpen(door.object, true);
          break;
        }
        door.openness = nextOpenness;
        door.object.flags = Math.max(0, Math.min(7, nextFrame));
        if (door.portcullis) {
          door.leaf.position.y = door.openness * PORTCULLIS_LIFT;
        } else {
          door.pivot.rotation.y = door.closedAngle + door.openness * door.openingSign * DOOR_OPEN_ANGLE;
        }
        if (door.target === 0 && door.openness === 0) {
          this.callbacks?.playSoundAt?.(12, door.object);
        }
        if (door.openness === door.target) {
          if (!door.portcullis && door.target === 0) {
            door.object.z = (door.object.z - 0x18) & 0x7f;
          }
          door.object.itemId = DOOR_FIRST + door.style + (door.target === 1 ? 8 : 0);
          door.object.owner = 0;
          door.object.enchanted = door.target === 1;
        }
      }
    }

    for (let index = this.animos.length - 1; index >= 0; index -= 1) {
      const animo = this.animos[index]!;
      animo.elapsed += deltaSeconds;
      while (animo.elapsed >= ANIMO_FRAME_SECONDS) {
        animo.elapsed -= ANIMO_FRAME_SECONDS;
        animo.framePosition += 1;
        if (animo.framePosition >= animo.frameCount) {
          this.group.remove(animo.sprite);
          animo.sprite.material.dispose();
          this.animos.splice(index, 1);
          break;
        }
        this.applyAnimoFrame(animo);
      }
    }

    const projectileDelta = Math.min(deltaSeconds, 0.05);
    for (let index = this.projectiles.length - 1; index >= 0; index -= 1) {
      const projectile = this.projectiles[index]!;
      projectile.remaining -= projectileDelta;
      let valid = projectile.remaining > 0;
      let landed = false;
      if (projectile.falling) projectile.velocity.y -= 9.8 * projectileDelta;
      for (const root of projectile.roots) {
        if (projectile.falling) {
          const previousPosition = root.position.clone();
          root.position.addScaledVector(projectile.velocity, projectileDelta);
          const tileX = Math.floor(root.position.x);
          const tileY = Math.floor(-root.position.z);
          const tile = tileAt(this.level, tileX, tileY);
          if (!tile || !isPointOpen(tile, root.position.x - tileX, -root.position.z - tileY)) {
            const xPosition = previousPosition.clone();
            xPosition.x = root.position.x;
            const xTileX = Math.floor(xPosition.x);
            const xTileY = Math.floor(-xPosition.z);
            const xTile = tileAt(this.level, xTileX, xTileY);
            if (!xTile || !isPointOpen(xTile, xPosition.x - xTileX, -xPosition.z - xTileY)) {
              root.position.x = previousPosition.x;
              projectile.velocity.x *= -0.35;
            }
            const zPosition = previousPosition.clone();
            zPosition.z = root.position.z;
            const zTileX = Math.floor(zPosition.x);
            const zTileY = Math.floor(-zPosition.z);
            const zTile = tileAt(this.level, zTileX, zTileY);
            if (!zTile || !isPointOpen(zTile, zPosition.x - zTileX, -zPosition.z - zTileY)) {
              root.position.z = previousPosition.z;
              projectile.velocity.z *= -0.35;
            }
          }
          const settledTileX = Math.floor(root.position.x);
          const settledTileY = Math.floor(-root.position.z);
          const settledTile = tileAt(this.level, settledTileX, settledTileY);
          if (!settledTile) {
            root.position.copy(previousPosition);
            projectile.velocity.x = 0;
            projectile.velocity.z = 0;
            continue;
          }
          const floor = floorHeightAt(
            settledTile,
            root.position.x - settledTileX,
            -root.position.z - settledTileY,
          ) * HEIGHT_SCALE;
          if (root.position.y <= floor) {
            root.position.y = floor;
            landed = true;
            valid = false;
          }
          this.syncMovingObjectPosition(
            projectile.object,
            root.position,
            projectile.sourceContinuousCoordinates,
          );
          continue;
        }
        const previousPosition = root.position.clone();
        if (projectile.persistOnStop) projectile.velocity.y -= 9.8 * projectileDelta;
        root.position.addScaledVector(projectile.velocity, projectileDelta);
        const terrainTraversal = this.projectileTerrainTraversal(previousPosition, root.position);
        if (terrainTraversal.blocked) {
          root.position.copy(terrainTraversal.position);
          valid = false;
        }
        const tile = tileAt(this.level, Math.floor(root.position.x), Math.floor(-root.position.z));
        if (valid && (!tile || !isPointOpen(tile, root.position.x - Math.floor(root.position.x), -root.position.z - Math.floor(-root.position.z)))) {
          valid = false;
          root.position.copy(previousPosition);
        }
        if (valid && tile) {
          const floorRaw = floorHeightAt(
            tile,
            root.position.x - Math.floor(root.position.x),
            -root.position.z - Math.floor(-root.position.z),
          );
          const bottomRaw = root.position.y / HEIGHT_SCALE;
          const heightRaw = this.assets.objectProperties?.[projectile.object.itemId]?.height ?? 0;
          if (projectile.persistOnStop && bottomRaw <= floorRaw && projectile.velocity.y <= 0) {
            root.position.y = floorRaw * HEIGHT_SCALE;
            valid = false;
          } else if (!sourceProjectileWithinVerticalBounds(bottomRaw, heightRaw, floorRaw)) {
            if (projectile.persistOnStop && bottomRaw < floorRaw) {
              root.position.y = floorRaw * HEIGHT_SCALE;
            } else {
              root.position.copy(previousPosition);
            }
            valid = false;
          }
        }
        if (valid) {
          const struck = this.projectileCollisionTarget(projectile.object, previousPosition, root.position);
          if (struck) {
            const handled = this.callbacks?.projectileHitObject?.(projectile.object, struck.object) ?? false;
            if (!handled && projectile.damage !== undefined) {
              const maximumDamage = projectile.playerMissileSkill === undefined
                ? projectile.damage
                : sourcePlayerMissileMaximumDamage(
                  projectile.damage,
                  projectile.playerMissileSkill,
                  this.nextRandom,
                );
              const property = this.assets.objectProperties?.[struck.object.itemId];
              const bodyPart = sourceBodyPartHit(
                struck.object.z,
                struck.object.z + (property?.height ?? 0),
                struck.collision.bottomRaw,
                struck.collision.topRaw,
                this.nextRandom,
              ) + 4;
              if (struck.object.mobile) this.callbacks?.playSoundAt?.(4, struck.object);
              const result = this.attackObject(
                struck.object,
                projectile.rollMissileDamage
                  ? sourceMissileDamage(maximumDamage, this.nextRandom)
                  : maximumDamage,
                projectile.attackScore,
                projectile.damageType,
                !projectile.targetsPlayer,
                bodyPart,
              );
              if (result.killed) this.callbacks?.worldChanged?.();
            }
            valid = false;
          }
        }
        if (valid && projectile.targetsPlayer && camera) {
          const playerZ = Math.round((camera.position.y - 20 * HEIGHT_SCALE) / HEIGHT_SCALE);
          const playerTop = playerZ + (this.assets.objectProperties?.[0x7f]?.height ?? 32);
          const projectileProperty = this.assets.objectProperties?.[projectile.object.itemId];
          const strike = sourceSweptProjectileCollision(
            {
              xRaw: previousPosition.x * 8,
              yRaw: -previousPosition.z * 8,
              zRaw: previousPosition.y / HEIGHT_SCALE,
            },
            {
              xRaw: root.position.x * 8,
              yRaw: -root.position.z * 8,
              zRaw: root.position.y / HEIGHT_SCALE,
            },
            projectileProperty?.radius ?? 0,
            projectileProperty?.height ?? 0,
            {
              xRaw: camera.position.x * 8,
              yRaw: -camera.position.z * 8,
              zRaw: playerZ,
              radiusRaw: this.assets.objectProperties?.[0x7f]?.radius ?? 2,
              heightRaw: this.assets.objectProperties?.[0x7f]?.height ?? 32,
            },
          );
          if (!strike) continue;
          const bodyPart = sourceBodyPartHit(
            playerZ,
            playerTop,
            strike.bottomRaw,
            strike.topRaw,
            this.nextRandom,
          ) + 4;
          const playerToughness = this.callbacks?.playerToughness?.(bodyPart) ?? 0;
          this.callbacks?.playSoundAt?.(3, projectile.object);
          this.callbacks?.damagePlayer(
            Math.max(0, sourceMissileDamage(projectile.damage ?? 1, this.nextRandom) - playerToughness),
            projectile.poisonDamage ?? 0,
            projectile.equipmentDamage ?? 0,
            projectile.damageType,
            playerToughness,
          );
          valid = false;
        }
      }
      if (!valid) {
        if (landed && projectile.falling) this.callbacks?.playSoundAt?.(15, projectile.object);
        if (projectile.persistOnStop && this.settleProjectile(projectile)) landed = true;
        if (!landed) {
          const impact = projectile.roots[0]?.position;
          if (impact) {
            const impactCount = this.spawnMagicProjectileImpact(
              projectile.object.itemId,
              impact.x,
              -impact.z,
              impact.y,
              this.nextRandom,
              !projectile.targetsPlayer,
            );
            if (
              impactCount > 0 && projectile.targetsPlayer && projectile.object.itemId === 0x15 && camera &&
              Math.floor(impact.x) === Math.floor(camera.position.x) &&
              Math.floor(-impact.z) === Math.floor(-camera.position.z)
            ) {
              this.callbacks?.damagePlayer(sourceProjectileTileDamage(0x15, this.nextRandom), 0, 0, 0x0b);
            }
          }
          for (const root of projectile.roots) this.group.remove(root);
          this.rootsByObject.delete(projectile.object);
          this.removedObjects.add(projectile.object);
          releaseLevelObject(this.level, projectile.object);
        }
        this.projectiles.splice(index, 1);
      }
    }

    if (!camera) return;
    for (const critter of this.critters) {
      critter.updateRemaining -= deltaSeconds;
      for (let pass = 0; critter.updateRemaining <= 0 && pass < 64; pass += 1) {
        const mobile = critter.object.mobile;
        const tileDeltaX = Math.floor(camera.position.x) - critter.object.tileX;
        const tileDeltaY = Math.floor(-camera.position.z) - critter.object.tileY;
        const active = tileDeltaX * tileDeltaX + tileDeltaY * tileDeltaY <= 0x64 || mobile?.goal === 3;
        if (active) this.updateCritterFrame(critter, camera);
        const increment = active ? Math.max(1, (mobile?.projectileSpeed ?? 4) & 7) : 8;
        if (mobile) mobile.nextFrame = ((mobile.nextFrame ?? 0) + increment) & 0x0f;
        critter.updateRemaining += increment / 16;
        if (critter.dyingRemaining === Number.NEGATIVE_INFINITY) break;
      }
    }
    for (let index = this.critters.length - 1; index >= 0; index -= 1) {
      const critter = this.critters[index]!;
      if (critter.dyingRemaining !== Number.NEGATIVE_INFINITY) continue;
      this.critters.splice(index, 1);
      this.removedObjects.delete(critter.object);
    }
  }

  private updateCritterFrame(critter: CritterRuntime, camera: THREE.Camera): void {
    if (critter.dyingRemaining !== undefined) {
      if (critter.dyingRemaining === 0 || critter.framePosition >= critter.sequence.length - 1) {
        this.finishCritterDeath(critter);
        return;
      }
      critter.framePosition += 1;
      applyCritterFrame(critter, critter.sequence[critter.framePosition]!);
      if (critter.object.mobile) critter.object.mobile.animationFrame = critter.framePosition;
      return;
    }
    const tickSeconds = sourceMobileTickSeconds(critter.object.mobile?.projectileSpeed);
    const moving = this.updateCritterBehavior(critter, camera, tickSeconds);
    if (critter.attackAnimationRemaining !== undefined) {
      this.advanceCritterAnimation(critter, false);
      return;
    }
    if (critter.rangedImpactRemaining !== undefined) {
      this.advanceCritterAnimation(critter, false);
      return;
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
        if (critter.object.mobile) {
          critter.object.mobile.animation = moving ? 44 : 32;
          critter.object.mobile.animationFrame = 0;
        }
      }
    }
    this.advanceCritterAnimation(critter, true, moving);
  }

  private settleProjectile(
    projectile: ProjectileRuntime,
    random: () => number = this.nextRandom,
  ): boolean {
    const root = projectile.roots[0];
    if (!root) return false;
    const tileX = Math.floor(root.position.x);
    const tileY = Math.floor(-root.position.z);
    const fractionX = root.position.x - tileX;
    const fractionY = -root.position.z - tileY;
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || !isPointOpen(tile, fractionX, fractionY)) return false;
    const floor = floorHeightAt(tile, fractionX, fractionY);
    projectile.object.tileX = tileX;
    projectile.object.tileY = tileY;
    projectile.object.x = THREE.MathUtils.clamp(Math.round(fractionX * 8 - 1), 0, 7);
    projectile.object.y = THREE.MathUtils.clamp(Math.round(fractionY * 8 - 1), 0, 7);
    projectile.object.z = Math.round(floor);
    projectile.object.hidden = false;
    for (const projectileRoot of projectile.roots) projectileRoot.position.y = floor * HEIGHT_SCALE;
    this.removedObjects.delete(projectile.object);
    if (tile.isWater) {
      this.spawnAnimo(tileX, tileY, 36, 5);
      this.callbacks?.playSoundAt?.(0, projectile.object);
    }
    this.callbacks?.projectileLanded?.(projectile.object);
    if (this.removedObjects.has(projectile.object)) return true;
    const survives = ((tile.isWater || tile.isLava) &&
        (this.callbacks?.objectSurvivesFluid?.(projectile.object) ?? false)) ||
      !this.assets.objectProperties ||
      sourceProjectileObjectSurvivesLanding(
        projectile.object,
        this.assets.objectProperties,
        this.level.objectTable,
        tile.isWater,
        random,
      );
    if (!survives) {
      this.deleteObject(projectile.object);
      this.callbacks?.worldChanged?.();
      return true;
    }
    if (
      projectile.object.listIndex <= 0 ||
      this.level.objectTable[projectile.object.listIndex] !== projectile.object
    ) {
      const listIndex = allocateLevelObjectIndex(this.level, false);
      if (listIndex === undefined) {
        this.deleteObject(projectile.object);
        return true;
      }
      projectile.object.listIndex = listIndex;
    }
    registerLevelObject(this.level, projectile.object, true);
    linkLevelObjectToTile(this.level, projectile.object);
    this.callbacks?.worldChanged?.();
    return true;
  }

  private projectileCollisionTarget(
    projectile: LevelObject,
    previousPosition: THREE.Vector3,
    position: THREE.Vector3,
  ): { object: LevelObject; collision: { amount: number; bottomRaw: number; topRaw: number } } | undefined {
    const projectileProperty = this.assets.objectProperties?.[projectile.itemId];
    const projectileRadius = Math.max(1, projectileProperty?.radius ?? 0);
    const projectileHeight = Math.max(1, projectileProperty?.height ?? 0);
    const start = {
      xRaw: previousPosition.x * 8,
      yRaw: -previousPosition.z * 8,
      zRaw: previousPosition.y / HEIGHT_SCALE,
    };
    const end = {
      xRaw: position.x * 8,
      yRaw: -position.z * 8,
      zRaw: position.y / HEIGHT_SCALE,
    };
    let closest: {
      object: LevelObject;
      collision: { amount: number; bottomRaw: number; topRaw: number };
    } | undefined;
    let closestAmount = Number.POSITIVE_INFINITY;
    for (const object of this.level.objects) {
      if (
        object === projectile || object.listIndex === projectile.owner || object.hidden ||
        this.removedObjects.has(object) || (object.itemId >> 6) >= 6
      ) continue;
      const property = this.assets.objectProperties?.[object.itemId];
      if (!property || property.noCollision || property.radius === 0) continue;
      const collision = sourceSweptProjectileCollision(
        start,
        end,
        projectileRadius,
        projectileHeight,
        {
          xRaw: object.tileX * 8 + object.x,
          yRaw: object.tileY * 8 + object.y,
          zRaw: object.z,
          radiusRaw: property.radius,
          heightRaw: property.height,
        },
      );
      if (!collision || collision.amount >= closestAmount) continue;
      closest = { object, collision };
      closestAmount = collision.amount;
    }
    return closest;
  }

  private projectileTerrainTraversal(
    start: THREE.Vector3,
    end: THREE.Vector3,
  ): { position: THREE.Vector3; blocked: boolean } {
    const horizontalDistance = Math.hypot(end.x - start.x, end.z - start.z);
    const steps = Math.max(1, Math.ceil(horizontalDistance * 16));
    const lastOpen = start.clone();
    for (let step = 1; step <= steps; step += 1) {
      const position = start.clone().lerp(end, step / steps);
      const tileX = Math.floor(position.x);
      const tileY = Math.floor(-position.z);
      const tile = tileAt(this.level, tileX, tileY);
      if (!tile || !isPointOpen(tile, position.x - tileX, -position.z - tileY)) {
        return { position: lastOpen, blocked: true };
      }
      lastOpen.copy(position);
    }
    return { position: end, blocked: false };
  }

  private resolveFluidContact(object: LevelObject, tile: Tile, tileX: number, tileY: number): boolean {
    if (this.removedObjects.has(object) || (!tile.isWater && !tile.isLava)) return false;
    if (tile.isWater) {
      this.spawnAnimo(tileX, tileY, 36, 5);
      this.callbacks?.playSoundAt?.(0, object);
    }
    const survivesFluid = this.assets.objectProperties
      ? sourceFluidObjectSurvives(
          object,
          this.assets.objectProperties,
          this.level.objectTable,
          this.nextRandom,
        )
      : false;
    if (survivesFluid || (this.callbacks?.objectSurvivesFluid?.(object) ?? false)) return false;
    if (tile.isLava) {
      this.spawnAnimo(tileX, tileY, 9, 4);
      this.callbacks?.playSoundAt?.(15, object);
    }
    this.deleteObject(object);
    this.callbacks?.worldChanged?.();
    return true;
  }

  private advanceCritterAnimation(
    critter: CritterRuntime,
    loop: boolean,
    moving = false,
  ): void {
    critter.framePosition = loop
      ? (critter.framePosition + 1) % critter.sequence.length
      : Math.min(critter.framePosition + 1, critter.sequence.length - 1);
    applyCritterFrame(critter, critter.sequence[critter.framePosition]!);
    if (critter.object.mobile) critter.object.mobile.animationFrame = critter.framePosition;
    if (moving) {
      const category = this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40]?.category;
      const soundId = category === undefined ? undefined : critterFootstepSound(category, critter.framePosition);
      if (soundId !== undefined) this.callbacks?.playSoundAt?.(soundId, critter.object);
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
    const occupiedTile = tileAt(
      this.level,
      Math.floor(critter.sprite.position.x),
      Math.floor(-critter.sprite.position.z),
    );
    if (occupiedTile?.isWater && !property.swimmer && !property.flier) {
      this.beginCritterWaterDeath(critter);
      return false;
    }
    if (critter.accumulatedDamage > 0) {
      if (
        mobile.goal !== 6 && sourceCritterWithdraws(
          property.vitality,
          critter.health,
          property.morale,
          critter.accumulatedDamage,
          this.nextRandom,
        )
      ) {
        mobile.goal = 6;
        mobile.goalTarget = 1;
      }
      critter.accumulatedDamage = 0;
    }
    critter.attackCooldown = Math.max(0, critter.attackCooldown - deltaSeconds);
    const attackAnimationActive = critter.attackAnimationRemaining !== undefined;
    if (critter.attackAnimationRemaining !== undefined) {
      critter.attackAnimationRemaining -= deltaSeconds;
      if (critter.attackAnimationRemaining <= 0) critter.attackAnimationRemaining = undefined;
    }
    critter.doorAttemptRemaining = Math.max(0, critter.doorAttemptRemaining - deltaSeconds);
    const dx = camera.position.x - critter.sprite.position.x;
    const dz = camera.position.z - critter.sprite.position.z;
    const aerial = property.flier;
    const distance = Math.hypot(
      dx,
      dz,
      aerial ? camera.position.y - 20 * HEIGHT_SCALE - critter.sprite.position.y : 0,
    );
    const lineOfSight = this.hasLineOfSight(
      critter.sprite.position.x,
      -critter.sprite.position.z,
      camera.position.x,
      -camera.position.z,
      critter.object,
    );
    const playerTileX = Math.floor(camera.position.x);
    const playerTileY = Math.floor(-camera.position.z);
    const tileDeltaX = playerTileX - critter.object.tileX;
    const tileDeltaY = playerTileY - critter.object.tileY;
    const active = tileDeltaX * tileDeltaX + tileDeltaY * tileDeltaY <= 0x64 || mobile.goal === 3;
    if (!active) return false;

    critter.awarenessRemaining = Math.max(0, critter.awarenessRemaining - deltaSeconds);
    if (critter.awarenessRemaining === 0) {
      critter.awarenessRemaining = 0.25;
      if (mobile.attitude === 0 && mobile.goal === 8) {
        mobile.goal = 4;
        mobile.goalTarget = 1;
      } else if (
        mobile.attitude === 0 && [0, 4, 7].includes(mobile.goal) &&
        sourceCritterChecksAwareness(property.awarenessCheckProbability, this.nextRandom)
      ) {
        const awareness = sourceCritterTargetAwareness(
          property.noiseDetectionRange,
          property.sightDetectionRange,
          this.callbacks?.playerQuietnessScore?.() ?? 0,
          this.callbacks?.playerVisibilityScore?.() ?? 15,
          tileDeltaX,
          tileDeltaY,
          critter.object.heading,
          lineOfSight,
        );
        if (awareness === "aware") {
          mobile.goal = 5;
          mobile.goalTarget = 1;
          mobile.targetX = playerTileX;
          mobile.targetY = playerTileY;
          mobile.hunger |= 1;
        }
      } else if (
        (mobile.goal === 5 || mobile.goal === 9) && mobile.goalTarget === 1 &&
        playerTileX !== mobile.targetX && playerTileY !== mobile.targetY &&
        sourceRandomModulo(this.nextRandom, 8) === 0
      ) {
        const awareness = sourceCritterTargetAwareness(
          property.noiseDetectionRange,
          property.sightDetectionRange,
          this.callbacks?.playerQuietnessScore?.() ?? 0,
          this.callbacks?.playerVisibilityScore?.() ?? 15,
          tileDeltaX,
          tileDeltaY,
          critter.object.heading,
          lineOfSight,
        );
        if (awareness === "aware" || (awareness === "uncertain" && this.nextRandom() < 0.5)) {
          mobile.targetX = playerTileX;
          mobile.targetY = playerTileY;
        } else {
          mobile.goal = mobile.level === 0 ? 2 : mobile.level;
          mobile.goalTarget = mobile.level === 0 ? 0 : 1;
          mobile.level = 0;
          mobile.hunger &= 0xfe;
        }
      }
    }
    const combat = (mobile.goal === 5 || mobile.goal === 9) && mobile.goalTarget <= 3;
    const meleeRange = sourceCritterChoosesMeleeRange(
      mobile.goal,
      (dx * 8) ** 2 + (dz * 8) ** 2,
      tileDeltaX === 0 && tileDeltaY === 0,
      Math.abs(camera.position.y - 20 * HEIGHT_SCALE - critter.sprite.position.y) / HEIGHT_SCALE,
      aerial,
    );

    if (mobile.goal === 10) {
      if (mobile.attitude === 0) {
        mobile.goal = 4;
        mobile.goalTarget = 1;
        return false;
      }
      mobile.projectileSpeed = 6;
      const npcToPlayerHeading = sourceVectorHeading(dx, -dz);
      const playerHeading = (Math.round(-camera.rotation.y / (Math.PI * 2) * 8) + 8) & 7;
      const talkDecision = sourceCritterTalkDecision(
        (dx * 8) ** 2 + (dz * 8) ** 2,
        playerHeading,
        npcToPlayerHeading,
        lineOfSight,
      );
      if (talkDecision !== "wait") {
        critter.object.heading = npcToPlayerHeading;
        mobile.npcHeading = 0;
      }
      if (talkDecision === "talk") this.callbacks?.talkToNpc?.(critter.object);
      return false;
    }
    if (
      mobile.goal === 9 && !meleeRange &&
      tileDeltaX * tileDeltaX + tileDeltaY * tileDeltaY <= 4
    ) {
      critter.object.heading = sourceVectorHeading(dx, -dz);
      mobile.npcHeading = 0;
      mobile.projectileSpeed = 4;
      return false;
    }

    if (critter.attackImpactRemaining !== undefined) {
      critter.attackImpactRemaining -= deltaSeconds;
      if (critter.attackImpactRemaining <= 0) {
        critter.attackImpactRemaining = undefined;
        const playerZ = Math.round((camera.position.y - 20 * HEIGHT_SCALE) / HEIGHT_SCALE);
        const swingType = sourceRandomModulo(this.nextRandom, 9);
        const candidates: SourceNpcMeleeStrikeCandidate<LevelObject | "player">[] = [{
          value: "player",
          x: camera.position.x,
          y: -camera.position.z,
          zRaw: playerZ,
          heightRaw: this.assets.objectProperties?.[0x7f]?.height ?? 32,
          radiusRaw: this.assets.objectProperties?.[0x7f]?.radius ?? 2,
        }];
        for (const object of this.level.objects) {
          if (
            object === critter.object || object.hidden || this.removedObjects.has(object) ||
            (object.itemId >> 6) === 6
          ) continue;
          const objectProperty = this.assets.objectProperties?.[object.itemId];
          if (!objectProperty || objectProperty.height === 0) continue;
          const position = objectPosition(object);
          candidates.push({
            value: object,
            x: position.x,
            y: -position.z,
            zRaw: object.z,
            heightRaw: objectProperty.height,
            radiusRaw: objectProperty.radius,
          });
        }
        const strike = sourceClosestNpcMeleeStrike(
          critter.sprite.position.x,
          -critter.sprite.position.z,
          critter.object.z,
          this.assets.objectProperties?.[critter.object.itemId]?.height ?? 32,
          ((critter.object.heading & 7) << 5) + mobile.npcHeading,
          swingType,
          candidates,
        );
        if (strike) {
          const defender = strike.value;
          const defenderIsPlayer = defender === "player";
          if (defenderIsPlayer && !lineOfSight) return false;
          if (
            !defenderIsPlayer && defender.mobile &&
            defender.mobile.allied === mobile.allied
          ) return false;
          const defenderZ = defenderIsPlayer ? playerZ : defender.z;
          const defenderProperty = this.assets.objectProperties?.[
            defenderIsPlayer ? 0x7f : defender.itemId
          ];
          const defenderTop = defenderZ + (defenderProperty?.height ?? 32);
          const bodyPart = sourceBodyPartHit(
            defenderZ,
            defenderTop,
            strike.bottomRaw,
            strike.topRaw,
            this.nextRandom,
          );
          const defenderHeading = defenderIsPlayer
            ? (Math.round(-camera.rotation.y / (Math.PI * 2) * 8) + 8) & 7
            : defender.heading;
          const flank = flankingBonus(critter.object.heading, defenderHeading);
          let attackScore = property.attackChanceToHit[critter.attackProfile]! +
            (property.baseHitChance >> 1);
          let maximumDamage = property.attackDamage[critter.attackProfile]! +
            Math.floor(property.strength / 5);
          if (mobile.powerful) {
            attackScore += 7 + sourceRandomModulo(this.nextRandom, 6);
            maximumDamage += 4 + sourceRandomModulo(this.nextRandom, 12);
          }
          const defendingCritterProperty = defenderIsPlayer
            ? undefined
            : this.assets.specificObjectProperties?.critters[defender.itemId - 0x40];
          const rollResult = defenderIsPlayer || (!defenderIsPlayer && defender.mobile)
            ? skillRoll(
              attackScore + flank,
              defenderIsPlayer
                ? this.callbacks?.playerDefense?.(bodyPart) ?? 0
                : defendingCritterProperty?.defense ?? 0,
              this.nextRandom,
            )
            : SkillRollResult.Success;
          if (rollResult === SkillRollResult.Failure || rollResult === SkillRollResult.CriticalFailure) {
            this.callbacks?.playSoundAt?.(
              sourceMeleeImpactSound(
                property.attackerImpactSoundClass,
                defenderIsPlayer ? 1 : defendingCritterProperty?.defenderImpactSoundClass ?? 0,
              ),
              critter.object,
            );
            return false;
          }
          const hit = sourceCritterMeleeHit(
            maximumDamage,
            mobile.swingChargeIndex,
            flank,
            rollResult === SkillRollResult.CriticalSuccess,
            this.nextRandom,
          );
          if (defenderIsPlayer) {
            const playerToughness = this.callbacks?.playerToughness?.(bodyPart) ?? 0;
            this.callbacks?.damagePlayer(
              Math.max(0, hit.damage - playerToughness),
              property.poisonDamage,
              hit.equipmentDamage,
              undefined,
              playerToughness,
            );
          } else {
            const result = this.attackObject(defender, hit.damage, undefined, 4, false, bodyPart);
            if (result.killed) this.callbacks?.worldChanged?.();
          }
          this.callbacks?.playSoundAt?.(4, critter.object);
          if (defenderIsPlayer) this.callbacks?.playSoundAt?.(3, critter.object);
        } else this.callbacks?.playSoundAt?.(10, critter.object);
      }
      return false;
    }

    if (critter.rangedImpactRemaining !== undefined) {
        critter.rangedImpactRemaining -= deltaSeconds;
        if (critter.rangedImpactRemaining <= 0) {
          critter.rangedImpactRemaining = undefined;
          if (critter.pendingRangedAttack && distance <= 6 && lineOfSight) {
            this.executeCritterRangedAttack(critter, camera, critter.pendingRangedAttack);
          }
        critter.pendingRangedAttack = undefined;
      }
      return false;
    }

    if (attackAnimationActive) return false;

    const attackKind = critterAttackKind(critter.object.itemId, property.spells, property.spellPower);
    const magicAllowed = sourceCritterMagicAllowed(
      this.level.index,
      property.generalTypeStringIndex,
      this.callbacks?.tybalOrbDestroyed?.() ?? false,
      tileAt(this.level, critter.object.tileX, critter.object.tileY)?.magicDisabled ?? false,
    );
    const retreatCasting = mobile.goal === 6 && mobile.goalTarget <= 3 &&
      distance > Math.sqrt(3) && attackKind === "magic";
    if ((combat || retreatCasting) && (!combat || !meleeRange) && distance <= 6 && lineOfSight &&
      attackKind !== "melee" &&
      (attackKind !== "magic" || magicAllowed)) {
      if (critter.attackCooldown > 0) return false;
      this.callbacks?.combatMusic?.(6);
      const projectiles = this.assets.specificObjectProperties?.rangedProjectiles ?? [];
      if (attackKind === "magic") {
        const spellIndex = sourceCritterSpellChoice(
          property.spells,
          property.spellPower,
          property.caster,
          this.nextRandom,
        );
        if (spellIndex === undefined) {
          critter.attackCooldown = 0.25;
          return false;
        }
        const projectileItemId = spellIndex === 2 ? 0x17
          : spellIndex === 15 ? 0x15
            : spellIndex === 24 ? 0x14
              : spellIndex === 49 ? 0x16
                : undefined;
        if (projectileItemId === undefined) {
          critter.pendingRangedAttack = { kind: "spell", spellIndex };
        } else {
          const projectile = sourceCritterProjectileAttack(projectileItemId, projectiles);
          critter.pendingRangedAttack = {
            kind: "projectile",
            ...projectile,
            poisonDamage: 0,
            equipmentDamage: 0,
          };
        }
      } else {
        const projectile = sourceCritterProjectileAttack(
          sourceCritterRangedProjectileItemId(property),
          projectiles,
        );
        critter.pendingRangedAttack = {
          kind: "projectile",
          ...projectile,
          poisonDamage: 0,
          equipmentDamage: 0,
        };
      }
      const secondaryAttack = usableSequence(critter.critter, 4);
      const attack = secondaryAttack ?? usableSequence(critter.critter, 1);
      if (attack) {
        critter.animationSlot = secondaryAttack ? 4 : 1;
        critter.sequence = attack;
        critter.framePosition = 0;
        critter.elapsed = 0;
        applyCritterFrame(critter, attack[0]!);
        mobile.animation = attackKind === "magic" ? 0x0d : 5;
        mobile.animationFrame = 0;
      }
      const timing = sourceCritterAttackTiming(
        attack?.length ?? 1,
        sourceMobileTickSeconds(mobile.projectileSpeed),
      );
      critter.rangedImpactRemaining = timing.impactSeconds;
      critter.attackAnimationRemaining = timing.animationSeconds;
      critter.attackCooldown = timing.nextDecisionSeconds;
      return false;
    }

    if (combat && meleeRange) {
      if (critter.attackCooldown > 0) return false;
      const decision = sourceCritterMeleeDecision(mobile.swingChargeIndex, this.nextRandom);
      mobile.swingChargeIndex = decision.swingChargeIndex;
      if (!decision.attack) {
        critter.attackCooldown = 0.25;
        return false;
      }
      this.callbacks?.combatMusic?.(6);
      const probability = 1 + sourceRandomModulo(this.nextRandom, 99);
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
      critter.object.heading = sourceVectorHeading(dx, -dz);
      mobile.npcHeading = 0;
      const attack = usableSequence(critter.critter, 1 + profile);
      if (attack) {
        critter.animationSlot = 1 + profile;
        critter.sequence = attack;
        critter.framePosition = 0;
        critter.elapsed = 0;
        applyCritterFrame(critter, attack[0]!);
        mobile.animation = 1 + profile;
        mobile.animationFrame = 0;
      }
      const timing = sourceCritterAttackTiming(
        attack?.length ?? 1,
        sourceMobileTickSeconds(mobile.projectileSpeed),
      );
      critter.attackImpactRemaining = timing.impactSeconds;
      critter.attackAnimationRemaining = timing.animationSeconds;
      critter.attackCooldown = timing.nextDecisionSeconds;
      return false;
    }

    let targetX: number;
    let targetY: number;
    let targetHeight = critter.sprite.position.y;
    if (mobile.goal === 12 && mobile.attitude === 0) {
      mobile.goal = 4;
      mobile.goalTarget = 1;
      return false;
    }
    if (
      (mobile.goal === 1 || mobile.goal === 12) &&
      critter.object.tileX === critter.object.quality && critter.object.tileY === critter.object.owner
    ) {
      if (mobile.goal === 12) mobile.projectileSpeed = 6;
      return false;
    }
    if (mobile.goal === 11) {
      mobile.projectileSpeed = 4;
      mobile.projectileHeading = sourceRandomModulo(this.nextRandom, 0x100);
      mobile.projectilePitch = 0x0f + sourceRandomModulo(this.nextRandom, 3);
      const headingVector = sourceFineHeadingVector(mobile.projectileHeading);
      targetX = critter.sprite.position.x + headingVector.x;
      targetY = -critter.sprite.position.z + headingVector.mapY;
    } else if (mobile.goal >= 13) {
      mobile.projectileSpeed = 7;
      return false;
    } else if (
      mobile.goal === 9 &&
      attackKind === "melee"
    ) {
      const awayX = critter.sprite.position.x - camera.position.x;
      const awayY = -critter.sprite.position.z + camera.position.z;
      const awayDistance = Math.hypot(awayX, awayY) || 1;
      targetX = critter.sprite.position.x + awayX / awayDistance * 4;
      targetY = -critter.sprite.position.z + awayY / awayDistance * 4;
    } else if (combat) {
      targetX = camera.position.x;
      targetY = -camera.position.z;
      targetHeight = camera.position.y - 20 * HEIGHT_SCALE;
    } else if (mobile.goal === 3) {
      const targetObject = mobile.goalTarget <= 3
        ? undefined
        : this.level.objectTable[mobile.goalTarget];
      targetX = targetObject ? targetObject.tileX + (targetObject.x + 1) / 8 : camera.position.x;
      targetY = targetObject ? targetObject.tileY + (targetObject.y + 1) / 8 : -camera.position.z;
      targetHeight = targetObject ? targetObject.z * HEIGHT_SCALE : camera.position.y - 20 * HEIGHT_SCALE;
      if (Math.hypot(targetX - critter.sprite.position.x, targetY + critter.sprite.position.z) <= 0.9) {
        return false;
      }
    } else if (mobile.goal === 1 || mobile.goal === 12) {
      targetX = critter.object.quality + 0.5;
      targetY = critter.object.owner + 0.5;
    } else if (mobile.goal === 0 || mobile.goal === 7) {
      mobile.projectileSpeed = 6;
      return false;
    } else if (mobile.goal === 6) {
      const awayX = critter.sprite.position.x - camera.position.x;
      const awayY = -critter.sprite.position.z + camera.position.z;
      const awayDistance = Math.hypot(awayX, awayY) || 1;
      targetX = critter.sprite.position.x + awayX / awayDistance * 4;
      targetY = -critter.sprite.position.z + awayY / awayDistance * 4;
    } else if ((mobile.goal === 4 || mobile.goal === 8) && sourceCritterOutsideTravelRange(
      critter.object.tileX,
      critter.object.tileY,
      critter.object.quality,
      critter.object.owner,
      property.travelRange,
    )) {
      targetX = critter.object.quality + 0.5;
      targetY = critter.object.owner + 0.5;
    } else if (mobile.goal === 2 || mobile.goal === 4 || mobile.goal === 8) {
      if (critter.wanderWait > 0) {
        critter.wanderWait = Math.max(0, critter.wanderWait - deltaSeconds);
        return false;
      }
      if (!critter.wanderTarget) {
        const radius = 2;
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const tileX = critter.object.tileX + sourceRandomModulo(this.nextRandom, radius * 2 + 1) - radius;
          const tileY = critter.object.tileY + sourceRandomModulo(this.nextRandom, radius * 2 + 1) - radius;
          const tile = tileAt(this.level, tileX, tileY);
          const movementAllowsTile = tile && sourceCritterCanEnterFluidTile(
            property.swimmer,
            property.flier,
            tile.isWater,
            tile.isLava,
          );
          if (tile && isPointOpen(tile, 0.5, 0.5) && movementAllowsTile) {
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
        critter.wanderWait = 1 + this.nextRandom() * 9;
        return false;
      }
    } else {
      return false;
    }
    const behaviorSpeed = mobile.goal === 6 || (mobile.goal === 9 && attackKind === "melee")
      ? sourceCritterGoal6Speed(
          property.movementSpeed,
          property.alternateMovementSpeed,
          tileDeltaX * tileDeltaX + tileDeltaY * tileDeltaY,
        )
      : property.movementSpeed;
    return this.moveCritterToward(critter, targetX, targetY, targetHeight, behaviorSpeed, deltaSeconds);
  }

  private executeCritterRangedAttack(
    critter: CritterRuntime,
    camera: THREE.Camera,
    attack: CritterRangedAttack,
  ): void {
    if (attack.kind === "projectile") {
      this.launchCritterProjectile(critter, camera, attack);
      return;
    }
    const utility = sourceCritterPlayerUtilitySpell(attack.spellIndex, this.nextRandom);
    if (utility?.effect === "light") {
      this.callbacks?.applyPlayerSpellEffect?.("light", utility.duration);
      return;
    }
    if (utility?.effect === "dispel-hunger") {
      this.callbacks?.dispelPlayerHunger?.();
      return;
    }
    const property = this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40];
    switch (attack.spellIndex) {
      case 8:
      case 19: {
        const maximum = property?.vitality ?? critter.health;
        critter.health = Math.min(
          maximum,
          critter.health + sourceDiceRoll(attack.spellIndex === 8 ? 2 : 4, 8, this.nextRandom),
        );
        if (critter.object.mobile) critter.object.mobile.hitPoints = critter.health;
        break;
      }
      case 31:
        this.spawnAnimo(Math.floor(camera.position.x), Math.floor(-camera.position.z), 50, 3);
        this.callbacks?.damagePlayer(sourceDiceRoll(6, 5, this.nextRandom), 0, 0, 3);
        break;
      case 38:
        this.summonHostileMonster(critter);
        break;
      case 43: {
        const tremorView = new THREE.PerspectiveCamera();
        tremorView.position.copy(critter.sprite.position);
        tremorView.rotation.order = "YXZ";
        tremorView.rotation.y = -(critter.object.heading & 7) * Math.PI / 4;
        this.spawnTremor(tremorView);
        this.callbacks?.shakePlayer?.(0x28);
        this.callbacks?.playSoundAt?.(0x12, critter.object);
        break;
      }
      case 45: {
        const tileX = Math.floor(camera.position.x);
        const tileY = Math.floor(-camera.position.z);
        this.spawnAnimoOnTiles([
          { tileX, tileY },
          { tileX: tileX - 1, tileY },
          { tileX: tileX + 1, tileY },
          { tileX, tileY: tileY - 1 },
          { tileX, tileY: tileY + 1 },
        ], 2);
        this.callbacks?.damagePlayer(sourceProjectileTileDamage(0x15, this.nextRandom), 0, 0, 0x0b);
        break;
      }
      default:
        break;
    }
  }

  private summonHostileMonster(caster: CritterRuntime, random: () => number = this.nextRandom): LevelObject | undefined {
    const monsterLevel = Math.max(2, (this.level.index + 1) << 2);
    const critters = this.assets.specificObjectProperties?.critters;
    const itemId = critters ? sourceSummonedCritterItemId(critters, monsterLevel, random) : undefined;
    if (itemId === undefined) return undefined;
    const deviation = sourceRandomModulo(random, 26) - 13;
    const sourceHeading = ((caster.object.heading & 7) << 5) +
      (caster.object.mobile?.npcHeading ?? 0);
    const heading = sourceSpellFineHeading(sourceHeading, deviation);
    const offset = sourceHeadingRawOffset(heading, 0x0c);
    return this.createSummonedMonster(
      itemId,
      caster.object.tileX * 8 + caster.object.x + offset.x,
      caster.object.tileY * 8 + caster.object.y + offset.mapY,
      heading,
      false,
    );
  }

  summonPlayerMonster(
    camera: THREE.Camera,
    castingSkill: number,
    random: () => number = this.nextRandom,
  ): LevelObject | undefined {
    const critters = this.assets.specificObjectProperties?.critters;
    const itemId = critters
      ? sourceSummonedCritterItemId(critters, Math.max(2, castingSkill), random)
      : undefined;
    if (itemId === undefined) return undefined;
    const deviation = sourceRandomModulo(random, 26) - 13;
    const placement = sourceSpellPlacement(
      camera.position.x,
      -camera.position.z,
      camera.rotation.y,
      deviation,
      0x0c,
    );
    return this.createSummonedMonster(itemId, placement.rawX, placement.rawY, placement.heading, true);
  }

  private createSummonedMonster(
    itemId: number,
    destinationX: number,
    destinationY: number,
    heading: number,
    allied: boolean,
  ): LevelObject | undefined {
    const tileX = destinationX >> 3;
    const tileY = destinationY >> 3;
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || tile.type === TileType.Solid) return undefined;
    const property = this.assets.specificObjectProperties?.critters[itemId - 0x40];
    if (!property) return undefined;
    const baseHeight = property.flier
      ? Math.floor((tile.floorHeight + CEILING_HEIGHT) / 2)
      : tile.floorHeight;
    if (!this.canPlaceSourceSpellObject(itemId, destinationX, destinationY, baseHeight)) return undefined;
    return this.createObject({
      listIndex: 0,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX,
      tileY,
      x: destinationX & 7,
      y: destinationY & 7,
      z: baseHeight,
      heading: Math.floor(heading / 32) & 7,
      next: 0,
      owner: 0,
      specialLink: 1,
      quality: 40,
      hidden: false,
      quantityFlag: true,
      mobile: {
        hitPoints: property.vitality,
        goal: allied ? 2 : 5,
        goalTarget: allied ? 0 : 1,
        level: property.level,
        targetZHeight: 0,
        targetX: tileX,
        targetY: tileY,
        swingChargeIndex: 0,
        spawnedCritter: true,
        powerful: false,
        talkedTo: false,
        attitude: allied ? 3 : 0,
        allied,
        homeX: tileX,
        homeY: tileY,
        npcHeading: heading & 0x1f,
        hunger: 0,
        whoAmI: 0,
      },
    }, tileX, tileY);
  }

  private launchCritterProjectile(
    critter: CritterRuntime,
    camera: THREE.Camera,
    attack: CritterProjectileAttack,
  ): LevelObject | undefined {
    const start = critter.sprite.position.clone();
    start.y += 0.5;
    const direction = camera.position.clone().sub(start).normalize();
    const mapY = -start.z;
    const tileX = Math.floor(start.x);
    const tileY = Math.floor(mapY);
    const listIndex = allocateLevelObjectIndex(this.level, true);
    if (listIndex === undefined) return undefined;
    const object: LevelObject = {
      listIndex,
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
    if (roots.length === 0) {
      registerLevelObject(this.level, object, false);
      releaseLevelObject(this.level, object);
      return undefined;
    }
    for (const root of roots) {
      root.userData.object = object;
      root.position.copy(start);
    }
    this.rootsByObject.set(object, roots);
    registerLevelObject(this.level, object, false);
    this.projectiles.push({
      object,
      roots,
      velocity: direction.multiplyScalar(sourceProjectileSpeedTilesPerSecond(attack.motionType)),
      remaining: 4,
      damage: attack.damage,
      attackScore: attack.attackScore,
      targetsPlayer: true,
      poisonDamage: attack.poisonDamage,
      equipmentDamage: attack.equipmentDamage,
      damageType: attack.damageType,
      rollMissileDamage: true,
      persistOnStop: this.assets.specificObjectProperties?.rangedProjectiles[
        attack.itemId - 0x10
      ]?.damageType === 0xc0,
    });
    this.callbacks?.playSoundAt?.(10, object);
    return object;
  }

  private linkedLock(object: LevelObject): LevelObject | undefined {
    let index = object.specialLink;
    const visited = new Set<number>();
    while (index !== 0 && !visited.has(index)) {
      visited.add(index);
      const linked = this.level.objectTable[index];
      if (!linked) return undefined;
      if (linked.itemId === 0x10f) return linked;
      index = linked.next;
    }
    return undefined;
  }

  private doorTransitionBlocked(door: DoorRuntime, openness: number): boolean {
    const verticalBottom = door.portcullis
      ? door.floorHeight + openness * PORTCULLIS_LIFT
      : door.floorHeight;
    const verticalTop = verticalBottom + DOOR_HEIGHT;
    const segment = door.portcullis
      ? {
          start: along(door.hinge, door.closedAngle, -DOOR_WIDTH / 2),
          end: along(door.hinge, door.closedAngle, DOOR_WIDTH / 2),
        }
      : {
          start: door.hinge,
          end: along(
            door.hinge,
            door.closedAngle + openness * door.openingSign * DOOR_OPEN_ANGLE,
            DOOR_WIDTH,
          ),
        };
    const player = this.callbacks?.playerPosition?.();
    if (player) {
      const playerProperty = this.assets.objectProperties?.[0x7f];
      const playerTop = player.height + (playerProperty?.height ?? 0x17) * HEIGHT_SCALE;
      if (player.height < verticalTop && playerTop > verticalBottom) {
        const radius = (playerProperty?.radius ?? 2) / 8;
        if (pointSegmentDistance({ x: player.worldX, y: player.mapY }, segment) < radius + 0.02) {
          return true;
        }
      }
    }
    for (const object of this.level.objects) {
      if (
        object === door.object || object.hidden || this.removedObjects.has(object) ||
        isDoor(object) || (object.itemId >> 6) >= 6 ||
        this.projectiles.some((projectile) => projectile.object === object)
      ) continue;
      const property = this.assets.objectProperties?.[object.itemId];
      if (!property || property.noCollision || property.height === 0 || property.radius === 0) continue;
      const objectBottom = object.z * HEIGHT_SCALE;
      const objectTop = (object.z + property.height) * HEIGHT_SCALE;
      if (objectBottom >= verticalTop || objectTop <= verticalBottom) continue;
      const rawBounds = sourceObjectHorizontalCollisionBounds(object, property.radius);
      const bounds = {
        minimumX: rawBounds.minimumX / 8 - 0.02,
        maximumX: rawBounds.maximumX / 8 + 0.02,
        minimumY: rawBounds.minimumY / 8 - 0.02,
        maximumY: rawBounds.maximumY / 8 + 0.02,
      };
      if (segmentIntersectsBounds(segment, bounds)) return true;
    }
    return false;
  }

  private blockingDoorAt(
    worldX: number,
    mapY: number,
    baseHeight: number,
    radius: number,
  ): DoorRuntime | undefined {
    const point = { x: worldX, y: mapY };
    const playerHeight = (this.assets.objectProperties?.[0x7f]?.height ?? 0x17) * HEIGHT_SCALE;
    for (const door of this.doors) {
      if (baseHeight >= door.floorHeight + DOOR_HEIGHT || baseHeight + playerHeight <= door.floorHeight) continue;
      if (door.openness >= 0.8) continue;
      const segment = door.portcullis
        ? {
            start: along(door.hinge, door.closedAngle, -DOOR_WIDTH / 2),
            end: along(door.hinge, door.closedAngle, DOOR_WIDTH / 2),
          }
        : { start: door.hinge, end: along(door.hinge, door.closedAngle, DOOR_WIDTH) };
      if (pointSegmentDistance(point, segment) < radius + 0.02) return door;
    }
    return undefined;
  }

  private tryCritterDoor(
    door: DoorRuntime,
    property: CritterProperty,
    random: () => number = this.nextRandom,
  ): void {
    if ((door.object.itemId & 7) === SECRET_DOOR_STYLE) return;
    const lock = this.linkedLock(door.object);
    const locked = lock !== undefined && (lock.flags & 1) !== 0;
    if (property.doorOpenSkill !== 0 && !locked && (door.object.owner & 1) === 0) {
      this.setDoorOpen(door.object, true);
      this.callbacks?.playSoundAt?.((door.object.itemId & 7) === PORTCULLIS_STYLE ? 20 : 11, door.object);
      this.callbacks?.worldChanged?.();
      return;
    }
    if (property.doorOpenSkill !== 0 && sourceRandomModulo(random, 2) !== 0) {
      if (lock && locked && sourceCritterUnlocksDoor(property.doorOpenSkill, lock.z, random)) {
        this.callbacks?.objectUnlocked?.(door.object);
        if ((lock.flags & 2) === 0) this.deleteObject(lock);
        else lock.flags &= ~1;
        this.callbacks?.worldChanged?.();
      }
      return;
    }
    if (sourceRandomModulo(random, 4) === 0) {
      const maximumDamage = property.attackDamage[0] ?? 0;
      this.attackObject(door.object, sourceRandomModulo(random, Math.max(1, maximumDamage)), undefined, 4, false);
    }
  }

  private moveCritterToward(
    critter: CritterRuntime,
    targetX: number,
    targetY: number,
    targetHeight: number,
    movementSpeed: number,
    deltaSeconds: number,
  ): boolean {
    const currentTileX = Math.floor(critter.sprite.position.x);
    const currentTileY = Math.floor(-critter.sprite.position.z);
    const targetTileX = Math.floor(targetX);
    const targetTileY = Math.floor(targetY);
    const property = this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40];
    const aerial = property?.flier ?? false;
    critter.repathRemaining -= deltaSeconds;
    if (
      critter.repathRemaining <= 0 ||
      critter.pathTargetX !== targetTileX ||
      critter.pathTargetY !== targetTileY
    ) {
      critter.path = sourceFindTilePath(
        this.level,
        currentTileX,
        currentTileY,
        targetTileX,
        targetTileY,
        property?.swimmer ?? false,
        aerial,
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
    const verticalDistance = aerial ? targetHeight - critter.sprite.position.y : 0;
    const distance = Math.hypot(dx, dy, verticalDistance);
    if (distance === 0) return false;
    const speed = 2 * movementSpeed / 12;
    const step = deltaSeconds * speed;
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
    if (!aerial && Math.abs(floor - critter.sprite.position.y) > 0.5) return false;
    if (!this.canOccupy(nextX, mapY, floor, 0.18, critter.object)) {
      const door = this.blockingDoorAt(nextX, mapY, floor, 0.18);
      if (door && property && critter.doorAttemptRemaining === 0) {
        critter.doorAttemptRemaining = 0.25;
        if (sourceRandomModulo(this.nextRandom, 4) !== 0) this.tryCritterDoor(door, property);
      }
      return false;
    }
    const nextHeight = aerial
      ? THREE.MathUtils.clamp(
          critter.sprite.position.y + verticalDistance / distance * Math.min(step, distance),
          floor,
          CEILING_HEIGHT * HEIGHT_SCALE - 0.5,
        )
      : floor;
    critter.sprite.position.set(nextX, nextHeight, nextZ);
    critter.object.tileX = tileX;
    critter.object.tileY = tileY;
    critter.object.x = THREE.MathUtils.clamp(Math.round(localX * 8 - 1), 0, 7);
    critter.object.y = THREE.MathUtils.clamp(Math.round(localY * 8 - 1), 0, 7);
    critter.object.z = Math.round(nextHeight / HEIGHT_SCALE);
    if (critter.object.mobile) {
      critter.object.mobile.homeX = tileX;
      critter.object.mobile.homeY = tileY;
    }
    critter.object.heading = sourceVectorHeading(dx, dy);
    this.callbacks?.critterMoved?.(critter.object, nextX, mapY, nextHeight);
    return true;
  }

  private beginCritterWaterDeath(critter: CritterRuntime): void {
    critter.health = 0;
    if (critter.object.mobile) {
      critter.object.mobile.hitPoints = 0;
      critter.object.mobile.animation = 0x0c;
      critter.object.mobile.projectileSpeed = 1;
    }
    this.removedObjects.add(critter.object);
    this.spawnAnimo(critter.object.tileX, critter.object.tileY, 36, 5);
    this.callbacks?.playSoundAt?.(0, critter.object);
    const death = usableSequence(critter.critter, 0x0c);
    if (!death) {
      this.finishCritterDeath(critter);
      return;
    }
    critter.animationSlot = 0x0c;
    critter.sequence = death;
    critter.framePosition = death.length - 1;
    critter.elapsed = 0;
    critter.dyingRemaining = 0;
    applyCritterFrame(critter, death[critter.framePosition]!);
    if (critter.object.mobile) critter.object.mobile.animationFrame = critter.framePosition;
  }

  target(
    camera: THREE.PerspectiveCamera,
    maximumDistance = INTERACTION_REACH,
    screenPoint = new THREE.Vector2(0, 0),
  ): WorldTarget | undefined {
    camera.updateMatrixWorld();
    this.group.updateMatrixWorld(true);
    this.raycaster.far = maximumDistance;
    this.raycaster.setFromCamera(screenPoint, camera);
    const hits = this.raycaster.intersectObjects(this.group.children, true);
    for (const hit of hits) {
      if (!rayHitPassesAlphaTest(hit)) continue;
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

  doorMotionState(object: LevelObject): "opening" | "closing" | "settled" | undefined {
    const door = this.doorByObject.get(object);
    if (!door) return undefined;
    if (door.openness === door.target) return "settled";
    return door.target === 1 ? "opening" : "closing";
  }

  private beginDoorTransition(door: DoorRuntime, open: boolean): void {
    if (!door.portcullis && open && door.openness === 0) {
      door.object.z = (door.object.z + 0x18) & 0x7f;
    }
    door.target = open ? 1 : 0;
    door.frameElapsed = 0;
    door.object.itemId = MOVING_DOOR_ID;
    door.object.owner = door.style + (open ? 0 : 8);
    door.object.enchanted = !open;
  }

  setDoorOpen(object: LevelObject, open: boolean): boolean {
    const door = this.doorByObject.get(object);
    if (!door) return false;
    if (door.openness !== door.target) {
      if (door.target === 1 || !open) return false;
    } else if ((door.target === 1) === open) {
      return false;
    }
    this.beginDoorTransition(door, open);
    return true;
  }

  setDoorOpenFromTrap(object: LevelObject, open: boolean): boolean {
    const door = this.doorByObject.get(object);
    if (!door || (door.target === 1) === open) return false;
    this.beginDoorTransition(door, open);
    return true;
  }

  teleportObject(object: LevelObject, tileX: number, tileY: number): boolean {
    const critter = this.critters.find((candidate) => candidate.object === object);
    const tile = tileAt(this.level, tileX, tileY);
    if (!critter || !tile || !isPointOpen(tile, 0.5, 0.5)) return false;
    const worldX = tileX + 0.5;
    const mapY = tileY + 0.5;
    const height = floorHeightAt(tile, 0.5, 0.5) * HEIGHT_SCALE;
    const radius = (this.assets.objectProperties?.[object.itemId]?.radius ?? 0) / 8;
    if (!this.canOccupy(worldX, mapY, height, radius, object)) return false;
    critter.sprite.position.set(worldX, height, -mapY);
    object.tileX = tileX;
    object.tileY = tileY;
    object.x = 3;
    object.y = 3;
    object.z = Math.round(height / HEIGHT_SCALE);
    if (object.mobile) {
      object.mobile.homeX = tileX;
      object.mobile.homeY = tileY;
    }
    this.callbacks?.critterMoved?.(object, worldX, mapY, height);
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

  repositionObject(
    object: LevelObject,
    previous: Readonly<{ x: number; y: number; z: number }>,
  ): void {
    const roots = this.rootsByObject.get(object);
    if (!roots) return;
    const offset = new THREE.Vector3(
      (object.x - previous.x) / 8,
      (object.z - previous.z) * HEIGHT_SCALE,
      -(object.y - previous.y) / 8,
    );
    for (const root of roots) root.position.add(offset);
  }

  interact(camera: THREE.PerspectiveCamera): LevelObject | undefined {
    return this.use(camera);
  }

  removeFromWorld(object: LevelObject): boolean {
    const roots = this.rootsByObject.get(object);
    if (!roots || this.removedObjects.has(object)) return false;
    for (const root of roots) root.visible = false;
    this.removedObjects.add(object);
    unlinkLevelObject(this.level, object);
    const worldIndex = this.level.objects.indexOf(object);
    if (worldIndex >= 0) this.level.objects.splice(worldIndex, 1);
    return true;
  }

  deleteObject(object: LevelObject): boolean {
    const registered = object.listIndex > 0 && this.level.objectTable[object.listIndex] === object;
    const roots = this.rootsByObject.get(object) ?? [];
    for (const root of roots) this.group.remove(root);
    this.rootsByObject.delete(object);
    this.removedObjects.add(object);
    releaseLevelObject(this.level, object);
    return registered || roots.length > 0;
  }

  removedObjectIndices(): number[] {
    return [...this.removedObjects]
      .filter((object) => this.level.objectTable[object.listIndex] === object)
      .map((object) => object.listIndex);
  }

  isRemovedFromWorld(object: LevelObject): boolean {
    return this.removedObjects.has(object);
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
    return this.dropObjectAt(worldX, mapY, object);
  }

  dropObjectAt(worldX: number, mapY: number, object: LevelObject): boolean {
    const tileX = Math.floor(worldX);
    const tileY = Math.floor(mapY);
    const tile = tileAt(this.level, tileX, tileY);
    const fractionX = worldX - tileX;
    const fractionY = mapY - tileY;
    if (!tile || !isPointOpen(tile, fractionX, fractionY)) return false;
    return this.attachObjectAtTile(
      object,
      tileX,
      tileY,
      THREE.MathUtils.clamp(Math.round(fractionX * 8 - 1), 0, 7),
      THREE.MathUtils.clamp(Math.round(fractionY * 8 - 1), 0, 7),
      floorHeightAt(tile, fractionX, fractionY),
    );
  }

  placeSourceTrapAt(object: LevelObject, tileX: number, tileY: number): boolean {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || tile.type === TileType.Solid) return false;
    const placed = this.attachObjectAtTile(
      object,
      tileX,
      tileY,
      3,
      3,
      tile.floorHeight,
      false,
    );
    if (!placed) return false;
    object.hidden = true;
    for (const root of this.rootsByObject.get(object) ?? []) root.visible = false;
    return true;
  }

  placeConversationObjectAtTile(object: LevelObject, tileX: number, tileY: number): boolean {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || !isPointOpen(tile, 0, 0)) return false;
    const floorHeight = floorHeightAt(tile, 0, 0);
    object.z = floorHeight;
    const property = this.assets.objectProperties?.[object.itemId];
    const height = property?.height ?? 0;
    if (height !== 0x80 && floorHeight + height > 0x7f) return false;
    const radius = (property?.radius ?? 0) / 8;
    if (!this.canOccupy(tileX, tileY, floorHeight * HEIGHT_SCALE, radius, object, object.itemId)) {
      return false;
    }
    return this.attachObjectAtTile(object, tileX, tileY, object.x, object.y, floorHeight);
  }

  placeConversationObjectAtPlayer(
    object: LevelObject,
    playerWorldX: number,
    playerMapY: number,
    playerHeight: number,
    random: () => number = this.nextRandom,
  ): boolean {
    const requestedRawX = Math.floor(playerWorldX) * 8;
    const requestedRawY = Math.floor(playerMapY) * 8;
    const requestedHeight = THREE.MathUtils.clamp(
      Math.round(playerHeight / HEIGHT_SCALE),
      0,
      CEILING_HEIGHT,
    );
    const property = this.assets.objectProperties?.[object.itemId];
    const radiusRaw = property?.radius ?? 0;
    const heightRaw = property?.height ?? 0;
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const rawX = attempt === 0
        ? requestedRawX
        : requestedRawX - 6 + sourceRandomRange(13, random);
      const rawY = attempt === 0
        ? requestedRawY
        : requestedRawY - 6 + sourceRandomRange(13, random);
      const tileX = Math.floor(rawX / 8);
      const tileY = Math.floor(rawY / 8);
      const localX = rawX & 7;
      const localY = rawY & 7;
      const tile = tileAt(this.level, tileX, tileY);
      const fractionX = localX / 8;
      const fractionY = localY / 8;
      if (
        !tile || !isPointOpen(tile, fractionX, fractionY) ||
        requestedHeight < floorHeightAt(tile, fractionX, fractionY) ||
        (heightRaw !== 0x80 && requestedHeight + heightRaw > CEILING_HEIGHT) ||
        !this.canOccupy(
          rawX / 8,
          rawY / 8,
          requestedHeight * HEIGHT_SCALE,
          radiusRaw / 8,
          object,
          object.itemId,
        )
      ) continue;
      return this.attachObjectAtTile(
        object,
        tileX,
        tileY,
        localX,
        localY,
        requestedHeight,
      );
    }

    const tileX = Math.floor(requestedRawX / 8);
    const tileY = Math.floor(requestedRawY / 8);
    return this.attachObjectAtTile(
      object,
      tileX,
      tileY,
      requestedRawX & 7,
      requestedRawY & 7,
      object.z,
      false,
    );
  }

  private attachObjectAtTile(
    object: LevelObject,
    tileX: number,
    tileY: number,
    localX: number,
    localY: number,
    height: number,
    resolveContact = true,
  ): boolean {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile) return false;

    const oldPosition = object.tileX >= 0 ? objectPosition(object) : undefined;
    if (object.listIndex > 0 && this.level.objectTable[object.listIndex] === object) {
      unlinkLevelObject(this.level, object);
    }
    object.tileX = tileX;
    object.tileY = tileY;
    object.x = localX & 7;
    object.y = localY & 7;
    object.z = height & 0x7f;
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
    if (object.listIndex <= 0 || this.level.objectTable[object.listIndex] !== object) {
      const listIndex = allocateLevelObjectIndex(this.level, false);
      if (listIndex === undefined) return false;
      object.listIndex = listIndex;
    }
    registerLevelObject(this.level, object, true);
    linkLevelObjectToTile(this.level, object);
    if (resolveContact) this.resolveFluidContact(object, tile, tileX, tileY);
    return true;
  }

  createObject(template: LevelObject, tileX: number, tileY: number): LevelObject | undefined {
    const tile = tileAt(this.level, tileX, tileY);
    const x = THREE.MathUtils.clamp(Math.floor(template.x), 0, 7);
    const y = THREE.MathUtils.clamp(Math.floor(template.y), 0, 7);
    if (!tile || !isPointOpen(tile, (x + 1) / 8, (y + 1) / 8)) return undefined;
    const listIndex = allocateLevelObjectIndex(this.level, template.mobile !== undefined);
    if (listIndex === undefined) return undefined;
    const object: LevelObject = {
      ...template,
      listIndex,
      tileX,
      tileY,
      x,
      y,
      z: Math.floor(template.z),
      next: 0,
      hidden: false,
      mobile: template.mobile ? { ...template.mobile } : undefined,
      sourceSpell: template.sourceSpell ? { ...template.sourceSpell } : undefined,
      sourceDamageTrap: template.sourceDamageTrap ? { ...template.sourceDamageTrap } : undefined,
    };
    let clonedLinked: LevelObject | undefined;
    if (!object.quantityFlag && object.specialLink !== 0) {
      const linkedTemplate = this.level.objectTable[object.specialLink];
      const linkedIndex = linkedTemplate
        ? allocateLevelObjectIndex(this.level, false)
        : undefined;
      if (linkedTemplate && linkedIndex !== undefined) {
        clonedLinked = {
          ...linkedTemplate,
          listIndex: linkedIndex,
          next: 0,
          specialLink: linkedTemplate.quantityFlag ? linkedTemplate.specialLink : 0,
          mobile: undefined,
          sourceSpell: linkedTemplate.quantityFlag && linkedTemplate.sourceSpell
            ? { ...linkedTemplate.sourceSpell }
            : undefined,
          sourceDamageTrap: linkedTemplate.quantityFlag && linkedTemplate.sourceDamageTrap
            ? { ...linkedTemplate.sourceDamageTrap }
            : undefined,
        };
        registerLevelObject(this.level, clonedLinked, false);
        object.specialLink = linkedIndex;
        if (object.sourceSpell?.linkedObjectIndex === template.specialLink) {
          object.sourceSpell.linkedObjectIndex = linkedIndex;
        }
        if (object.sourceDamageTrap?.linkedObjectIndex === template.specialLink) {
          object.sourceDamageTrap.linkedObjectIndex = linkedIndex;
        }
      }
    }
    const firstChild = this.group.children.length;
    if (object.itemId >= 0x40 && object.itemId < 0x80) {
      const critter = addCritter(this.group, object, this.assets);
      if (critter) this.critters.push(critter);
    } else {
      const modelIndex = UW1_MODEL_BY_ITEM.get(object.itemId);
      const renderedModel = modelIndex === undefined
        ? false
        : addBuiltInModel(this.group, object, this.assets.builtInModels[modelIndex], this.assets);
      if (!renderedModel) addOrdinarySprite(this.group, object, this.assets.objectTextures);
    }
    const roots = this.group.children.slice(firstChild);
    if (roots.length === 0) {
      registerLevelObject(this.level, object, false);
      releaseLevelObject(this.level, object);
      if (clonedLinked) releaseLevelObject(this.level, clonedLinked);
      return undefined;
    }
    for (const root of roots) root.userData.object = object;
    this.rootsByObject.set(object, roots);
    registerLevelObject(this.level, object, true);
    linkLevelObjectToTile(this.level, object);
    return object;
  }

  launchProjectile(event: ProjectileTrapEvent): LevelObject | undefined {
    const listIndex = allocateLevelObjectIndex(this.level, true);
    if (listIndex === undefined) return undefined;
    const object: LevelObject = {
      listIndex,
      itemId: event.itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: event.tileX,
      tileY: event.tileY,
      x: event.offsetX,
      y: event.offsetY,
      z: event.height,
      heading: Math.floor(event.heading) & 7,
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
    if (roots.length === 0) {
      registerLevelObject(this.level, object, false);
      releaseLevelObject(this.level, object);
      return undefined;
    }
    const headingVector = sourceFineHeadingVector(event.heading * 32);
    const speed = event.sourceMotionType === undefined
      ? Math.max(1.5, event.force * 0.2)
      : sourceProjectileSpeedTilesPerSecond(event.sourceMotionType);
    const verticalSpeed = ((event.sourcePitch ?? 0) << 6) / 256;
    const sourceAttack = sourceCritterProjectileAttack(
      event.itemId,
      this.assets.specificObjectProperties?.rangedProjectiles ?? [],
    );
    const sourcePosition = new THREE.Vector3(
      event.tileX + event.offsetX / 8 + 15 / 256,
      event.height * HEIGHT_SCALE,
      -(event.tileY + event.offsetY / 8 + 15 / 256),
    );
    for (const root of roots) {
      root.userData.object = object;
      root.position.copy(sourcePosition);
    }
    this.rootsByObject.set(object, roots);
    registerLevelObject(this.level, object, false);
    this.projectiles.push({
      object,
      roots,
      velocity: new THREE.Vector3(
        headingVector.x * speed,
        verticalSpeed,
        -headingVector.mapY * speed,
      ),
      remaining: 4,
      targetsPlayer: true,
      damage: sourceAttack.damage,
      damageType: sourceAttack.damageType,
      attackScore: 40,
      rollMissileDamage: true,
      sourceContinuousCoordinates: true,
    });
    this.callbacks?.playSoundAt?.(10, object);
    return object;
  }

  private spawnFallingObject(
    itemId: number,
    tileX: number,
    tileY: number,
    random: () => number,
  ): LevelObject | undefined {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || tile.type === TileType.Solid) return undefined;
    const listIndex = allocateLevelObjectIndex(this.level, true);
    if (listIndex === undefined) return undefined;
    sourceRandomMask(random, 3);
    const projectileHeading = sourceRandomMask(random, 0xff);
    sourceRandomMask(random, 3);
    const projectileSpeed = 1 + sourceRandomModulo(random, 3);
    const object: LevelObject = {
      listIndex,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX,
      tileY,
      x: 3,
      y: 3,
      z: 0x6e,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: 1,
      quality: 0,
      hidden: false,
      quantityFlag: true,
    };
    const firstChild = this.group.children.length;
    const modelIndex = UW1_MODEL_BY_ITEM.get(itemId);
    const renderedModel = modelIndex === undefined
      ? false
      : addBuiltInModel(this.group, object, this.assets.builtInModels[modelIndex], this.assets);
    if (!renderedModel) addOrdinarySprite(this.group, object, this.assets.objectTextures);
    const roots = this.group.children.slice(firstChild);
    if (roots.length === 0) {
      registerLevelObject(this.level, object, false);
      releaseLevelObject(this.level, object);
      return undefined;
    }
    for (const root of roots) root.userData.object = object;
    this.rootsByObject.set(object, roots);
    registerLevelObject(this.level, object, true);
    linkLevelObjectToTile(this.level, object);
    const headingVector = sourceFineHeadingVector(projectileHeading);
    const speed = projectileSpeed * 0.2;
    this.projectiles.push({
      object,
      roots,
      velocity: new THREE.Vector3(headingVector.x * speed, 0, -headingVector.mapY * speed),
      remaining: 4,
      falling: true,
    });
    return object;
  }

  private syncMovingObjectPosition(
    object: LevelObject,
    position: THREE.Vector3,
    sourceContinuousCoordinates = false,
  ): void {
    const tileX = Math.floor(position.x);
    const tileY = Math.floor(-position.z);
    if (object.tileX !== tileX || object.tileY !== tileY) {
      unlinkLevelObject(this.level, object);
      object.tileX = tileX;
      object.tileY = tileY;
      linkLevelObjectToTile(this.level, object);
    }
    object.x = THREE.MathUtils.clamp(
      sourceContinuousCoordinates
        ? Math.floor((position.x - tileX) * 8)
        : Math.round((position.x - tileX) * 8 - 1),
      0,
      7,
    );
    object.y = THREE.MathUtils.clamp(
      sourceContinuousCoordinates
        ? Math.floor((-position.z - tileY) * 8)
        : Math.round((-position.z - tileY) * 8 - 1),
      0,
      7,
    );
    object.z = THREE.MathUtils.clamp(Math.round(position.y / HEIGHT_SCALE), 0, CEILING_HEIGHT - 1);
  }

  launchPlayerProjectile(
    camera: THREE.PerspectiveCamera,
    itemId: number,
    damage: number,
    charge = 100,
    missileSkill?: number,
    heightAdjustment = 0,
    directionOverride?: THREE.Vector3,
    motionTypeOverride?: number,
  ): LevelObject | undefined {
    const direction = directionOverride?.clone().normalize() ??
      camera.getWorldDirection(new THREE.Vector3()).normalize();
    const start = camera.position.clone().addScaledVector(direction, 0.4);
    start.y += heightAdjustment;
    const mapY = -start.z;
    const tileX = Math.floor(start.x);
    const tileY = Math.floor(mapY);
    const listIndex = allocateLevelObjectIndex(this.level, true);
    if (listIndex === undefined) return undefined;
    const object: LevelObject = {
      listIndex,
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
    if (roots.length === 0) {
      registerLevelObject(this.level, object, false);
      releaseLevelObject(this.level, object);
      return undefined;
    }
    for (const root of roots) {
      root.userData.object = object;
      root.position.copy(start);
    }
    this.rootsByObject.set(object, roots);
    registerLevelObject(this.level, object, false);
    const projectileProperty = this.assets.specificObjectProperties?.rangedProjectiles[itemId - 0x10];
    const maximumDamage = projectileProperty?.damage ?? damage;
    const motionType = motionTypeOverride ?? projectileProperty?.motionType ?? 15;
    this.projectiles.push({
      object,
      roots,
      velocity: direction.multiplyScalar(sourceProjectileSpeedTilesPerSecond(motionType)),
      remaining: 4,
      damage: maximumDamage,
      damageType: (-(projectileProperty?.damageType ?? 0)) & 0xff,
      rollMissileDamage: true,
      persistOnStop: projectileProperty?.damageType === 0xc0,
      playerMissileSkill: projectileProperty?.damageType === 0xc0 ? missileSkill : undefined,
    });
    void charge;
    this.callbacks?.playSoundAt?.(10, object);
    return object;
  }

  launchThrownObject(
    camera: THREE.PerspectiveCamera,
    object: LevelObject,
    damage: number,
    attackScore?: number,
    heightAdjustment = 0,
    directionOverride?: THREE.Vector3,
  ): boolean {
    const direction = directionOverride?.clone().normalize() ??
      camera.getWorldDirection(new THREE.Vector3()).normalize();
    if (direction.lengthSq() === 0) return false;
    const start = camera.position.clone().addScaledVector(direction, 0.4);
    start.y += heightAdjustment;
    let roots = this.rootsByObject.get(object);
    if (!roots || roots.length === 0) {
      const firstChild = this.group.children.length;
      addOrdinarySprite(this.group, object, this.assets.objectTextures);
      roots = this.group.children.slice(firstChild);
      if (roots.length === 0) return false;
      this.rootsByObject.set(object, roots);
    }
    for (const root of roots) {
      root.userData.object = object;
      root.position.copy(start);
      root.visible = true;
    }
    this.removedObjects.delete(object);
    this.projectiles.push({
      object,
      roots,
      velocity: direction.multiplyScalar(5),
      remaining: 4,
      damage: Math.max(1, Math.floor(damage)),
      attackScore,
      persistOnStop: true,
    });
    return true;
  }

  attackObject(
    object: LevelObject,
    damage: number,
    attackScore?: number,
    damageType = 0,
    playerSource = true,
    bodyPart = 0,
    damageResolver?: (rollResult: SkillRollResult) => number,
  ): {
    hit: boolean;
    killed: boolean;
    remainingVitality: number;
  } {
    const critter = this.critters.find((candidate) => candidate.object === object);
    if (!critter || this.removedObjects.has(object)) {
      if (
        damageResolver && playerSource && damageType === 4 &&
        (object.itemId & 0x1f0) === 0x140 &&
        sourcePlayerWeaponStrikesDoor(object.flags, this.nextRandom)
      ) {
        this.callbacks?.damagePlayerWeapon?.(sourceDiceRoll(2, 4, this.nextRandom));
      }
      const resolvedDamage = damageResolver ? damageResolver(SkillRollResult.Success) : damage;
      if (isDoor(object) && !this.removedObjects.has(object)) {
        return this.damageDoor(object, resolvedDamage, damageResolver ? undefined : attackScore, damageType);
      }
      return this.damageOtherWorldObject(object, resolvedDamage, damageType);
    }
    const mobile = object.mobile;
    const property = this.assets.specificObjectProperties?.critters[object.itemId - 0x40];
    if (playerSource && mobile && sourceCritterRetaliates(property?.passive ?? false, mobile.goal)) {
      mobile.attitude = 0;
      mobile.goal = 5;
      mobile.goalTarget = 1;
      const attackedType = this.assets.specificObjectProperties
        ?.critters[object.itemId - 0x40]?.generalTypeStringIndex;
      for (const ally of this.critters) {
        if (ally === critter || !ally.object.mobile) continue;
        const allyProperty = this.assets.specificObjectProperties?.critters[ally.object.itemId - 0x40];
        if (!sourceCritterRetaliates(allyProperty?.passive ?? false, ally.object.mobile.goal)) continue;
        if (ally.object.mobile.whoAmI === 27) continue;
        const allyType = this.assets.specificObjectProperties
          ?.critters[ally.object.itemId - 0x40]?.generalTypeStringIndex;
        if (allyType !== attackedType || ally.sprite.position.distanceTo(critter.sprite.position) > 8) continue;
        ally.object.mobile.attitude = 0;
        ally.object.mobile.goal = 5;
        ally.object.mobile.goalTarget = 1;
      }
    }
    const rollResult = attackScore === undefined
      ? SkillRollResult.Success
      : skillRoll(attackScore, property?.defense ?? 0, this.nextRandom);
    if (rollResult === SkillRollResult.Failure || rollResult === SkillRollResult.CriticalFailure) {
      if (rollResult === SkillRollResult.CriticalFailure && property?.damagesWeaponOnCriticalMiss) {
        this.callbacks?.damagePlayerWeapon?.(sourceDiceRoll(2, 3, this.nextRandom));
      }
      return { hit: false, killed: false, remainingVitality: critter.health };
    }
    const resolvedDamage = damageResolver
      ? damageResolver(rollResult)
      : criticalDamage(damage, rollResult, this.nextRandom);
    const scaledDamage = sourceScaledDamage(
      resolvedDamage,
      this.assets.objectProperties?.[object.itemId]?.damageScaleFlags ?? 0,
      damageType,
      this.nextRandom,
    );
    if (scaledDamage === 0) {
      return { hit: true, killed: false, remainingVitality: critter.health };
    }
    const toughness = property
      ? sourceCritterToughness(property.toughness, bodyPart, object.mobile?.powerful ?? false)
      : 0;
    const appliedDamage = Math.max(
      0,
      Math.floor(scaledDamage) - toughness,
    );
    critter.health = Math.max(0, critter.health - appliedDamage);
    critter.accumulatedDamage += appliedDamage;
    if (object.mobile) object.mobile.hitPoints = critter.health;
    if (damageType === 4) {
      for (const animo of sourceMeleeHitAnimos(
        property?.bleedType ?? 0,
        appliedDamage,
        bodyPart,
        rollResult === SkillRollResult.CriticalSuccess,
        playerSource,
        this.nextRandom,
      )) {
        this.spawnAnimoFrameAtObject(
          object,
          animo.animationClass,
          animo.frameOffset,
          animo.heightMultiplier,
        );
      }
    }
    if (playerSource) {
      this.callbacks?.combatMusic?.(
        critter.health * 4 < (property?.vitality ?? Math.max(1, critter.health + appliedDamage)) ? 5 : 6,
      );
    }
    if (critter.health === 0) {
      const revivedHealth = this.callbacks?.critterFatalHit?.(object);
      if (revivedHealth !== undefined) {
        critter.health = Math.max(1, Math.floor(revivedHealth));
        if (object.mobile) object.mobile.hitPoints = critter.health;
        return { hit: true, killed: false, remainingVitality: critter.health };
      }
      if (property?.deathSound === 1) this.callbacks?.playSoundAt?.(6, object);
      this.removedObjects.add(object);
      if (playerSource) this.callbacks?.critterKilled?.(property?.experience ?? 0, object);
      const death = usableSequence(critter.critter, 0x0c);
      if (death) {
        critter.animationSlot = 0x0c;
        critter.sequence = death;
        critter.framePosition = 0;
        critter.elapsed = 0;
        critter.dyingRemaining = 1;
        applyCritterFrame(critter, death[0]!);
        if (object.mobile) {
          object.mobile.animation = 0x0c;
          object.mobile.animationFrame = 0;
        }
      } else {
        this.finishCritterDeath(critter);
      }
    }
    return { hit: true, killed: critter.health === 0, remainingVitality: critter.health };
  }

  private damageOtherWorldObject(
    object: LevelObject,
    damage: number,
    damageType: number,
  ): { hit: boolean; killed: boolean; remainingVitality: number } {
    const property = this.assets.objectProperties?.[object.itemId];
    if (
      this.removedObjects.has(object) || (object.itemId >> 6) === 6 ||
      (object.doorDirection && !isDoor(object)) || property?.qualityClass === 3
    ) return { hit: false, killed: false, remainingVitality: object.quality };
    const scaledDamage = sourceScaledDamage(
      damage,
      property?.damageScaleFlags ?? 0,
      damageType,
      this.nextRandom,
    );
    const appliedDamage = scaledDamage >> (property?.qualityClass ?? 0);
    const mobileObject = object.listIndex > 0 && object.listIndex < 0x100 && object.mobile;
    const currentVitality = mobileObject ? mobileObject.hitPoints : object.quality;
    const remainingVitality = Math.max(0, currentVitality - appliedDamage);
    if (mobileObject) mobileObject.hitPoints = remainingVitality;
    else object.quality = remainingVitality;
    if (remainingVitality > 0) return { hit: true, killed: false, remainingVitality };

    this.callbacks?.objectBroken?.(object);
    if (this.removedObjects.has(object) || !this.level.objects.includes(object)) {
      return { hit: true, killed: true, remainingVitality: 0 };
    }
    if (object.itemId === 0xd6) {
      this.deleteObject(object);
    } else {
      const melee = object.itemId < 0x10
        ? this.assets.specificObjectProperties?.meleeWeapons[object.itemId]
        : undefined;
      object.itemId = melee && damageType !== 8
        ? 0xc8 + melee.skill
        : object.itemId === 0x15b || object.itemId === 0x15d
          ? 0xd5 + sourceRandomModulo(this.nextRandom, 2)
          : 0xd6;
      object.quality = 40;
      if (object.mobile) object.mobile.hitPoints = 40;
      this.refreshObject(object);
    }
    this.callbacks?.worldChanged?.();
    return { hit: true, killed: true, remainingVitality: 0 };
  }

  private damageDoor(
    object: LevelObject,
    damage: number,
    attackScore: number | undefined,
    damageType: number,
  ): { hit: boolean; killed: boolean; remainingVitality: number } {
    const reinforced = object.itemId < DOOR_FIRST + 8 && (object.owner & 1) !== 0 && (object.owner >> 1) > 0;
    const currentQuality = reinforced ? object.owner >> 1 : object.quality;
    const rollResult = attackScore === undefined
      ? SkillRollResult.Success
      : skillRoll(attackScore, 0, this.nextRandom);
    if (rollResult === SkillRollResult.Failure || rollResult === SkillRollResult.CriticalFailure) {
      return { hit: false, killed: false, remainingVitality: currentQuality };
    }
    const property = this.assets.objectProperties?.[object.itemId];
    if (property?.qualityClass === 3) {
      return { hit: true, killed: false, remainingVitality: currentQuality };
    }
    const scaledDamage = sourceScaledDamage(
      damage,
      property?.damageScaleFlags ?? 0,
      damageType,
      this.nextRandom,
    );
    const appliedDamage = scaledDamage >> (property?.qualityClass ?? 0);
    if (appliedDamage <= 0) {
      return { hit: true, killed: false, remainingVitality: currentQuality };
    }
    const remainingVitality = Math.max(0, currentQuality - appliedDamage);
    if (reinforced) {
      object.owner = (object.owner & 1) | (remainingVitality << 1);
      return { hit: true, killed: false, remainingVitality };
    }
    object.quality = remainingVitality;
    if (remainingVitality > 0) {
      return { hit: true, killed: false, remainingVitality };
    }
    let link = object.specialLink;
    const visited = new Set<number>();
    while (link !== 0 && !visited.has(link)) {
      visited.add(link);
      const linked = this.level.objectTable[link];
      if (!linked) break;
      const next = linked.next;
      if (linked.itemId === 0x10f) this.deleteObject(linked);
      link = next;
    }
    if (object.itemId < DOOR_FIRST + 8) this.setDoorOpen(object, true);
    this.callbacks?.objectBroken?.(object);
    this.callbacks?.worldChanged?.();
    return { hit: true, killed: true, remainingVitality: 0 };
  }

  critterNear(worldX: number, mapY: number, radius: number): LevelObject | undefined {
    let nearest: CritterRuntime | undefined;
    let nearestDistance = radius;
    for (const critter of this.critters) {
      if (this.removedObjects.has(critter.object) || critter.dyingRemaining !== undefined) continue;
      const distance = Math.hypot(critter.sprite.position.x - worldX, -critter.sprite.position.z - mapY);
      if (distance >= nearestDistance) continue;
      nearest = critter;
      nearestDistance = distance;
    }
    return nearest?.object;
  }

  objectNear(itemId: number, worldX: number, mapY: number, radius: number): LevelObject | undefined {
    let nearest: LevelObject | undefined;
    let nearestDistance = radius;
    for (const object of this.level.objects) {
      if (object.itemId !== itemId || object.tileX < 0 || this.removedObjects.has(object)) continue;
      const distance = Math.hypot(
        object.tileX + (object.x + 1) / 8 - worldX,
        object.tileY + (object.y + 1) / 8 - mapY,
      );
      if (distance >= nearestDistance) continue;
      nearest = object;
      nearestDistance = distance;
    }
    return nearest;
  }

  reportTrespass(worldX: number, mapY: number, owner: number): LevelObject[] {
    if (owner === 0) return [];
    const generalType = owner & 0x1f;
    const angered: LevelObject[] = [];
    for (const critter of this.critters) {
      const object = critter.object;
      const mobile = object.mobile;
      if (!mobile || this.removedObjects.has(object)) continue;
      const property = this.assets.specificObjectProperties?.critters[object.itemId - 0x40];
      if (property?.generalTypeStringIndex !== generalType) continue;
      const critterX = object.tileX + (object.x + 1) / 8;
      const critterY = object.tileY + (object.y + 1) / 8;
      if (Math.hypot(critterX - worldX, critterY - mapY) > 7) continue;
      if (!this.hasLineOfSight(critterX, critterY, worldX, mapY, object)) continue;
      mobile.attitude = Math.max(0, mobile.attitude - 1);
      angered.push(object);
    }
    return angered;
  }

  private finishCritterDeath(critter: CritterRuntime): void {
    if (critter.dyingRemaining === Number.NEGATIVE_INFINITY) return;
    critter.dyingRemaining = Number.NEGATIVE_INFINITY;
    for (const root of this.rootsByObject.get(critter.object) ?? []) {
      root.visible = false;
      this.group.remove(root);
    }
    this.rootsByObject.delete(critter.object);
    this.callbacks?.critterDied?.(critter.object);
    const property = this.assets.specificObjectProperties?.critters[critter.object.itemId - 0x40];
    if (!property) {
      releaseLevelObject(this.level, critter.object);
      return;
    }
    const createDrop = (itemId: number, quality: number, quantity: number): void => {
      const stackable = this.assets.objectProperties?.[itemId]?.stackable;
      this.createObject({
        ...critter.object,
        itemId,
        quality,
        owner: 0,
        specialLink: quantity,
        quantityFlag: sourceObjectUsesQuantity(stackable, quantity),
        hidden: false,
        mobile: undefined,
      }, critter.object.tileX, critter.object.tileY);
    };
    if (critter.object.itemId !== 0x40 && !critter.object.mobile?.lootSpawned) {
      for (const drop of sourceCritterLootDrops(
        property,
        this.assets.objectProperties ?? [],
        this.level.index,
        this.nextRandom,
      )) {
        createDrop(drop.itemId, drop.quality, drop.quantity);
      }
      if (critter.object.mobile) critter.object.mobile.lootSpawned = true;
    }
    for (const item of containerContents(this.level, critter.object)) {
      this.dropObjectAt(
        critter.object.tileX + (critter.object.x + 1) / 8,
        critter.object.tileY + (critter.object.y + 1) / 8,
        item,
      );
    }
    critter.object.specialLink = 0;
    if (property.fluidItemId !== undefined) createDrop(property.fluidItemId, 0, 1);
    if (property.corpseItemId !== undefined && sourceRandomModulo(this.nextRandom, 16) < 7) {
      createDrop(property.corpseItemId, 0, 1);
    }
    releaseLevelObject(this.level, critter.object);
  }

  canOccupy(
    worldX: number,
    mapY: number,
    baseHeight: number,
    radius: number,
    ignoreObject?: LevelObject,
    moverItemId?: number,
  ): boolean {
    const point = { x: worldX, y: mapY };
    const moverHeightRaw = this.assets.objectProperties?.[ignoreObject?.itemId ?? moverItemId ?? 0x7f]?.height ?? 0x17;
    const moverHeight = moverHeightRaw * HEIGHT_SCALE;
    for (const door of this.doors) {
      if (baseHeight >= door.floorHeight + DOOR_HEIGHT || baseHeight + moverHeight <= door.floorHeight) continue;
      // The source marks a doorway passable once its door finishes opening.
      // The frame sides carry no collision: tile collision already constrains
      // a source-radius mover to the opening, and the frame segments this
      // check used to test sealed every doorway, because the opening's half
      // width equals the source player radius exactly.
      if (door.openness >= 0.8) continue;
      const segment = door.portcullis
        ? {
            start: along(door.hinge, door.closedAngle, -DOOR_WIDTH / 2),
            end: along(door.hinge, door.closedAngle, DOOR_WIDTH / 2),
          }
        : { start: door.hinge, end: along(door.hinge, door.closedAngle, DOOR_WIDTH) };
      if (pointSegmentDistance(point, segment) < radius + 0.02) return false;
    }
    const moverBottomRaw = baseHeight / HEIGHT_SCALE;
    const moverTopRaw = moverBottomRaw + moverHeightRaw;
    const moverRadiusRaw = Math.max(0, radius * 8);
    for (const object of this.level.objects) {
      if (
        object === ignoreObject || object.hidden || this.removedObjects.has(object) ||
        isDoor(object) || (object.itemId >> 6) >= 6
      ) continue;
      const property = this.assets.objectProperties?.[object.itemId];
      if (
        !property || property.height === 0 || property.radius === 0 || property.noCollision
      ) continue;
      const objectBottomRaw = object.z;
      const objectTopRaw = objectBottomRaw + property.height;
      if (moverTopRaw <= objectBottomRaw || moverBottomRaw >= objectTopRaw) continue;
      if (sourceHorizontalCollisionVolumesOverlap(
        worldX,
        mapY,
        moverRadiusRaw,
        sourceObjectHorizontalCollisionBounds(object, property.radius),
      )) return false;
    }
    return true;
  }

  canPlaceSourceSpellObject(
    itemId: number,
    rawX: number,
    rawY: number,
    baseHeightRaw: number,
  ): boolean {
    const property = this.assets.objectProperties?.[itemId];
    if (!property) return false;
    if (property.height !== 0x80 && baseHeightRaw + property.height > 0x7f) return false;
    const clearanceRaw = Math.max(property.radius & 7, 8);
    const probes = [
      { x: rawX - clearanceRaw, y: rawY - clearanceRaw },
      { x: rawX + clearanceRaw, y: rawY - clearanceRaw },
      { x: rawX - clearanceRaw, y: rawY + clearanceRaw },
      { x: rawX + clearanceRaw, y: rawY + clearanceRaw },
    ];
    for (const probe of probes) {
      const worldX = probe.x / 8;
      const mapY = probe.y / 8;
      const tileX = Math.floor(worldX);
      const tileY = Math.floor(mapY);
      const tile = tileAt(this.level, tileX, tileY);
      if (!tile || !isPointOpen(tile, worldX - tileX, mapY - tileY)) return false;
      if (floorHeightAt(tile, worldX - tileX, mapY - tileY) > baseHeightRaw) return false;
    }
    return this.canOccupy(
      rawX / 8,
      rawY / 8,
      baseHeightRaw * HEIGHT_SCALE,
      clearanceRaw / 8,
      undefined,
      itemId,
    );
  }

  collisionSlideYaw(
    worldX: number,
    mapY: number,
    baseHeight: number,
    radius: number,
    motionX: number,
    motionY: number,
  ): number | undefined {
    const point = { x: worldX, y: mapY };
    const moverHeightRaw = this.assets.objectProperties?.[0x7f]?.height ?? 0x17;
    const moverHeight = moverHeightRaw * HEIGHT_SCALE;
    const segmentYaw = (segment: MapSegment): number | undefined => sourceCollisionTangentYaw(
      segment.end.x - segment.start.x,
      segment.end.y - segment.start.y,
      motionX,
      motionY,
    );
    for (const door of this.doors) {
      if (baseHeight >= door.floorHeight + DOOR_HEIGHT || baseHeight + moverHeight <= door.floorHeight) continue;
      if (door.openness >= 0.8) continue;
      const segment = door.portcullis
        ? {
            start: along(door.hinge, door.closedAngle, -DOOR_WIDTH / 2),
            end: along(door.hinge, door.closedAngle, DOOR_WIDTH / 2),
          }
        : { start: door.hinge, end: along(door.hinge, door.closedAngle, DOOR_WIDTH) };
      if (pointSegmentDistance(point, segment) < radius + 0.02) return segmentYaw(segment);
    }
    return undefined;
  }

  hasLineOfSight(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    ignoreObject?: LevelObject,
  ): boolean {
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
      if (!this.canOccupy(worldX, mapY, floor, 0.01, ignoreObject)) return false;
    }
    return true;
  }
}
