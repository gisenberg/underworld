import { describe, expect, it } from "vitest";
import {
  sourceCupOfWonderPuzzle,
  sourceFishingResult,
  isSourcePoleSwitch,
  sourceCanReachObject,
  sourceSpellTargetingCursor,
  sourceSpellManaTiming,
  sourcePlayerMagicAllowed,
  sourceOpenSpellStringIndex,
  sourceNameEnchantmentIdentifies,
  sourceDetectMonsterReports,
  sourceManualSpellCancellation,
  sourcePromptedTargetClick,
  sourceAttitudeSpellTransition,
  sourceFlameWindTiles,
  applySourceUw1DeathQuestFlags,
  sourceLeechVitality,
  sourceLockpickAttempt,
  sourceRotwormStewIngredients,
  sourceReadableCutsceneNumber,
  sourceObjectCutsceneNumber,
  sourceExplicitKeyAction,
  isSourceSpikedDoor,
  sourceGlowingRockRecipient,
  sourceGlowingRockCombinedQuantity,
  sourceObjectAllowsUseSpell,
  sourceHeadFoodEffect,
  sourceFoodTasteStringIndex,
  sourceHeldFoodStackAllowed,
  sourceInventorySlotCommand,
  sourceEquippedSlotTogglesWeapon,
  sourceRangedReleaseSound,
  sourcePlayerQuietness,
  sourcePlayerVisibility,
  sourcePlayerMovementQuietness,
  sourceAttackStrikeForScreenY,
  sourceAttackRowForScreenY,
  sourceAttackSegmentForScreenPoint,
  sourceBridgeLookStringIndex,
  sourceBonesUseResult,
  sourceCanOpenOptions,
  sourceOptionsBlockStringIndex,
  sourceCanDrawWeapon,
  sourceDeepWaterPutsAwayWeapon,
  sourceGronkDoorOpenState,
  sourceRaceAttitudeApplies,
  sourceConversationStackTarget,
  sourceObjectGraphContainsItem,
  sourceTextureLookStringIndex,
  sourceIncenseVision,
  sourceRockHammerFragment,
  sourceDirectionStringOffset,
  sourceWardDamage,
  configureSourceWardGraph,
  sourceDiceRoll,
  sourceObjectSpellDefinition,
  sourceMagicObjectCastTiming,
  sourceLightQualityDecrement,
  sourceFountainUseStringIndex,
  sourceAnimatedFountainTarget,
  sourceExplodingBookAtPlayerTile,
  sourceUsePostProcessing,
  SOURCE_HALLUCINATION_DURATION,
  sourceMaintainedSpellCount,
  sourceAddActiveSpellSlot,
  sourceActiveSpellDuration,
  sourceSpellStabilityStringIndex,
  sourceSilverSeedTerrain,
  sourceShrineSkillIncrease,
  sourceShrineGroupSkillCandidate,
  sourceUw1DreamStage,
  sourceUw1FatalNpcResult,
  sourceUw1TalismanSacrifice,
  spillSourceWorldContainer,
  weaponFrameForHandedness,
} from "./interaction";
import { TileType, type Level, type LevelObject } from "./formats";
import { compositeCutsceneFrame } from "./presentation";
import { UW1_SPELLS } from "./spells";

