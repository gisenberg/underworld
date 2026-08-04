import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { emptySourceEquipmentEffects } from "./enchantment";
import { sourceRendererProjectionFocal } from "./rendering";
import {
  combatDamageForDifficulty,
  configureSourceCameraProjection,
  levelForExperience,
  maximumManaForSkill,
  maximumVitalityForLevel,
  sourceManaBoostAmount,
  sourceBedrollSleep,
  sourceConversationGameTime,
  sourceElapsedSecondsForSleepHours,
  sourceElapsedSecondsFromGameClock,
  sourceGameClockFromElapsedSeconds,
  sourceMinuteManaRecovery,
  sourceCombatPoisonStrength,
  sourceEquipmentStatusTick,
  sourceEtherealVoidVitality,
  sourcePoisonStatusTick,
  SOURCE_CAMERA_FOCAL_X,
  SOURCE_CAMERA_FOCAL_Y,
  sourcePlayerFallDamage,
  sourcePlayerCommandMotion,
  sourceCollisionSubstepCount,
  sourcePlayerCollisionStopsFrame,
  sourceCollisionAxisOrder,
  sourceCollisionSlideYaw,
  sourcePerpendicularCollisionSlideYaw,
  sourceDiagonalCollisionSlideYaw,
  sourceCollisionCameraYawStep,
  sourceCollisionMotionResponse,
  sourcePlayerCollisionDamage,
  sourcePlayerCollisionProbeOffsets,
  sourcePlayerMomentumAcceleration,
  sourcePlayerQuietnessStep,
  sourcePlayerMaximumBaseHeight,
  SOURCE_PLAYER_EYE_HEIGHT,
  SOURCE_PLAYER_STEP_HEIGHT,
  sourceNewGamePose,
  sourcePlayerDamageAfterResistance,
  sourceRoamingSightView,
  sourceQuakeVerticalVelocity,
  sourceSilverTreeResurrection,
  sourcePeriodicStatusTick,
  sourcePositiveNutrition,
  sourceAlcoholConsumption,
  sourceAlcoholSleepSurfaceDamage,
  sourceMushroomConsumption,
  sourcePoisonMushroomStrength,
  sourceTybalManaTransition,
  sourceWaterCurrent,
  sourceWaterDepth,
  sourceDeepSwimmingCameraBob,
  sourcePlayerProjectileCameraAdjustment,
  sourcePlayerTerrainState,
  sourceLavaContactDamage,
  sourceLookPitchRaw,
  SOURCE_GAME_OBJECT_TICK_SECONDS,
  SOURCE_INITIAL_GAME_CLOCK,
  SOURCE_PLAYER_STATUS_TICK_SECONDS,
  sourceStandingLongJumpMomentum,
  sourceSlowFallMotion,
  sourceJumpVerticalVelocity,
  sourceFlightCommandVerticalVelocity,
  sourceAirMotionSpeedMultiplier,
  sourceFlightVerticalVelocityStep,
  sourceVerticalCollisionResponse,
  sourceSwimmingCameraOffset,
  sourceTurnRadiansPerSecond,
  sourceViewportMouseMotion,
  swimmingExhaustionStep,
  terrainMovementMultiplier,
  UwFootstepCadence,
} from "./player";
import { TileType, type Level } from "./formats";

