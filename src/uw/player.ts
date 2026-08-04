import * as THREE from "three";
import { CEILING_HEIGHT, HEIGHT_SCALE, MAP_SIZE, TileType, floorHeightAt, isPointOpen, tileAt, type Level } from "./formats";
import type { PlayerCharacter } from "./character-generation";
import { SkillRollResult, skillRoll } from "./combat";
import { emptySourceEquipmentEffects, type SourceEquipmentEffects } from "./enchantment";
import { sourceScaledDamage } from "./game-data";
import { sourceRandomInteger, sourceRandomMask, sourceRandomModulo } from "./rng";
import { sourceRendererProjectionFocal } from "./rendering";

const PLAYER_RADIUS = 2 / 8;
export const SOURCE_PLAYER_EYE_HEIGHT = 0xa4 / 0x100;
const EYE_HEIGHT = SOURCE_PLAYER_EYE_HEIGHT;
const PLAYER_HEIGHT = 23 * HEIGHT_SCALE;
export const SOURCE_PLAYER_STEP_HEIGHT = 8 * HEIGHT_SCALE;
const GRAVITY = 9.8;
const JUMP_VELOCITY = 3.4;
const SOURCE_ROAMING_SIGHT_Z = 0x458;
const SOURCE_CAMERA_COORDINATE_SCALE = 1 / 0x100;
const SOURCE_ROAMING_SIGHT_PITCH = -0x400 / 0x7fff * Math.PI;
const SOURCE_SWIMMING_FORWARD_SPEED = Math.trunc(0x3ac * 3 / 10);
const SOURCE_CAMERA_ANGLE_SCALE = Math.PI / 0x7fff;
export const SOURCE_PIT_HZ = 255.9927;
export const SOURCE_GAME_OBJECT_TICK_SECONDS = 0x19 / SOURCE_PIT_HZ;
export const SOURCE_INITIAL_GAME_CLOCK = 0x010b3000;
export const SOURCE_GAME_CLOCK_UNITS_PER_SECOND = 0x400;
export const SOURCE_GAME_TIME_DIVISOR = 0x3bc4;
export const SOURCE_GAME_DAY_DIVISOR = 0x1502e80;
export const SOURCE_GAME_HOUR_CLOCK_UNITS = 0xe1000;
export const SOURCE_PLAYER_STATUS_TICK_SECONDS = 0x15;
const SOURCE_SWIMMING_CAMERA_WAVE = [-4, -3, -2, -1, 0, 1, 2, 3, 4, 3, 2, 1, 0, -1, -2, -3] as const;
const SOURCE_PLAYER_JUMP_PITCH = 0x263;
const SOURCE_PLAYER_BOUNCE_RESISTANCE = 5;
const SOURCE_FORWARD_MOMENTUM = 0x3ac;
const SOURCE_BACKWARD_MOMENTUM = 0xbc;
const SOURCE_STRAFE_MOMENTUM = 0xeb;
const SOURCE_MOTION_HZ = 16;
const SOURCE_FORWARD_SPEED = 2.4;
// UW.EXE starts with full-screen 0xA0/0x64 projection values, then rewrites
// this dungeon viewport's live focal and centre globals to 86/56/86/56.
export const SOURCE_CAMERA_FOCAL_X = 0x56;
export const SOURCE_CAMERA_FOCAL_Y = 0x38;
const SOURCE_CAMERA_CENTRE_Y = 0x38;
const SOURCE_KEYBOARD_WALK_SCALE = 0x32 / 0x70;
const SOURCE_TURN_STEP = 0x0f;
const SOURCE_KEYBOARD_TURN_RAW = 0x5a;

export interface SourceConversationGameTime {
  time: number;
  minutes: number;
  days: number;
}

export function sourceGameClockFromElapsedSeconds(elapsedSeconds: number): number {
  const elapsedUnits = Math.floor(Math.max(0, elapsedSeconds) * SOURCE_GAME_CLOCK_UNITS_PER_SECOND);
  return (SOURCE_INITIAL_GAME_CLOCK + elapsedUnits) >>> 0;
}

export function sourceElapsedSecondsFromGameClock(gameClock: number): number {
  const elapsedUnits = ((gameClock >>> 0) - SOURCE_INITIAL_GAME_CLOCK) >>> 0;
  return elapsedUnits / SOURCE_GAME_CLOCK_UNITS_PER_SECOND;
}

export function sourceConversationGameTime(elapsedSeconds: number): SourceConversationGameTime {
  const gameClock = sourceGameClockFromElapsedSeconds(elapsedSeconds);
  const time = Math.floor(gameClock / SOURCE_GAME_TIME_DIVISOR);
  return {
    time: time & 0xffff,
    minutes: time % 0x5a0,
    days: Math.floor(gameClock / SOURCE_GAME_DAY_DIVISOR) & 0xffff,
  };
}

export function sourceElapsedSecondsForSleepHours(hours: number): number {
  return Math.max(0, Math.floor(hours))
    * SOURCE_GAME_HOUR_CLOCK_UNITS / SOURCE_GAME_CLOCK_UNITS_PER_SECOND;
}

export interface SourceViewportMouseMotion {
  forward: number;
  strafe: number;
  turn: number;
  cursor: number;
}

export function sourceViewportMouseMotion(
  x: number,
  y: number,
  width: number,
  height: number,
): SourceViewportMouseMotion {
  const relativeX = THREE.MathUtils.clamp(x / Math.max(1, width), 0, 1);
  const relativeY = THREE.MathUtils.clamp(y / Math.max(1, height), 0, 1);
  if (relativeY >= 0.8) {
    if (relativeX < 1 / 3) return { forward: 0, strafe: -1, turn: 0, cursor: 3 };
    if (relativeX >= 2 / 3) return { forward: 0, strafe: 1, turn: 0, cursor: 4 };
    return { forward: -1, strafe: 0, turn: 0, cursor: 2 };
  }
  const turn = relativeX < 1 / 3
    ? (1 / 3 - relativeX) * 3
    : relativeX >= 2 / 3
      ? -(relativeX - 2 / 3) * 3
      : 0;
  if (relativeY >= 0.6) {
    return { forward: 0, strafe: 0, turn, cursor: turn > 0 ? 5 : turn < 0 ? 6 : 0 };
  }
  return {
    forward: Math.min(0x73 / 0x70, (0.6 - relativeY) * 0xc0 / 0x70),
    strafe: 0,
    turn,
    cursor: turn > 0 ? 7 : turn < 0 ? 8 : 1,
  };
}

export function sourceTurnRadiansPerSecond(rawTurn: number): number {
  return rawTurn * SOURCE_TURN_STEP * SOURCE_PIT_HZ / 16 * Math.PI * 2 / 0x10000;
}

export function sourceLookPitchRaw(
  current: number,
  command: "up" | "centre" | "down",
): number {
  if (command === "centre") return 0;
  const step = command === "up" ? 0x400 : -0x400;
  return THREE.MathUtils.clamp(current + step, -0x1000, 0x1000);
}

export function sourceStandingLongJumpMomentum(current: number, forwardMaximum: number): number {
  return current === 0 ? forwardMaximum / 2 : current;
}

export function configureSourceCameraProjection(
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
): void {
  const focal = sourceRendererProjectionFocal(SOURCE_CAMERA_FOCAL_X, SOURCE_CAMERA_FOCAL_Y);
  camera.aspect = width / height;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(height / (2 * focal.y)));
  camera.updateProjectionMatrix();
  camera.projectionMatrix.elements[0] = 2 * focal.x / width;
  camera.projectionMatrix.elements[5] = 2 * focal.y / height;
  camera.projectionMatrix.elements[9] = 2 * (SOURCE_CAMERA_CENTRE_Y - height / 2) / height;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

export function sourcePlayerCommandMotion(
  forwardInput: number,
  strafeInput: number,
  yaw: number,
  terrainMultiplier = 1,
  speedMultiplier = 1,
): { heading: number; speed: number } | undefined {
  const forward = THREE.MathUtils.clamp(forwardInput, -1, 1);
  const strafe = THREE.MathUtils.clamp(strafeInput, -1, 1);
  if (forward === 0 && strafe === 0) return undefined;
  const forwardSpeed = forward >= 0
    ? forward * SOURCE_FORWARD_SPEED
    : forward * SOURCE_FORWARD_SPEED * SOURCE_BACKWARD_MOMENTUM / SOURCE_FORWARD_MOMENTUM;
  const strafeSpeed = strafe * SOURCE_FORWARD_SPEED * SOURCE_STRAFE_MOMENTUM / SOURCE_FORWARD_MOMENTUM;
  let velocityX = -Math.sin(yaw) * forwardSpeed + Math.cos(yaw) * strafeSpeed;
  let velocityZ = -Math.cos(yaw) * forwardSpeed - Math.sin(yaw) * strafeSpeed;
  const unscaledSpeed = Math.hypot(velocityX, velocityZ);
  if (unscaledSpeed > SOURCE_FORWARD_SPEED) {
    velocityX *= SOURCE_FORWARD_SPEED / unscaledSpeed;
    velocityZ *= SOURCE_FORWARD_SPEED / unscaledSpeed;
  }
  const scale = Math.max(0, terrainMultiplier) * Math.max(0, speedMultiplier);
  const heading = Math.atan2(-velocityX, -velocityZ);
  return {
    heading: Object.is(heading, -0) ? 0 : heading,
    speed: Math.hypot(velocityX, velocityZ) * scale,
  };
}

export function sourcePlayerMomentumAcceleration(
  carriedWeightTenths: number,
  maximumWeightTenths: number,
): number {
  const carried = Math.max(0, Math.floor(carriedWeightTenths));
  const maximum = Math.max(1, Math.floor(maximumWeightTenths));
  const nativeAcceleration = carried * 2 > maximum
    ? Math.max(0, 0x60 - Math.trunc(carried * 0x60 / (maximum << 1)))
    : 0x60;
  return nativeAcceleration * SOURCE_FORWARD_SPEED * SOURCE_MOTION_HZ / SOURCE_FORWARD_MOMENTUM;
}

export function sourceCollisionSubstepCount(dx: number, dz: number): number {
  const distance = Math.hypot(dx, dz);
  return distance === 0 ? 0 : Math.max(1, Math.ceil(distance / (PLAYER_RADIUS / 2)));
}

export function sourcePlayerCollisionStopsFrame(
  momentum: number,
  maximumForwardMomentum: number,
  verticalVelocity: number,
  previousTileState: number,
): boolean {
  return verticalVelocity === 0 &&
    momentum * 0xa < maximumForwardMomentum * 3 &&
    (previousTileState & 0xa) === 0;
}

export function sourceCollisionAxisOrder(
  dx: number,
  dz: number,
): readonly [readonly [number, number], readonly [number, number]] {
  return Math.abs(dx) <= Math.abs(dz)
    ? [[0, dz], [dx, 0]]
    : [[dx, 0], [0, dz]];
}

export function sourceCollisionSlideYaw(secondAxis: readonly [number, number]): number | undefined {
  if (secondAxis[0] > 0) return -Math.PI / 2;
  if (secondAxis[0] < 0) return Math.PI / 2;
  if (secondAxis[1] < 0) return 0;
  if (secondAxis[1] > 0) return Math.PI;
  return undefined;
}

export function sourcePerpendicularCollisionSlideYaw(
  blockedAxis: readonly [number, number],
): number | undefined {
  if (blockedAxis[0] !== 0) return 0;
  if (blockedAxis[1] !== 0) return -Math.PI / 2;
  return undefined;
}

export function sourceDiagonalCollisionSlideYaw(
  tileType: TileType,
  worldDeltaX: number,
  mapDeltaY: number,
): number | undefined {
  if (tileType === TileType.DiagonalSE || tileType === TileType.DiagonalNW) {
    return worldDeltaX + mapDeltaY >= 0 ? -Math.PI / 4 : 3 * Math.PI / 4;
  }
  if (tileType === TileType.DiagonalSW || tileType === TileType.DiagonalNE) {
    return worldDeltaX - mapDeltaY >= 0 ? -3 * Math.PI / 4 : Math.PI / 4;
  }
  return undefined;
}

export function sourceCollisionCameraYawStep(currentYaw: number, slideYaw: number): number {
  const difference = Math.atan2(Math.sin(slideYaw - currentYaw), Math.cos(slideYaw - currentYaw));
  const maximumStep = 0x400 * SOURCE_CAMERA_ANGLE_SCALE;
  return currentYaw + THREE.MathUtils.clamp(difference, -maximumStep, maximumStep);
}