describe("UW1 weapon presentation", () => {
  it("finds only the source exploding book on the player's current tile", () => {
    const objects = [
      { itemId: 0x114, tileX: 12, tileY: 8 },
      { itemId: 0x114, tileX: 13, tileY: 8 },
      { itemId: 0x115, tileX: 12, tileY: 8 },
    ] as LevelObject[];
    expect(sourceExplodingBookAtPlayerTile(objects, 12.75, 8.125)).toBe(objects[0]);
    expect(sourceExplodingBookAtPlayerTile(objects, 11.99, 8.125)).toBeUndefined();
  });

  it("uses the source status counter and sleep formula for equipped light quality", () => {
    expect(SOURCE_HALLUCINATION_DURATION).toBe(63);
    expect(sourceMaintainedSpellCount(["light", "speed", "hallucination"])).toBe(2);
    expect(sourceSpellStabilityStringIndex(42)).toBe(0x89);
    expect(sourceSpellStabilityStringIndex(63)).toBe(0x8a);
    expect(sourceSpellStabilityStringIndex(231)).toBe(0x8b);
    expect(sourceLightQualityDecrement(1, 9, 10)).toBe(0);
    expect(sourceLightQualityDecrement(1, 10, 10)).toBe(1);
    expect(sourceLightQualityDecrement(1, 20, 10)).toBe(1);
    expect(sourceLightQualityDecrement(1, 24, 10)).toBe(0);
    expect(sourceLightQualityDecrement(2 * 0xb4, 0, 10)).toBe(37);
    expect(sourceLightQualityDecrement(2 * 0xb4, 0, 0)).toBe(0);
    expect(sourceFountainUseStringIndex()).toBe(237);
    expect(sourceFountainUseStringIndex(3)).toBe(237);
    expect(sourceFountainUseStringIndex(4)).toBe(249);
  });

  it("turns manually cancelled Fly and Levitate effects into Slow Fall", () => {
    expect(sourceManualSpellCancellation("fly", 42)).toEqual({ effect: "slow-fall", remaining: 42 });
    expect(sourceManualSpellCancellation("levitate", 17)).toEqual({ effect: "slow-fall", remaining: 17 });
    expect(sourceManualSpellCancellation("speed", 42)).toBeUndefined();
  });

  it("retains three ordered native spell slots including duplicate effects", () => {
    const slots: Array<[string, number]> = [];
    expect(sourceAddActiveSpellSlot(slots, "light", 42)).toBe(true);
    expect(sourceAddActiveSpellSlot(slots, "light", 84)).toBe(true);
    expect(sourceAddActiveSpellSlot(slots, "speed", 63)).toBe(true);
    expect(sourceAddActiveSpellSlot(slots, "fly", 21)).toBe(false);
    expect(slots).toEqual([["light", 42], ["light", 84], ["speed", 63]]);
    expect(sourceActiveSpellDuration(slots, "light")).toBe(84);
    expect(sourceActiveSpellDuration(slots.slice(0, 1), "light")).toBe(42);
  });

  it("ends a pending target spell when its source cursor clicks no object", () => {
    expect(sourcePromptedTargetClick(true)).toBe("apply");
    expect(sourcePromptedTargetClick(false)).toBe("cancel");
  });

  it("defers mana only for a successfully prepared class-5 projectile", () => {
    const projectile = UW1_SPELLS.find((spell) => spell.effect === "magic-arrow")!;
    const objectTarget = UW1_SPELLS.find((spell) => spell.effect === "open")!;
    expect(sourceSpellManaTiming(projectile, "success")).toBe("release");
    expect(sourceSpellManaTiming(projectile, "failure")).toBe("none");
    expect(sourceSpellManaTiming(projectile, "backfire")).toBe("immediate");
    expect(sourceSpellManaTiming(objectTarget, "success")).toBe("immediate");
    expect(sourcePlayerMagicAllowed(0, false)).toBe(true);
    expect(sourcePlayerMagicAllowed(0, true)).toBe(false);
    expect(sourcePlayerMagicAllowed(8, false)).toBe(false);
  });

  it("applies the native attitude-spell goal and allegiance ordering", () => {
    const resisted = { goal: 4, goalTarget: 7, attitude: 2, allied: false };
    expect(sourceAttitudeSpellTransition("fear", resisted, false)).toBe(false);
    expect(resisted).toEqual({ goal: 4, goalTarget: 7, attitude: 2, allied: false });

    const feared = { ...resisted };
    expect(sourceAttitudeSpellTransition("fear", feared, true)).toBe(true);
    expect(feared).toEqual({ goal: 6, goalTarget: 1, attitude: 2, allied: false });

    const paralyzed = { ...resisted };
    sourceAttitudeSpellTransition("paralyze", paralyzed, true);
    expect(paralyzed).toEqual({ goal: 7, goalTarget: 1, attitude: 1, allied: false });

    const allied = { goal: 9, goalTarget: 4, attitude: 1, allied: true };
    sourceAttitudeSpellTransition("ally", allied, true);
    expect(allied).toEqual({ goal: 9, goalTarget: 4, attitude: 3, allied: true });
  });

  it("reports a second dense monster direction from the source-random scan", () => {
    expect(sourceDetectMonsterReports([1, 0, 0, 0, 0, 0, 0, 0], () => 0)).toEqual([
      { direction: 0, count: 1 },
    ]);
    expect(sourceDetectMonsterReports([5, 0, 4, 0, 0, 0, 0, 0], () => 0)).toEqual([
      { direction: 0, count: 5 },
      { direction: 2, count: 4 },
    ]);
    expect(sourceDetectMonsterReports(new Array(8).fill(0), () => 0)).toEqual([]);
  });

  it("uses the second half of WEAPONS.GR for left-handed characters", () => {
    expect(weaponFrameForHandedness(0, 1)).toBe(0);
    expect(weaponFrameForHandedness(111, 1)).toBe(111);
    expect(weaponFrameForHandedness(0, 0)).toBe(112);
    expect(weaponFrameForHandedness(111, 0)).toBe(223);
  });

  it("plays the native release sound only for launcher records 9 and 10", () => {
    expect(sourceRangedReleaseSound(0x18)).toBeUndefined();
    expect(sourceRangedReleaseSound(0x19)).toBe(9);
    expect(sourceRangedReleaseSound(0x1a)).toBe(9);
    expect(sourceRangedReleaseSound(0x1f)).toBeUndefined();
  });

  it("derives native noise and visibility from Sneak skill", () => {
    expect(sourcePlayerQuietness(0)).toBe(13);
    expect(sourcePlayerQuietness(12)).toBe(9);
    expect(sourcePlayerQuietness(100)).toBe(0);
    expect(sourcePlayerVisibility(0)).toBe(15);
    expect(sourcePlayerVisibility(20)).toBe(11);
    expect(sourcePlayerVisibility(100)).toBe(0);
  });

  it("scales native quietness with momentum and the packed tile state", () => {
    expect(sourcePlayerMovementQuietness(13, 0, false)).toBe(0);
    expect(sourcePlayerMovementQuietness(13, 0.25, false)).toBe(10);
    expect(sourcePlayerMovementQuietness(13, 1, false)).toBe(15);
    expect(sourcePlayerMovementQuietness(9, 0.5, false)).toBe(9);
    expect(sourcePlayerMovementQuietness(9, 0, true)).toBe(4);
    expect(sourcePlayerMovementQuietness(13, 1, true)).toBe(15);
    expect(sourcePlayerMovementQuietness(9, 0, false, true)).toBe(13);
  });
});

describe("UW1 direct-use object routing", () => {
  it("matches the executable's generic post-use suppression classes", () => {
    expect(sourceUsePostProcessing(0x90)).toBe("generic");
    expect(sourceUsePostProcessing(0x98)).toBe("none");
    expect(sourceUsePostProcessing(0x9f)).toBe("none");
    expect(sourceUsePostProcessing(0xb0)).toBe("food-handler");
    expect(sourceUsePostProcessing(0xbb)).toBe("food-handler");
    expect(sourceUsePostProcessing(0x12e)).toBe("generic");
    expect(sourceUsePostProcessing(0x130)).toBe("none");
  });

  it("follows only the animated fountain's exact next-object edge", () => {
    const animation = { itemId: 0x1c9, listIndex: 4, next: 7 } as LevelObject;
    const fountain = { itemId: 0x12e, listIndex: 7 } as LevelObject;
    const table: Array<LevelObject | undefined> = [];
    table[7] = fountain;
    expect(sourceAnimatedFountainTarget(animation, table)).toBe(fountain);
    expect(sourceAnimatedFountainTarget({ ...animation, next: 0 }, table)).toBeUndefined();
    table[7] = { itemId: 0x12f, listIndex: 7 } as LevelObject;
    expect(sourceAnimatedFountainTarget(animation, table)).toBeUndefined();
  });
});