describe("UW1 character progression", () => {
  it("uses the executable's raw new-game clock and conversation-time divisors", () => {
    expect(sourceGameClockFromElapsedSeconds(0)).toBe(SOURCE_INITIAL_GAME_CLOCK);
    expect(sourceGameClockFromElapsedSeconds(1)).toBe(SOURCE_INITIAL_GAME_CLOCK + 0x400);
    expect(sourceElapsedSecondsFromGameClock(SOURCE_INITIAL_GAME_CLOCK + 0x401)).toBe(1 + 1 / 0x400);
    expect(sourceConversationGameTime(0)).toEqual({ time: 1144, minutes: 1144, days: 0 });
    expect(sourceConversationGameTime((0x1502e80 - SOURCE_INITIAL_GAME_CLOCK) / 0x400)).toEqual({
      time: 1440,
      minutes: 0,
      days: 1,
    });
    expect(sourceElapsedSecondsForSleepHours(1)).toBe(900);
  });

  it("uses the executable's live 172 by 112 viewport projection", () => {
    const camera = new THREE.PerspectiveCamera();
    configureSourceCameraProjection(camera, 172, 112);
    const forward = new THREE.Vector3(0, 0, -1).project(camera);
    const unitRight = new THREE.Vector3(1, 0, -1).project(camera);
    const unitUp = new THREE.Vector3(0, 1, -1).project(camera);
    const focal = sourceRendererProjectionFocal(SOURCE_CAMERA_FOCAL_X, SOURCE_CAMERA_FOCAL_Y);
    expect(SOURCE_CAMERA_FOCAL_X).toBe(0x56);
    expect(SOURCE_CAMERA_FOCAL_Y).toBe(0x38);
    expect(focal.x).toBeCloseTo(88.91070571291407, 12);
    expect(focal.y).toBeCloseTo(36.70267242758841, 12);
    expect(camera.fov).toBeCloseTo(113.5147388);
    expect((1 - forward.y) * 112 / 2).toBeCloseTo(56);
    expect(unitRight.x * 172 / 2).toBeCloseTo(focal.x);
    expect((unitUp.y - forward.y) * 112 / 2).toBeCloseTo(focal.y);
  });

  it("uses the exact untouched native new-game position and heading", () => {
    expect(sourceNewGamePose()).toEqual({
      worldX: 32.5,
      mapY: 2.5,
      height: 3,
      yaw: 0,
    });
  });

  it("uses the source fixed-point player eye offset", () => {
    expect(SOURCE_PLAYER_EYE_HEIGHT).toBe(0xa4 / 0x100);
  });

  it("uses the source detached Roaming Sight camera height and pitch", () => {
    expect(sourceRoamingSightView(12.5, 24.5, 1)).toEqual({
      worldX: 12.5,
      mapY: 24.5,
      height: 4.34375,
      yaw: 1,
      pitch: -0x400 / 0x7fff * Math.PI,
    });
  });

  it("converts impact speed through the source fixed-point fall and Acrobat formula", () => {
    expect(sourcePlayerFallDamage(3.4, 0, () => 0)).toBe(0);
    expect(sourcePlayerFallDamage(5, 0, () => 0)).toBe(4);
    expect(sourcePlayerFallDamage(10, 15, () => 0.999)).toBe(4);
    expect(sourcePlayerFallDamage(10, 30, () => 0.999)).toBe(0);
  });

  it("converts source quake pitch into controller vertical velocity", () => {
    expect(sourceQuakeVerticalVelocity(0)).toBe(0);
    expect(sourceQuakeVerticalVelocity(33)).toBeCloseTo(Math.trunc(33 * 0x2f / 4) * 3.4 / 0x263);
  });

  it("caps Slow Fall descent and damps airborne and flight momentum at source values", () => {
    const terminal = -94 * 3.4 / 0x263;
    expect(sourceSlowFallMotion(-0.1, 1)).toEqual({
      verticalVelocity: -0.1,
      planarMomentum: 1,
      terminal: false,
    });
    expect(sourceSlowFallMotion(-2, 1)).toEqual({
      verticalVelocity: terminal,
      planarMomentum: 0.5,
      terminal: true,
    });
    expect(sourceSlowFallMotion(-2, 0.01).planarMomentum).toBe(0);
    expect(sourceFlightVerticalVelocityStep(0x263 * 3.4 / 0x263)).toBeCloseTo(
      Math.trunc(0x263 * 4 / 5) * 3.4 / 0x263,
    );
    expect(sourceFlightVerticalVelocityStep(10 * 3.4 / 0x263)).toBe(0);
  });

  it("applies the source player elasticity to floor and ceiling collisions", () => {
    const hardLanding = sourceVerticalCollisionResponse(-3.4, 2.4);
    expect(hardLanding.verticalVelocity).toBeCloseTo(200 / 0x263 * 3.4);
    expect(hardLanding.planarMomentum).toBeCloseTo(627 / 0x3ac * 2.4);
    expect(hardLanding.impactAccumulator).toBe(400);
    expect(sourceVerticalCollisionResponse(-1, 0).verticalVelocity).toBe(0);
    expect(sourceVerticalCollisionResponse(3.4, 0).verticalVelocity).toBeCloseTo(-200 / 0x263 * 3.4);
  });

  it("uses the source absolute-height jump reduction and flight command pitches", () => {
    expect(sourceJumpVerticalVelocity(0x280 / 0x100)).toBeCloseTo(3.4);
    expect(sourceJumpVerticalVelocity(0x281 / 0x100)).toBeCloseTo(
      Math.trunc(0x263 * 5 / 6) * 3.4 / 0x263,
    );
    expect(sourceJumpVerticalVelocity(0x2c1 / 0x100)).toBeCloseTo(
      Math.trunc(Math.trunc(0x263 * 5 / 6) * 2 / 3) * 3.4 / 0x263,
    );
    expect(sourceFlightCommandVerticalVelocity(1)).toBeCloseTo(0x8d * 3.4 / 0x263);
    expect(sourceFlightCommandVerticalVelocity(-1)).toBeCloseTo(-0x8d * 3.4 / 0x263);
    expect(sourceFlightCommandVerticalVelocity(0)).toBe(0);
    expect(sourceAirMotionSpeedMultiplier(true, false, false)).toBe(0.1);
    expect(sourceAirMotionSpeedMultiplier(false, true, false)).toBe(0.7);
    expect(sourceAirMotionSpeedMultiplier(false, false, true)).toBe(0.2);
    expect(sourceAirMotionSpeedMultiplier(false, false, false)).toBe(1);
  });

  it("uses the sixteen 600-point experience bands and the 9600 cap", () => {
    expect(levelForExperience(50)).toBe(1);
    expect(levelForExperience(600)).toBe(1);
    expect(levelForExperience(601)).toBe(2);
    expect(levelForExperience(9000)).toBe(15);
    expect(levelForExperience(9600)).toBe(16);
    expect(levelForExperience(99_999)).toBe(16);
  });

  it("derives vitality and mana maxima from level and attributes", () => {
    expect(maximumVitalityForLevel(20, 1)).toBe(34);
    expect(maximumVitalityForLevel(20, 2)).toBe(38);
    expect(maximumManaForSkill(12, 0)).toBe(1);
    expect(maximumManaForSkill(16, 8)).toBe(18);
  });

  it("drains and restores mana for Tybal's orb level transitions", () => {
    const entered = sourceTybalManaTransition({
      mana: 14,
      maximumMana: 20,
      backupMana: 0,
      suppressed: false,
    }, "enter");
    expect(entered).toEqual({ mana: 0, maximumMana: 0, backupMana: 20, suppressed: true });
    expect(sourceTybalManaTransition(entered, "enter")).toEqual(entered);
    expect(sourceTybalManaTransition(entered, "exit")).toEqual({
      mana: 5,
      maximumMana: 20,
      backupMana: 20,
      suppressed: false,
    });
    expect(sourceTybalManaTransition(entered, "destroy")).toEqual({
      mana: 20,
      maximumMana: 20,
      backupMana: 20,
      suppressed: false,
    });
  });

  it("uses the source tiered Ethereal Void vitality drain without killing the player", () => {
    expect(sourceEtherealVoidVitality(101, () => 0.999)).toBe(96);
    expect(sourceEtherealVoidVitality(51, () => 0.999)).toBe(48);
    const rolls = [0, 0.999];
    expect(sourceEtherealVoidVitality(21, () => rolls.shift() ?? 0)).toBe(19);
    expect(sourceEtherealVoidVitality(20, () => 0)).toBe(19);
    expect(sourceEtherealVoidVitality(1, () => 0)).toBe(1);
  });

  it("applies fixed water and source lava movement rates", () => {
    expect(terrainMovementMultiplier(false, false, 0)).toBe(1);
    expect(terrainMovementMultiplier(true, false, 0)).toBe(0.3);
    expect(terrainMovementMultiplier(true, false, 15)).toBe(0.3);
    expect(terrainMovementMultiplier(true, false, 30)).toBe(0.3);
    expect(terrainMovementMultiplier(false, true, 30)).toBe(0.5);
  });

  it("treats bridges and Water Walk as grounded tile state over water", () => {
    expect(sourcePlayerTerrainState(true, false, false, false)).toBe("water");
    expect(sourcePlayerTerrainState(true, false, true, false)).toBe("ground");
    expect(sourcePlayerTerrainState(true, false, false, true)).toBe("ground");
    expect(sourcePlayerTerrainState(false, true, false, true)).toBe("lava");
  });

  it("uses the source lava contact cadence, one-in-five roll, and fire protections", () => {
    expect(SOURCE_GAME_OBJECT_TICK_SECONDS).toBeCloseTo(0.097659, 6);
    expect(sourceLavaContactDamage(false, 0, new Set(), () => 0)).toBe(1);
    expect(sourceLavaContactDamage(false, 0, new Set(), () => 0.2)).toBe(0);
    expect(sourceLavaContactDamage(true, 0, new Set(), () => 0)).toBe(0);
    expect(sourceLavaContactDamage(false, 0x08, new Set(), () => 0)).toBe(0);
    expect(sourceLavaContactDamage(false, 0, new Set(["resist-fire"]), () => 0)).toBe(0);
  });

  it("uses the source forward, backward, strafe, and encumbrance momentum ratios", () => {
    expect(sourcePlayerCommandMotion(1, 0, 0)).toEqual({ heading: 0, speed: 2.4 });
    expect(sourcePlayerCommandMotion(-1, 0, 0)).toEqual({
      heading: -Math.PI,
      speed: 2.4 * 0xbc / 0x3ac,
    });
    expect(sourcePlayerCommandMotion(0, 1, 0)).toEqual({
      heading: -Math.PI / 2,
      speed: 2.4 * 0xeb / 0x3ac,
    });
    expect(sourcePlayerCommandMotion(1, 0, 0, 0.3, 2)?.speed).toBeCloseTo(1.44);
    expect(sourcePlayerMomentumAcceleration(0, 100)).toBeCloseTo(0x60 * 2.4 * 16 / 0x3ac);
    expect(sourcePlayerMomentumAcceleration(100, 100)).toBeCloseTo(0x30 * 2.4 * 16 / 0x3ac);
  });

  it("maps the source viewport thirds and vertical movement bands", () => {
    expect(sourceViewportMouseMotion(86, 0, 172, 112)).toEqual({
      forward: 0x73 / 0x70,
      strafe: 0,
      turn: 0,
      cursor: 1,
    });
    const upperLeft = sourceViewportMouseMotion(0, 56, 172, 112);
    expect(upperLeft).toMatchObject({
      strafe: 0,
      turn: 1,
      cursor: 7,
    });
    expect(upperLeft.forward).toBeCloseTo(0.1 * 0xc0 / 0x70);
    expect(sourceViewportMouseMotion(86, 0.6 * 112, 172, 112)).toEqual({
      forward: 0,
      strafe: 0,
      turn: 0,
      cursor: 0,
    });
    expect(sourceViewportMouseMotion(0, 0.7 * 112, 172, 112)).toEqual({
      forward: 0,
      strafe: 0,
      turn: 1,
      cursor: 5,
    });
    expect(sourceViewportMouseMotion(172, 0.7 * 112, 172, 112)).toEqual({
      forward: 0,
      strafe: 0,
      turn: -1,
      cursor: 6,
    });
    expect(sourceViewportMouseMotion(0, 0.8 * 112, 172, 112)).toEqual({
      forward: 0,
      strafe: -1,
      turn: 0,
      cursor: 3,
    });
    expect(sourceViewportMouseMotion(86, 112, 172, 112)).toEqual({
      forward: -1,
      strafe: 0,
      turn: 0,
      cursor: 2,
    });
    expect(sourceViewportMouseMotion(172, 112, 172, 112)).toEqual({
      forward: 0,
      strafe: 1,
      turn: 0,
      cursor: 4,
    });
    expect(sourceTurnRadiansPerSecond(0x80)).toBeCloseTo(
      0x80 * 0x0f * 255.9927 / 16 * Math.PI * 2 / 0x10000,
    );
  });

  it("steps native keyboard pitch and standing long-jump momentum", () => {
    expect(sourceLookPitchRaw(0, "up")).toBe(0x400);
    expect(sourceLookPitchRaw(0, "down")).toBe(-0x400);
    expect(sourceLookPitchRaw(0x0c00, "up")).toBe(0x1000);
    expect(sourceLookPitchRaw(0x1000, "up")).toBe(0x1000);
    expect(sourceLookPitchRaw(-0x1000, "down")).toBe(-0x1000);
    expect(sourceLookPitchRaw(0x800, "centre")).toBe(0);
    expect(sourceStandingLongJumpMomentum(0, 2.4)).toBe(1.2);
    expect(sourceStandingLongJumpMomentum(0.5, 2.4)).toBe(0.5);
  });

  it("substeps collision motion at half the source player radius", () => {
    expect(SOURCE_PLAYER_STEP_HEIGHT).toBe(8 / 32);
    expect(sourceCollisionSubstepCount(0, 0)).toBe(0);
    expect(sourceCollisionSubstepCount(0.125, 0)).toBe(1);
    expect(sourceCollisionSubstepCount(0.24, 0)).toBe(2);
    expect(sourceCollisionSubstepCount(0.25, 0.25)).toBe(3);
    expect(sourcePlayerCollisionStopsFrame(0.29, 1, 0, 0)).toBe(true);
    expect(sourcePlayerCollisionStopsFrame(0.3, 1, 0, 0)).toBe(false);
    expect(sourcePlayerCollisionStopsFrame(0.1, 1, 0.01, 0)).toBe(false);
    expect(sourcePlayerCollisionStopsFrame(0.1, 1, 0, 2)).toBe(false);
    expect(sourceCollisionAxisOrder(0.1, -0.2)).toEqual([[0, -0.2], [0.1, 0]]);
    expect(sourceCollisionAxisOrder(0.2, -0.1)).toEqual([[0.2, 0], [0, -0.1]]);
    expect(sourceCollisionAxisOrder(0.1, -0.1)).toEqual([[0, -0.1], [0.1, 0]]);
    expect(sourceCollisionSlideYaw([0.1, 0])).toBe(-Math.PI / 2);
    expect(sourceCollisionSlideYaw([-0.1, 0])).toBe(Math.PI / 2);
    expect(sourceCollisionSlideYaw([0, -0.1])).toBe(0);
    expect(sourceCollisionSlideYaw([0, 0.1])).toBe(Math.PI);
    expect(sourcePerpendicularCollisionSlideYaw([0.1, 0])).toBe(0);
    expect(sourcePerpendicularCollisionSlideYaw([0, -0.1])).toBe(-Math.PI / 2);
    expect(sourceDiagonalCollisionSlideYaw(TileType.DiagonalSE, 1, 1)).toBe(-Math.PI / 4);
    expect(sourceDiagonalCollisionSlideYaw(TileType.DiagonalNW, -1, -1)).toBe(3 * Math.PI / 4);
    expect(sourceDiagonalCollisionSlideYaw(TileType.DiagonalSW, 1, -1)).toBe(-3 * Math.PI / 4);
    expect(sourceDiagonalCollisionSlideYaw(TileType.DiagonalNE, -1, 1)).toBe(Math.PI / 4);
    expect(sourceDiagonalCollisionSlideYaw(TileType.Open, 1, 1)).toBeUndefined();
    expect(sourceCollisionCameraYawStep(0, -Math.PI / 2)).toBeCloseTo(
      -0x400 * Math.PI / 0x7fff,
    );
    expect(sourceCollisionCameraYawStep(-Math.PI / 2 + 0.01, -Math.PI / 2)).toBeCloseTo(-Math.PI / 2);
    expect(sourceCollisionMotionResponse(-Math.PI / 4, -Math.PI / 2, 2.4, true)).toEqual({
      motionYaw: -Math.PI / 2,
      momentum: 2.4,
      collisionImpulse: 0,
      turnsCamera: true,
    });
    const perpendicularBounce = sourceCollisionMotionResponse(0, Math.PI / 2, 2.4, false);
    expect(perpendicularBounce.motionYaw).toBe(Math.PI);
    expect(perpendicularBounce.momentum).toBeCloseTo(313 / 0x3ac * 2.4);
    expect(perpendicularBounce.collisionImpulse).toBeCloseTo(626 / 0x3ac * 2.4);
    expect(perpendicularBounce.turnsCamera).toBe(false);
    const glancingBounce = sourceCollisionMotionResponse(-Math.PI / 4, -Math.PI / 2, 2.4, false);
    expect(glancingBounce.motionYaw).toBeCloseTo(-7 * Math.PI / 12);
    expect(glancingBounce.momentum).toBeCloseTo(313 / 0x3ac * 2.4);
    expect(glancingBounce.collisionImpulse).toBeCloseTo(626 / 0x3ac * 2.4);
    expect(glancingBounce.turnsCamera).toBe(false);
    expect(sourceCollisionMotionResponse(0, Math.PI / 2, 2.4, true)).toEqual({
      motionYaw: 0,
      momentum: 2.4,
      collisionImpulse: 2.4,
      turnsCamera: false,
    });
    expect(sourcePlayerCollisionDamage(2.4, false, 0, () => 0)).toEqual({
      severity: 3,
      damage: 0,
    });
    expect(sourcePlayerCollisionDamage(4.8, false, 0, () => 0)).toEqual({
      severity: 7,
      damage: 7,
    });
    expect(sourcePlayerCollisionDamage(1.6, true, 0, () => 0)).toEqual({
      severity: 4,
      damage: 4,
    });
  });

  it("uses the source square player bounds for all four terrain probes", () => {
    const probes = sourcePlayerCollisionProbeOffsets();
    expect(probes).toEqual([
      [-0.25, -0.25],
      [0.25, -0.25],
      [0.25, 0.25],
      [-0.25, 0.25],
    ]);
  });

  it("applies louder quietness immediately and fades it on each eighth motion tick", () => {
    expect(sourcePlayerQuietnessStep(4, 12, 3)).toBe(12);
    expect(sourcePlayerQuietnessStep(12, 4, 0)).toBe(11);
    expect(sourcePlayerQuietnessStep(12, 4, 1)).toBe(12);
    expect(sourcePlayerQuietnessStep(0, 0, 0)).toBe(0);
    expect(sourcePlayerQuietnessStep(18, -2, 0)).toBe(14);
  });

  it("keeps the decoded player body beneath the native dungeon ceiling", () => {
    expect(sourcePlayerMaximumBaseHeight()).toBe(105 / 32);
    expect(sourcePlayerMaximumBaseHeight(32)).toBe(3);
  });

  it("distinguishes source-radius shallow water at dry edges from deep water", () => {
    const level: Level = {
      index: 0,
      tiles: Array.from({ length: 64 * 64 }, () => ({
        type: TileType.Open,
        floorHeight: 0,
        wallTexture: 0,
        floorTexture: 0,
        ceilingTexture: 0,
        objectList: 0,
        magicDisabled: false,
        doorPresent: false,
        specialLight: false,
        terrainType: 0,
        isWater: true,
        isLava: false,
      })),
      objects: [],
      objectTable: new Array(0x400),
      wallTextureMap: [],
      floorTextureMap: [],
      doorTextureMap: [],
      automap: new Uint8Array(64 * 64),
      mapNotes: [],
    };
    expect(sourceWaterDepth(level, 10.5, 10.5)).toBe("deep");
    level.tiles[10 * 64 + 9]!.isWater = false;
    expect(sourceWaterDepth(level, 10.1, 10.5)).toBe("shallow");
    expect(sourceWaterDepth(level, 10.5, 10.5)).toBe("deep");
    expect(sourceWaterDepth(level, 10.1, 10.5, true)).toBe("none");
    expect(sourceSwimmingCameraOffset(0x10)).toBe(-0.015625);
    expect(sourceSwimmingCameraOffset(0x60)).toBe(-0.09375);
    expect(sourcePlayerProjectileCameraAdjustment(0, 0x17)).toBe(0);
    expect(sourcePlayerProjectileCameraAdjustment(0x10, 0x17)).toBe(0.015625);
    expect(sourcePlayerProjectileCameraAdjustment(0x60, 0x17)).toBe(-0.15625);
  });

  it("reproduces the source deep-swimming camera waveform and angular scales", () => {
    const moving = sourceDeepSwimmingCameraBob(0x60, 0, 282, 282, () => 0);
    expect(moving.momentumScale).toBe(5);
    expect(moving.heightOffset).toBe(-116 / 1024);
    expect(moving.yaw).toBeCloseTo(320 / 0x7fff * Math.PI);
    expect(moving.pitch).toBeCloseTo(-320 / 0x7fff * Math.PI);
    expect(moving.roll).toBeCloseTo(1280 / 0x7fff * Math.PI);

    const stationary = sourceDeepSwimmingCameraBob(0x60, 0x80, 0, 282, () => 0);
    expect(stationary.momentumScale).toBe(1);
    expect(stationary.heightOffset).toBe(-92 / 1024);
    expect(stationary.roll).toBeCloseTo(256 / 0x7fff * Math.PI);
  });

  it("maps the four source UW1 water-current terrain records", () => {
    expect(sourceWaterCurrent(72)).toEqual({ worldXPerSecond: 0, mapYPerSecond: 0.5 });
    expect(sourceWaterCurrent(80)).toEqual({ worldXPerSecond: 0, mapYPerSecond: -0.5 });
    expect(sourceWaterCurrent(88)).toEqual({ worldXPerSecond: -0.5, mapYPerSecond: 0 });
    expect(sourceWaterCurrent(96)).toEqual({ worldXPerSecond: 0.5, mapYPerSecond: 0 });
    expect(sourceWaterCurrent(0x10)).toEqual({ worldXPerSecond: 0, mapYPerSecond: 0 });
  });

  it("uses the source mana-potion factor and four-value random term", () => {
    expect(sourceManaBoostAmount(32, 3, 0)).toBe(7);
    expect(sourceManaBoostAmount(32, 3, 0.999)).toBe(13);
    expect(sourceManaBoostAmount(32, 9, 0)).toBe(19);
  });

  it("ticks equipped regeneration and curse damage on the source twenty-second update", () => {
    const effects = emptySourceEquipmentEffects();
    effects.healthRegeneration = true;
    effects.manaRegeneration = true;
    expect(sourceEquipmentStatusTick(12, 20, 4, 10, effects)).toEqual({ vitality: 13, mana: 5 });

    effects.curseDice.push(2);
    expect(sourceEquipmentStatusTick(6, 20, 4, 10, effects, () => 0)).toEqual({ vitality: 5, mana: 5 });
    expect(sourceEquipmentStatusTick(3, 20, 10, 10, effects, () => 0.999)).toEqual({ vitality: 3, mana: 10 });
  });

  it("applies and decays poison strength once per source minute", () => {
    expect(sourcePoisonStatusTick(20, 5, false)).toEqual({ vitality: 15, poisonStrength: 4 });
    expect(sourcePoisonStatusTick(3, 5, false)).toEqual({ vitality: 0, poisonStrength: 4 });
    expect(sourcePoisonStatusTick(20, 5, true)).toEqual({ vitality: 20, poisonStrength: 4 });
    expect(sourcePoisonStatusTick(20, 0, false)).toEqual({ vitality: 20, poisonStrength: 0 });
    expect(sourceCombatPoisonStrength(0, 5, 0, () => 0)).toBe(0);
    expect(sourceCombatPoisonStrength(0, 5, 0, () => 0.1)).toBe(5);
    expect(sourceCombatPoisonStrength(7, 5, 0, () => 0.9)).toBe(7);
  });

  it("runs mana every three status updates and the periodic state change every twenty-four", () => {
    expect(SOURCE_PLAYER_STATUS_TICK_SECONDS).toBe(21);
    expect(sourceMinuteManaRecovery(3, 10, 0, () => 0)).toBe(3);
    expect(sourceMinuteManaRecovery(3, 10, 30, () => 0)).toBe(4);
    expect(sourceMinuteManaRecovery(3, 10, 30, () => 0.999)).toBe(5);
    expect(sourcePeriodicStatusTick(10, 32, 100, 48, 2, 20, () => 0)).toEqual({
      vitality: 10,
      foodLevel: 97,
      fatigue: 49,
      intoxication: 1,
      triggerCreation: true,
    });
    expect(sourcePeriodicStatusTick(10, 32, 100, 48, 2, 20, () => 0.999)).toEqual({
      vitality: 11,
      foodLevel: 94,
      fatigue: 49,
      intoxication: 1,
      triggerCreation: false,
    });
  });

  it("converts the source food-health accumulator when positive nutrition is accepted", () => {
    expect(sourcePositiveNutrition(250, 10, 20, 0x40, 5)).toEqual({
      accepted: true,
      foodLevel: 255,
      vitality: 18,
      foodHealthBonus: 0,
    });
    expect(sourcePositiveNutrition(251, 10, 20, 0x40, 5)).toEqual({
      accepted: false,
      foodLevel: 251,
      vitality: 10,
      foodHealthBonus: 0x40,
    });
  });

  it("matches source alcohol checks, mushroom mana, and mushroom poison escalation", () => {
    expect(sourceAlcoholConsumption(0, 0, -3, () => 0)).toEqual({
      intoxication: 3,
      outcome: "collapse",
    });
    expect(sourceAlcoholConsumption(10, 0, -3, () => 0)).toEqual({
      intoxication: 3,
      outcome: "shaken",
    });
    expect(sourceAlcoholConsumption(63, 60, -8, () => 0.999)).toEqual({
      intoxication: 63,
      outcome: "healed",
    });

    const mushroomRandom = [0, 0.999][Symbol.iterator]();
    expect(sourceMushroomConsumption(
      12,
      3,
      10,
      SOURCE_PLAYER_STATUS_TICK_SECONDS,
      () => mushroomRandom.next().value ?? 0,
    )).toEqual({
      mana: 5,
      hallucinationDuration: SOURCE_PLAYER_STATUS_TICK_SECONDS * 2,
    });
    expect(sourceMushroomConsumption(20, 3, 10, 0, () => 0.2)).toEqual({
      mana: 3,
      hallucinationDuration: SOURCE_PLAYER_STATUS_TICK_SECONDS,
    });
    expect([0, 3, 4, 12, 13, 15].map(sourcePoisonMushroomStrength)).toEqual([4, 4, 6, 14, 13, 15]);
  });

  it("restores source Silver Tree vitality and mana while taking one eighth of experience", () => {
    expect(sourceSilverTreeResurrection(1001, 42, 24)).toEqual({
      experience: 875,
      vitality: 42,
      mana: 19,
    });
    expect(sourceSilverTreeResurrection(7, 8, 8)).toEqual({
      experience: 6,
      vitality: 8,
      mana: 8,
    });
  });

  it("matches the source bedroll sleep hours, poison, recovery, hunger, and fatigue rules", () => {
    expect(sourceBedrollSleep({
      vitality: 10,
      maximumVitality: 32,
      mana: 0,
      maximumMana: 16,
      poisonStrength: 2,
      foodLevel: 100,
      fatigue: 6,
      intoxication: 20,
      poisonResistance: false,
    }, () => 0)).toEqual({
      vitality: 26,
      maximumVitality: 32,
      mana: 16,
      maximumMana: 16,
      poisonStrength: 0,
      foodLevel: 76,
      fatigue: 0,
      intoxication: 0,
      poisonResistance: false,
      firstHours: 2,
      secondHours: 6,
      totalHours: 8,
      foodFactor: 1,
      starved: false,
      completed: true,
    });
    const poisoned = sourceBedrollSleep({
      vitality: 10,
      maximumVitality: 32,
      mana: 0,
      maximumMana: 16,
      poisonStrength: 4,
      foodLevel: 100,
      fatigue: 6,
      intoxication: 20,
      poisonResistance: false,
    }, () => 0);
    expect(poisoned).toMatchObject({ vitality: 0, poisonStrength: 0, totalHours: 2, completed: false });

    expect(sourceBedrollSleep({
      vitality: 20,
      maximumVitality: 32,
      mana: 0,
      maximumMana: 16,
      poisonStrength: 0,
      foodLevel: 0x40,
      fatigue: 0,
      intoxication: 40,
      poisonResistance: false,
    }, () => 0)).toMatchObject({
      vitality: 23,
      mana: 8,
      foodLevel: 40,
      intoxication: 8,
      foodFactor: 0,
    });

    expect(sourceBedrollSleep({
      vitality: 20,
      maximumVitality: 32,
      mana: 0,
      maximumMana: 16,
      poisonStrength: 0,
      foodLevel: 100,
      fatigue: 0,
      intoxication: 0,
      poisonResistance: false,
      sleepMethod: 0,
    }, () => 0)).toMatchObject({ foodFactor: 0, vitality: 23, mana: 8 });

    expect(sourceBedrollSleep({
      vitality: 20,
      maximumVitality: 32,
      mana: 4,
      maximumMana: 16,
      poisonStrength: 0,
      foodLevel: 100,
      fatigue: 40,
      intoxication: 20,
      poisonResistance: false,
    }, () => 0, () => true)).toMatchObject({
      vitality: 20,
      mana: 4,
      foodLevel: 88,
      fatigue: 8,
      intoxication: 4,
      firstHours: 2,
      secondHours: 0,
      totalHours: 2,
      completed: false,
      interrupted: true,
    });

    expect(sourceBedrollSleep({
      vitality: 20,
      maximumVitality: 32,
      mana: 4,
      maximumMana: 16,
      poisonStrength: 0,
      foodLevel: 100,
      fatigue: 40,
      intoxication: 20,
      poisonResistance: false,
      sleepMethod: -2,
    }, () => 0, (_hours, vitality) => ({ vitality: vitality - 20, terminal: true }))).toMatchObject({
      vitality: 0,
      totalHours: 2,
      completed: false,
    });
  });

  it("matches raw fluid death and poison-typed void damage during alcohol sleep", () => {
    expect(sourceAlcoholSleepSurfaceDamage(100, false, false, true, false, 0, () => 0)).toEqual({
      vitality: 88,
      rawSurfaceDamage: false,
      voidDamage: 12,
    });
    expect(sourceAlcoholSleepSurfaceDamage(100, false, false, true, false, 0, () => 0.999)).toEqual({
      vitality: 38,
      rawSurfaceDamage: false,
      voidDamage: 62,
    });
    expect(sourceAlcoholSleepSurfaceDamage(100, false, false, true, false, 0x10, () => 0)).toEqual({
      vitality: 100,
      rawSurfaceDamage: false,
      voidDamage: 0,
    });
    let protectedRolls = 0;
    expect(sourceAlcoholSleepSurfaceDamage(100, false, false, true, true, 0, () => {
      protectedRolls += 1;
      return 0;
    })).toEqual({ vitality: 100, rawSurfaceDamage: false, voidDamage: 0 });
    expect(protectedRolls).toBe(0);
    expect(sourceAlcoholSleepSurfaceDamage(100, true, false, true, false, 0, () => 0)).toEqual({
      vitality: 0,
      rawSurfaceDamage: true,
      voidDamage: 12,
    });
    expect(sourceAlcoholSleepSurfaceDamage(100, false, true, false, false, 0, () => 0)).toEqual({
      vitality: 0,
      rawSurfaceDamage: true,
      voidDamage: 0,
    });
  });

  it("matches the source-status-tick swimming exhaustion and drowning checks", () => {
    const fail = swimmingExhaustionStep(0x78, 0, 400, 400, () => 0);
    expect(fail.swimCounter).toBe(0x7c);
    expect(fail.damage).toBe(2);
    const criticalSuccess = swimmingExhaustionStep(0x79, 30, 0, 400, () => 0.999);
    expect(criticalSuccess).toEqual({ swimCounter: 0x79, damage: 0 });
  });

  it("halves incoming combat damage in easy mode", () => {
    expect(combatDamageForDifficulty(9, 0)).toBe(9);
    expect(combatDamageForDifficulty(9, 1)).toBe(4);
  });

  it("combines source worn and spell damage-proof bits for incoming projectiles", () => {
    expect(sourcePlayerDamageAfterResistance(20, 8, 0, new Set(["resist-fire"]))).toBe(0);
    expect(sourcePlayerDamageAfterResistance(20, 0x40, 0, new Set(["missile-protection"]))).toBe(0);
    expect(sourcePlayerDamageAfterResistance(20, 8, 0x08, new Set())).toBe(0);
    expect(sourcePlayerDamageAfterResistance(20, 3, 1, new Set(), () => 0)).toBe(0);
    expect(sourcePlayerDamageAfterResistance(20, 3, 1, new Set(), () => 0.999)).toBe(20);
  });

  it("alternates UW1 footsteps at source PIT intervals and handles water", () => {
    const cadence = new UwFootstepCadence();
    expect(cadence.update(0, true, true, false)).toEqual([2]);
    expect(cadence.update(0.5, true, true, false)).toEqual([]);
    expect(cadence.update(0.3, true, true, false)).toEqual([1]);
    expect(cadence.update(1, true, true, true)).toEqual([0]);
    expect(cadence.update(10, true, true, true)).toEqual([]);
    expect(cadence.update(14, true, true, true)).toEqual([0]);
    expect(cadence.update(0, true, true, false)).toEqual([2]);
  });
});