export function sourceCollisionMotionResponse(
  currentMotionYaw: number,
  slideYaw: number,
  momentum: number,
  cameraFollowsCollision: boolean,
): { motionYaw: number; momentum: number; collisionImpulse: number; turnsCamera: boolean } {
  const difference = Math.atan2(
    Math.sin(slideYaw - currentMotionYaw),
    Math.cos(slideYaw - currentMotionYaw),
  );
  const perpendicularImpact = Math.abs(difference) > 3 * Math.PI / 8 &&
    Math.abs(difference) < 5 * Math.PI / 8;
  if (cameraFollowsCollision) {
    return perpendicularImpact
      ? { motionYaw: currentMotionYaw, momentum, collisionImpulse: momentum, turnsCamera: false }
      : { motionYaw: slideYaw, momentum, collisionImpulse: 0, turnsCamera: true };
  }
  const nativeMomentum = Math.max(
    0,
    Math.round(momentum * SOURCE_FORWARD_MOMENTUM / SOURCE_FORWARD_SPEED),
  );
  const retainedMomentum = Math.trunc(
    nativeMomentum * SOURCE_PLAYER_BOUNCE_RESISTANCE / 0x0f,
  );
  const collisionImpulse = Math.trunc(
    nativeMomentum * (0x0f - SOURCE_PLAYER_BOUNCE_RESISTANCE) / 0x0f,
  );
  const nativeDifference = Math.round(difference / SOURCE_CAMERA_ANGLE_SCALE);
  const adjustedDifference = perpendicularImpact
    ? difference
    : Math.trunc(nativeDifference / 0x0f) * SOURCE_PLAYER_BOUNCE_RESISTANCE *
      SOURCE_CAMERA_ANGLE_SCALE;
  return {
    motionYaw: slideYaw + adjustedDifference,
    momentum: retainedMomentum * SOURCE_FORWARD_SPEED / SOURCE_FORWARD_MOMENTUM,
    collisionImpulse: collisionImpulse * SOURCE_FORWARD_SPEED / SOURCE_FORWARD_MOMENTUM,
    turnsCamera: false,
  };
}

export function sourcePlayerCollisionDamage(
  collisionImpulse: number,
  airborne: boolean,
  acrobatSkill: number,
  random: () => number = Math.random,
): { severity: number; damage: number } {
  const nativeMomentum = Math.max(
    0,
    Math.round(collisionImpulse * SOURCE_FORWARD_MOMENTUM / SOURCE_FORWARD_SPEED),
  );
  let severity = nativeMomentum >> 8;
  if (airborne) severity <<= 1;
  if (skillRoll(acrobatSkill, severity << 1, random) > SkillRollResult.Failure) {
    severity = Math.trunc((0x1e - acrobatSkill) * severity / 0x1e);
  }
  return { severity, damage: severity > 3 ? severity : 0 };
}

export function sourcePlayerCollisionProbeOffsets(): ReadonlyArray<readonly [number, number]> {
  return [
    [-PLAYER_RADIUS, -PLAYER_RADIUS],
    [PLAYER_RADIUS, -PLAYER_RADIUS],
    [PLAYER_RADIUS, PLAYER_RADIUS],
    [-PLAYER_RADIUS, PLAYER_RADIUS],
  ];
}

export function sourcePlayerQuietnessStep(
  currentQuietness: number,
  targetQuietness: number,
  decayTick: number,
): number {
  const current = THREE.MathUtils.clamp(Math.trunc(currentQuietness), 0, 15);
  const target = THREE.MathUtils.clamp(Math.trunc(targetQuietness), 0, 15);
  if (current <= target) return target;
  return decayTick === 0 ? current - 1 : current;
}

export function sourcePlayerMaximumBaseHeight(playerHeightRaw = 0x17): number {
  return (CEILING_HEIGHT - Math.max(0, Math.floor(playerHeightRaw))) * HEIGHT_SCALE;
}

export function sourceNewGamePose(): {
  worldX: number;
  mapY: number;
  height: number;
  yaw: number;
} {
  // A native save made before moving stores 0x2080, 0x0280, 0x0300, 0x0000.
  return { worldX: 0x2080 / 256, mapY: 0x0280 / 256, height: 0x0300 / 256, yaw: 0 };
}

export function sourceQuakeVerticalVelocity(intensity: number): number {
  const nativePitch = Math.trunc(Math.max(0, intensity) * 0x2f / 4);
  return nativePitch * JUMP_VELOCITY / SOURCE_PLAYER_JUMP_PITCH;
}

function sourceVerticalVelocityFromPitch(pitch: number): number {
  return pitch * JUMP_VELOCITY / SOURCE_PLAYER_JUMP_PITCH;
}

export function sourceJumpVerticalVelocity(baseHeight: number): number {
  const nativeHeight = Math.round(baseHeight / SOURCE_CAMERA_COORDINATE_SCALE);
  let nativePitch = SOURCE_PLAYER_JUMP_PITCH;
  if (nativeHeight > 0x280) nativePitch = Math.trunc(nativePitch * 5 / 6);
  if (nativeHeight > 0x2c0) nativePitch = Math.trunc(nativePitch * 2 / 3);
  return sourceVerticalVelocityFromPitch(nativePitch);
}

export function sourceFlightCommandVerticalVelocity(direction: number): number {
  return sourceVerticalVelocityFromPitch(Math.sign(direction) * 0x8d);
}

export function sourceSlowFallMotion(
  verticalVelocity: number,
  planarMomentum: number,
): { verticalVelocity: number; planarMomentum: number; terminal: boolean } {
  const terminalVelocity = sourceVerticalVelocityFromPitch(-94);
  if (verticalVelocity > terminalVelocity) {
    return { verticalVelocity, planarMomentum, terminal: false };
  }
  const momentumThreshold = SOURCE_FORWARD_SPEED * 0x14 / SOURCE_FORWARD_MOMENTUM;
  return {
    verticalVelocity: terminalVelocity,
    planarMomentum: planarMomentum > momentumThreshold ? planarMomentum / 2 : 0,
    terminal: true,
  };
}

export function sourceFlightVerticalVelocityStep(verticalVelocity: number): number {
  const nativePitch = Math.trunc(verticalVelocity * SOURCE_PLAYER_JUMP_PITCH / JUMP_VELOCITY);
  const nextPitch = Math.abs(nativePitch) <= 0x0a ? 0 : Math.trunc(nativePitch * 4 / 5);
  return sourceVerticalVelocityFromPitch(nextPitch);
}

export function sourceVerticalCollisionResponse(
  verticalVelocity: number,
  planarMomentum: number,
): { verticalVelocity: number; planarMomentum: number; impactAccumulator: number } {
  const nativePitch = Math.trunc(verticalVelocity * SOURCE_PLAYER_JUMP_PITCH / JUMP_VELOCITY);
  const dividedPitch = Math.trunc(nativePitch / 0x0f);
  const impactAccumulator = Math.abs(
    dividedPitch * (0x0f - SOURCE_PLAYER_BOUNCE_RESISTANCE),
  );
  let reboundPitch = -dividedPitch * SOURCE_PLAYER_BOUNCE_RESISTANCE;
  if (nativePitch < 0 && reboundPitch < 0x8d) reboundPitch = 0;
  const nativeMomentum = Math.max(
    0,
    Math.round(planarMomentum * SOURCE_FORWARD_MOMENTUM / SOURCE_FORWARD_SPEED),
  );
  const momentumLoss = Math.trunc(
    nativeMomentum * (0x0f - SOURCE_PLAYER_BOUNCE_RESISTANCE) / 0x1e,
  );
  return {
    verticalVelocity: sourceVerticalVelocityFromPitch(reboundPitch),
    planarMomentum: (nativeMomentum - momentumLoss) * SOURCE_FORWARD_SPEED / SOURCE_FORWARD_MOMENTUM,
    impactAccumulator,
  };
}

export function sourceRoamingSightView(
  worldX: number,
  mapY: number,
  yaw: number,
): { worldX: number; mapY: number; height: number; yaw: number; pitch: number } {
  return {
    worldX,
    mapY,
    height: SOURCE_ROAMING_SIGHT_Z * SOURCE_CAMERA_COORDINATE_SCALE,
    yaw,
    pitch: SOURCE_ROAMING_SIGHT_PITCH,
  };
}

export function sourcePlayerFallDamage(
  impactSpeed: number,
  acrobatSkill: number,
  random: () => number = Math.random,
): number {
  const nativePitch = Math.max(
    0,
    Math.round(impactSpeed * SOURCE_PLAYER_JUMP_PITCH / JUMP_VELOCITY),
  );
  const collisionPitch = Math.trunc(nativePitch / 0x0f);
  const accumulated = (0x0f - SOURCE_PLAYER_BOUNCE_RESISTANCE) * collisionPitch;
  let damage = (accumulated >> 8) << 1;
  if (skillRoll(acrobatSkill, damage << 1, random) > SkillRollResult.Failure) {
    damage = Math.trunc((0x1e - acrobatSkill) * damage / 0x1e);
  }
  return damage > 3 ? damage : 0;
}

export function sourceWaterCurrent(
  terrainType: number,
): { worldXPerSecond: number; mapYPerSecond: number } {
  switch (terrainType) {
    case 72:
      return { worldXPerSecond: 0, mapYPerSecond: 0.5 };
    case 80:
      return { worldXPerSecond: 0, mapYPerSecond: -0.5 };
    case 88:
      return { worldXPerSecond: -0.5, mapYPerSecond: 0 };
    case 96:
      return { worldXPerSecond: 0.5, mapYPerSecond: 0 };
    default:
      return { worldXPerSecond: 0, mapYPerSecond: 0 };
  }
}

export function sourcePlayerDamageAfterResistance(
  damage: number,
  damageType: number,
  equipmentScaleFlags: number,
  spellEffects: { has(effect: string): boolean },
  random: () => number = Math.random,
): number {
  let scaleFlags = equipmentScaleFlags;
  if (spellEffects.has("resist-fire")) scaleFlags |= 0x08;
  if (spellEffects.has("missile-protection")) scaleFlags |= 0x40;
  return sourceScaledDamage(damage, scaleFlags, damageType, random);
}

export type DynamicCollisionTest = (
  worldX: number,
  mapY: number,
  baseHeight: number,
  radius: number,
) => boolean;

export type DynamicCollisionSlideTest = (
  worldX: number,
  mapY: number,
  baseHeight: number,
  radius: number,
  motionX: number,
  motionY: number,
) => number | undefined;

export type DynamicSurfaceTest = (
  worldX: number,
  mapY: number,
  terrainHeight: number,
  maximumHeight: number,
  moverRadius: number,
) => { height: number; bridge: boolean };

export type DynamicVerticalCollisionTest = (
  worldX: number,
  mapY: number,
  currentBaseHeight: number,
  desiredBaseHeight: number,
  radius: number,
) => number;

export interface PlayerStatus {
  vitality: number;
  maximumVitality: number;
  mana: number;
  maximumMana: number;
  poisoned: boolean;
  poisonStrength?: number;
  name: string;
  classIndex: number;
  gender?: number;
  handedness?: number;
  appearance?: number;
  difficulty?: number;
  level: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  experience: number;
  trainingPoints: number;
  skills: readonly number[];
  foodLevel?: number;
  foodHealthBonus?: number;
  fatigue?: number;
  intoxication?: number;
  elapsedGameSeconds?: number;
  sourceStatusUpdateCounter?: number;
  sourceStatusUpdateSerial?: number;
}

export interface PlayerSnapshot {
  worldX: number;
  mapY: number;
  height?: number;
  yaw: number;
  pitch: number;
  vitality: number;
  maximumVitality: number;
  mana: number;
  maximumMana: number;
  manaBackup?: number;
  tybalManaSuppressed?: boolean;
  skills: number[];
  level: number;
  experience: number;
  trainingPoints: number;
  poisoned: boolean;
  poisonStrength?: number;
  foodLevel: number;
  foodHealthBonus?: number;
  fatigue?: number;
  intoxication: number;
  elapsedGameSeconds?: number;
  sourceStatusElapsedSeconds?: number;
  sourceStatusUpdateCounter?: number;
  sourceStatusUpdateSerial?: number;
  spellEffects: Array<[string, number]>;
  name?: string;
  classIndex?: number;
  gender?: number;
  handedness?: number;
  appearance?: number;
  difficulty?: number;
  strength?: number;
  dexterity?: number;
  intelligence?: number;
}

export interface SourceTybalManaState {
  mana: number;
  maximumMana: number;
  backupMana: number;
  suppressed: boolean;
}

export function sourceTybalManaTransition(
  state: SourceTybalManaState,
  mode: "enter" | "exit" | "destroy",
): SourceTybalManaState {
  if (mode === "enter") {
    if (state.suppressed) return { ...state };
    return {
      mana: 0,
      maximumMana: 0,
      backupMana: state.maximumMana,
      suppressed: true,
    };
  }
  const restoredMaximum = state.suppressed ? state.backupMana : state.maximumMana;
  return {
    mana: mode === "destroy" ? restoredMaximum : restoredMaximum >> 2,
    maximumMana: restoredMaximum,
    backupMana: restoredMaximum,
    suppressed: false,
  };
}