describe("UW1 transparent cutscene composition", () => {
  it("retains the prior image beneath palette index 255", () => {
    expect([...compositeCutsceneFrame(
      new Uint8Array([1, 2, 3, 4]),
      new Uint8Array([255, 8, 255, 9]),
    )]).toEqual([1, 8, 3, 9]);
  });
});

describe("UW1 source object-use rules", () => {
  it("blocks the options menu while an object or another action is active", () => {
    expect(sourceCanOpenOptions(undefined)).toBe(true);
    expect(sourceCanOpenOptions({ itemId: 1 } as LevelObject)).toBe(false);
    expect(sourceCanOpenOptions(undefined, true)).toBe(false);
    expect(sourceCanOpenOptions(undefined, false, 8)).toBe(false);
    expect(sourceOptionsBlockStringIndex(undefined, true, 0)).toBe(0xa0);
    expect(sourceOptionsBlockStringIndex(undefined, true, 8)).toBe(0x9f);
    expect(sourceOpenSpellStringIndex(true)).toBe(0x10e);
    expect(sourceOpenSpellStringIndex(false)).toBe(0x10f);
    expect(sourceNameEnchantmentIdentifies(0x20, 0)).toBe(true);
    expect(sourceNameEnchantmentIdentifies(0x40, 0)).toBe(false);
    expect(sourceNameEnchantmentIdentifies(0x140, 0)).toBe(false);
    expect(sourceNameEnchantmentIdentifies(0x20, 2)).toBe(false);
  });

  it("blocks drawing in water and puts an existing weapon away only on deep entry", () => {
    expect(sourceCanDrawWeapon(0)).toBe(true);
    expect(sourceCanDrawWeapon(0x10)).toBe(false);
    expect(sourceCanDrawWeapon(0x60)).toBe(false);
    expect(sourceDeepWaterPutsAwayWeapon(0, 0x10)).toBe(false);
    expect(sourceDeepWaterPutsAwayWeapon(0, 0x60)).toBe(true);
    expect(sourceDeepWaterPutsAwayWeapon(0x10, 0x60)).toBe(true);
    expect(sourceDeepWaterPutsAwayWeapon(0x60, 0x60)).toBe(false);
    expect(sourceDeepWaterPutsAwayWeapon(0x60, 0x64)).toBe(false);
  });

  it("uses the native single lockpick roll and exact impossible-height branches", () => {
    expect(sourceLockpickAttempt(30, 1, () => 0)).toBe("success");
    expect(sourceLockpickAttempt(0, 5, () => 0.7)).toBe("failure");
    let skippedRolls = 0;
    expect(sourceLockpickAttempt(30, 0x0e, () => { skippedRolls += 1; return 0; })).toBe("failure");
    let heightFourteenRolls = 0;
    expect(sourceLockpickAttempt(31, 0x0e, () => {
      heightFourteenRolls += 1;
      return 0.999;
    })).toBe("success");
    expect(sourceLockpickAttempt(100, 0x0f, () => { skippedRolls += 1; return 0; })).toBe("failure");
    expect(skippedRolls).toBe(0);
    expect(heightFourteenRolls).toBe(1);
  });

  it("uses explicit keys to toggle matching door and container locks", () => {
    const lock = { flags: 1, specialLink: 7 } as LevelObject;
    expect(sourceExplicitKeyAction(7, lock, true, false)).toBe("unlock");
    expect(sourceExplicitKeyAction(8, lock, true, false)).toBe("wrong-key");
    expect(sourceExplicitKeyAction(8, lock, false, false)).toBe("wrong-key");
    expect(sourceExplicitKeyAction(7, lock, false, false)).toBe("unlock");
    lock.flags = 0;
    expect(sourceExplicitKeyAction(7, lock, true, false)).toBe("lock");
    expect(sourceExplicitKeyAction(7, lock, true, true)).toBe("already-open");
    lock.flags = 1;
    expect(sourceExplicitKeyAction(7, lock, true, true)).toBe("unlock");
    expect(sourceExplicitKeyAction(8, lock, true, true)).toBe("wrong-key");
    expect(sourceExplicitKeyAction(7, undefined, false, false)).toBe("no-lock");
    expect(sourceExplicitKeyAction(7, undefined, true, true)).toBe("no-lock");
  });

  it("recognizes the source owner-bit marker on spiked doors", () => {
    expect(isSourceSpikedDoor({ itemId: 0x140, owner: 63 } as LevelObject)).toBe(true);
    expect(isSourceSpikedDoor({ itemId: 0x148, owner: 0 } as LevelObject)).toBe(false);
    expect(isSourceSpikedDoor({ itemId: 0x157, owner: 63 } as LevelObject)).toBe(false);
  });

  it("prefers cursor-hand zanium, searches nested inventory, and merges full source quantities", () => {
    const ordinaryHand = { itemId: 0x10, specialLink: 0 } as LevelObject;
    const handZanium = { itemId: 0x129, quantityFlag: true, specialLink: 2 } as LevelObject;
    const carriedZanium = { itemId: 0x129, quantityFlag: true, specialLink: 4 } as LevelObject;
    const usedZanium = { itemId: 0x129, quantityFlag: true, specialLink: 3 } as LevelObject;
    expect(sourceGlowingRockRecipient([carriedZanium, handZanium], handZanium)).toBe(handZanium);
    expect(sourceGlowingRockRecipient([ordinaryHand, carriedZanium], ordinaryHand)).toBe(carriedZanium);
    expect(sourceGlowingRockRecipient([ordinaryHand], ordinaryHand)).toBeUndefined();
    expect(sourceGlowingRockRecipient([], undefined)).toBeUndefined();
    expect(sourceGlowingRockCombinedQuantity(carriedZanium, usedZanium)).toBe(7);
  });

  it("limits the native general use-spell fallback to object classes two through four", () => {
    expect(sourceObjectAllowsUseSpell(0x80)).toBe(true);
    expect(sourceObjectAllowsUseSpell(0xff)).toBe(true);
    expect(sourceObjectAllowsUseSpell(0x100)).toBe(true);
    expect(sourceObjectAllowsUseSpell(0x7f)).toBe(false);
    expect(sourceObjectAllowsUseSpell(0x140)).toBe(false);
  });

  it("maps the native paper-doll mouth foods and their special nutrition", () => {
    expect(sourceHeadFoodEffect(0xb0)).toBe("normal-use");
    expect(sourceHeadFoodEffect(0xbb)).toBe("normal-use");
    expect(sourceHeadFoodEffect(0xd9)).toEqual({ nutrition: 4, stringIndex: 234 });
    expect(sourceHeadFoodEffect(0x11b)).toEqual({ nutrition: 64, stringIndex: 235 });
    expect(sourceHeadFoodEffect(0x125)).toEqual({ nutrition: 0, stringIndex: 229 });
    expect(sourceHeadFoodEffect(0x120)).toBeUndefined();
    expect(sourceFoodTasteStringIndex(0, () => 0)).toBe(0xac);
    expect(sourceFoodTasteStringIndex(0, () => 0.999)).toBe(0xad);
    expect(sourceFoodTasteStringIndex(63, () => 0)).toBe(0xaf);
    expect(sourceFoodTasteStringIndex(63, () => 0.999)).toBe(0xb0);
    expect(sourceHeldFoodStackAllowed(1)).toBe(true);
    expect(sourceHeldFoodStackAllowed(2)).toBe(false);
  });

  it("dispatches native inventory clicks separately from drag pickup", () => {
    expect(sourceInventorySlotCommand("attack", 0)).toBe("use");
    expect(sourceInventorySlotCommand("attack", 2)).toBe("look");
    expect(sourceInventorySlotCommand("look", 0)).toBe("use");
    expect(sourceInventorySlotCommand("use", 2)).toBe("use");
    expect(sourceInventorySlotCommand("pickup", 2)).toBe("look");
    expect(sourceInventorySlotCommand("default", 0)).toBe("use");
  });

  it("toggles combat from the native dominant-hand slot item classes", () => {
    expect(sourceEquippedSlotTogglesWeapon(undefined)).toBe(true);
    expect(sourceEquippedSlotTogglesWeapon(0x0f)).toBe(true);
    expect(sourceEquippedSlotTogglesWeapon(0x10)).toBe(false);
    expect(sourceEquippedSlotTogglesWeapon(0x18)).toBe(true);
    expect(sourceEquippedSlotTogglesWeapon(0x1a)).toBe(true);
    expect(sourceEquippedSlotTogglesWeapon(0x1f)).toBe(true);
    expect(sourceEquippedSlotTogglesWeapon(0x20)).toBe(false);
  });

  it("selects slash, bash, and stab from the manual's vertical attack thirds", () => {
    // Rows count from the bottom of the view so band zero is a low swing.
    expect([1, 0, -1].map(sourceAttackRowForScreenY)).toEqual([2, 1, 0]);
    // Segments share the NPC swing domain of 0 through 8.
    expect(sourceAttackSegmentForScreenPoint(-1, -1)).toBe(0);
    expect(sourceAttackSegmentForScreenPoint(0, 0)).toBe(4);
    expect(sourceAttackSegmentForScreenPoint(1, 1)).toBe(8);
    // A high cursor slashes, the middle bashes, a low cursor thrusts.
    expect(sourceAttackStrikeForScreenY(1)).toBe(0);
    expect(sourceAttackStrikeForScreenY(0.4)).toBe(0);
    expect(sourceAttackStrikeForScreenY(0)).toBe(1);
    expect(sourceAttackStrikeForScreenY(-0.4)).toBe(2);
    expect(sourceAttackStrikeForScreenY(-1)).toBe(2);
  });

  it("maps native wall and floor texture look strings", () => {
    expect(sourceTextureLookStringIndex("wall", 142)).toBe(142);
    expect(sourceTextureLookStringIndex("floor", 210)).toBe(0x12c);
    expect(sourceTextureLookStringIndex("ceiling", 222)).toBe(0x120);
    expect(sourceBridgeLookStringIndex(1, [210, 222])).toBeUndefined();
    expect(sourceBridgeLookStringIndex(2, [210, 222])).toBe(0x12c);
    expect(sourceBridgeLookStringIndex(3, [210, 222])).toBe(0x120);
  });

  it("uses the native bone-owner and grave-inscription checks", () => {
    const ordinary = { owner: 0 };
    const garamon = { owner: 62 };
    const target = (itemId: number, specialLink = 0x221, quantityFlag = true) =>
      ({ itemId, specialLink, quantityFlag });
    expect(sourceBonesUseResult(ordinary, target(0x164))).toBe("no-effect");
    expect(sourceBonesUseResult(ordinary, target(0x165, 0x240))).toBe("ordinary-buried");
    expect(sourceBonesUseResult(garamon, target(0x165, 0x220))).toBe("garamon-wrong-grave");
    expect(sourceBonesUseResult(garamon, target(0x165, 0x221, false))).toBe("garamon-wrong-grave");
    expect(sourceBonesUseResult(garamon, target(0x165))).toBe("garamon-buried");
  });

  it("opens, closes, and toggles doors through native conversation actions", () => {
    expect(sourceGronkDoorOpenState(0, false)).toBe(true);
    expect(sourceGronkDoorOpenState(1, true)).toBe(false);
    expect(sourceGronkDoorOpenState(2, false)).toBe(true);
    expect(sourceGronkDoorOpenState(2, true)).toBe(false);
    expect(sourceGronkDoorOpenState(3, true)).toBeUndefined();
  });

  it("limits native race-attitude changes to matching inactive nearby creatures", () => {
    const creature = (itemId: number, tileX: number, tileY: number, active = false): LevelObject => ({
      listIndex: 1,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX,
      tileY,
      x: 0,
      y: 0,
      z: 0,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: 0,
      quality: 0,
      hidden: false,
      quantityFlag: false,
      mobile: {
        hitPoints: 1,
        active,
        goal: 0,
        goalTarget: 0,
        level: 1,
        targetZHeight: 0,
        targetX: 0,
        targetY: 0,
        swingChargeIndex: 0,
        spawnedCritter: false,
        powerful: false,
        talkedTo: false,
        attitude: 0,
        homeX: tileX,
        homeY: tileY,
        npcHeading: 0,
        hunger: 0,
        whoAmI: 0,
      },
    });
    const talker = creature(0x45, 20, 20);
    expect(sourceRaceAttitudeApplies(talker, creature(0x45, 18, 22), 2, 3, 3)).toBe(true);
    expect(sourceRaceAttitudeApplies(talker, creature(0x45, 17, 20), 2, 3, 3)).toBe(false);
    expect(sourceRaceAttitudeApplies(talker, creature(0x44, 20, 20), 2, 3, 3)).toBe(false);
    expect(sourceRaceAttitudeApplies(talker, creature(0x45, 20, 20, true), 2, 3, 3)).toBe(false);
    expect(sourceRaceAttitudeApplies(talker, creature(0x45, 20, 20), 2, 3, 2)).toBe(false);
  });

  it("merges native conversation-created quantities only into compatible sub-999 stacks", () => {
    const object = (itemId: number, quantity: number, quantityFlag = true) => ({
      itemId,
      specialLink: quantity,
      quantityFlag,
    }) as LevelObject;
    const created = object(0xa0, 1);
    const matching = object(0xa0, 12);
    expect(sourceConversationStackTarget(created, [object(0xa1, 12), matching])).toBe(matching);
    expect(sourceConversationStackTarget(created, [object(0xa0, 998)])).toBeUndefined();
    expect(sourceConversationStackTarget(created, [object(0xa0, 0x201)])).toBeUndefined();
    expect(sourceConversationStackTarget(object(0xa0, 1, false), [matching])).toBeUndefined();
  });

  it("requires exactly one of each native rotworm-stew ingredient", () => {
    const ingredient = (itemId: number, quantity = 1): LevelObject => ({
      listIndex: itemId,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: -1,
      tileY: -1,
      x: 0,
      y: 0,
      z: 0,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: quantity,
      quality: 0,
      hidden: false,
      quantityFlag: quantity > 1,
    });
    expect(sourceRotwormStewIngredients([
      ingredient(0xb8),
      ingredient(0xbe),
      ingredient(0xd9),
    ])).toBe(true);
    expect(sourceRotwormStewIngredients([
      ingredient(0xb8),
      ingredient(0xbe, 2),
      ingredient(0xd9),
    ])).toBe(false);
    expect(sourceRotwormStewIngredients([
      ingredient(0xb8),
      ingredient(0xbe),
      ingredient(0xbe),
    ])).toBe(false);
  });

  it("decodes the packed Chasm of Fire map link as the CS410 sequence", () => {
    const chasmMap = {
      itemId: 0x138,
      flags: 2,
      enchanted: false,
      specialLink: 0x208,
    } as LevelObject;
    expect(sourceReadableCutsceneNumber(chasmMap)).toBe(0o410);
    chasmMap.enchanted = true;
    expect(sourceReadableCutsceneNumber(chasmMap)).toBeUndefined();
  });

  it("passes source class-E object spells directly to their cutscene number", () => {
    expect(sourceObjectCutsceneNumber({
      kind: "special",
      major: 14,
      minor: 3,
      name: "Object spell 14:3",
    })).toBe(3);
    expect(sourceObjectCutsceneNumber({
      kind: "special",
      major: 13,
      minor: 3,
      name: "Object spell 13:3",
    })).toBeUndefined();
  });

  it("spills world-container contents and executes embedded use triggers without an open event", () => {
    const makeObject = (
      listIndex: number,
      itemId: number,
      overrides: Partial<LevelObject> = {},
    ): LevelObject => ({
      listIndex,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: 10,
      tileY: 11,
      x: 3,
      y: 3,
      z: 0,
      heading: 0,
      next: 0,
      owner: 7,
      specialLink: 0,
      quality: 40,
      hidden: false,
      quantityFlag: false,
      ...overrides,
    });
    const container = makeObject(300, 0x80, { specialLink: 301 });
    const first = makeObject(301, 0x90, { next: 302 });
    const trigger = makeObject(302, 0x1a2, { next: 303 });
    const second = makeObject(303, 0x91);
    const table: Array<LevelObject | undefined> = new Array(0x400);
    for (const object of [container, first, trigger, second]) table[object.listIndex] = object;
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
        isWater: false,
        isLava: false,
      })),
      objects: [container],
      objectTable: table,
      wallTextureMap: [],
      floorTextureMap: [],
      doorTextureMap: [],
      automap: new Uint8Array(64 * 64),
      mapNotes: [],
    };
    const drops: Array<[number, number, number]> = [];
    let useTriggers = 0;
    const randomValues = [0, 0.999, 0.5, 0.25];
    const result = spillSourceWorldContainer(
      level,
      container,
      (object, worldX, mapY) => {
        drops.push([object.listIndex, worldX, mapY]);
        return true;
      },
      () => { useTriggers += 1; },
      () => randomValues.shift() ?? 0,
    );
    expect(result).toEqual({ locked: false, spilled: 2 });
    expect(drops).toEqual([
      [301, 10.0625, 11.9375],
      [303, 10.5625, 11.3125],
    ]);
    expect(useTriggers).toBe(1);
    expect(container.itemId).toBe(0x81);
    expect(container.specialLink).toBe(0);
    expect(first.owner).toBe(0);
    expect(second.owner).toBe(0);

    const lock = makeObject(304, 0x10f, { flags: 1, next: 301 });
    table[304] = lock;
    container.specialLink = 304;
    expect(spillSourceWorldContainer(level, container, () => true, () => undefined))
      .toEqual({ locked: true, spilled: 0 });
    expect(container.specialLink).toBe(304);
    const intrinsicSpell = makeObject(305, 0x120, { flags: 4, specialLink: 0x208, next: 304 });
    table[305] = intrinsicSpell;
    container.specialLink = 305;
    expect(spillSourceWorldContainer(
      level,
      container,
      () => true,
      () => undefined,
      () => 0,
      true,
    )).toEqual({ locked: false, spilled: 2 });
    expect(container.specialLink).toBe(305);
    expect(intrinsicSpell.next).toBe(0);
  });

  it("finds a moonstone recursively inside the object graph used by pickup and hand release", () => {
    const makeObject = (
      listIndex: number,
      itemId: number,
      overrides: Partial<LevelObject> = {},
    ): LevelObject => ({
      listIndex,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: 0,
      tileY: 0,
      x: 0,
      y: 0,
      z: 0,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: 0,
      quality: 0,
      hidden: false,
      quantityFlag: false,
      ...overrides,
    });
    const outer = makeObject(300, 0x80, { specialLink: 301 });
    const ordinary = makeObject(301, 0x90, { next: 302 });
    const inner = makeObject(302, 0x82, { specialLink: 303 });
    const moonstone = makeObject(303, 0x126);
    const table: Array<LevelObject | undefined> = new Array(0x400);
    for (const object of [outer, ordinary, inner, moonstone]) table[object.listIndex] = object;
    expect(sourceObjectGraphContainsItem(outer, table, 0x126)).toBe(true);
    expect(sourceObjectGraphContainsItem(ordinary, table, 0x126)).toBe(false);
    outer.quantityFlag = true;
    expect(sourceObjectGraphContainsItem(outer, table, 0x126)).toBe(false);
  });

  it("applies two d8 of leech damage without reducing vitality below three", () => {
    expect(sourceLeechVitality(30, () => 0)).toBe(28);
    expect(sourceLeechVitality(30, () => 0.999)).toBe(14);
    expect(sourceLeechVitality(8, () => 0.999)).toBe(3);
  });

  it("uses the source dice ranges for healing and Class 6 spell target budgets", () => {
    expect(sourceDiceRoll(2, 8, () => 0)).toBe(2);
    expect(sourceDiceRoll(2, 8, () => 0.999)).toBe(16);
    expect(sourceDiceRoll(4, 8, () => 0)).toBe(4);
    expect(sourceDiceRoll(4, 8, () => 0.999)).toBe(32);
    expect(sourceDiceRoll(3, 4, () => 0)).toBe(3);
    expect(sourceDiceRoll(3, 4, () => 0.999)).toBe(12);
  });

  it("maps object-only spell names onto their documented runic effects", () => {
    expect(sourceObjectSpellDefinition({
      kind: "runic",
      index: 15,
      major: 5,
      minor: 2,
      name: "Electrical Bolt",
    })?.effect).toBe("lightning");
    expect(sourceObjectSpellDefinition({
      kind: "runic",
      index: 22,
      major: 3,
      minor: 70,
      name: "Flameproof",
    })?.effect).toBe("resist-fire");
    expect(sourceObjectSpellDefinition({
      kind: "runic",
      index: 49,
      major: 5,
      minor: 4,
      name: "Acid",
    })).toMatchObject({ target: "target", effect: "acid" });
    expect(sourceObjectSpellDefinition({
      kind: "runic",
      index: 18,
      major: 1,
      minor: 68,
      name: "Water Walk",
    })).toMatchObject({ target: "duration", effect: "water-walk" });
    expect(sourceObjectSpellDefinition({
      kind: "runic",
      index: 6,
      major: 3,
      minor: 1,
      name: "Curse",
    })).toMatchObject({ target: "duration", effect: "luck" });
  });

  it("uses the source 0x2FD carried-magic reuse timer", () => {
    const first = sourceMagicObjectCastTiming(10, 0);
    expect(first).toEqual({ cast: true, nextCastTime: 10 + 0x2fd / 0x400 });
    expect(sourceMagicObjectCastTiming(10.5, first.nextCastTime)).toEqual({
      cast: false,
      nextCastTime: first.nextCastTime,
    });
    expect(sourceMagicObjectCastTiming(first.nextCastTime, first.nextCastTime).cast).toBe(true);
  });

  it("breaks boulders into the exact next fragment or three through eight sling stones", () => {
    expect(sourceRockHammerFragment(0x152)).toBeUndefined();
    expect(sourceRockHammerFragment(0x153)).toEqual({ itemId: 0x154, quantity: 1 });
    expect(sourceRockHammerFragment(0x155)).toEqual({ itemId: 0x156, quantity: 1 });
    expect(sourceRockHammerFragment(0x156, () => 0)).toEqual({ itemId: 0x10, quantity: 3 });
    expect(sourceRockHammerFragment(0x156, () => 0.999)).toEqual({ itemId: 0x10, quantity: 8 });
  });

  it("plays each incense vision once before choosing randomly", () => {
    expect(sourceIncenseVision(0, () => 0)).toEqual({ counter: 1, cutsceneNumber: 13 });
    expect(sourceIncenseVision(1, () => 0)).toEqual({ counter: 2, cutsceneNumber: 12 });
    expect(sourceIncenseVision(2, () => 0)).toEqual({ counter: 3, cutsceneNumber: 11 });
    expect(sourceIncenseVision(3, () => 0.999)).toEqual({ counter: 3, cutsceneNumber: 13 });
  });

  it("creates the Cup of Wonder only for the exact flute sequence and location", () => {
    expect(sourceCupOfWonderPuzzle(0x124, "354237875", 2, 23, 43, false)).toBe(true);
    expect(sourceCupOfWonderPuzzle(0x123, "354237875", 2, 23, 43, false)).toBe(false);
    expect(sourceCupOfWonderPuzzle(0x124, "354237875", 3, 23, 43, false)).toBe(false);
    expect(sourceCupOfWonderPuzzle(0x124, "354237875", 2, 22, 43, false)).toBe(false);
    expect(sourceCupOfWonderPuzzle(0x124, "354237875", 2, 23, 46, false)).toBe(false);
    expect(sourceCupOfWonderPuzzle(0x124, "354237875", 2, 23, 43, true)).toBe(false);
  });

  it("uses the UW1 one-in-five fishing roll only over reachable water", () => {
    expect(sourceFishingResult(false, 10, 8, () => 0)).toBe("cannot-fish");
    expect(sourceFishingResult(true, 5, 8, () => 0)).toBe("cannot-fish");
    expect(sourceFishingResult(true, 6, 8, () => 0)).toBe("caught");
    expect(sourceFishingResult(true, 6, 8, () => 0.2)).toBe("no-luck");
  });

  it("allows the pole to reach only source wall switches in the world", () => {
    expect(isSourcePoleSwitch(0x170, true)).toBe(true);
    expect(isSourcePoleSwitch(0x17f, true)).toBe(true);
    expect(isSourcePoleSwitch(0x16f, true)).toBe(false);
    expect(isSourcePoleSwitch(0x170, false)).toBe(false);
  });

  it("uses source raw horizontal, vertical, pole, and swimming reach limits", () => {
    const object: LevelObject = {
      listIndex: 1,
      itemId: 0x170,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: 11,
      tileY: 10,
      x: 4,
      y: 4,
      z: 16,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: 0,
      quality: 40,
      hidden: false,
      quantityFlag: false,
    };
    const player = { worldX: 10.5, mapY: 10.5, height: 16 / 32 };
    expect(sourceCanReachObject(object, player, 0x90)).toBe(true);
    object.tileX = 12;
    expect(sourceCanReachObject(object, player, 0x90)).toBe(false);
    expect(sourceCanReachObject(object, player, 0x190, 0, true)).toBe(true);
    expect(sourceCanReachObject(object, player, 0)).toBe(true);
    object.tileX = 10;
    object.z = 29;
    expect(sourceCanReachObject(object, player, 0x90, 0x10)).toBe(true);
    expect(sourceCanReachObject(object, player, 0x90, 0x60)).toBe(false);
  });

  it("uses the source release and object-target spell cursors", () => {
    const magicArrow = UW1_SPELLS.find((spell) => spell.effect === "magic-arrow")!;
    const poison = UW1_SPELLS.find((spell) => spell.effect === "poison")!;
    const strengthenDoor = UW1_SPELLS.find((spell) => spell.effect === "strengthen-door")!;
    expect(sourceSpellTargetingCursor(magicArrow)).toBe(9);
    expect(sourceSpellTargetingCursor(poison)).toBeUndefined();
    expect(sourceSpellTargetingCursor(strengthenDoor)).toBe(10);
  });

  it("places Flame Wind in the source cross four tiles ahead", () => {
    expect(sourceFlameWindTiles(10.5, 10.5, 0, -1)).toEqual([
      { tileX: 10, tileY: 14 },
      { tileX: 11, tileY: 14 },
      { tileX: 9, tileY: 14 },
      { tileX: 10, tileY: 15 },
      { tileX: 10, tileY: 13 },
    ]);
  });

  it("applies the source UW1 named-NPC death quest bits", () => {
    const flags = new Uint16Array(64);
    flags[37] = 0xff;
    applySourceUw1DeathQuestFlags(flags, 0x18);
    applySourceUw1DeathQuestFlags(flags, 0x1b);
    applySourceUw1DeathQuestFlags(flags, 0x6e);
    applySourceUw1DeathQuestFlags(flags, 0x8e);
    expect(flags[6]).toBe(1);
    expect(flags[37]).toBe(0xfb);
    expect(flags[4]).toBe(1);
    expect(flags[11]).toBe(1);
    flags[37] = 0;
    applySourceUw1DeathQuestFlags(flags, 0xe7);
    expect(flags[37]).toBe(4);
  });

  it("prevents the source Thorlson and golem scripted deaths", () => {
    expect(sourceUw1FatalNpcResult(0x0b, 0)).toEqual({
      health: 0x3c,
      awardExperience: 0,
      specialDeathState: 0,
    });
    expect(sourceUw1FatalNpcResult(0x16, 0)).toEqual({
      health: 1,
      awardExperience: 500,
      specialDeathState: 1,
    });
    expect(sourceUw1FatalNpcResult(0x16, 1)).toEqual({
      health: 1,
      awardExperience: 0,
      specialDeathState: 1,
    });
    expect(sourceUw1FatalNpcResult(0xe7, 0)).toBeUndefined();
  });

  it("accepts all eight source talismans only in the buried-Garamon shrine lava", () => {
    for (const itemId of [0x0a, 0x36, 0x37, 0x93, 0xae, 0xbf, 0x11f, 0x136]) {
      expect(sourceUw1TalismanSacrifice(7, 32, 32, itemId, true, 8)).toBe(7);
    }
    expect(sourceUw1TalismanSacrifice(7, 32, 32, 0x97, true, 8)).toBe(7);
    expect(sourceUw1TalismanSacrifice(7, 32, 32, 0x0a, false, 8)).toBeUndefined();
    expect(sourceUw1TalismanSacrifice(7, 29, 32, 0x0a, true, 8)).toBeUndefined();
    expect(sourceUw1TalismanSacrifice(6, 32, 32, 0x0a, true, 8)).toBeUndefined();
    expect(sourceUw1TalismanSacrifice(7, 32, 32, 0x0b, true, 8)).toBeUndefined();
  });

  it("selects and advances Garamon dreams from the source quest-bit state machine", () => {
    expect(sourceUw1DreamStage(0, 0, 0, false, () => 0.5)).toBe(0);
    expect(sourceUw1DreamStage(1, 1, 1, false, () => 0.5)).toBe(1);
    expect(sourceUw1DreamStage(5, 0, 1, false, () => 0.5)).toBe(2);
    expect(sourceUw1DreamStage(9, 0, 1, false, () => 0.5)).toBe(3);
    expect(sourceUw1DreamStage(0, 0, 0, false, () => 0)).toBe(0);
    expect(sourceUw1DreamStage(1, 0, 0, false, () => 0)).toBe(4);
    expect(sourceUw1DreamStage(1 | (1 << 4), 0, 0, false, () => 0)).toBeUndefined();
    expect(sourceUw1DreamStage(0, 0, 0, true, () => 0.5)).toBeUndefined();
  });

  it("accepts exactly the source Silver Seed terrain bands", () => {
    for (const index of [215, 221, 228, 232, 237, 241, 245, 250]) {
      expect(sourceSilverSeedTerrain(index)).toBe(true);
    }
    for (const index of [214, 222, 227, 233, 244, 251]) {
      expect(sourceSilverSeedTerrain(index)).toBe(false);
    }
  });

  it("uses the source asymmetric direction sectors for ward messages", () => {
    expect(sourceDirectionStringOffset(10, 10, 10, 15)).toBe(0);
    expect(sourceDirectionStringOffset(10, 10, 15, 10)).toBe(2);
    expect(sourceDirectionStringOffset(10, 10, 10, 5)).toBe(4);
    expect(sourceDirectionStringOffset(10, 10, 5, 10)).toBe(6);
    expect(sourceDirectionStringOffset(10, 10, 5, 5)).toBe(5);
    expect(sourceDirectionStringOffset(10, 10, 5, 15)).toBe(7);
    expect(sourceWardDamage(0, () => 0.999)).toBe(3);
    expect(sourceWardDamage(10, () => 0)).toBe(3);
    expect(sourceWardDamage(10, () => 0.999)).toBe(12);
  });

  it("builds the executable's linked move-trigger and ward-trap records", () => {
    const ward = { listIndex: 500 } as LevelObject;
    const trap = { listIndex: 501 } as LevelObject;
    configureSourceWardGraph(ward, trap, 22, 33);
    expect(ward).toMatchObject({
      itemId: 0x1a0,
      flags: 0,
      enchanted: true,
      doorDirection: true,
      quantityFlag: true,
      hidden: true,
      x: 3,
      y: 3,
      heading: 0,
      quality: 22,
      owner: 33,
      specialLink: 501,
    });
    expect(trap).toMatchObject({
      itemId: 0x189,
      flags: 1,
      enchanted: false,
      doorDirection: true,
      quantityFlag: true,
      hidden: true,
      x: 3,
      y: 3,
      heading: 0,
      quality: 0x3f,
      owner: 0,
      specialLink: 0,
    });
  });

  it("uses source shrine caps and the intelligence-skill opening bonus", () => {
    expect(sourceShrineSkillIncrease(0, 10, 20, 16, 12, () => 0)).toEqual({ value: 12, improved: true });
    expect(sourceShrineSkillIncrease(0, 10, 20, 16, 12, () => 0.999)).toEqual({ value: 11, improved: true });
    expect(sourceShrineSkillIncrease(0, 30, 20, 16, 12)).toEqual({ value: 30, improved: false });
    expect(sourceShrineSkillIncrease(7, 0, 20, 16, 12, () => 0)).toEqual({ value: 3, improved: true });
    expect(sourceShrineSkillIncrease(7, 0, 20, 16, 12, () => 0.999)).toEqual({ value: 3, improved: true });
    expect(sourceShrineSkillIncrease(7, 5, 20, 16, 12, () => 0)).toEqual({ value: 7, improved: true });
    expect(sourceShrineSkillIncrease(7, 5, 20, 16, 12, () => 0.999)).toEqual({ value: 6, improved: true });
    expect(sourceShrineSkillIncrease(10, 30, 20, 16, 12)).toEqual({ value: 30, improved: false });

    expect(sourceShrineGroupSkillCandidate(0, 7, 8, () => 0.999)).toBe(6);
    expect(sourceShrineGroupSkillCandidate(7, 3, 7, () => 2 / 0x8000)).toBe(7);
    const magicRandom = [0, 0.999][Symbol.iterator]();
    expect(sourceShrineGroupSkillCandidate(
      7,
      3,
      7,
      () => magicRandom.next().value ?? 0,
    )).toBe(9);
  });
});