export function sourceEtherealVoidVitality(
  vitality: number,
  random: () => number = Math.random,
): number {
  let damage = 0;
  if (vitality > 0x64) damage = sourceRandomModulo(random, 6);
  else if (vitality > 0x32) damage = sourceRandomModulo(random, 4);
  else if (vitality > 0x14 && sourceRandomModulo(random, 3) < 1) damage = sourceRandomModulo(random, 3);
  else if (vitality > 1 && sourceRandomMask(random, 7) === 0) damage = 1;
  return Math.max(1, vitality - damage);
}

export interface SourceBedrollSleepState {
  vitality: number;
  maximumVitality: number;
  mana: number;
  maximumMana: number;
  poisonStrength: number;
  foodLevel: number;
  fatigue: number;
  intoxication: number;
  poisonResistance: boolean;
  sleepMethod?: -2 | 0 | 1;
}

export interface SourceBedrollSleepResult extends SourceBedrollSleepState {
  firstHours: number;
  secondHours: number;
  totalHours: number;
  foodFactor: 0 | 1;
  starved: boolean;
  completed: boolean;
  interrupted?: boolean;
}

export interface SourceSleepFirstPhaseResolution {
  interrupted?: boolean;
  vitality?: number;
  terminal?: boolean;
}

export interface SourceAlcoholSleepSurfaceResult {
  vitality: number;
  rawSurfaceDamage: boolean;
  voidDamage: number;
}

export function sourceAlcoholSleepSurfaceDamage(
  vitality: number,
  initialFluidSurface: boolean,
  finalFluidSurface: boolean,
  airborneAfterSettling: boolean,
  protectedMotion: boolean,
  damageScaleFlags: number,
  random: () => number = Math.random,
): SourceAlcoholSleepSurfaceResult {
  let nextVitality = Math.max(0, Math.floor(vitality));
  let rawSurfaceDamage = false;
  let voidDamage = 0;
  if (initialFluidSurface) {
    nextVitality = 0;
    rawSurfaceDamage = true;
  }
  if (airborneAfterSettling && !protectedMotion) {
    const rolledDamage = 0x0c + sourceRandomModulo(random, 6) * 0x0a;
    voidDamage = sourceScaledDamage(rolledDamage, damageScaleFlags, 0x10, random);
    nextVitality = Math.max(0, nextVitality - voidDamage);
  }
  if (finalFluidSurface) {
    nextVitality = 0;
    rawSurfaceDamage = true;
  }
  return { vitality: nextVitality, rawSurfaceDamage, voidDamage };
}

export function levelForExperience(experience: number): number {
  return THREE.MathUtils.clamp(Math.floor((Math.max(1, experience) - 1) / 600) + 1, 1, 16);
}

export function maximumVitalityForLevel(strength: number, level: number): number {
  return 30 + Math.floor(strength * level / 5);
}

export function maximumManaForSkill(intelligence: number, manaSkill: number): number {
  return (manaSkill + 1) * intelligence >> 3;
}

export function sourceManaBoostAmount(maximumMana: number, factor: number, random: number): number {
  const randomTerm = Math.min(3, Math.max(0, Math.floor(random * 4)));
  return 1 + ((Math.max(0, maximumMana) * (Math.max(0, Math.floor(factor)) + randomTerm)) >> 4);
}

function sourceRandomIndex(exclusiveMaximum: number, random: () => number): number {
  return Math.min(exclusiveMaximum - 1, sourceRandomModulo(random, exclusiveMaximum));
}

export function sourceBedrollSleep(
  state: SourceBedrollSleepState,
  random: () => number = Math.random,
  resolveAfterFirstPhase?: (
    firstHours: number,
    vitality: number,
  ) => boolean | SourceSleepFirstPhaseResolution,
): SourceBedrollSleepResult {
  const firstHours = 2 + sourceRandomIndex(5, random);
  const poisonDamage = state.poisonResistance
    ? 0
    : ((state.poisonStrength + 1) * state.poisonStrength) >> 1;
  let vitality = Math.max(0, state.vitality - poisonDamage);
  if (vitality === 0) {
    return {
      ...state,
      vitality,
      poisonStrength: 0,
      firstHours,
      secondHours: 0,
      totalHours: firstHours,
      foodFactor: 0,
      starved: false,
      completed: false,
    };
  }

  const phaseResolution = resolveAfterFirstPhase?.(firstHours, vitality);
  const interrupted = typeof phaseResolution === "boolean"
    ? phaseResolution
    : phaseResolution?.interrupted ?? false;
  if (typeof phaseResolution === "object" && phaseResolution.vitality !== undefined) {
    vitality = Math.max(0, Math.floor(phaseResolution.vitality));
  }
  if ((typeof phaseResolution === "object" && phaseResolution.terminal) || vitality === 0) {
    return {
      ...state,
      vitality,
      poisonStrength: 0,
      firstHours,
      secondHours: 0,
      totalHours: firstHours,
      foodFactor: 0,
      starved: false,
      completed: false,
    };
  }

  if (interrupted) {
    return {
      ...state,
      vitality,
      poisonStrength: 0,
      foodLevel: Math.max(0, state.foodLevel - 0x0c - sourceRandomMask(random, 0x0f)),
      fatigue: Math.max(0, state.fatigue - 0x20),
      intoxication: Math.max(0, state.intoxication - 0x10),
      firstHours,
      secondHours: 0,
      totalHours: firstHours,
      foodFactor: 0,
      starved: false,
      completed: false,
      interrupted: true,
    };
  }

  let secondHours = 7 + sourceRandomIndex(4, random) - firstHours;
  if (vitality < 10) secondHours += 1 + sourceRandomIndex(2, random);
  const foodFactor = state.foodLevel > 0x40 && (state.sleepMethod ?? 1) > 0 ? 1 : 0;
  const fatigueFactor = Math.min(5, 2 + Math.floor(state.fatigue / 2));
  const starved = state.foodLevel === 0;
  let mana = state.mana;
  if (starved) {
    vitality = Math.max(0, vitality - 2);
  } else {
    const regeneration = (fatigueFactor * foodFactor) + fatigueFactor - 1;
    vitality = Math.min(
      state.maximumVitality,
      vitality + 1 + (((sourceRandomMask(random, 3) + regeneration) * state.maximumVitality) >> 4),
    );
    mana = Math.min(state.maximumMana, mana + 6);
    const manaFactor = ((fatigueFactor + 1) * foodFactor) + fatigueFactor - 1;
    mana = Math.min(
      state.maximumMana,
      mana + 1 + ((state.maximumMana * (manaFactor + sourceRandomMask(random, 3))) >> 4),
    );
  }
  return {
    ...state,
    vitality,
    mana,
    poisonStrength: 0,
    foodLevel: Math.max(0, state.foodLevel - 0x18 - sourceRandomMask(random, 0x1f)),
    fatigue: 0,
    intoxication: Math.max(0, state.intoxication - 0x20),
    firstHours,
    secondHours,
    totalHours: firstHours + secondHours,
    foodFactor,
    starved,
    completed: true,
  };
}

export function combatDamageForDifficulty(amount: number, difficulty: number): number {
  return difficulty === 1 ? amount >> 1 : amount;
}

export function sourceEquipmentStatusTick(
  vitality: number,
  maximumVitality: number,
  mana: number,
  maximumMana: number,
  effects: SourceEquipmentEffects,
  random: () => number = Math.random,
): { vitality: number; mana: number } {
  let nextVitality = effects.healthRegeneration
    ? Math.min(maximumVitality, vitality + 1)
    : vitality;
  const nextMana = effects.manaRegeneration ? Math.min(maximumMana, mana + 1) : mana;
  for (const dice of effects.curseDice) {
    nextVitality = Math.max(3, nextVitality - diceRoll(dice, 8, random));
  }
  return { vitality: nextVitality, mana: nextMana };
}

export function sourcePoisonStatusTick(
  vitality: number,
  poisonStrength: number,
  poisonResistance: boolean,
): { vitality: number; poisonStrength: number } {
  if (poisonStrength <= 0) return { vitality, poisonStrength: 0 };
  return {
    vitality: poisonResistance ? vitality : Math.max(0, vitality - poisonStrength),
    poisonStrength: poisonStrength - 1,
  };
}

export function sourceMinuteManaRecovery(
  mana: number,
  maximumMana: number,
  manaSkill: number,
  random: () => number = Math.random,
): number {
  const result = skillRoll(manaSkill, 10, random);
  return result > 0 ? Math.min(maximumMana, mana + result) : mana;
}

export function sourcePeriodicStatusTick(
  vitality: number,
  maximumVitality: number,
  foodLevel: number,
  fatigue: number,
  intoxication: number,
  strength: number,
  random: () => number = Math.random,
): {
  vitality: number;
  foodLevel: number;
  fatigue: number;
  intoxication: number;
  triggerCreation: boolean;
} {
  const nextFood = Math.max(0, foodLevel - 3 - sourceRandomMask(random, 3));
  const nextIntoxication = Math.max(0, intoxication - 1);
  const triggerCreation = sourceRandomMask(random, 3) === 0;
  const nextFatigue = Math.min(0xff, fatigue + 1);
  const result = skillRoll(strength, 15, random);
  const nextVitality = result > 0
    ? Math.min(maximumVitality, vitality + 1)
    : vitality;
  return {
    vitality: nextVitality,
    foodLevel: nextFood,
    fatigue: nextFatigue,
    intoxication: nextIntoxication,
    triggerCreation,
  };
}

export interface SourcePositiveNutritionResult {
  accepted: boolean;
  foodLevel: number;
  vitality: number;
  foodHealthBonus: number;
}

export function sourcePositiveNutrition(
  foodLevel: number,
  vitality: number,
  maximumVitality: number,
  foodHealthBonus: number,
  nutrition: number,
): SourcePositiveNutritionResult {
  const nextFood = foodLevel + Math.max(0, Math.floor(nutrition));
  if (nextFood > 0xff) {
    return { accepted: false, foodLevel, vitality, foodHealthBonus };
  }
  const healing = Math.min(8, Math.floor(Math.max(0, foodHealthBonus) / 8));
  return {
    accepted: true,
    foodLevel: nextFood,
    vitality: Math.min(maximumVitality, vitality + healing),
    foodHealthBonus: 0,
  };
}

export type SourceAlcoholOutcome = "collapse" | "shaken" | "healed" | "none";

export interface SourceAlcoholConsumption {
  intoxication: number;
  outcome: SourceAlcoholOutcome;
}

export function sourceAlcoholConsumption(
  strength: number,
  intoxication: number,
  nutrition: number,
  random: () => number = Math.random,
): SourceAlcoholConsumption {
  const nextIntoxication = Math.min(0x3f, Math.max(0, intoxication) - Math.min(-2, nutrition));
  const result = skillRoll(strength, nextIntoxication, random);
  return {
    intoxication: nextIntoxication,
    outcome: result === SkillRollResult.CriticalFailure
      ? "collapse"
      : result === SkillRollResult.Failure
        ? "shaken"
        : result === SkillRollResult.CriticalSuccess
          ? "healed"
          : "none",
  };
}

export interface SourceMushroomConsumption {
  mana: number;
  hallucinationDuration: number;
}

export function sourceMushroomConsumption(
  intelligence: number,
  mana: number,
  maximumMana: number,
  hallucinationDuration: number,
  random: () => number = Math.random,
): SourceMushroomConsumption {
  const result = skillRoll(intelligence, 0x14, random);
  const manaRestored = result === SkillRollResult.Failure
    ? 0
    : Math.floor(sourceRandomInteger(random) * 3 / 0x8000);
  const stability = Math.min(
    3,
    Math.ceil(Math.max(0, hallucinationDuration) / SOURCE_PLAYER_STATUS_TICK_SECONDS) + 1,
  );
  return {
    mana: Math.min(maximumMana, mana + manaRestored),
    hallucinationDuration: stability * SOURCE_PLAYER_STATUS_TICK_SECONDS,
  };
}

export function sourcePoisonMushroomStrength(poisonStrength: number): number {
  const current = Math.max(0, Math.min(0x0f, Math.floor(poisonStrength)));
  if (current < 4) return 4;
  return current < 0x0d ? current + 2 : current;
}

export interface SourceFoodConsumptionResult {
  consumed: boolean;
  alcoholOutcome?: SourceAlcoholOutcome;
  hallucinationDuration?: number;
  intoxication?: number;
}

export function sourceSilverTreeResurrection(
  experience: number,
  maximumVitality: number,
  maximumMana: number,
): { experience: number; vitality: number; mana: number } {
  return {
    experience: Math.max(0, experience - Math.ceil(experience / 8)),
    vitality: maximumVitality,
    mana: maximumMana > 8
      ? maximumMana - (2 + Math.floor(maximumMana / 8))
      : maximumMana,
  };
}

export function sourceCombatPoisonStrength(
  currentStrength: number,
  incomingStrength: number,
  toughness: number,
  random: () => number = Math.random,
): number {
  if (incomingStrength <= currentStrength) return currentStrength;
  const roll = sourceRandomModulo(random, 6 + incomingStrength);
  return roll > toughness ? incomingStrength : currentStrength;
}

export function terrainMovementMultiplier(isWater: boolean, isLava: boolean, swimmingSkill: number): number {
  void swimmingSkill;
  if (isWater) return 0.3;
  if (isLava) return 0.5;
  return 1;
}

export function sourceAirMotionSpeedMultiplier(
  levitating: boolean,
  flying: boolean,
  slowFalling: boolean,
): number {
  if (levitating) return 0x1 / 0xa;
  if (flying) return 0x7 / 0xa;
  if (slowFalling) return 0x2 / 0xa;
  return 1;
}

export function sourcePlayerTerrainState(
  isWater: boolean,
  isLava: boolean,
  standingOnBridge: boolean,
  waterWalk: boolean,
): "water" | "lava" | "ground" {
  if (standingOnBridge || (isWater && waterWalk)) return "ground";
  return isWater ? "water" : isLava ? "lava" : "ground";
}

export function sourceLavaContactDamage(
  dragonSkinBoots: boolean,
  equipmentScaleFlags: number,
  spellEffects: { has(effect: string): boolean },
  random: () => number = Math.random,
): number {
  if (dragonSkinBoots || sourceRandomModulo(random, 5) !== 0) return 0;
  return sourcePlayerDamageAfterResistance(1, 8, equipmentScaleFlags, spellEffects, random);
}

export function sourceWaterDepth(
  level: Level,
  worldX: number,
  mapY: number,
  standingOnBridge = false,
): "none" | "shallow" | "deep" {
  const currentTile = tileAt(level, Math.floor(worldX), Math.floor(mapY));
  if (!currentTile?.isWater || standingOnBridge) return "none";
  for (const offsetX of [-PLAYER_RADIUS, PLAYER_RADIUS]) {
    for (const offsetY of [-PLAYER_RADIUS, PLAYER_RADIUS]) {
      const probeX = worldX + offsetX;
      const probeY = mapY + offsetY;
      const tileX = Math.floor(probeX);
      const tileY = Math.floor(probeY);
      const tile = tileAt(level, tileX, tileY);
      if (tile && !tile.isWater && isPointOpen(tile, probeX - tileX, probeY - tileY)) return "shallow";
    }
  }
  return "deep";
}

export function sourceSwimmingCameraOffset(swimCounter: number): number {
  return -(swimCounter & 0xff) / 1024;
}

export function sourcePlayerProjectileCameraAdjustment(
  swimCounter: number,
  launcherHeight: number,
): number {
  const counter = swimCounter & 0xff;
  if (counter === 0) return 0;
  const cameraOffset = sourceSwimmingCameraOffset(counter);
  if (counter <= 0x50) return -cameraOffset;
  const sourceHeight = launcherHeight & 0xff;
  const standingLaunchHeight = Math.trunc(((sourceHeight * 5) & 0xff) / 6);
  const swimmingLaunchHeight = sourceHeight - (counter >> 3);
  return (swimmingLaunchHeight - standingLaunchHeight) * HEIGHT_SCALE - cameraOffset;
}

export interface SourceSwimmingCameraBob {
  heightOffset: number;
  yaw: number;
  pitch: number;
  roll: number;
  momentumScale: number;
}

export function sourceDeepSwimmingCameraBob(
  swimCounter: number,
  clockByte: number,
  momentum: number,
  forwardSpeed: number,
  random: () => number = Math.random,
): SourceSwimmingCameraBob {
  const phase = ((clockByte & 0xff) >> 4) & 0x0f;
  const divisor = Math.max(1, forwardSpeed >> 1);
  const momentumScale = Math.max(1, Math.trunc((momentum << 2) / divisor) - 3);
  const randomWord = (): number => sourceRandomInteger(random);
  const rollRaw = momentum !== 0
    ? SOURCE_SWIMMING_CAMERA_WAVE[phase]! * momentumScale << 6
    : (randomWord() & 0x1ff) - 256;
  const heightRaw = -(swimCounter & 0xff) +
    (SOURCE_SWIMMING_CAMERA_WAVE[(phase + 2) & 0x0f]! << 1) * momentumScale;
  const yawRaw = ((randomWord() & 0x7f) - 64) * momentumScale;
  const pitchRaw = ((randomWord() & 0x7f) - 64) * momentumScale;
  return {
    heightOffset: heightRaw / 1024,
    yaw: -yawRaw * SOURCE_CAMERA_ANGLE_SCALE,
    pitch: pitchRaw * SOURCE_CAMERA_ANGLE_SCALE,
    roll: -rollRaw * SOURCE_CAMERA_ANGLE_SCALE,
    momentumScale,
  };
}

function diceRoll(count: number, sides: number, random: () => number): number {
  let total = 0;
  for (let die = 0; die < count; die += 1) total += 1 + sourceRandomModulo(random, sides);
  return total;
}

export function swimmingExhaustionStep(
  swimCounter: number,
  swimmingSkill: number,
  weightCarried: number,
  maximumWeight: number,
  random: () => number = Math.random,
): { swimCounter: number; damage: number } {
  const target = maximumWeight === 0 ? 0 : Math.floor(weightCarried * 32 / maximumWeight);
  const result = skillRoll(swimmingSkill, target, random);
  let nextCounter = swimCounter & 0xff;
  if (result <= SkillRollResult.Failure) {
    nextCounter = (nextCounter + diceRoll(3 - result, 4, random)) & 0xff;
  }
  if (nextCounter <= 0x78) return { swimCounter: nextCounter, damage: 0 };
  const damageResult = skillRoll(swimmingSkill, target, random);
  if (damageResult === SkillRollResult.CriticalSuccess) return { swimCounter: nextCounter, damage: 0 };
  return {
    swimCounter: nextCounter,
    damage: diceRoll(2, 4 - damageResult, random),
  };
}

export class UwFootstepCadence {
  private stepCooldown = 0;
  private waterCooldown = 0;
  private foot = 0;
  private inWater = false;

  update(deltaSeconds: number, moving: boolean, grounded: boolean, water: boolean): number[] {
    this.stepCooldown = Math.max(0, this.stepCooldown - deltaSeconds);
    const sounds: number[] = [];
    if (water) {
      this.waterCooldown = Math.max(0, this.waterCooldown - deltaSeconds);
      if (moving && (!this.inWater || this.waterCooldown === 0)) {
        sounds.push(0);
        this.waterCooldown = 0x1800 / 256;
      }
      this.inWater = true;
      return sounds;
    }
    this.inWater = false;
    this.waterCooldown = 0;
    if (moving && grounded && this.stepCooldown === 0) {
      sounds.push(this.foot === 0 ? 2 : 1);
      this.foot ^= 1;
      this.stepCooldown = 0xc8 / 256;
    }
    return sounds;
  }
}

export class PlayerController {
  readonly camera: THREE.PerspectiveCamera;
  private level: Level;
  private readonly dynamicCollisionTest?: DynamicCollisionTest;
  private readonly dynamicCollisionSlideTest?: DynamicCollisionSlideTest;
  private readonly input = new Set<string>();
  private sourceMouseMotion: SourceViewportMouseMotion | undefined;
  private yaw = 0;
  private pitch = 0;
  private strength = 20;
  private dexterity = 16;
  private intelligence = 12;
  private characterName = "Avatar";
  private classIndex = 0;
  private gender = 0;
  private handedness = 0;
  private appearance = 0;
  private difficulty = 0;
  private currentVitality = 34;
  private maximumVitality = 34;
  private currentMana = 0;
  private maximumMana = 0;
  private manaBackup = 0;
  private tybalManaSuppressed = false;
  private readonly skills: number[] = new Array(20).fill(0);
  private characterLevel = 1;
  private experience = 0;
  private trainingPoints = 1;
  private poisonStrength = 0;
  private foodLevel = 0xc0;
  private foodHealthBonus = 0x40;
  private fatigue = 0x40;
  private intoxication = 0;
  private elapsedGameSeconds = 0;
  private sourceStatusElapsedSeconds = 0;
  private sourceStatusUpdateCounter = 0;
  private sourceStatusUpdateSerial = 0;
  private enabled = true;
  private verticalVelocity = 0;
  private planarMomentum = 0;
  private maximumPlanarMomentum = SOURCE_FORWARD_SPEED;
  private quietness = 0;
  private quietnessTick = 0;
  private quietnessElapsed = 0;
  private motionYaw = 0;
  private grounded = true;
  private jumpWasDown = false;
  private slowFallMomentumElapsed = 0;
  private flightDampingElapsed = 0;
  private collisionTurnElapsed = 0;
  private collisionSlideYaw: number | undefined;
  private collisionImpactElapsed = 0;
  private collisionImpactActive = false;
  private lavaDamageElapsed = 0;
  private readonly footstepCadence = new UwFootstepCadence();
  private airbornePeak = 0;
  private lastImpactSpeed = 0;
  private lastFallDamage = 0;
  private swimming = false;
  private swimCounter = 0;
  private waterDepth: "none" | "shallow" | "deep" = "none";
  private cameraViewHeightOffset = 0;
  private cameraViewAngularOffset = false;
  private standingOnBridge = false;
  private moving = false;
  private screenShakeRemaining = 0;
  private carriedWeightTenths = 0;
  private maximumWeightTenths = 1;
  private readonly spellEffects = new Map<string, number>();
  private equipmentEffects = emptySourceEquipmentEffects();
  private pendingCurseFlash = false;
  private remoteView: {
    position: THREE.Vector3;
    rotation: THREE.Euler;
    wasEnabled: boolean;
  } | undefined;
  private roamingSight: {
    position: THREE.Vector3;
    rotation: THREE.Euler;
    wasEnabled: boolean;
    yaw: number;
    pitch: number;
  } | undefined;
  private moongateSuction: {
    start: THREE.Vector3;
    target: THREE.Vector3;
    startYaw: number;
    elapsed: number;
    duration: number;
    resolve: () => void;
  } | undefined;

  constructor(
    camera: THREE.PerspectiveCamera,
    level: Level,
    dynamicCollisionTest?: DynamicCollisionTest,
    character?: PlayerCharacter,
    private readonly playSound?: (soundId: number, velocityOffset?: number) => void,
    private readonly dynamicSurfaceTest?: DynamicSurfaceTest,
    private readonly periodicStatusTick?: () => void,
    private readonly random: () => number = Math.random,
    dynamicCollisionSlideTest?: DynamicCollisionSlideTest,
    private readonly dynamicVerticalCollisionTest?: DynamicVerticalCollisionTest,
  ) {
    this.camera = camera;
    this.level = level;
    this.dynamicCollisionTest = dynamicCollisionTest;
    this.dynamicCollisionSlideTest = dynamicCollisionSlideTest;
    if (character) this.applyCharacter(character);
    const spawn = this.findSpawn();
    this.camera.position.set(spawn.x, spawn.height + EYE_HEIGHT, -spawn.y);
    this.camera.rotation.order = "YXZ";

    window.addEventListener("keydown", (event) => {
      if (!event.ctrlKey && !event.altKey && !event.metaKey) this.input.add(event.code);
      if (!this.enabled || this.remoteViewActive) return;
      const command = event.code === "Digit1" ? "up"
        : event.code === "Digit2" ? "centre"
          : event.code === "Digit3" ? "down"
            : undefined;
      if (!command) return;
      const rawPitch = Math.round(this.pitch / SOURCE_CAMERA_ANGLE_SCALE);
      this.pitch = sourceLookPitchRaw(rawPitch, command) * SOURCE_CAMERA_ANGLE_SCALE;
    });
    window.addEventListener("keyup", (event) => this.input.delete(event.code));
  }

  private applyCharacter(character: PlayerCharacter): void {
    this.characterName = character.name;
    this.classIndex = character.classIndex;
    this.gender = character.gender;
    this.handedness = character.handedness;
    this.appearance = character.appearance;
    this.difficulty = character.difficulty;
    this.strength = character.strength;
    this.dexterity = character.dexterity;
    this.intelligence = character.intelligence;
    for (let index = 0; index < this.skills.length; index += 1) {
      this.skills[index] = character.skills[index] ?? 0;
    }
    this.maximumVitality = maximumVitalityForLevel(this.strength, this.characterLevel);
    this.currentVitality = this.maximumVitality;
    this.maximumMana = maximumManaForSkill(this.intelligence, this.skills[7] ?? 0);
    this.currentMana = this.maximumMana;
  }

  setSourceMouseMotion(motion: SourceViewportMouseMotion | undefined): void {
    this.sourceMouseMotion = motion;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.input.clear();
      this.sourceMouseMotion = undefined;
      this.planarMomentum = 0;
    }
  }

  get remoteViewActive(): boolean {
    return this.remoteView !== undefined || this.roamingSight !== undefined;
  }

  get remoteViewCancelable(): boolean {
    return this.remoteView !== undefined;
  }

  get roamingSightActive(): boolean {
    return this.roamingSight !== undefined;
  }

  beginRemoteView(
    worldX: number,
    mapY: number,
    height: number,
    heading: number,
  ): void {
    this.clearCameraViewHeightOffset();
    if (!this.remoteView) {
      this.remoteView = {
        position: this.camera.position.clone(),
        rotation: this.camera.rotation.clone(),
        wasEnabled: this.enabled,
      };
    }
    this.setEnabled(false);
    this.camera.position.set(worldX, height, -mapY);
    this.camera.rotation.set(0, -(heading & 7) * Math.PI / 4, 0);
  }

  endRemoteView(): boolean {
    if (!this.remoteView) return false;
    const view = this.remoteView;
    this.remoteView = undefined;
    this.camera.position.copy(view.position);
    this.camera.rotation.copy(view.rotation);
    this.setEnabled(view.wasEnabled);
    return true;
  }

  beginRoamingSight(): boolean {
    if (this.roamingSight) return false;
    this.clearCameraViewHeightOffset();
    const view = sourceRoamingSightView(
      this.camera.position.x,
      -this.camera.position.z,
      this.yaw,
    );
    this.roamingSight = {
      position: this.camera.position.clone(),
      rotation: this.camera.rotation.clone(),
      wasEnabled: this.enabled,
      yaw: this.yaw,
      pitch: this.pitch,
    };
    this.setEnabled(false);
    this.yaw = view.yaw;
    this.pitch = view.pitch;
    this.camera.position.set(view.worldX, view.height, -view.mapY);
    this.camera.rotation.set(view.pitch, view.yaw, 0);
    return true;
  }

  endRoamingSight(): boolean {
    if (!this.roamingSight) return false;
    const view = this.roamingSight;
    this.roamingSight = undefined;
    this.camera.position.copy(view.position);
    this.camera.rotation.copy(view.rotation);
    this.yaw = view.yaw;
    this.pitch = view.pitch;
    this.setEnabled(view.wasEnabled);
    return true;
  }

  beginMoongateSuction(worldX: number, mapY: number, duration = 6.4): Promise<void> {
    if (this.moongateSuction) return Promise.resolve();
    this.clearCameraViewHeightOffset();
    const floor = this.floorAt(worldX, mapY) ?? 0;
    this.planarMomentum = 0;
    this.setEnabled(false);
    return new Promise((resolve) => {
      this.moongateSuction = {
        start: this.camera.position.clone(),
        target: new THREE.Vector3(worldX, floor + EYE_HEIGHT, -mapY),
        startYaw: this.yaw,
        elapsed: 0,
        duration: Math.max(0.1, duration),
        resolve,
      };
    });
  }

  get moongateSuctionActive(): boolean {
    return this.moongateSuction !== undefined;
  }

  setEncumbrance(carriedWeightTenths: number, maximumWeightTenths: number): void {
    this.carriedWeightTenths = Math.max(0, Math.floor(carriedWeightTenths));
    this.maximumWeightTenths = Math.max(0, Math.floor(maximumWeightTenths));
  }

  setEquipmentEffects(effects: SourceEquipmentEffects): void {
    this.equipmentEffects = { ...effects, curseDice: [...effects.curseDice] };
  }

  shakeScreen(sourceTicks = 0x28): void {
    this.screenShakeRemaining = Math.max(this.screenShakeRemaining, sourceTicks / 60);
  }

  bounceFromQuake(intensity: number): void {
    const velocity = sourceQuakeVerticalVelocity(intensity);
    if (velocity <= 0) return;
    this.verticalVelocity = Math.max(this.verticalVelocity, velocity);
    this.grounded = false;
    this.airbornePeak = this.camera.position.y - EYE_HEIGHT;
  }

  consumeCurseFlash(): boolean {
    const pending = this.pendingCurseFlash;
    this.pendingCurseFlash = false;
    return pending;
  }

  setSkill(index: number, value: number): number {
    if (!Number.isInteger(index) || index < 0 || index >= this.skills.length) return 0;
    this.skills[index] = THREE.MathUtils.clamp(Math.floor(value), 0, 30);
    if (index === 7) {
      const previousMaximum = this.maximumMana;
      const nextMaximum = maximumManaForSkill(this.intelligence, this.skills[index]!);
      if (this.tybalManaSuppressed) {
        this.manaBackup = nextMaximum;
        this.maximumMana = 0;
        this.currentMana = 0;
      } else {
        this.maximumMana = nextMaximum;
        this.currentMana = previousMaximum === 0
          ? this.maximumMana
          : Math.min(this.maximumMana, this.currentMana);
      }
    }
    return this.skills[index]!;
  }

  spendTrainingPoint(): boolean {
    if (this.trainingPoints <= 0) return false;
    this.trainingPoints -= 1;
    return true;
  }

  spendMana(amount: number): boolean {
    const cost = Math.max(0, Math.floor(amount));
    if (this.currentMana < cost) return false;
    this.currentMana -= cost;
    return true;
  }

  applyTybalManaEvent(mode: "enter" | "exit" | "destroy"): void {
    if (mode === "enter" && !this.tybalManaSuppressed && this.maximumMana === 0 && this.manaBackup === 0) {
      this.maximumMana = maximumManaForSkill(this.intelligence, this.skills[7] ?? 0);
    }
    const next = sourceTybalManaTransition({
      mana: this.currentMana,
      maximumMana: this.maximumMana,
      backupMana: this.manaBackup,
      suppressed: this.tybalManaSuppressed,
    }, mode);
    this.currentMana = next.mana;
    this.maximumMana = next.maximumMana;
    this.manaBackup = next.backupMana;
    this.tybalManaSuppressed = next.suppressed;
  }

  restoreManaByFactor(factor: number, random = this.random): number {
    const previous = this.currentMana;
    const increase = sourceManaBoostAmount(
      this.maximumMana,
      factor,
      sourceRandomModulo(random, 4) / 4,
    );
    this.currentMana = Math.min(this.maximumMana, this.currentMana + increase);
    return this.currentMana - previous;
  }

  heal(amount: number): void {
    this.currentVitality = Math.min(this.maximumVitality, this.currentVitality + Math.max(0, Math.floor(amount)));
  }

  setVitality(value: number): void {
    this.currentVitality = Math.max(0, Math.min(this.maximumVitality, Math.floor(value)));
  }

  resurrectAtSilverTree(): void {
    const restored = sourceSilverTreeResurrection(
      this.experience,
      this.maximumVitality,
      this.maximumMana,
    );
    this.experience = restored.experience;
    this.currentVitality = restored.vitality;
    this.currentMana = restored.mana;
    this.poisonStrength = 0;
    this.spellEffects.clear();
  }

  get canCamp(): boolean {
    return this.level.index !== 8 && this.grounded && this.terrain === "ground" && !this.remoteView;
  }

  sleepWithBedroll(
    sleepMethod: -2 | 0 | 1 = 1,
    random: () => number = this.random,
    resolveAfterFirstPhase?: (
      firstHours: number,
      vitality: number,
    ) => boolean | SourceSleepFirstPhaseResolution,
  ): SourceBedrollSleepResult {
    this.spellEffects.clear();
    const result = sourceBedrollSleep({
      vitality: this.currentVitality,
      maximumVitality: this.maximumVitality,
      mana: this.currentMana,
      maximumMana: this.maximumMana,
      poisonStrength: this.poisonStrength,
      foodLevel: this.foodLevel,
      fatigue: this.fatigue,
      intoxication: this.intoxication,
      poisonResistance: (this.equipmentEffects.damageScaleFlags & 0x10) !== 0,
      sleepMethod,
    }, random, resolveAfterFirstPhase);
    this.currentVitality = result.vitality;
    this.currentMana = result.mana;
    this.poisonStrength = result.poisonStrength;
    this.foodLevel = result.foodLevel;
    this.fatigue = result.fatigue;
    this.intoxication = result.intoxication;
    this.elapsedGameSeconds += sourceElapsedSecondsForSleepHours(result.totalHours);
    return result;
  }

  resolveAlcoholSleepSurface(
    vitality: number,
    random: () => number = this.random,
  ): SourceAlcoholSleepSurfaceResult {
    const initialFluidSurface = this.terrain !== "ground";
    const worldX = this.camera.position.x;
    const mapY = -this.camera.position.z;
    const floor = this.floorAt(worldX, mapY);
    this.planarMomentum = 0;
    this.verticalVelocity = 0;
    if (floor === undefined) {
      this.grounded = false;
    } else {
      this.camera.position.y = floor + EYE_HEIGHT;
      this.grounded = true;
    }
    const finalFluidSurface = this.terrain !== "ground";
    return sourceAlcoholSleepSurfaceDamage(
      vitality,
      initialFluidSurface,
      finalFluidSurface,
      !this.grounded,
      this.equipmentEffects.slowFall || this.equipmentEffects.levitate || this.equipmentEffects.fly,
      this.equipmentEffects.damageScaleFlags,
      random,
    );
  }

  curePoison(): void {
    this.poisonStrength = 0;
  }

  dispelHunger(): void {
    this.foodLevel = 0xc0;
  }

  applyCurse(diceCount: number, random: () => number = this.random): number {
    const previous = this.currentVitality;
    this.currentVitality = Math.max(3, this.currentVitality - diceRoll(diceCount, 8, random));
    return previous - this.currentVitality;
  }

  applySpellEffect(effect: string, duration: number): void {
    if (duration > 0) this.spellEffects.set(effect, duration);
    else this.spellEffects.delete(effect);
  }

  advanceTime(seconds: number): boolean {
    if (!(seconds > 0)) return false;
    this.elapsedGameSeconds += seconds;
    this.sourceStatusElapsedSeconds += seconds;
    let changed = false;
    const updates = Math.floor(this.sourceStatusElapsedSeconds / SOURCE_PLAYER_STATUS_TICK_SECONDS);
    this.sourceStatusElapsedSeconds -= updates * SOURCE_PLAYER_STATUS_TICK_SECONDS;
    for (let update = 0; update < updates; update += 1) {
      this.sourceStatusUpdateCounter += 1;
      this.sourceStatusUpdateSerial += 1;
      for (const [effect, remaining] of this.spellEffects) {
        const next = remaining - SOURCE_PLAYER_STATUS_TICK_SECONDS;
        if (next > 0) this.spellEffects.set(effect, next);
        else {
          this.spellEffects.delete(effect);
          changed = true;
        }
      }
      const next = sourceEquipmentStatusTick(
        this.currentVitality,
        this.maximumVitality,
        this.currentMana,
        this.maximumMana,
        this.equipmentEffects,
      );
      changed ||= next.vitality !== this.currentVitality || next.mana !== this.currentMana;
      if (this.equipmentEffects.curseDice.length > 0) this.pendingCurseFlash = true;
      this.currentVitality = next.vitality;
      this.currentMana = next.mana;
      if (this.swimCounter > 0x50) {
        const exhaustion = swimmingExhaustionStep(
          this.swimCounter,
          this.skills[19] ?? 0,
          this.carriedWeightTenths,
          this.maximumWeightTenths,
          this.random,
        );
        this.swimCounter = exhaustion.swimCounter;
        if (exhaustion.damage > 0) {
          this.currentVitality = Math.max(0, this.currentVitality - exhaustion.damage);
          changed = true;
        }
      }
      if (this.sourceStatusUpdateCounter % 3 === 0 && this.poisonStrength > 0) {
        const poison = sourcePoisonStatusTick(
          this.currentVitality,
          this.poisonStrength,
          (this.equipmentEffects.damageScaleFlags & 0x10) !== 0,
        );
        this.currentVitality = poison.vitality;
        this.poisonStrength = poison.poisonStrength;
        changed = true;
      }
      if (this.sourceStatusUpdateCounter % 3 === 0) {
        const recoveredMana = sourceMinuteManaRecovery(
          this.currentMana,
          this.maximumMana,
          this.skills[7] ?? 0,
        );
        changed ||= recoveredMana !== this.currentMana;
        this.currentMana = recoveredMana;
      }
      if (this.sourceStatusUpdateCounter === 0x18) {
        const status = sourcePeriodicStatusTick(
          this.currentVitality,
          this.maximumVitality,
          this.foodLevel,
          this.fatigue,
          this.intoxication,
          this.strength,
        );
        changed ||= status.vitality !== this.currentVitality ||
          status.foodLevel !== this.foodLevel ||
          status.fatigue !== this.fatigue ||
          status.intoxication !== this.intoxication;
        this.currentVitality = status.vitality;
        this.foodLevel = status.foodLevel;
        this.foodHealthBonus = Math.min(0xff, this.foodHealthBonus + 1);
        this.fatigue = status.fatigue;
        this.intoxication = status.intoxication;
        if (status.triggerCreation) this.periodicStatusTick?.();
        this.sourceStatusUpdateCounter = 0;
      }
    }
    return changed;
  }

  addExperience(amount: number): { gained: number; leveled: boolean; level: number } {
    const previousExperience = this.experience;
    const previousLevel = this.characterLevel;
    this.experience = THREE.MathUtils.clamp(this.experience + Math.max(0, Math.floor(amount)), 0, 9600);
    this.characterLevel = levelForExperience(this.experience);
    if (this.characterLevel > previousLevel) {
      this.trainingPoints += (this.characterLevel - previousLevel) * 3;
      this.maximumVitality = maximumVitalityForLevel(this.strength, this.characterLevel);
      this.maximumMana = maximumManaForSkill(this.intelligence, this.skills[7] ?? 0);
      this.currentMana = this.maximumMana;
    }
    return {
      gained: this.experience - previousExperience,
      leveled: this.characterLevel > previousLevel,
      level: this.characterLevel,
    };
  }

  applyConversationUpdate(update: {
    vitality: number;
    mana: number;
    poisonStrength: number;
    foodLevel: number;
    experienceDelta: number;
  }): void {
    this.currentVitality = update.vitality & 0xff;
    this.currentMana = update.mana & 0xff;
    this.poisonStrength = update.poisonStrength & 0xff;
    this.foodLevel = update.foodLevel & 0xff;
    if (update.experienceDelta !== 0) this.addExperience(update.experienceDelta);
  }

  setPose(worldX: number, mapY: number, yaw: number, pitch = 0): void {
    this.clearCameraViewHeightOffset();
    const floor = this.floorAt(worldX, mapY);
    if (floor === undefined) throw new RangeError(`Cannot place the player at closed map position ${worldX}, ${mapY}`);
    this.yaw = yaw;
    this.pitch = THREE.MathUtils.clamp(pitch, -0.75, 0.75);
    this.camera.position.set(worldX, floor + EYE_HEIGHT, -mapY);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
    this.verticalVelocity = 0;
    this.planarMomentum = 0;
    this.motionYaw = yaw;
    this.grounded = true;
    this.airbornePeak = floor;
  }

  teleportToTile(tileX: number, tileY: number, heading?: number): void {
    const yaw = heading === undefined ? this.yaw : -(heading & 7) * Math.PI / 4;
    this.setPose(tileX + 0.5, tileY + 0.5, yaw);
  }

  raiseToFloorHeight(floorHeight: number): void {
    this.clearCameraViewHeightOffset();
    const baseHeight = this.camera.position.y - EYE_HEIGHT;
    if (baseHeight >= floorHeight) return;
    this.camera.position.y = floorHeight + EYE_HEIGHT;
    this.verticalVelocity = 0;
    this.grounded = true;
  }

  setLevel(level: Level): void {
    this.level = level;
  }

  get basePosition(): { worldX: number; mapY: number; height: number } {
    const position = this.roamingSight?.position ?? this.camera.position;
    return {
      worldX: position.x,
      mapY: -position.z,
      height: position.y - EYE_HEIGHT - (this.roamingSight ? 0 : this.cameraViewHeightOffset),
    };
  }

  get compassHeading(): number {
    return (Math.round(-this.yaw / (Math.PI * 2) * 16) + 16) & 15;
  }

  get terrain(): "water" | "lava" | "ground" {
    const tile = tileAt(this.level, Math.floor(this.camera.position.x), Math.floor(-this.camera.position.z));
    return sourcePlayerTerrainState(
      tile?.isWater ?? false,
      tile?.isLava ?? false,
      this.standingOnBridge,
      this.equipmentEffects.waterWalk || this.spellEffects.has("water-walk"),
    );
  }

  get isMoving(): boolean {
    return this.moving;
  }

  get movementNoiseRatio(): number {
    if (this.maximumPlanarMomentum <= 0) return 0;
    return THREE.MathUtils.clamp(this.planarMomentum / this.maximumPlanarMomentum, 0, 1);
  }

  get currentQuietnessScore(): number {
    return this.quietness;
  }

  updateQuietness(deltaSeconds: number, targetQuietness: number): void {
    this.quietnessElapsed += Math.max(0, deltaSeconds);
    const tickSeconds = 1 / SOURCE_MOTION_HZ;
    while (this.quietnessElapsed >= tickSeconds) {
      this.quietnessElapsed -= tickSeconds;
      this.quietness = sourcePlayerQuietnessStep(
        this.quietness,
        targetQuietness,
        this.quietnessTick,
      );
      this.quietnessTick = (this.quietnessTick + 1) & 7;
    }
  }

  get gameDays(): number {
    return sourceConversationGameTime(this.elapsedGameSeconds).days;
  }

  get screenShakeActive(): boolean {
    return this.screenShakeRemaining > 0;
  }

  get landingDiagnostic(): { impactSpeed: number; damage: number } {
    return { impactSpeed: this.lastImpactSpeed, damage: this.lastFallDamage };
  }

  projectileCameraAdjustment(launcherHeight: number): number {
    const baseAdjustment = sourcePlayerProjectileCameraAdjustment(this.swimCounter, launcherHeight);
    const bobOffset = this.cameraViewHeightOffset - sourceSwimmingCameraOffset(this.swimCounter);
    return baseAdjustment - bobOffset;
  }

  get projectileDirection(): THREE.Vector3 {
    return new THREE.Vector3(0, 0, -1)
      .applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ"))
      .normalize();
  }

  get swimmingCounter(): number {
    return this.swimCounter;
  }

  get status(): PlayerStatus {
    return {
      vitality: this.currentVitality,
      maximumVitality: this.maximumVitality,
      mana: this.currentMana,
      maximumMana: this.maximumMana,
      poisoned: this.poisonStrength > 0,
      poisonStrength: this.poisonStrength,
      name: this.characterName,
      classIndex: this.classIndex,
      gender: this.gender,
      handedness: this.handedness,
      appearance: this.appearance,
      difficulty: this.difficulty,
      level: this.characterLevel,
      strength: this.strength,
      dexterity: this.dexterity,
      intelligence: this.intelligence,
      experience: this.experience,
      trainingPoints: this.trainingPoints,
      skills: this.skills,
      foodLevel: this.foodLevel,
      foodHealthBonus: this.foodHealthBonus,
      fatigue: this.fatigue,
      intoxication: this.intoxication,
      elapsedGameSeconds: this.elapsedGameSeconds,
      sourceStatusUpdateCounter: this.sourceStatusUpdateCounter,
      sourceStatusUpdateSerial: this.sourceStatusUpdateSerial,
    };
  }

  snapshot(): PlayerSnapshot {
    const position = this.basePosition;
    return {
      worldX: position.worldX,
      mapY: position.mapY,
      height: position.height,
      yaw: this.yaw,
      pitch: this.pitch,
      vitality: this.currentVitality,
      maximumVitality: this.maximumVitality,
      mana: this.currentMana,
      maximumMana: this.maximumMana,
      manaBackup: this.manaBackup,
      tybalManaSuppressed: this.tybalManaSuppressed,
      skills: [...this.skills],
      level: this.characterLevel,
      experience: this.experience,
      trainingPoints: this.trainingPoints,
      poisoned: this.poisonStrength > 0,
      poisonStrength: this.poisonStrength,
      foodLevel: this.foodLevel,
      foodHealthBonus: this.foodHealthBonus,
      fatigue: this.fatigue,
      intoxication: this.intoxication,
      elapsedGameSeconds: this.elapsedGameSeconds,
      sourceStatusElapsedSeconds: this.sourceStatusElapsedSeconds,
      sourceStatusUpdateCounter: this.sourceStatusUpdateCounter,
      sourceStatusUpdateSerial: this.sourceStatusUpdateSerial,
      spellEffects: [...this.spellEffects],
      name: this.characterName,
      classIndex: this.classIndex,
      gender: this.gender,
      handedness: this.handedness,
      appearance: this.appearance,
      difficulty: this.difficulty,
      strength: this.strength,
      dexterity: this.dexterity,
      intelligence: this.intelligence,
    };
  }

  restore(snapshot: PlayerSnapshot): void {
    this.setPose(snapshot.worldX, snapshot.mapY, snapshot.yaw, snapshot.pitch);
    if (snapshot.height !== undefined) {
      this.camera.position.y = snapshot.height + EYE_HEIGHT;
      const floor = this.floorAt(snapshot.worldX, snapshot.mapY);
      this.grounded = floor !== undefined && snapshot.height <= floor + 1e-4;
      this.airbornePeak = snapshot.height;
    }
    this.currentVitality = snapshot.vitality;
    this.maximumVitality = snapshot.maximumVitality;
    this.currentMana = snapshot.mana;
    this.maximumMana = snapshot.maximumMana;
    this.manaBackup = snapshot.manaBackup ?? snapshot.maximumMana;
    this.tybalManaSuppressed = snapshot.tybalManaSuppressed ?? false;
    for (let index = 0; index < this.skills.length; index += 1) this.skills[index] = snapshot.skills[index] ?? 0;
    this.characterLevel = snapshot.level;
    this.experience = snapshot.experience;
    this.trainingPoints = snapshot.trainingPoints;
    this.poisonStrength = snapshot.poisonStrength ?? (snapshot.poisoned ? 1 : 0);
    this.foodLevel = snapshot.foodLevel;
    this.foodHealthBonus = snapshot.foodHealthBonus ?? 0x40;
    this.fatigue = snapshot.fatigue ?? 0x40;
    this.intoxication = snapshot.intoxication;
    this.elapsedGameSeconds = snapshot.elapsedGameSeconds ?? 0;
    this.sourceStatusElapsedSeconds = snapshot.sourceStatusElapsedSeconds ?? 0;
    this.sourceStatusUpdateCounter = snapshot.sourceStatusUpdateCounter ?? 0;
    this.sourceStatusUpdateSerial = snapshot.sourceStatusUpdateSerial ?? 0;
    this.characterName = snapshot.name ?? "Avatar";
    this.classIndex = snapshot.classIndex ?? 0;
    this.gender = snapshot.gender ?? 0;
    this.handedness = snapshot.handedness ?? 0;
    this.appearance = snapshot.appearance ?? 0;
    this.difficulty = snapshot.difficulty ?? 0;
    this.strength = snapshot.strength ?? this.strength;
    this.dexterity = snapshot.dexterity ?? this.dexterity;
    this.intelligence = snapshot.intelligence ?? this.intelligence;
    this.spellEffects.clear();
    for (const [effect, remaining] of snapshot.spellEffects) this.spellEffects.set(effect, remaining);
  }

  applyTrapDamage(amount: number, poison: boolean): void {
    if (poison) {
      if ((this.equipmentEffects.damageScaleFlags & 0x10) === 0) {
        this.poisonStrength = Math.max(this.poisonStrength, Math.min(Math.max(1, amount), 0x0f));
      }
    } else {
      this.currentVitality = Math.max(0, this.currentVitality - amount);
    }
  }

  applyEtherealVoidHazard(random: () => number = this.random): boolean {
    const next = sourceEtherealVoidVitality(this.currentVitality, random);
    const changed = next !== this.currentVitality;
    this.currentVitality = next;
    return changed;
  }

  applyCombatDamage(
    amount: number,
    poisonDamage: number,
    damageType = 0,
    random: () => number = this.random,
    poisonToughness = 0,
  ): void {
    const resistedDamage = sourcePlayerDamageAfterResistance(
      amount,
      damageType,
      this.equipmentEffects.damageScaleFlags,
      this.spellEffects,
      random,
    );
    this.currentVitality = Math.max(
      0,
      this.currentVitality - combatDamageForDifficulty(resistedDamage, this.difficulty),
    );
    if ((this.equipmentEffects.damageScaleFlags & 0x10) === 0) {
      this.poisonStrength = sourceCombatPoisonStrength(
        this.poisonStrength,
        poisonDamage,
        poisonToughness,
        random,
      );
    }
  }

  consumeFood(nutrition: number, itemId: number): SourceFoodConsumptionResult {
    if (nutrition > 0) {
      const result = sourcePositiveNutrition(
        this.foodLevel,
        this.currentVitality,
        this.maximumVitality,
        this.foodHealthBonus,
        nutrition,
      );
      if (!result.accepted) return { consumed: false };
      this.foodLevel = result.foodLevel;
      this.currentVitality = result.vitality;
      this.foodHealthBonus = result.foodHealthBonus;
    } else if (itemId === 0xb8) {
      const mushroom = sourceMushroomConsumption(
        this.intelligence,
        this.currentMana,
        this.maximumMana,
        this.spellEffects.get("hallucination") ?? 0,
        this.random,
      );
      this.currentMana = mushroom.mana;
      this.spellEffects.set("hallucination", mushroom.hallucinationDuration);
      return { consumed: true, hallucinationDuration: mushroom.hallucinationDuration };
    } else if (nutrition < -1 && nutrition > -0x7f) {
      const alcohol = sourceAlcoholConsumption(
        this.strength,
        this.intoxication,
        nutrition,
        this.random,
      );
      this.intoxication = alcohol.intoxication;
      if (alcohol.outcome === "healed") this.heal(2);
      return {
        consumed: true,
        alcoholOutcome: alcohol.outcome,
        intoxication: alcohol.intoxication,
      };
    }
    if (itemId === 0xb9) {
      this.poisonStrength = sourcePoisonMushroomStrength(this.poisonStrength);
    }
    return { consumed: true };
  }

  update(deltaSeconds: number): boolean {
    this.clearCameraViewHeightOffset();
    this.moving = false;
    if (this.moongateSuction) {
      const suction = this.moongateSuction;
      suction.elapsed = Math.min(suction.duration, suction.elapsed + deltaSeconds);
      const progress = suction.elapsed / suction.duration;
      const eased = progress * progress * (3 - 2 * progress);
      this.camera.position.lerpVectors(suction.start, suction.target, eased);
      this.camera.rotation.set(0, suction.startYaw + progress * Math.PI * 6.4, progress * 1.2);
      if (progress >= 1) {
        this.moongateSuction = undefined;
        suction.resolve();
      }
      return false;
    }
    if (this.roamingSight) {
      const delta = Math.min(deltaSeconds, 0.05);
      const forwardInput = Number(this.input.has("KeyW")) - Number(this.input.has("KeyX"));
      const strafeInput = Number(this.input.has("KeyC")) - Number(this.input.has("KeyZ"));
      const inputLength = Math.hypot(forwardInput, strafeInput) || 1;
      const speed = 3.2 * delta;
      const forward = forwardInput / inputLength;
      const strafe = strafeInput / inputLength;
      this.camera.position.x = THREE.MathUtils.clamp(
        this.camera.position.x + (-Math.sin(this.yaw) * forward + Math.cos(this.yaw) * strafe) * speed,
        PLAYER_RADIUS,
        MAP_SIZE - PLAYER_RADIUS,
      );
      this.camera.position.z = THREE.MathUtils.clamp(
        this.camera.position.z + (-Math.cos(this.yaw) * forward - Math.sin(this.yaw) * strafe) * speed,
        -(MAP_SIZE - PLAYER_RADIUS),
        -PLAYER_RADIUS,
      );
      this.camera.position.y = SOURCE_ROAMING_SIGHT_Z * SOURCE_CAMERA_COORDINATE_SCALE;
      this.camera.rotation.set(this.pitch, this.yaw, 0);
      return false;
    }
    if (!this.enabled) return false;
    let statusChanged = this.advanceTime(deltaSeconds);
    const delta = Math.min(deltaSeconds, 0.05);
    const currentTile = tileAt(
      this.level,
      Math.floor(this.camera.position.x),
      Math.floor(-this.camera.position.z),
    );
    const keyboardForward = this.input.has("KeyW")
      ? 1
      : this.input.has("KeyS")
        ? SOURCE_KEYBOARD_WALK_SCALE
        : this.input.has("KeyX")
          ? -1
          : 0;
    const keyboardStrafe = Number(this.input.has("KeyC")) - Number(this.input.has("KeyZ"));
    const keyboardTurn = Number(this.input.has("KeyA")) - Number(this.input.has("KeyD"));
    const forwardInput = keyboardForward !== 0 ? keyboardForward : this.sourceMouseMotion?.forward ?? 0;
    const strafeInput = keyboardStrafe !== 0 ? keyboardStrafe : this.sourceMouseMotion?.strafe ?? 0;
    const fastTurn = this.input.has("ShiftLeft") || this.input.has("ShiftRight");
    const turn = keyboardTurn !== 0
      ? keyboardTurn * (fastTurn ? 1 : SOURCE_KEYBOARD_TURN_RAW / 0x80)
      : this.sourceMouseMotion?.turn ?? 0;
    this.yaw += sourceTurnRadiansPerSecond(turn * 0x80) * delta;
    const terrainFloor = currentTile
      ? floorHeightAt(
        currentTile,
        this.camera.position.x - Math.floor(this.camera.position.x),
        -this.camera.position.z - Math.floor(-this.camera.position.z),
      ) * HEIGHT_SCALE
      : 0;
    this.standingOnBridge = this.dynamicSurfaceTest?.(
      this.camera.position.x,
      -this.camera.position.z,
      terrainFloor,
      this.camera.position.y - EYE_HEIGHT + SOURCE_PLAYER_STEP_HEIGHT,
      PLAYER_RADIUS,
    ).bridge ?? false;
    const waterWalking = this.equipmentEffects.waterWalk || this.spellEffects.has("water-walk");
    const waterDepth = waterWalking
      ? "none"
      : sourceWaterDepth(
        this.level,
        this.camera.position.x,
        -this.camera.position.z,
        this.standingOnBridge,
      );
    const standingInWater = waterDepth !== "none";
    const levitating = this.spellEffects.has("levitate") || this.equipmentEffects.levitate;
    const flyingEffect = this.spellEffects.has("fly") || this.equipmentEffects.fly;
    const flying = levitating || flyingEffect;
    const slowFalling = this.spellEffects.has("slow-fall") || this.equipmentEffects.slowFall;
    const airMotionMultiplier = this.grounded
      ? 1
      : sourceAirMotionSpeedMultiplier(levitating, flyingEffect, slowFalling);
    const terrainMultiplier = terrainMovementMultiplier(
      standingInWater,
      currentTile?.isLava ?? false,
      this.skills[19] ?? 0,
    ) * airMotionMultiplier;
    const spellSpeed = this.spellEffects.has("speed") || this.equipmentEffects.speed ? 2 : 1;
    this.maximumPlanarMomentum = SOURCE_FORWARD_SPEED * terrainMultiplier * spellSpeed;
    const jumpDown = this.input.has("KeyJ");
    const jumpRequested = this.grounded && jumpDown && !this.jumpWasDown && !standingInWater;
    const standingLongJump = jumpRequested && fastTurn;
    const commandMotion = sourcePlayerCommandMotion(
      forwardInput,
      strafeInput,
      this.yaw,
      terrainMultiplier,
      spellSpeed,
    );
    if (this.grounded || flying) {
      if (commandMotion) this.motionYaw = commandMotion.heading;
      const targetMomentum = commandMotion?.speed ?? 0;
      const maximumMomentumChange = sourcePlayerMomentumAcceleration(
        this.carriedWeightTenths,
        this.maximumWeightTenths,
      ) * delta;
      this.planarMomentum = targetMomentum > this.planarMomentum
        ? Math.min(targetMomentum, this.planarMomentum + maximumMomentumChange)
        : Math.max(targetMomentum, this.planarMomentum - maximumMomentumChange);
    }
    if (standingLongJump) {
      const previousMomentum = this.planarMomentum;
      this.planarMomentum = sourceStandingLongJumpMomentum(
        previousMomentum,
        SOURCE_FORWARD_SPEED * terrainMultiplier * spellSpeed,
      );
      if (previousMomentum === 0) this.motionYaw = this.yaw;
    }
    const current = standingInWater
      ? sourceWaterCurrent(currentTile?.terrainType ?? 0)
      : { worldXPerSecond: 0, mapYPerSecond: 0 };
    const dx = -Math.sin(this.motionYaw) * this.planarMomentum * delta +
      current.worldXPerSecond * delta;
    const dz = -Math.cos(this.motionYaw) * this.planarMomentum * delta -
      current.mapYPerSecond * delta;

    const previousX = this.camera.position.x;
    const previousZ = this.camera.position.z;
    const wasGrounded = this.grounded;
    const [firstAxis, secondAxis] = sourceCollisionAxisOrder(dx, dz);
    const diagonalSlideYaw = this.diagonalCollisionSlideYawAt(
      this.camera.position.x + dx,
      -this.camera.position.z - dz,
      dx,
      -dz,
    );
    const dynamicSlideYaw = this.dynamicCollisionSlideTest?.(
      this.camera.position.x + dx,
      -this.camera.position.z - dz,
      this.camera.position.y - EYE_HEIGHT,
      PLAYER_RADIUS,
      dx,
      -dz,
    );
    const movedFirstAxis = this.tryMove(firstAxis[0], firstAxis[1]);
    const previousTileState = waterDepth === "deep" ? 2 : currentTile?.isLava ? 4 : 0;
    const stopsCollisionFrame = sourcePlayerCollisionStopsFrame(
      this.planarMomentum,
      this.maximumPlanarMomentum,
      this.verticalVelocity,
      previousTileState,
    );
    let slideYaw: number | undefined;
    let movedSecondAxis = false;
    if (
      movedFirstAxis ||
      !stopsCollisionFrame
    ) {
      movedSecondAxis = this.tryMove(secondAxis[0], secondAxis[1]);
      if (
        !movedFirstAxis && !movedSecondAxis &&
        diagonalSlideYaw !== undefined && !stopsCollisionFrame
      ) this.tryMove(dx, dz);
      if (!stopsCollisionFrame) {
        if (!movedFirstAxis) {
          slideYaw = sourceCollisionSlideYaw(secondAxis) ??
            sourcePerpendicularCollisionSlideYaw(firstAxis);
        }
        if (movedFirstAxis && !movedSecondAxis) slideYaw = sourceCollisionSlideYaw(firstAxis);
        if (slideYaw !== undefined) slideYaw = diagonalSlideYaw ?? dynamicSlideYaw ?? slideYaw;
      }
    }
    if (slideYaw !== undefined) {
      const cameraFollowsCollision = flying || this.verticalVelocity === 0;
      const response = sourceCollisionMotionResponse(
        this.motionYaw,
        slideYaw,
        this.planarMomentum,
        cameraFollowsCollision,
      );
      this.motionYaw = response.motionYaw;
      this.planarMomentum = response.momentum;
      if (response.collisionImpulse > 0) {
        let applyImpact = !this.collisionImpactActive;
        if (!this.collisionImpactActive) {
          this.collisionImpactActive = true;
          this.collisionImpactElapsed = 0;
        } else {
          this.collisionImpactElapsed += delta;
          while (this.collisionImpactElapsed >= 1 / SOURCE_MOTION_HZ) {
            this.collisionImpactElapsed -= 1 / SOURCE_MOTION_HZ;
            applyImpact = true;
          }
        }
        if (applyImpact) {
          const airborneImpact = this.verticalVelocity !== 0;
          const impact = sourcePlayerCollisionDamage(
            response.collisionImpulse,
            airborneImpact,
            this.skills[17] ?? 0,
            this.random,
          );
          this.lastImpactSpeed = response.collisionImpulse;
          this.lastFallDamage = impact.damage;
          if (impact.damage > 0) {
            const previousVitality = this.currentVitality;
            this.currentVitality = Math.max(
              0,
              this.currentVitality - combatDamageForDifficulty(impact.damage, this.difficulty),
            );
            statusChanged ||= this.currentVitality !== previousVitality;
          }
          if (airborneImpact || impact.severity > 1) this.playSound?.(15, 0xc4);
        }
      } else {
        this.collisionImpactActive = false;
        this.collisionImpactElapsed = 0;
      }
      if (!response.turnsCamera) {
        this.collisionSlideYaw = undefined;
        this.collisionTurnElapsed = 0;
      } else if (this.collisionSlideYaw !== slideYaw) {
        this.collisionSlideYaw = slideYaw;
        this.collisionTurnElapsed = 0;
        this.yaw = sourceCollisionCameraYawStep(this.yaw, slideYaw);
      } else {
        this.collisionTurnElapsed += delta;
        while (this.collisionTurnElapsed >= 1 / SOURCE_MOTION_HZ) {
          this.collisionTurnElapsed -= 1 / SOURCE_MOTION_HZ;
          this.yaw = sourceCollisionCameraYawStep(this.yaw, slideYaw);
        }
      }
    } else {
      this.collisionSlideYaw = undefined;
      this.collisionTurnElapsed = 0;
      this.collisionImpactActive = false;
      this.collisionImpactElapsed = 0;
    }
    const currentBaseHeight = this.camera.position.y - EYE_HEIGHT;
    const floor = this.floorAt(
      this.camera.position.x,
      -this.camera.position.z,
      currentBaseHeight + SOURCE_PLAYER_STEP_HEIGHT,
    );
    if (floor !== undefined) {
      const baseHeight = this.camera.position.y - EYE_HEIGHT;
      this.grounded = baseHeight <= floor + 0.01 && this.verticalVelocity <= 0;
      if (flying) {
        const verticalInput = Number(this.input.has("KeyE")) - Number(this.input.has("KeyQ"));
        if (verticalInput === 0) {
          this.flightDampingElapsed += delta;
          while (this.flightDampingElapsed >= 1 / SOURCE_MOTION_HZ) {
            this.flightDampingElapsed -= 1 / SOURCE_MOTION_HZ;
            this.verticalVelocity = sourceFlightVerticalVelocityStep(this.verticalVelocity);
          }
        } else {
          this.flightDampingElapsed = 0;
          this.verticalVelocity = sourceFlightCommandVerticalVelocity(verticalInput);
        }
        const desiredBase = this.camera.position.y - EYE_HEIGHT + this.verticalVelocity * delta;
        const collisionBase = this.dynamicVerticalCollisionTest?.(
          this.camera.position.x,
          -this.camera.position.z,
          this.camera.position.y - EYE_HEIGHT,
          desiredBase,
          PLAYER_RADIUS,
        ) ?? desiredBase;
        this.camera.position.y = THREE.MathUtils.clamp(
          collisionBase + EYE_HEIGHT,
          floor + EYE_HEIGHT,
          sourcePlayerMaximumBaseHeight() + EYE_HEIGHT,
        );
        if (
          collisionBase < desiredBase ||
          this.camera.position.y <= floor + EYE_HEIGHT ||
          this.camera.position.y >= sourcePlayerMaximumBaseHeight() + EYE_HEIGHT
        ) {
          const response = sourceVerticalCollisionResponse(
            this.verticalVelocity,
            this.planarMomentum,
          );
          this.verticalVelocity = response.verticalVelocity;
          this.planarMomentum = response.planarMomentum;
        }
        this.grounded = this.camera.position.y <= floor + EYE_HEIGHT + 0.01;
      } else if (this.grounded) {
        this.flightDampingElapsed = 0;
        this.slowFallMomentumElapsed = 0;
        this.camera.position.y = floor + EYE_HEIGHT;
        this.verticalVelocity = 0;
        if (jumpRequested) {
          this.verticalVelocity = sourceJumpVerticalVelocity(floor);
          this.grounded = false;
          this.airbornePeak = floor;
        }
      }
      if (!this.grounded && !flying) {
        this.flightDampingElapsed = 0;
        const gravity = this.equipmentEffects.leap || this.spellEffects.has("leap")
          ? GRAVITY * 0.5
          : GRAVITY;
        this.verticalVelocity -= gravity * delta;
        if (slowFalling) {
          const slowFall = sourceSlowFallMotion(this.verticalVelocity, this.planarMomentum);
          this.verticalVelocity = slowFall.verticalVelocity;
          if (slowFall.terminal) {
            this.slowFallMomentumElapsed += delta;
            while (this.slowFallMomentumElapsed >= 1 / SOURCE_MOTION_HZ) {
              this.slowFallMomentumElapsed -= 1 / SOURCE_MOTION_HZ;
              this.planarMomentum = sourceSlowFallMotion(
                this.verticalVelocity,
                this.planarMomentum,
              ).planarMomentum;
            }
          } else {
            this.slowFallMomentumElapsed = 0;
          }
        } else {
          this.slowFallMomentumElapsed = 0;
        }
        let nextBase = this.camera.position.y - EYE_HEIGHT + this.verticalVelocity * delta;
        if (this.verticalVelocity > 0) {
          const collisionBase = this.dynamicVerticalCollisionTest?.(
            this.camera.position.x,
            -this.camera.position.z,
            this.camera.position.y - EYE_HEIGHT,
            nextBase,
            PLAYER_RADIUS,
          ) ?? nextBase;
          if (collisionBase < nextBase) {
            const response = sourceVerticalCollisionResponse(
              this.verticalVelocity,
              this.planarMomentum,
            );
            this.verticalVelocity = response.verticalVelocity;
            this.planarMomentum = response.planarMomentum;
          }
          nextBase = collisionBase;
        }
        const maximumBase = sourcePlayerMaximumBaseHeight(Math.round(PLAYER_HEIGHT / HEIGHT_SCALE));
        if (nextBase > maximumBase) {
          nextBase = maximumBase;
          const response = sourceVerticalCollisionResponse(
            this.verticalVelocity,
            this.planarMomentum,
          );
          this.verticalVelocity = response.verticalVelocity;
          this.planarMomentum = response.planarMomentum;
        }
        if (nextBase <= floor) {
          const impactSpeed = Math.max(0, -this.verticalVelocity);
          const response = sourceVerticalCollisionResponse(
            this.verticalVelocity,
            this.planarMomentum,
          );
          this.lastImpactSpeed = impactSpeed;
          this.lastFallDamage = 0;
          this.camera.position.y = floor + EYE_HEIGHT;
          this.verticalVelocity = response.verticalVelocity;
          this.planarMomentum = response.planarMomentum;
          this.grounded = response.verticalVelocity === 0;
          if (!standingInWater) {
            const damage = sourcePlayerFallDamage(impactSpeed, this.skills[17] ?? 0);
            this.lastFallDamage = damage;
            if (damage > 0) {
              const previousVitality = this.currentVitality;
              this.currentVitality = Math.max(
                0,
                this.currentVitality - combatDamageForDifficulty(damage, this.difficulty),
              );
              statusChanged ||= this.currentVitality !== previousVitality;
            }
          }
        } else {
          this.camera.position.y = nextBase + EYE_HEIGHT;
          this.airbornePeak = Math.max(this.airbornePeak, nextBase);
        }
      }
      this.jumpWasDown = jumpDown;
      if (!wasGrounded && this.grounded && this.airbornePeak - floor > 1) {
        this.playSound?.(15, 0xc4);
      }
    }
    if (currentTile?.isLava && !this.standingOnBridge && this.grounded) {
      this.lavaDamageElapsed += deltaSeconds;
      while (this.lavaDamageElapsed >= SOURCE_GAME_OBJECT_TICK_SECONDS) {
        this.lavaDamageElapsed -= SOURCE_GAME_OBJECT_TICK_SECONDS;
        const damage = sourceLavaContactDamage(
          this.equipmentEffects.dragonSkinBoots,
          this.equipmentEffects.damageScaleFlags,
          this.spellEffects,
          this.random,
        );
        if (damage === 0) continue;
        const previousVitality = this.currentVitality;
        this.currentVitality = Math.max(0, this.currentVitality - damage);
        statusChanged ||= this.currentVitality !== previousVitality;
      }
    } else {
      this.lavaDamageElapsed = 0;
    }
    const moved = Math.hypot(this.camera.position.x - previousX, this.camera.position.z - previousZ) > 1e-5;
    this.moving = moved;
    const occupiedTile = tileAt(
      this.level,
      Math.floor(this.camera.position.x),
      Math.floor(-this.camera.position.z),
    );
    for (const soundId of this.footstepCadence.update(
      deltaSeconds,
      moved,
      this.grounded,
      sourcePlayerTerrainState(
        occupiedTile?.isWater ?? false,
        occupiedTile?.isLava ?? false,
        this.standingOnBridge,
        waterWalking,
      ) === "water",
    )) {
      this.playSound?.(soundId, soundId === 0 ? 0 : 0x10);
    }
    const occupiedWaterDepth = waterWalking
      ? "none"
      : sourceWaterDepth(
        this.level,
        this.camera.position.x,
        -this.camera.position.z,
        this.standingOnBridge,
      );
    if (occupiedWaterDepth !== "none") {
      if (!this.swimming || occupiedWaterDepth !== this.waterDepth) {
        this.swimming = true;
        this.swimCounter = occupiedWaterDepth === "deep" ? 0x60 : 0x10;
      }
      this.waterDepth = occupiedWaterDepth;
    } else {
      this.swimming = false;
      this.waterDepth = "none";
      this.swimCounter = 0;
    }
    const swimmingBob = this.swimCounter > 0x50
      ? sourceDeepSwimmingCameraBob(
        this.swimCounter,
        Math.floor(this.elapsedGameSeconds * SOURCE_PIT_HZ),
        moved ? SOURCE_SWIMMING_FORWARD_SPEED : 0,
        SOURCE_SWIMMING_FORWARD_SPEED,
        this.random,
      )
      : undefined;
    if (this.swimming) {
      this.cameraViewHeightOffset = swimmingBob?.heightOffset ?? sourceSwimmingCameraOffset(this.swimCounter);
      this.camera.position.y += this.cameraViewHeightOffset;
    }
    this.camera.rotation.set(
      this.pitch + (swimmingBob?.pitch ?? 0),
      this.yaw + (swimmingBob?.yaw ?? 0),
      swimmingBob?.roll ?? 0,
    );
    this.cameraViewAngularOffset = swimmingBob !== undefined;
    if (this.screenShakeRemaining > 0) {
      this.screenShakeRemaining = Math.max(0, this.screenShakeRemaining - deltaSeconds);
      const strength = Math.min(8, Math.ceil(this.screenShakeRemaining * 60) / 10);
      this.camera.rotation.y += strength * (this.random() * 256 - 128) / 8192;
      this.camera.rotation.x += strength * (this.random() * 128 - 64) / 8192;
      this.camera.rotation.z += strength * (this.random() * 512 - 256) / 8192;
      this.cameraViewAngularOffset = true;
    }
    return statusChanged;
  }

  private clearCameraViewHeightOffset(): void {
    if (this.cameraViewHeightOffset !== 0) {
      this.camera.position.y -= this.cameraViewHeightOffset;
      this.cameraViewHeightOffset = 0;
    }
    if (this.cameraViewAngularOffset) {
      this.camera.rotation.set(this.pitch, this.yaw, 0);
      this.cameraViewAngularOffset = false;
    }
  }

  private tryMove(dx: number, dz: number): boolean {
    if (dx === 0 && dz === 0) return true;
    const steps = sourceCollisionSubstepCount(dx, dz);
    const stepX = dx / steps;
    const stepZ = dz / steps;
    for (let step = 0; step < steps; step += 1) {
      if (!this.tryMoveStep(stepX, stepZ)) return false;
    }
    return true;
  }

  private diagonalCollisionSlideYawAt(
    worldX: number,
    mapY: number,
    worldDeltaX: number,
    mapDeltaY: number,
  ): number | undefined {
    for (const [offsetX, offsetY] of sourcePlayerCollisionProbeOffsets()) {
      const probeX = worldX + offsetX;
      const probeY = mapY + offsetY;
      const tileX = Math.floor(probeX);
      const tileY = Math.floor(probeY);
      const tile = tileAt(this.level, tileX, tileY);
      if (!tile || isPointOpen(tile, probeX - tileX, probeY - tileY)) continue;
      const slideYaw = sourceDiagonalCollisionSlideYaw(tile.type, worldDeltaX, mapDeltaY);
      if (slideYaw !== undefined) return slideYaw;
    }
    return undefined;
  }

  private tryMoveStep(dx: number, dz: number): boolean {
    const nextX = this.camera.position.x + dx;
    const nextY = -this.camera.position.z - dz;
    const currentFloor = this.camera.position.y - EYE_HEIGHT;
    for (const [offsetX, offsetY] of sourcePlayerCollisionProbeOffsets()) {
      const probeX = nextX + offsetX;
      const probeY = nextY + offsetY;
      const nextFloor = this.floorAt(
        probeX,
        probeY,
        currentFloor + SOURCE_PLAYER_STEP_HEIGHT,
        false,
      );
      if (nextFloor === undefined || nextFloor - currentFloor > SOURCE_PLAYER_STEP_HEIGHT) return false;
    }
    const centerFloor = this.floorAt(nextX, nextY, currentFloor + SOURCE_PLAYER_STEP_HEIGHT);
    if (
      centerFloor === undefined ||
      (this.dynamicCollisionTest && !this.dynamicCollisionTest(
        nextX,
        nextY,
        Math.max(currentFloor, centerFloor),
        PLAYER_RADIUS,
      ))
    ) return false;
    this.camera.position.x = nextX;
    this.camera.position.z += dz;
    if (centerFloor > currentFloor) this.camera.position.y = centerFloor + EYE_HEIGHT;
    return true;
  }

  private floorAt(
    worldX: number,
    worldY: number,
    maximumSurfaceHeight = Number.POSITIVE_INFINITY,
    includeDynamicSurfaces = true,
  ): number | undefined {
    const tileX = Math.floor(worldX);
    const tileY = Math.floor(worldY);
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile || !isPointOpen(tile, worldX - tileX, worldY - tileY)) return undefined;
    const terrainHeight = floorHeightAt(tile, worldX - tileX, worldY - tileY) * HEIGHT_SCALE;
    if (!includeDynamicSurfaces) return terrainHeight;
    return this.dynamicSurfaceTest?.(
      worldX,
      worldY,
      terrainHeight,
      maximumSurfaceHeight,
      PLAYER_RADIUS,
    ).height ?? terrainHeight;
  }

  private findSpawn(): { x: number; y: number; height: number } {
    const source = sourceNewGamePose();
    const preferredX = Math.floor(source.worldX);
    const preferredY = Math.floor(source.mapY);
    const initialTile = tileAt(this.level, preferredX, preferredY);
    if (initialTile && isPointOpen(initialTile, source.worldX % 1, source.mapY % 1)) {
      return { x: source.worldX, y: source.mapY, height: source.height };
    }

    for (let radius = 0; radius < MAP_SIZE; radius += 1) {
      for (let y = Math.max(0, preferredY - radius); y <= Math.min(MAP_SIZE - 1, preferredY + radius); y += 1) {
        for (let x = Math.max(0, preferredX - radius); x <= Math.min(MAP_SIZE - 1, preferredX + radius); x += 1) {
          const tile = tileAt(this.level, x, y)!;
          if (tile.type === TileType.Open || tile.type >= TileType.SlopeN) {
            return { x: x + 0.5, y: y + 0.5, height: tile.floorHeight * HEIGHT_SCALE };
          }
        }
      }
    }
    throw new Error("Level has no open tile for the player spawn");
  }
}
