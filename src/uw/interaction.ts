import * as THREE from "three";
import { ActivationSystem } from "./activation";
import { renderAutomapIndices } from "./automap";
import type { GameAssets } from "./assets";
import { bitmapTextWidth, drawBitmapText, postBitmapMessage } from "./bitmap-font";
import {
  SkillRollResult,
  flankingBonus,
  skillRoll,
  sourcePlayerMeleeAttackScore,
  sourcePlayerMeleeDamage,
  sourcePlayerMeleeMaximumDamage,
} from "./combat";
import {
  ConversationSession,
  createConversationStorage,
  type ConversationPlayerUpdate,
  type ConversationServices,
} from "./conversation";
import {
  applySourceEquipmentEnchantment,
  captureSourceObjectMagic,
  decodeObjectSpell,
  emptySourceEquipmentEffects,
  isBrokenWand,
  isPotion,
  isSourceObjectCursed,
  isWorkingWand,
  migrateInventorySourceObjects,
  sourceEnchantmentSuffix,
  sourceArmourEnchantmentBonuses,
  sourceWeaponEnchantmentBonus,
  spendWandCharge,
  type DecodedObjectSpell,
  type SourceEquipmentEffects,
} from "./enchantment";
import {
  HEIGHT_SCALE,
  TileType,
  allocateLevelObjectIndex,
  expandIndexedPixels,
  registerLevelObject,
  releaseLevelObject,
  tileAt,
  type GraphicFrame,
  type Level,
  type LevelObject,
} from "./formats";
import {
  containerContents,
  isSourceUndead,
  lookAtObjectText,
  objectNoun,
  sourceObjectDescription,
  sourceBonesIdentityText,
  sourcePunctuatedLookText,
  sourceScaledDamage,
} from "./game-data";
import {
  PlayerInventory,
  inventoryObjectQuantity,
  isInventoryStack,
  type EquipmentSlot,
  type InventorySnapshot,
  type InventoryResult,
} from "./inventory";
import {
  WorldObjects,
  sourceClosestNpcMeleeStrike,
  sourceCritterLootDrops,
  sourceBodyPartHit,
  sourceMeleeImpactSound,
  sourceObjectUsesQuantity,
  sourceSpellPlacement,
} from "./objects";
import {
  SOURCE_PLAYER_STATUS_TICK_SECONDS,
  type PlayerStatus,
  type SourceBedrollSleepResult,
  type SourceFoodConsumptionResult,
} from "./player";
import {
  repairDifficultyIndex,
  repairDurationSeconds,
  repairObjectSkillCheck,
  sourceObjectDurability,
} from "./repair";
import {
  UW1_SPELLS,
  preparedSpell,
  sourceBackfireCurseDice,
  sourceRunicSpellDuration,
  sourceSpellDurationFromMinor,
  spellCastResult,
  type SpellDefinition,
} from "./spells";
import { sourceRandomInteger, sourceRandomMask, sourceRandomModulo, type SourceRandomFunction } from "./rng";

export type InteractionMode = "default" | "talk" | "look" | "pickup" | "use" | "attack";
export type PanelMode = "inventory" | "stats" | "runes";
type CommandMenu = "actions" | "options" | "save" | "restore" | "quit" | "music" | "sound" | "details";

const SOURCE_LIGHT_EQUIPMENT_SLOTS = [
  "rightShoulder",
  "leftShoulder",
  "rightHand",
  "leftHand",
] as const satisfies readonly EquipmentSlot[];

export function sourceCanOpenOptions(
  heldObject: LevelObject | undefined,
  actionPending = false,
  levelIndex = -1,
): boolean {
  return sourceOptionsBlockStringIndex(heldObject, actionPending, levelIndex) === undefined;
}

export function sourceOptionsBlockStringIndex(
  heldObject: LevelObject | undefined,
  actionPending: boolean,
  levelIndex: number,
): number | undefined {
  let stringIndex = heldObject !== undefined || actionPending ? 0xa0 : undefined;
  if (levelIndex === 8) stringIndex = 0x9f;
  return stringIndex;
}

export function sourceCanDrawWeapon(swimCounter: number): boolean {
  return (swimCounter & 0xff) === 0;
}

export function sourceDeepWaterPutsAwayWeapon(
  previousSwimCounter: number,
  swimCounter: number,
): boolean {
  return (swimCounter & 0xff) === 0x60 && (previousSwimCounter & 0xff) !== 0x60;
}

type InventoryHit =
  | { kind: "equipment"; slot: EquipmentSlot }
  | { kind: "slot"; index: number };

export function sourceLockpickAttempt(
  pickLockSkill: number,
  lockHeight: number,
  random: () => number = Math.random,
): "success" | "failure" {
  if (lockHeight === 0x0f || (lockHeight === 0x0e && pickLockSkill < 0x1f)) return "failure";
  const result = skillRoll(pickLockSkill, lockHeight * 3, random);
  return result === SkillRollResult.Success || result === SkillRollResult.CriticalSuccess
    ? "success"
    : "failure";
}

export function sourceRotwormStewIngredients(contents: readonly LevelObject[]): boolean {
  if (contents.length !== 3) return false;
  const required = new Set([0xb8, 0xbe, 0xd9]);
  return contents.every((object) =>
    required.delete(object.itemId) && inventoryObjectQuantity(object) === 1,
  ) && required.size === 0;
}

export function sourceReadableCutsceneNumber(object: LevelObject): number | undefined {
  return !object.enchanted && object.flags !== 0
    ? 0x100 + (object.specialLink & 0x1ff)
    : undefined;
}

export function sourceObjectCutsceneNumber(spell: DecodedObjectSpell): number | undefined {
  return spell.kind === "special" && spell.major === 14 ? spell.minor : undefined;
}

export function isSourceKeyItemId(itemId: number): boolean {
  return itemId === 0x100 || (itemId >= 0x102 && itemId <= 0x10e);
}

export function sourceExplicitKeyAction(
  keyOwner: number,
  lock: LevelObject | undefined,
  door: boolean,
  doorOpen: boolean,
): "already-open" | "no-lock" | "wrong-key" | "unlock" | "lock" {
  if (!lock) return "no-lock";
  if ((lock.flags & 1) !== 0) {
    return (lock.specialLink & 0x1ff) === keyOwner ? "unlock" : "wrong-key";
  }
  if (door && doorOpen) return "already-open";
  if ((lock.specialLink & 0x1ff) !== keyOwner) return "wrong-key";
  return "lock";
}

export function isSourceSpikedDoor(object: LevelObject): boolean {
  return object.itemId >= 0x140 && object.itemId <= 0x14f && (object.owner & 1) !== 0;
}

export function sourceGlowingRockRecipient(
  inventory: readonly LevelObject[],
  hand: LevelObject | undefined,
): LevelObject | undefined {
  if (hand?.itemId === 0x129) return hand;
  return inventory.find((object) => object !== hand && object.itemId === 0x129);
}

export function sourceGlowingRockCombinedQuantity(
  recipient: LevelObject,
  used: LevelObject,
): number {
  return (inventoryObjectQuantity(recipient) + inventoryObjectQuantity(used)) & 0x3ff;
}

export function sourceObjectAllowsUseSpell(itemId: number): boolean {
  const majorClass = itemId >> 6;
  return majorClass === 2 || majorClass === 3 || majorClass === 4;
}

export function sourceHeadFoodEffect(
  itemId: number,
): { nutrition: number; stringIndex: number } | "normal-use" | undefined {
  if (itemId >= 0xb0 && itemId <= 0xbf) return "normal-use";
  if (itemId === 0x92) return { nutrition: 0, stringIndex: 230 };
  if (itemId === 0xce) return { nutrition: 4, stringIndex: 236 };
  if (itemId === 0xcf) return { nutrition: 23, stringIndex: 233 };
  if (itemId === 0xd9) return { nutrition: 4, stringIndex: 234 };
  if (itemId === 0x11b) return { nutrition: 64, stringIndex: 235 };
  if (itemId === 0x125) return { nutrition: 0, stringIndex: 229 };
  return undefined;
}

export function sourceFoodTasteStringIndex(
  quality: number,
  random: SourceRandomFunction = Math.random,
): number {
  const randomTaste = Math.floor(sourceRandomInteger(random) * 0x14 / 0x8000);
  const taste = Math.min(4, (randomTaste + (Math.floor(quality) & 0x3f)) >> 4);
  return 0xac + taste;
}

export function sourceHeldFoodStackAllowed(quantity: number): boolean {
  return Math.max(1, Math.floor(quantity)) <= 1;
}

export function sourceInventorySlotCommand(
  mode: InteractionMode,
  mouseButton: number,
): "look" | "use" {
  if (mouseButton === 2 && mode !== "use") return "look";
  return "use";
}

export function sourceEquippedSlotTogglesWeapon(itemId: number | undefined): boolean {
  return itemId === undefined || itemId < 0x10 || [0x18, 0x19, 0x1a, 0x1f].includes(itemId);
}

export function sourceRangedReleaseSound(itemId: number): number | undefined {
  return itemId === 0x19 || itemId === 0x1a ? 9 : undefined;
}

export function sourcePlayerQuietness(sneakSkill: number): number {
  return Math.max(0, 13 - Math.floor(sneakSkill / 3));
}

export function sourcePlayerVisibility(sneakSkill: number): number {
  return Math.max(0, 15 - Math.floor(sneakSkill / 5));
}

export function sourcePlayerMovementQuietness(
  baseQuietness: number,
  motionRatio: number,
  tileStateActive: boolean,
  specialMovement = false,
): number {
  let quietness = specialMovement
    ? baseQuietness + 4
    : motionRatio > 0
      ? baseQuietness + Math.trunc(motionRatio * 10) - 5
      : 0;
  if (tileStateActive) quietness += 4;
  return THREE.MathUtils.clamp(quietness, 0, 15);
}

// The manual's mouse combat: a high cursor slashes, the middle bashes, a low
// cursor thrusts. Strike indices are [slash, bash, stab] = [0, 1, 2].
export function sourceAttackStrikeForScreenY(screenY = 0): 0 | 1 | 2 {
  const row = sourceAttackRowForScreenY(screenY);
  return [2, 1, 0][row] as 0 | 1 | 2;
}

/**
 * Vertical swing band for a normalized-device screen Y, zero at the bottom of
 * the view. The strike volume raises its reach by a third of the attacker's
 * height per band, so a low click must produce band zero or a floor-height
 * target such as a rat can never be hit. The previous top-anchored row plus a
 * one-based segment pushed low and right-of-centre clicks into bands above
 * the target, and bottom-right clicks swung above the player's own head.
 */
export function sourceAttackRowForScreenY(screenY = 0): 0 | 1 | 2 {
  return THREE.MathUtils.clamp(Math.floor((screenY + 1) * 1.5), 0, 2) as 0 | 1 | 2;
}

/**
 * Swing segment in the same zero-based domain the NPC melee path draws from
 * `sourceRandomModulo(9)`: column + row * 3, rows from the bottom.
 */
export function sourceAttackSegmentForScreenPoint(screenX = 0, screenY = 0): number {
  const column = THREE.MathUtils.clamp(Math.floor((screenX + 1) * 1.5), 0, 2);
  return column + sourceAttackRowForScreenY(screenY) * 3;
}

export function sourceTextureLookStringIndex(
  kind: "wall" | "floor" | "ceiling",
  textureIndex: number,
): number {
  if (kind === "wall") return textureIndex & 0x1ff;
  return THREE.MathUtils.clamp(0x1fe - textureIndex, 0, 0x1ff);
}

export function sourceBridgeLookStringIndex(
  flags: number,
  floorTextureMap: readonly number[],
): number | undefined {
  if ((flags & 7) < 2) return undefined;
  const textureIndex = floorTextureMap[(flags & 7) - 2] ?? floorTextureMap[0] ?? 0;
  return sourceTextureLookStringIndex("floor", textureIndex);
}

export function sourceBonesUseResult(
  bones: Pick<LevelObject, "owner">,
  target: Pick<LevelObject, "itemId" | "quantityFlag" | "specialLink">,
): "no-effect" | "ordinary-buried" | "garamon-wrong-grave" | "garamon-buried" {
  if (target.itemId !== 0x165) return "no-effect";
  if (bones.owner !== 62) return "ordinary-buried";
  if (
    target.quantityFlag &&
    (target.specialLink & 0x200) !== 0 &&
    (target.specialLink & 0x1ff) === 0x21
  ) return "garamon-buried";
  return "garamon-wrong-grave";
}

export function sourceGronkDoorOpenState(action: number, currentlyOpen: boolean): boolean | undefined {
  if (action === 0) return true;
  if (action === 1) return false;
  if (action === 2) return !currentlyOpen;
  return undefined;
}

export function sourceRaceAttitudeApplies(
  talker: LevelObject,
  candidate: LevelObject,
  radius: number,
  race: number,
  candidateCategory: number | undefined,
): boolean {
  if (!talker.mobile || !candidate.mobile) return false;
  if (candidate.itemId !== talker.itemId || candidate.mobile.active === true) return false;
  if (candidateCategory !== race) return false;
  const minimumX = Math.max(1, talker.mobile.homeX - radius);
  const minimumY = Math.max(1, talker.mobile.homeY - radius);
  const maximumX = Math.min(63, talker.mobile.homeX + radius);
  const maximumY = Math.min(63, talker.mobile.homeY + radius);
  return candidate.tileX >= minimumX && candidate.tileX <= maximumX &&
    candidate.tileY >= minimumY && candidate.tileY <= maximumY;
}

export function sourceConversationStackTarget(
  created: LevelObject,
  inventory: readonly LevelObject[],
): LevelObject | undefined {
  if (!created.quantityFlag || (created.specialLink & 0x200) !== 0) return undefined;
  return inventory.find((candidate) =>
    candidate.quantityFlag &&
    (candidate.specialLink & 0x200) === 0 &&
    candidate.itemId === created.itemId &&
    candidate.specialLink + created.specialLink < 0x3e7
  );
}

export function sourceObjectGraphContainsItem(
  object: LevelObject,
  objectTable: readonly (LevelObject | undefined)[],
  itemId: number,
): boolean {
  const visited = new Set<number>();
  const contains = (candidate: LevelObject): boolean => {
    if (candidate.itemId === itemId) return true;
    if (candidate.quantityFlag || visited.has(candidate.listIndex)) return false;
    visited.add(candidate.listIndex);
    const chain = new Set<number>();
    let link = candidate.specialLink;
    while (link > 0 && link < objectTable.length && !chain.has(link)) {
      chain.add(link);
      const child = objectTable[link];
      if (!child) break;
      if (contains(child)) return true;
      link = child.next;
    }
    return false;
  };
  return contains(object);
}

export function spillSourceWorldContainer(
  level: Level,
  container: LevelObject,
  drop: (object: LevelObject, worldX: number, mapY: number) => boolean,
  activateUse: () => void,
  random: () => number = Math.random,
  ignoreLocks = false,
): { locked: boolean; spilled: number } {
  const chain: LevelObject[] = [];
  const visited = new Set<number>();
  let link = container.specialLink;
  while (link > 0 && link < level.objectTable.length && !visited.has(link)) {
    visited.add(link);
    const object = level.objectTable[link];
    if (!object) break;
    chain.push(object);
    link = object.next;
  }
  if (!ignoreLocks && chain.some((object) => object.itemId === 0x10f && (object.flags & 1) !== 0)) {
    return { locked: true, spilled: 0 };
  }

  const intrinsicSpells = chain.filter((object) => object.itemId === 0x120);
  container.specialLink = 0;
  let spilled = 0;
  for (const object of chain) {
    if (object.itemId === 0x10f || object.itemId === 0x120) continue;
    if (object.itemId >= 0x1a0 && object.itemId <= 0x1bf) {
      container.specialLink = object.listIndex;
      activateUse();
      container.specialLink = 0;
      continue;
    }
    const localX = Math.min(7, sourceRandomModulo(random, 8));
    const localY = Math.min(7, sourceRandomModulo(random, 8));
    object.owner = 0;
    if (drop(object, container.tileX + (localX + 0.5) / 8, container.tileY + (localY + 0.5) / 8)) {
      spilled += 1;
    }
  }
  container.specialLink = intrinsicSpells[0]?.listIndex ?? 0;
  for (let index = 0; index < intrinsicSpells.length; index += 1) {
    intrinsicSpells[index]!.next = intrinsicSpells[index + 1]?.listIndex ?? 0;
  }
  if (container.itemId >= 0x80 && container.itemId <= 0x8b) container.itemId |= 1;
  return { locked: false, spilled };
}

const BUTTON_HIT_AREAS: Array<{ mode: InteractionMode; top: number; bottom: number }> = [
  { mode: "talk", top: 27, bottom: 44 },
  { mode: "pickup", top: 45, bottom: 63 },
  { mode: "look", top: 64, bottom: 79 },
  { mode: "attack", top: 80, bottom: 99 },
  { mode: "use", top: 100, bottom: 116 },
];

const SELECTED_BUTTONS: Partial<Record<InteractionMode, { frame: number; x: number; y: number }>> = {
  talk: { frame: 3, x: 7, y: 27 },
  pickup: { frame: 5, x: 6, y: 47 },
  look: { frame: 7, x: 6, y: 65 },
  attack: { frame: 9, x: 8, y: 80 },
  use: { frame: 11, x: 8, y: 99 },
};

const SLOT_LEFT = 240;
const SLOT_TOP = 82;
const SLOT_STEP_X = 19;
const SLOT_STEP_Y = 18;
const SLOT_WIDTH = 19;
const SLOT_HEIGHT = 18;
const HELD_X = 138;
const HELD_Y = 75;
const PANEL_LEFT = 235;
const PANEL_TOP = 6;
const PANEL_IMAGE_LEFT = 236;
const PANEL_IMAGE_TOP = 7;
const CHAIN_X = 272;
const CHAIN_TOP_Y = 3;
const CHAIN_HANDLE_Y = 121;
const PANEL_ROTATE_SECONDS = 2.5;
const COMPASS_X = 113;
const COMPASS_Y = 132;
// The UW1 power gem sits on the left frame edge. UnderworldGodot places its
// gem rect at 320x200 coordinates (4, 139), and the previous (124, 144) drew
// it over the compass.
const POWER_X = 4;
const POWER_Y = 139;
const COMPASS_INDICATOR_CENTERS: ReadonlyArray<readonly [number, number]> = [
  [26.02, 13.98], [33.01, 13.99], [40.46, 12.51], [44, 12.01],
  [48.52, 8.5], [46.51, 7.02], [42, 4.5], [33.49, 3.5],
  [26, 2.49], [18.5, 3.49], [9.99, 4.49], [5.04, 7.01],
  [3.49, 8.49], [5.98, 10.51], [11.99, 11.97], [19.03, 13.5],
];
const FLASK_SLICE_Y = [26, 24, 22, 20, 18, 16, 15, 14, 13, 11, 9, 7, 5] as const;
const SPELL_EFFECT_ICON = new Map<string, number>([
  ["leap", 0], ["slow-fall", 1], ["levitate", 2], ["water-walk", 3], ["fly", 4],
  ["luck", 5],
  ["stealth", 6], ["conceal", 7],
  ["invisibility", 8], ["missile-protection", 9], ["resist-fire", 10], ["freeze-time", 11],
  ["roaming-sight", 12], ["speed", 13], ["telekinesis", 14], ["resist-blows", 15],
  ["thick-skin", 16], ["light", 17], ["iron-flesh", 18], ["night-vision", 19],
  ["daylight", 20],
]);

export interface InteractionCallbacks {
  consumeFood(nutrition: number, itemId: number): SourceFoodConsumptionResult;
  lightChanged(brightness: number, monochrome?: boolean): void;
  worldChanged(): void;
  conversationChanged?(active: boolean): void;
  conversationPlayerUpdate?(update: ConversationPlayerUpdate): void;
  playerSkillChanged?(skill: number, value: number): number;
  spendTrainingPoint?(): boolean;
  spendMana?(amount: number): boolean;
  healPlayer?(amount: number): void;
  curePoison?(): void;
  poisonPlayer?(strength?: number): void;
  cursePlayer?(diceCount: number): void;
  flashViewport?(paletteIndex: number, durationSeconds: number): void;
  restoreMana?(factor: number): void;
  damagePlayer?(amount: number): void;
  setPlayerVitality?(value: number): void;
  grantExperience?(amount: number): void;
  applyPlayerSpellEffect?(effect: string, duration: number): void;
  mapChanged?(active: boolean): void;
  requestMapLevel?(levelIndex: number): Promise<GameAssets>;
  playerMapPosition?(): { worldX: number; mapY: number; height?: number; levelIndex: number };
  saveGame?(slot: number): void;
  restoreGame?(slot: number): void;
  saveNames?(): readonly (string | undefined)[];
  audioChanged?(musicEnabled: boolean, soundEnabled: boolean): void;
  modeChanged?(mode: InteractionMode): void;
  playSound?(soundId: number, velocityOffset?: number): void;
  playInstrumentNote?(itemId: number, digit: number): void;
  detailChanged?(detailLevel: number): void;
  advanceTime?(seconds: number): void;
  playRepairCutscene?(): Promise<void>;
  playSourceCutscene?(cutsceneNumber: number): Promise<void>;
  gateTravel?(levelIndex: number): void;
  showGrave?(stringLink: number): Promise<void>;
  showSourceStill?(cutsceneFileNumber: number, frameNumber: number): Promise<void>;
  sleepWithBedroll?(sleepMethod?: 0 | 1): SourceBedrollSleepResult | "unsafe-terrain" | "enemies-nearby";
  sleepFromAlcohol?(): SourceBedrollSleepResult;
  shakeScreen?(sourceTicks: number): void;
  tybalManaChanged?(mode: "enter" | "exit" | "destroy"): void;
  launchIntoVoid?(): void;
  playerProjectileCameraAdjustment?(launcherHeight: number): number;
  playerProjectileDirection?(): THREE.Vector3;
  playerSwimCounter?(): number;
  worldSurfaceTarget?(
    screenPoint: THREE.Vector2 | undefined,
    maximumDistance: number,
  ): {
    kind: "wall" | "floor" | "ceiling";
    textureIndex: number;
    distance: number;
    worldX?: number;
    mapY?: number;
    height?: number;
  } | undefined;
  random?(): number;
  reseedRandom?(seed: number): void;
  quitGame?(): void;
}

export interface InteractionSnapshot {
  inventory: InventorySnapshot;
  knownRunes: boolean[];
  activeRunes?: number[];
  activeSpellEffects: Array<[string, number]>;
  panelMode: PanelMode;
  musicEnabled: boolean;
  soundEnabled: boolean;
  detailLevel: number;
  conversationGlobals: Array<[number, number[]]>;
  questFlags: number[];
  trapFlags: number[];
  incenseCounter?: number;
  gotCupOfWonder?: boolean;
  silverTreeLevel?: number;
  gotKeyOfTruth?: boolean;
  moonstoneLevel?: number;
  garamonBuried?: boolean;
  tybalOrbDestroyed?: boolean;
  armageddon?: boolean;
}

const EQUIPMENT_HIT_AREAS: Array<{
  slot: EquipmentSlot;
  left: number;
  right: number;
  top: number;
  bottom: number;
}> = [
  { slot: "leftHand", left: 242, right: 259, top: 35, bottom: 51 },
  { slot: "leftShoulder", left: 245, right: 262, top: 13, bottom: 29 },
  { slot: "leftFinger", left: 259, right: 266, top: 56, bottom: 63 },
  { slot: "rightHand", left: 296, right: 312, top: 35, bottom: 51 },
  { slot: "rightShoulder", left: 294, right: 310, top: 13, bottom: 29 },
  { slot: "rightFinger", left: 290, right: 297, top: 56, bottom: 63 },
  { slot: "head", left: 271, right: 284, top: 11, bottom: 28 },
  { slot: "chest", left: 269, right: 286, top: 29, bottom: 50 },
  { slot: "hands", left: 262, right: 293, top: 44, bottom: 55 },
  { slot: "legs", left: 269, right: 286, top: 51, bottom: 66 },
  { slot: "feet", left: 267, right: 289, top: 67, bottom: 81 },
];

const EQUIPMENT_DRAW_POSITIONS: Record<EquipmentSlot, { x: number; y: number }> = {
  leftHand: { x: 241, y: 34 },
  rightHand: { x: 295, y: 34 },
  leftShoulder: { x: 244, y: 12 },
  rightShoulder: { x: 293, y: 12 },
  leftFinger: { x: 254, y: 50 },
  rightFinger: { x: 284, y: 50 },
  legs: { x: 268, y: 26 },
  chest: { x: 262, y: 22 },
  hands: { x: 261, y: 42 },
  feet: { x: 266, y: 66 },
  head: { x: 267, y: 10 },
};

const SOURCE_MAGIC_EQUIPMENT_SLOTS = [
  "head", "chest", "hands", "legs", "feet", "leftFinger", "rightFinger",
] as const satisfies readonly EquipmentSlot[];

export function weaponFrameForHandedness(frame: number, handedness: number): number {
  return frame + (handedness === 0 ? 112 : 0);
}

export function sourceLeechVitality(
  vitality: number,
  random: () => number = Math.random,
): number {
  const damage = 2 + sourceRandomModulo(random, 8) + sourceRandomModulo(random, 8);
  return Math.max(3, vitality - damage);
}

export function sourceDiceRoll(
  count: number,
  sides: number,
  random: () => number = Math.random,
): number {
  let total = 0;
  for (let roll = 0; roll < count; roll += 1) {
    total += 1 + sourceRandomModulo(random, sides);
  }
  return total;
}

export function sourceObjectSpellDefinition(
  spell: DecodedObjectSpell,
): SpellDefinition | undefined {
  if (spell.kind !== "runic") return undefined;
  const objectOnlyDuration = spell.index === 5
    ? { name: "Leap", effect: "leap" }
    : spell.index === 6
      ? { name: "Curse", effect: "luck" }
    : spell.index === 17
      ? { name: "Thick Skin", effect: "thick-skin" }
      : spell.index === 18
        ? { name: "Water Walk", effect: "water-walk" }
        : undefined;
  if (objectOnlyDuration) {
    return {
      ...objectOnlyDuration,
      words: "",
      runes: [],
      circle: 0,
      target: "duration",
    };
  }
  if (spell.index === 49) {
    return {
      name: "Acid",
      words: "",
      runes: [],
      circle: 0,
      target: "target",
      effect: "acid",
    };
  }
  const effectAlias = spell.index === 15
    ? "lightning"
    : spell.index === 22
      ? "resist-fire"
      : undefined;
  return effectAlias
    ? UW1_SPELLS.find((candidate) => candidate.effect === effectAlias)
    : UW1_SPELLS.find((candidate) => candidate.name === spell.name);
}

export function sourceMagicObjectCastTiming(
  elapsedGameSeconds: number,
  nextCastTime: number,
): { cast: boolean; nextCastTime: number } {
  if (elapsedGameSeconds < nextCastTime) return { cast: false, nextCastTime };
  return { cast: true, nextCastTime: elapsedGameSeconds + 0x2fd / 0x400 };
}

export function sourceLightQualityDecrement(
  elapsedUpdateCount: number,
  sourceUpdateCounter: number,
  duration: number,
): number {
  const divisor = Math.max(0, Math.floor(duration));
  if (divisor === 0) return 0;
  let decrement = Math.floor(sourceUpdateCounter) % divisor === 0 ? 1 : 0;
  const elapsed = Math.max(0, Math.floor(elapsedUpdateCount));
  if (elapsed > 1) decrement += Math.floor(elapsed / divisor);
  return decrement;
}

export function sourceFountainUseStringIndex(spellMajor?: number): number {
  return spellMajor === 4 ? 249 : 237;
}

export function sourceAnimatedFountainTarget(
  animation: LevelObject,
  objectTable: readonly (LevelObject | undefined)[],
): LevelObject | undefined {
  if (animation.itemId !== 0x1c9 || animation.next === 0) return undefined;
  const target = objectTable[animation.next];
  return target?.itemId === 0x12e ? target : undefined;
}

export function sourceExplodingBookAtPlayerTile(
  objects: readonly LevelObject[],
  worldX: number,
  mapY: number,
): LevelObject | undefined {
  const tileX = Math.floor(worldX);
  const tileY = Math.floor(mapY);
  return objects.find((object) => (
    object.itemId === 0x114 && object.tileX === tileX && object.tileY === tileY
  ));
}

export type SourceUsePostProcessing = "generic" | "food-handler" | "none";

export function sourceUsePostProcessing(itemId: number): SourceUsePostProcessing {
  const majorClass = itemId >> 6 & 7;
  const minorClass = itemId >> 4 & 3;
  const classIndex = itemId & 0x0f;
  if (majorClass === 2 && minorClass === 1 && classIndex >= 8) return "none";
  if (majorClass === 2 && minorClass === 3) return "food-handler";
  if (majorClass === 4 && minorClass === 3) return "none";
  return "generic";
}

export const SOURCE_HALLUCINATION_DURATION = 3 * SOURCE_PLAYER_STATUS_TICK_SECONDS;

export function sourceMaintainedSpellCount(effects: Iterable<string>): number {
  return [...effects].filter((effect) => effect !== "hallucination").length;
}

export type SourceActiveSpellSlot = [effect: string, remaining: number];

export function sourceAddActiveSpellSlot(
  slots: SourceActiveSpellSlot[],
  effect: string,
  duration: number,
): boolean {
  if (duration <= 0 || slots.length >= 3) return false;
  slots.push([effect, duration]);
  return true;
}

export function sourceActiveSpellDuration(
  slots: readonly SourceActiveSpellSlot[],
  effect: string,
): number {
  return slots.reduce(
    (maximum, [candidate, duration]) => candidate === effect ? Math.max(maximum, duration) : maximum,
    0,
  );
}

export function sourceSpellStabilityStringIndex(remaining: number): 0x89 | 0x8a | 0x8b {
  const stability = Math.ceil(Math.max(0, remaining) / SOURCE_PLAYER_STATUS_TICK_SECONDS);
  return stability <= 2 ? 0x89 : stability <= 0x0a ? 0x8a : 0x8b;
}

export function sourceRockHammerFragment(
  itemId: number,
  random: () => number = Math.random,
): { itemId: number; quantity: number } | undefined {
  if (itemId < 0x153 || itemId > 0x156) return undefined;
  const fragmentId = itemId + 1;
  return fragmentId > 0x156
    ? { itemId: 0x10, quantity: 3 + sourceRandomModulo(random, 6) }
    : { itemId: fragmentId, quantity: 1 };
}

export function sourceIncenseVision(
  counter: number,
  random: () => number = Math.random,
): { counter: number; cutsceneNumber: number } {
  let vision = sourceRandomModulo(random, 3);
  const nextCounter = Math.max(0, Math.min(3, Math.floor(counter))) + (counter < 3 ? 1 : 0);
  if (counter < 3) vision = 3 - nextCounter;
  return { counter: nextCounter, cutsceneNumber: 0x0b + vision };
}

export function sourceCupOfWonderPuzzle(
  instrumentItemId: number,
  notes: string,
  levelIndex: number,
  tileX: number,
  tileY: number,
  alreadyFound: boolean,
): boolean {
  return instrumentItemId === 0x124 &&
    notes === "354237875" &&
    levelIndex === 2 &&
    tileX >= 23 && tileX <= 27 &&
    tileY >= 43 && tileY <= 45 &&
    !alreadyFound;
}

export function sourceFishingResult(
  isWater: boolean,
  playerHeight: number,
  floorHeight: number,
  random: () => number = Math.random,
): "cannot-fish" | "caught" | "no-luck" {
  if (!isWater || playerHeight < floorHeight - 2) return "cannot-fish";
  return sourceRandomModulo(random, 5) === 0 ? "caught" : "no-luck";
}

export function isSourcePoleSwitch(itemId: number, worldObject: boolean): boolean {
  return worldObject && itemId >= 0x170 && itemId <= 0x17f;
}

export function sourceCanReachObject(
  object: LevelObject,
  player: { worldX: number; mapY: number; height: number },
  useDistance: number,
  swimCounter = 0,
  usingPole = false,
): boolean {
  if (useDistance === 0) return true;
  const playerRawX = Math.floor(player.worldX * 8);
  const playerRawY = Math.floor(player.mapY * 8);
  const objectRawX = object.tileX * 8 + object.x;
  const objectRawY = object.tileY * 8 + object.y;
  const deltaX = objectRawX - playerRawX;
  const deltaY = objectRawY - playerRawY;
  if (deltaX * deltaX + deltaY * deltaY > useDistance) return false;
  const counter = swimCounter & 0xff;
  const playerRawZ = Math.round(player.height / HEIGHT_SCALE);
  const submergedAdjustment = counter > 0x50 ? counter >> 3 : 0;
  const heightDifference = playerRawZ - object.z - submergedAdjustment;
  const reachScale = usingPole ? 2 : 1;
  return heightDifference <= reachScale * 0x0c && heightDifference >= reachScale * -0x18;
}

export function sourceSpellTargetingCursor(definition: SpellDefinition): 9 | 10 | undefined {
  if (definition.target !== "target") return undefined;
  return ["magic-arrow", "lightning", "fireball", "acid"].includes(definition.effect) ? 9 : 10;
}

export function sourceSpellManaTiming(
  definition: SpellDefinition,
  result: "success" | "failure" | "backfire",
): "none" | "immediate" | "release" {
  if (result === "failure") return "none";
  return result === "success" && sourceSpellTargetingCursor(definition) === 9
    ? "release"
    : "immediate";
}

export function sourcePlayerMagicAllowed(levelIndex: number, tileMagicDisabled: boolean): boolean {
  return levelIndex !== 8 && !tileMagicDisabled;
}

export function sourceOpenSpellStringIndex(unlocked: boolean): 270 | 271 {
  return unlocked ? 270 : 271;
}

export function sourceNameEnchantmentIdentifies(itemId: number, renderType: number): boolean {
  const objectClass = (itemId >> 6) & 7;
  return objectClass !== 1 && objectClass !== 5 && (renderType & 3) !== 2;
}

export function sourceDetectMonsterReports(
  detections: readonly number[],
  random: () => number = Math.random,
): Array<{ direction: number; count: number }> {
  const maximum = Math.max(0, ...detections.slice(0, 8));
  if (maximum === 0) return [];
  const primaryDirection = detections.indexOf(maximum);
  const reports = [{ direction: primaryDirection, count: maximum }];
  const secondaryThreshold = Math.min(maximum, 3);
  const start = sourceRandomMask(random, 7);
  for (let offset = 0; offset < 8; offset += 1) {
    const direction = (start + offset) & 7;
    const count = detections[direction] ?? 0;
    if (direction !== primaryDirection && count > secondaryThreshold) {
      reports.push({ direction, count });
      break;
    }
  }
  return reports;
}

export function sourceManualSpellCancellation(
  effect: string,
  remaining: number,
): { effect: string; remaining: number } | undefined {
  if (effect !== "fly" && effect !== "levitate") return undefined;
  return { effect: "slow-fall", remaining };
}

export function sourcePromptedTargetClick(hasTarget: boolean): "apply" | "cancel" {
  return hasTarget ? "apply" : "cancel";
}

export function sourceAttitudeSpellTransition(
  effect: "fear" | "paralyze" | "ally" | "confusion",
  mobile: { goal: number; goalTarget: number; attitude: number; allied?: boolean },
  affected: boolean,
): boolean {
  if (!affected) return false;
  if (effect === "fear") {
    mobile.goal = 6;
    mobile.goalTarget = 1;
  } else if (effect === "paralyze") {
    mobile.goal = 7;
    mobile.goalTarget = 1;
    mobile.attitude = 1;
  } else if (effect === "confusion") {
    mobile.goal = 2;
    mobile.goalTarget = 1;
    mobile.attitude = 1;
  } else {
    if (!mobile.allied) {
      mobile.goal = 2;
      mobile.goalTarget = 0;
    }
    mobile.allied = true;
    mobile.attitude = 3;
  }
  return true;
}

export function sourceFlameWindTiles(
  worldX: number,
  mapY: number,
  directionX: number,
  directionZ: number,
): Array<{ tileX: number; tileY: number }> {
  const tileX = Math.floor(worldX + directionX * 4);
  const tileY = Math.floor(mapY - directionZ * 4);
  return sourceSpellCrossTiles(tileX, tileY);
}

function sourceSpellCrossTiles(
  tileX: number,
  tileY: number,
): Array<{ tileX: number; tileY: number }> {
  return [
    { tileX, tileY },
    { tileX: tileX + 1, tileY },
    { tileX: tileX - 1, tileY },
    { tileX, tileY: tileY + 1 },
    { tileX, tileY: tileY - 1 },
  ];
}

export function applySourceUw1DeathQuestFlags(questFlags: Uint16Array, whoAmI: number): void {
  if (whoAmI === 0x18) questFlags[6] = 1;
  else if (whoAmI === 0x1b) questFlags[37] = (questFlags[37] ?? 0) & 0xfb;
  else if (whoAmI === 0x6e) questFlags[4] = 1;
  else if (whoAmI === 0x8e) questFlags[11] = 1;
  else if (whoAmI === 0xe7) questFlags[37] = (questFlags[37] ?? 0) | 4;
}

export function sourceUw1FatalNpcResult(
  whoAmI: number,
  specialDeathState: number,
): { health: number; awardExperience: number; specialDeathState: number } | undefined {
  if (whoAmI === 0x0b) return { health: 0x3c, awardExperience: 0, specialDeathState };
  if (whoAmI !== 0x16) return undefined;
  return {
    health: 1,
    awardExperience: specialDeathState === 0 ? 500 : 0,
    specialDeathState: 1,
  };
}

const UW1_TALISMAN_IDS = new Set([0x0a, 0x36, 0x37, 0x93, 0x97, 0xae, 0xbf, 0x11f, 0x136]);

export function sourceUw1TalismanSacrifice(
  levelIndex: number,
  tileX: number,
  tileY: number,
  itemId: number,
  garamonBuried: boolean,
  talismansRemaining: number,
): number | undefined {
  if (levelIndex !== 7 || !garamonBuried || talismansRemaining <= 0 ||
    tileX < 30 || tileX > 34 || tileY < 31 || tileY > 34 || !UW1_TALISMAN_IDS.has(itemId)) {
    return undefined;
  }
  return talismansRemaining - 1;
}

export function sourceSilverSeedTerrain(textureIndex: number): boolean {
  const terrain = textureIndex - 210;
  return (terrain >= 5 && terrain <= 11) ||
    (terrain >= 18 && terrain <= 22) ||
    (terrain >= 27 && terrain <= 31) ||
    (terrain >= 35 && terrain <= 40);
}

export function sourceDirectionStringOffset(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
): number {
  const x = targetX - sourceX;
  const y = targetY - sourceY;
  if (Math.floor(Math.abs(x) / 2) > Math.abs(y)) return x <= 0 ? 6 : 2;
  if (Math.floor(Math.abs(y) / 2) <= Math.abs(x)) {
    if (x >= 0) return y >= 0 ? 0 : 2;
    return y <= 0 ? 5 : 7;
  }
  return y <= 0 ? 4 : 0;
}

export function sourceWardDamage(
  castingSkill: number,
  random: SourceRandomFunction = Math.random,
): number {
  const casting = THREE.MathUtils.clamp(Math.floor(castingSkill), 0, 0xff);
  return 3 + Math.floor(sourceRandomInteger(random) * casting / 0x8000);
}

export function configureSourceWardGraph(
  ward: LevelObject,
  trap: LevelObject,
  tileX: number,
  tileY: number,
): void {
  ward.itemId = 0x1a0;
  ward.flags = 0;
  ward.enchanted = true;
  ward.doorDirection = true;
  ward.quantityFlag = true;
  ward.hidden = true;
  ward.x = 3;
  ward.y = 3;
  ward.heading = 0;
  ward.quality = tileX & 0x3f;
  ward.owner = tileY & 0x3f;
  ward.specialLink = trap.listIndex;
  trap.itemId = 0x189;
  trap.flags = 1;
  trap.enchanted = false;
  trap.doorDirection = true;
  trap.quantityFlag = true;
  trap.hidden = true;
  trap.x = 3;
  trap.y = 3;
  trap.heading = 0;
  trap.quality = 0x3f;
  trap.owner = 0;
  trap.specialLink = 0;
}

export function sourceShrineSkillIncrease(
  skillIndex: number,
  currentValue: number,
  strength: number,
  dexterity: number,
  intelligence: number,
  random: () => number = Math.random,
): { value: number; improved: boolean } {
  const governingAttribute = skillIndex < 7 ? 0 : skillIndex < 10 ? 2 : 1;
  const attributeValue = [strength, dexterity, intelligence][governingAttribute] ?? 0;
  if ((attributeValue << 1) < currentValue || currentValue >= 30) {
    return { value: currentValue, improved: false };
  }
  let value = currentValue + 1;
  if (governingAttribute !== 0 && Math.floor(attributeValue / 2) > value) value += 1;
  if (value < attributeValue) {
    const ranges = [0x19, 0x28, 0x0a];
    if (sourceRandomModulo(random, ranges[governingAttribute]!) < attributeValue - value) {
      value += 1;
    }
  }
  return { value: Math.min(30, value), improved: true };
}

export function sourceShrineGroupSkillCandidate(
  baseSkill: number,
  skillCount: number,
  manaSkill: number,
  random: SourceRandomFunction = Math.random,
): number {
  if (baseSkill === 7 && manaSkill < 8 && sourceRandomMask(random, 2) !== 0) return 7;
  const count = Math.max(1, Math.floor(skillCount));
  const offset = Math.floor(sourceRandomInteger(random) * count / 0x8000);
  return baseSkill + Math.min(count - 1, offset);
}

export function sourceUw1DreamStage(
  quest: number,
  levelIndex: number,
  foodFactor: 0 | 1,
  garamonBuried: boolean,
  random: () => number = Math.random,
): number | undefined {
  let stage = -1;
  if ((quest & 1) !== 0) {
    if (levelIndex > 0 && (quest & 2) === 0) stage = 1;
    else if ((quest & 4) !== 0) stage = 2;
    else if ((quest & 8) !== 0) stage = 3;
  } else stage = 0;
  if (stage < 0 && sourceRandomModulo(random, 4 + foodFactor * 4) === 0) {
    stage = 4 + sourceRandomModulo(random, 6);
    if ((quest & (1 << stage)) !== 0) stage = -1;
  }
  return stage >= 0 && !garamonBuried ? stage : undefined;
}

export class InteractionController {
  private mode: InteractionMode = "default";
  private readonly inventory: PlayerInventory;
  private readonly context: CanvasRenderingContext2D;
  private readonly nextRandom: SourceRandomFunction =
    (): number => this.callbacks.random?.() ?? Math.random();
  private quantityAction: ((quantity: number) => void) | undefined;
  private pendingQuantityDrop:
    | { kind: "conversation" | "hud"; x: number; y: number }
    | { kind: "world"; screenPoint?: THREE.Vector2 }
    | undefined;
  private confirmationAction: ((confirmed: boolean) => void) | undefined;
  private mantraPrompt = false;
  private useTool: LevelObject | undefined;
  private repairInProgress = false;
  private vitality = 34;
  private maximumVitality = 34;
  private mana = 0;
  private maximumMana = 0;
  private poisoned = false;
  private poisonStrength = 0;
  private foodLevel = 0;
  private elapsedGameSeconds = 0;
  private nextMagicObjectCastTime = 0;
  private incenseCounter = 0;
  private gotCupOfWonder = false;
  private silverTreeLevel = 0;
  private gotKeyOfTruth = false;
  private moonstoneLevel = 2;
  private garamonBuried = false;
  private tybalOrbDestroyed = false;
  private armageddon = false;
  private instrument: { itemId: number; notes: string } | undefined;
  private activeLightBrightness = 0;
  private sourceStatusUpdateCounter = 0;
  private sourceStatusUpdateSerial: number | undefined;
  private weaponAnimation: {
    frames: number[];
    position: number;
    elapsed: number;
    holdLast: boolean;
  } | undefined;
  private pendingAttack: {
    damage: number;
    attackScore: number;
    damageResolver?: (rollResult: SkillRollResult) => number;
    remaining: number;
    screenPoint?: THREE.Vector2;
  } | undefined;
  private attackCharging = false;
  private attackCharge = 0;
  private attackStrike = 0;
  private attackScreenPoint: THREE.Vector2 | undefined;
  private compassHeading = 0;
  private powerGemFrame = 0;
  private maximumPowerElapsed = 0;
  private playerName = "Avatar";
  private playerClassIndex = 0;
  private playerGender = 0;
  private playerHandedness = 0;
  private playerAppearance = 0;
  private playerDifficulty = 0;
  private playerLevel = 1;
  private playerStrength = 20;
  private playerDexterity = 16;
  private playerIntelligence = 12;
  private playerExperience = 50;
  private playerTrainingPoints = 1;
  private playerSkills: readonly number[] = new Array(20).fill(0);
  private statsOffset = 0;
  private readonly knownRunes: boolean[] = new Array(24).fill(false);
  private readonly activeRunes: number[] = [];
  private readonly activeSpellSlots: SourceActiveSpellSlot[] = [];
  private readonly activeSpellEffects = new Map<string, number>();
  private pendingSpell: SpellDefinition | undefined;
  private pendingSpellManaCost = 0;
  private panelMode: PanelMode = "inventory";
  private panelTransition: {
    from: PanelMode;
    to: PanelMode;
    elapsed: number;
  } | undefined;
  private readonly conversationStorage = createConversationStorage();
  private readonly npcInventories = new WeakMap<LevelObject, LevelObject[]>();
  private conversation: ConversationSession | undefined;
  private temporaryConversationNpc: LevelObject | undefined;
  private afterTemporaryConversation: (() => void) | undefined;
  private conversationDraft = "";
  private previousSwimCounter = 0;
  private mapVisible = false;
  private mapAssets: GameAssets | undefined;
  private mapEraseMode = false;
  private mapNotePosition: { x: number; y: number } | undefined;
  private commandMenu: CommandMenu = "actions";
  private musicEnabled = true;
  private soundEnabled = true;
  private detailLevel = 3;
  private equippedCursedObjects = new Set<LevelObject>();

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private world: WorldObjects,
    private activation: ActivationSystem,
    private assets: GameAssets,
    private readonly canvas: HTMLCanvasElement,
    private readonly message: HTMLElement,
    private readonly quantityInput: HTMLInputElement,
    readonly callbacks: InteractionCallbacks,
  ) {
    const source = callbacks.random as SourceRandomFunction | undefined;
    if (source?.nextInteger) this.nextRandom.nextInteger = source.nextInteger;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D interaction canvas is unavailable");
    this.context = context;
    this.inventory = new PlayerInventory(
      assets.objectProperties,
      assets.specificObjectProperties,
      20,
      assets.itemCombinationRules,
      {
        allocate: () => {
          const index = allocateLevelObjectIndex(this.assets.level, false);
          if (index === undefined) throw new RangeError("The UW1 static object table has no free inventory slot");
          return index;
        },
        register: (object) => {
          const current = this.assets.level.objectTable[object.listIndex];
          const currentIsWorldObject = current !== undefined && this.assets.level.objects.includes(current);
          if (object.listIndex < 0x100 || object.listIndex >= 0x400 || currentIsWorldObject) {
            const index = allocateLevelObjectIndex(this.assets.level, false);
            if (index === undefined) throw new RangeError("The UW1 static object table has no free inventory slot");
            object.listIndex = index;
          }
          registerLevelObject(this.assets.level, object, false);
        },
        release: (object) => releaseLevelObject(this.assets.level, object),
      },
    );
    this.conversationStorage.questFlags[36] = 8;
    this.quantityInput.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (this.mapNotePosition) {
        if (event.key === "Enter") this.submitMapNote();
        if (event.key === "Escape") this.cancelMapNote();
        return;
      }
      if (this.confirmationAction) {
        if (event.key === "Enter") this.submitConfirmation();
        if (event.key === "Escape") this.cancelConfirmation();
        return;
      }
      if (this.mantraPrompt) {
        if (event.key === "Enter") this.submitMantra();
        if (event.key === "Escape") this.cancelMantra();
        return;
      }
      if (event.key === "Enter") this.submitQuantity();
      if (event.key === "Escape") this.cancelQuantity();
    });
    this.render();
  }

  changeWorld(world: WorldObjects, activation: ActivationSystem, assets: GameAssets): void {
    this.inventory.syncSourceLinks();
    const inventoryObjects = this.inventory.allObjects();
    migrateInventorySourceObjects(
      inventoryObjects,
      this.assets.level,
      assets.level,
      this.assets.objectProperties,
    );
    this.world = world;
    this.activation = activation;
    this.assets = assets;
    this.inventory.syncSourceLinks();
    this.pendingSpell = undefined;
    this.pendingSpellManaCost = 0;
    this.inventory.closeWorldContainers();
    this.render();
  }

  setMode(mode: InteractionMode): void {
    if (this.conversation) return;
    if (
      mode === "attack" && this.mode !== "attack" &&
      !sourceCanDrawWeapon(this.callbacks.playerSwimCounter?.() ?? 0)
    ) return;
    this.mode = this.mode === mode ? "default" : mode;
    if (this.mode !== "use") this.useTool = undefined;
    if (this.mode !== "attack") {
      this.attackCharging = false;
      this.attackScreenPoint = undefined;
      this.weaponAnimation = undefined;
    }
    this.canvas.dataset.mode = this.mode;
    this.callbacks.modeChanged?.(this.mode);
    this.render();
  }

  syncPlayerSwimmingState(): void {
    const swimCounter = this.callbacks.playerSwimCounter?.() ?? 0;
    const putAwayWeapon = sourceDeepWaterPutsAwayWeapon(this.previousSwimCounter, swimCounter);
    this.previousSwimCounter = swimCounter;
    if (putAwayWeapon && this.mode === "attack") this.setMode("default");
  }

  setPanelMode(mode: PanelMode, animate = true): void {
    if (animate) {
      this.transitionPanel(mode);
      return;
    }
    this.panelMode = mode;
    this.panelTransition = undefined;
    this.render();
  }

  learnRune(rune: number): boolean {
    const runeIndex = rune >= 0xe8 && rune <= 0xff ? rune - 0xe8 : rune;
    if (!Number.isInteger(runeIndex) || runeIndex < 0 || runeIndex >= 24) return false;
    if (this.knownRunes[runeIndex]) return true;
    this.knownRunes[runeIndex] = true;
    this.render();
    return true;
  }

  performSelectedAction(screenPoint?: THREE.Vector2): void {
    if (this.mode === "default") return;
    if (this.mode === "attack") {
      this.beginAttack(screenPoint);
      this.attackCharge = 100;
      this.releaseAttack(screenPoint);
      return;
    }
    if (this.mode === "look") {
      this.lookAtWorld(screenPoint);
      return;
    }
    const target = this.interactionTarget(false, screenPoint)?.object;
    if (this.mode === "use" && this.useTool && !target) {
      this.useTool = undefined;
      this.render();
      return;
    }
    if (!target) {
      const messageIndex = this.mode === "pickup"
          ? 155
          : this.mode === "talk"
            ? 156
            : 152;
      this.show(this.assets.strings.get(1, messageIndex));
      return;
    }

    if ((this.mode === "pickup" || this.mode === "use") && !this.canReach(target)) {
      if (this.useTool) {
        this.useTool = undefined;
        this.render();
      }
      this.show(this.assets.strings.get(1, this.mode === "pickup" ? 94 : 185));
      return;
    }

    switch (this.mode) {
      case "pickup":
        this.pickup(target);
        break;
      case "use":
        this.use(target);
        break;
      case "talk":
        this.talk(target);
        break;
      default:
        break;
    }
  }

  performContextAction(screenPoint?: THREE.Vector2): void {
    if (this.mode === "default") {
      this.lookAtWorld(screenPoint);
      return;
    }
    this.performSelectedAction(screenPoint);
  }

  performDirectUse(): void {
    const target = this.interactionTarget(true)?.object;
    if (!target) {
      this.show(this.assets.strings.get(1, 94));
      return;
    }
    if (!this.canReach(target)) {
      this.show(this.assets.strings.get(1, 185));
      return;
    }
    this.use(target);
  }

  dropHeldInWorld(): boolean {
    const object = this.inventory.hand;
    if (!object || !this.world.dropObject(this.camera, object)) return false;
    const containsMoonstone = sourceObjectGraphContainsItem(
      object,
      this.assets.level.objectTable,
      0x126,
    );
    this.inventory.takeHand();
    if (containsMoonstone) this.moonstoneLevel = this.assets.level.index + 1;
    this.render();
    return true;
  }

  throwHeldInWorld(screenPoint?: THREE.Vector2): boolean {
    const object = this.inventory.hand;
    if (!object) return false;
    const containsMoonstone = sourceObjectGraphContainsItem(
      object,
      this.assets.level.objectTable,
      0x126,
    );
    const mass = this.assets.objectProperties[object.itemId]?.mass ?? 1;
    const damage = Math.max(1, 1 + Math.floor(mass / 4));
    const attackScore = (this.playerSkills[2] ?? 0) + Math.floor(this.playerDexterity / 7) + 7;
    const playerHeight = this.assets.objectProperties[0x7f]?.height ?? 0x17;
    const heightAdjustment = this.callbacks.playerProjectileCameraAdjustment?.(playerHeight) ?? 0;
    if (!this.world.launchThrownObject(
      this.camera,
      object,
      damage,
      attackScore,
      heightAdjustment,
      this.pointerProjectileDirection(screenPoint),
    )) return false;
    this.inventory.takeHand();
    if (containsMoonstone) this.moonstoneLevel = this.assets.level.index + 1;
    this.render();
    return true;
  }

  prepareLevelChange(worldX: number, mapY: number): LevelObject | undefined {
    const object = this.inventory.hand;
    if (!object || !this.world.dropObjectAt(worldX, mapY, object)) return undefined;
    const containsMoonstone = sourceObjectGraphContainsItem(
      object,
      this.assets.level.objectTable,
      0x126,
    );
    this.inventory.takeHand();
    if (containsMoonstone) this.moonstoneLevel = this.assets.level.index + 1;
    this.render();
    return object;
  }

  inventoryObjects(): readonly LevelObject[] {
    return this.inventory.allObjects();
  }

  snapshot(): InteractionSnapshot {
    return {
      inventory: this.inventory.snapshot(),
      knownRunes: [...this.knownRunes],
      activeRunes: [...this.activeRunes],
      activeSpellEffects: [
        ...this.activeSpellSlots.map(([effect, remaining]) => [effect, remaining] as [string, number]),
        ...this.activeSpellEffects.has("hallucination")
          ? [["hallucination", this.activeSpellEffects.get("hallucination")!] as [string, number]]
          : [],
      ],
      panelMode: this.panelMode,
      musicEnabled: this.musicEnabled,
      soundEnabled: this.soundEnabled,
      detailLevel: this.detailLevel,
      conversationGlobals: [...this.conversationStorage.globals].map(([slot, values]) => [slot, [...values]]),
      questFlags: [...this.conversationStorage.questFlags],
      trapFlags: [...this.conversationStorage.trapFlags],
      incenseCounter: this.incenseCounter,
      gotCupOfWonder: this.gotCupOfWonder,
      silverTreeLevel: this.silverTreeLevel,
      gotKeyOfTruth: this.gotKeyOfTruth,
      moonstoneLevel: this.moonstoneLevel,
      garamonBuried: this.garamonBuried,
      tybalOrbDestroyed: this.tybalOrbDestroyed,
      armageddon: this.armageddon,
    };
  }

  restore(snapshot: InteractionSnapshot): void {
    this.inventory.restore(snapshot.inventory);
    this.syncEquippedCurses(false);
    for (let index = 0; index < this.knownRunes.length; index += 1) {
      this.knownRunes[index] = snapshot.knownRunes[index] ?? false;
    }
    this.activeRunes.splice(0, this.activeRunes.length, ...(snapshot.activeRunes ?? []));
    this.activeSpellSlots.splice(0);
    this.activeSpellEffects.clear();
    for (const [effect, remaining] of snapshot.activeSpellEffects) {
      if (effect === "hallucination") {
        this.activeSpellEffects.set(effect, remaining);
        this.callbacks.applyPlayerSpellEffect?.(effect, remaining);
      } else if (this.activeSpellSlots.length < 3) {
        this.activeSpellSlots.push([effect, remaining]);
      }
    }
    for (const effect of new Set(this.activeSpellSlots.map(([effect]) => effect))) {
      this.refreshActiveSpellEffect(effect);
    }
    this.panelMode = snapshot.panelMode;
    this.musicEnabled = snapshot.musicEnabled;
    this.soundEnabled = snapshot.soundEnabled;
    this.detailLevel = snapshot.detailLevel;
    this.commandMenu = "actions";
    this.conversationStorage.globals.clear();
    for (const [slot, values] of snapshot.conversationGlobals) this.conversationStorage.globals.set(slot, [...values]);
    this.conversationStorage.questFlags.set(snapshot.questFlags);
    this.conversationStorage.trapFlags.set(snapshot.trapFlags);
    this.incenseCounter = snapshot.incenseCounter ?? 0;
    this.gotCupOfWonder = snapshot.gotCupOfWonder ?? false;
    this.silverTreeLevel = snapshot.silverTreeLevel ?? 0;
    this.gotKeyOfTruth = snapshot.gotKeyOfTruth ?? false;
    this.moonstoneLevel = snapshot.moonstoneLevel ?? 2;
    this.garamonBuried = snapshot.garamonBuried ?? false;
    this.tybalOrbDestroyed = snapshot.tybalOrbDestroyed ?? false;
    this.armageddon = snapshot.armageddon ?? false;
    this.pendingSpell = undefined;
    this.pendingSpellManaCost = 0;
    this.callbacks.audioChanged?.(this.musicEnabled, this.soundEnabled);
    this.callbacks.detailChanged?.(this.detailLevel);
    this.updateLightLevel();
    this.render();
  }

  get conversationActive(): boolean {
    return this.conversation !== undefined;
  }

  get mapActive(): boolean {
    return this.mapVisible;
  }

  get holdingObject(): boolean {
    return this.inventory.hand !== undefined;
  }

  get silverTreeDungeonLevel(): number {
    return this.silverTreeLevel;
  }

  get searchSkill(): number {
    return this.playerSkills[11] ?? 0;
  }

  openOptions(): boolean {
    const blockStringIndex = sourceOptionsBlockStringIndex(
      this.inventory.hand,
      this.pendingSpell !== undefined || this.pendingAttack !== undefined || this.useTool !== undefined,
      this.assets.level.index,
    );
    if (blockStringIndex !== undefined) {
      this.show(this.assets.strings.get(1, blockStringIndex));
      return false;
    }
    this.commandMenu = "options";
    this.render();
    return true;
  }

  openSaveMenu(): void {
    if (!this.openOptions()) return;
    this.openSaveRestoreMenu("save");
  }

  openRestoreMenu(): void {
    if (!this.openOptions()) return;
    this.openSaveRestoreMenu("restore");
  }

  openQuitMenu(): void {
    if (!this.openOptions()) return;
    this.commandMenu = "quit";
    this.render();
  }

  toggleMusic(): void {
    this.musicEnabled = !this.musicEnabled;
    this.callbacks.audioChanged?.(this.musicEnabled, this.soundEnabled);
    this.render();
  }

  toggleSound(): void {
    this.soundEnabled = !this.soundEnabled;
    this.callbacks.audioChanged?.(this.musicEnabled, this.soundEnabled);
    this.render();
  }

  cycleDetail(): void {
    this.detailLevel = (this.detailLevel + 1) & 3;
    this.callbacks.detailChanged?.(this.detailLevel);
    this.render();
  }

  cancelCommand(): void {
    if (this.commandMenu === "actions") return;
    this.commandMenu = "actions";
    this.render();
  }

  flipPanel(): void {
    if (!this.panelTransition) {
      this.transitionPanel(this.panelMode === "inventory" ? "stats" : "inventory");
    }
  }

  castPreparedRunes(): void {
    this.castPreparedSpell();
  }

  useTrackingSkill(): void {
    this.showMonsterActivity(this.playerSkills[12] ?? 0, 8);
  }

  makeCamp(): void {
    this.useBedroll(false);
  }

  beginKeyboardAttack(strike: 0 | 1 | 2): boolean {
    const screenY = strike === 0 ? 0 : strike === 1 ? -1 : 1;
    return this.beginAttack(new THREE.Vector2(0, screenY));
  }

  cursorFrame(x: number, viewportCursor?: number): GraphicFrame | null | undefined {
    const spellCursor = this.pendingSpell ? sourceSpellTargetingCursor(this.pendingSpell) : undefined;
    if (spellCursor !== undefined) return this.assets.cursorFrames[spellCursor];
    if (this.inventory.hand) return this.assets.objectFrames[this.inventory.hand.itemId];
    if (this.useTool) return this.assets.objectFrames[this.useTool.itemId];
    if (this.mapVisible) return this.assets.cursorFrames[this.mapEraseMode ? 13 : x < 256 ? 14 : 12];
    if (this.attackCharging) return this.assets.cursorFrames[9];
    if (viewportCursor !== undefined) return this.assets.cursorFrames[viewportCursor];
    return this.assets.cursorFrames[0];
  }

  openMap(): void {
    if (this.conversation || this.mapVisible) return;
    this.mapVisible = true;
    this.mapAssets = this.assets;
    this.mapEraseMode = false;
    this.callbacks.mapChanged?.(true);
    this.render();
  }

  handleMapKey(event: KeyboardEvent): boolean {
    if (!this.mapVisible) return false;
    if (this.mapNotePosition) return true;
    if (["Escape", "Enter", "Space"].includes(event.code)) this.closeMap();
    return true;
  }

  handleInstrumentKey(event: KeyboardEvent): boolean {
    if (!this.instrument) return false;
    event.preventDefault();
    if (event.repeat) return true;
    if (/^[0-9]$/.test(event.key)) {
      this.instrument.notes += event.key;
      this.callbacks.playInstrumentNote?.(this.instrument.itemId, Number(event.key));
      return true;
    }
    if (event.key === "Escape") this.stopInstrument();
    return true;
  }

  handleConversationKey(event: KeyboardEvent): boolean {
    const conversation = this.conversation;
    if (!conversation) return false;
    event.preventDefault();
    if (conversation.state === "ended") {
      this.closeConversation();
      return true;
    }
    if (conversation.state === "more") {
      if (event.key === " " || event.key === "Enter") {
        conversation.continueMore();
        this.render();
      }
      return true;
    }
    if (conversation.state === "menu") {
      const choice = Number(event.key) - 1;
      if (Number.isInteger(choice) && conversation.choose(choice)) this.render();
      return true;
    }
    if (conversation.state === "input") {
      if (event.key === "Enter") {
        conversation.submit(this.conversationDraft);
        this.conversationDraft = "";
      } else if (event.key === "Backspace") {
        this.conversationDraft = this.conversationDraft.slice(0, -1);
      } else if (event.key.length === 1 && this.conversationDraft.length < 72) {
        this.conversationDraft += event.key;
      }
      this.render();
      return true;
    }
    return true;
  }

  handleConversationPoint(x: number, y: number): boolean {
    const conversation = this.conversation;
    const hit = this.conversationTradeHit(x, y);
    if (!conversation || !hit) return false;
    if (hit.side === "npc") {
      if (this.inventory.hand) return true;
      const slot = hit.slot;
      if (conversation.toggleNpcTradeSlot(slot)) this.render();
      return true;
    }
    if (this.inventory.hand) {
      this.placeHandInPlayerTradeSlot(hit.slot);
      return true;
    }
    if (conversation.togglePlayerTradeSlot(hit.slot)) this.render();
    return true;
  }

  canBeginConversationDrag(x: number, y: number, mouseButton = 0): boolean {
    if (!this.conversation || mouseButton !== 0 || this.inventory.hand) return false;
    const hit = this.conversationTradeHit(x, y);
    if (hit && this.conversation.tradeSlotObject(hit.side, hit.slot)) return true;
    return this.canBeginInventoryDrag(x, y, mouseButton);
  }

  beginConversationDrag(x: number, y: number): boolean {
    const conversation = this.conversation;
    if (!conversation || !this.canBeginConversationDrag(x, y, 0)) return false;
    const hit = this.conversationTradeHit(x, y);
    if (!hit) return this.beginInventoryDrag(x, y);
    const object = conversation.tradeSlotObject(hit.side, hit.slot);
    if (!object) return false;
    const take = (quantity: number): void => {
      const available = inventoryObjectQuantity(object);
      const result = quantity < available
        ? this.inventory.pickupWorldQuantity(object, quantity)
        : this.inventory.pickupWorld(object, this.prepareInventoryObjectGraph(object));
      if (result === "picked-up" && quantity >= available) {
        conversation.takeTradeSlot(hit.side, hit.slot);
      }
      this.handleInventoryResult(result);
      this.finishPendingQuantityDrop(result);
    };
    if (isInventoryStack(object)) {
      this.requestQuantity(inventoryObjectQuantity(object), take);
    } else {
      take(1);
    }
    return true;
  }

  endConversationDrag(x: number, y: number): boolean {
    if (!this.inventory.hand && this.quantityAction) {
      this.pendingQuantityDrop = { kind: "conversation", x, y };
      return true;
    }
    const hit = this.conversationTradeHit(x, y);
    if (hit?.side === "player") return this.placeHandInPlayerTradeSlot(hit.slot);
    if (this.inventoryHit(x, y)) return this.handleHudPoint(x, y, 0);
    return false;
  }

  endInventoryDragOnHud(x: number, y: number): boolean {
    if (!this.inventory.hand && this.quantityAction) {
      this.pendingQuantityDrop = { kind: "hud", x, y };
      return true;
    }
    return this.handleHudPoint(x, y, 0);
  }

  endInventoryDragInWorld(screenPoint?: THREE.Vector2): boolean {
    if (!this.inventory.hand && this.quantityAction) {
      this.pendingQuantityDrop = {
        kind: "world",
        screenPoint: screenPoint?.clone(),
      };
      return true;
    }
    return this.throwHeldInWorld(screenPoint);
  }

  get armourProtection(): number {
    return this.inventory.armourProtection;
  }

  get combatDefense(): number {
    return this.combatDefenseForBodyPart(0);
  }

  combatDefenseForBodyPart(bodyPart: number): number {
    const equipment = this.sourceEquipmentEffects;
    return (this.playerSkills[1] ?? 0) + (this.activeSpellEffects.has("luck") ? 3 : 0) +
      equipment.luckProtection +
      this.wornArmourEnchantmentBonus(bodyPart).protection;
  }

  combatToughnessForBodyPart(bodyPart: number): number {
    const equipment = this.sourceEquipmentEffects;
    const spellToughness = Math.max(
      this.activeSpellEffects.has("iron-flesh") ? 5 : 0,
      this.activeSpellEffects.has("thick-skin") ? 3 : 0,
      this.activeSpellEffects.has("resist-blows") ? 2 : 0,
      equipment.damageResistance,
    );
    return this.inventory.armourToughness(bodyPart) +
      this.wornArmourEnchantmentBonus(bodyPart).toughness + spellToughness;
  }

  get visibilityScore(): number {
    const equipment = this.sourceEquipmentEffects;
    if (this.activeSpellEffects.has("invisibility") || equipment.invisibility) return 0;
    const base = sourcePlayerVisibility(this.playerSkills[13] ?? 0);
    return this.activeSpellEffects.has("conceal") || equipment.conceal ? Math.max(0, base - 5) : base;
  }

  get quietnessScore(): number {
    const equipment = this.sourceEquipmentEffects;
    if (this.activeSpellEffects.has("stealth") || equipment.stealth) return 0;
    return sourcePlayerQuietness(this.playerSkills[13] ?? 0);
  }

  get worldFrozen(): boolean {
    return this.repairInProgress || this.activeSpellEffects.has("freeze-time") ||
      this.sourceEquipmentEffects.freezeTime;
  }

  get equipmentEffects(): SourceEquipmentEffects {
    return this.sourceEquipmentEffects;
  }

  get isTybalOrbDestroyed(): boolean {
    return this.tybalOrbDestroyed;
  }

  applyExternalSpellEffect(effect: string, duration: number): void {
    this.applySourceDuration(effect, duration);
    this.render();
  }

  get inventoryWeightTenths(): number {
    return this.inventory.inventoryWeightTenths;
  }

  get carryLimitTenths(): number {
    return this.inventory.carryLimitTenths;
  }

  damageArmour(equipmentDamage: number): void {
    this.handleEquipmentDamage(this.inventory.damageArmour(equipmentDamage, this.nextRandom));
  }

  damageWeapon(equipmentDamage: number): void {
    this.handleEquipmentDamage(this.inventory.damageWeapon(equipmentDamage, this.nextRandom));
  }

  setPlayerStatus(status: PlayerStatus): void {
    this.syncPlayerClock(status);
    this.vitality = status.vitality;
    this.maximumVitality = status.maximumVitality;
    this.mana = status.mana;
    this.maximumMana = status.maximumMana;
    this.poisoned = status.poisoned;
    this.poisonStrength = status.poisonStrength ?? (status.poisoned ? 1 : 0);
    this.foodLevel = status.foodLevel ?? 0;
    this.playerName = status.name;
    this.playerClassIndex = status.classIndex;
    this.playerGender = status.gender ?? 0;
    this.playerHandedness = status.handedness ?? 0;
    this.playerAppearance = status.appearance ?? 0;
    this.playerDifficulty = status.difficulty ?? 0;
    this.playerLevel = status.level;
    this.playerStrength = status.strength;
    this.playerDexterity = status.dexterity;
    this.playerIntelligence = status.intelligence;
    this.playerExperience = status.experience;
    this.playerTrainingPoints = status.trainingPoints;
    this.playerSkills = status.skills;
    this.canvas.dataset.vitality = String(this.vitality);
    this.canvas.dataset.mana = String(this.mana);
    this.canvas.dataset.poisoned = String(this.poisoned);
    this.canvas.dataset.foodLevel = String(status.foodLevel ?? 0);
    this.canvas.dataset.fatigue = String(status.fatigue ?? 0);
    this.canvas.dataset.intoxication = String(status.intoxication ?? 0);
    this.render();
  }

  syncPlayerClock(status: Pick<PlayerStatus, "elapsedGameSeconds" | "sourceStatusUpdateCounter" | "sourceStatusUpdateSerial">): void {
    this.elapsedGameSeconds = status.elapsedGameSeconds ?? 0;
    this.canvas.dataset.elapsedGameSeconds = String(this.elapsedGameSeconds);
    const serial = status.sourceStatusUpdateSerial;
    if (serial === undefined) return;
    if (this.sourceStatusUpdateSerial === undefined || serial < this.sourceStatusUpdateSerial) {
      this.sourceStatusUpdateSerial = serial;
      this.sourceStatusUpdateCounter = status.sourceStatusUpdateCounter ?? 0;
      return;
    }
    let changed = false;
    for (let update = this.sourceStatusUpdateSerial; update < serial; update += 1) {
      this.sourceStatusUpdateCounter += 1;
      changed = this.advanceActiveSpellStabilityTick() || changed;
      changed = this.burnEquippedLightSources(1, this.sourceStatusUpdateCounter) || changed;
      if (this.sourceStatusUpdateCounter === 0x18) this.sourceStatusUpdateCounter = 0;
    }
    this.sourceStatusUpdateSerial = serial;
    this.sourceStatusUpdateCounter = status.sourceStatusUpdateCounter ?? this.sourceStatusUpdateCounter;
    if (changed) {
      this.updateLightLevel();
      this.render();
    }
  }

  advanceLightSourcesForSleep(result: SourceBedrollSleepResult): void {
    this.advanceLightSourcesForSleepPhase(result.firstHours);
    this.advanceLightSourcesForSleepPhase(result.secondHours);
  }

  advanceLightSourcesForSleepPhase(hours: number): void {
    if (hours <= 0) return;
    const changed = this.burnEquippedLightSources(hours * 0xb4, 0);
    if (changed) {
      this.updateLightLevel();
      this.render();
    }
  }

  clearActiveSpellEffectsForSleep(): void {
    for (const effect of this.activeSpellEffects.keys()) {
      this.callbacks.applyPlayerSpellEffect?.(effect, 0);
    }
    this.activeSpellSlots.splice(0);
    this.activeSpellEffects.clear();
    this.updateLightLevel();
    this.render();
  }

  private burnEquippedLightSources(elapsedUpdateCount: number, sourceUpdateCounter: number): boolean {
    let changed = false;
    for (const slot of SOURCE_LIGHT_EQUIPMENT_SLOTS) {
      const object = this.inventory.equipment[slot];
      if (!object || object.itemId < 0x94 || object.itemId > 0x97) continue;
      const duration = this.assets.specificObjectProperties.lightSources[object.itemId - 0x90]?.duration ?? 0;
      const decrement = sourceLightQualityDecrement(elapsedUpdateCount, sourceUpdateCounter, duration);
      if (decrement === 0) continue;
      if (object.quality > decrement) {
        object.quality -= decrement;
      } else {
        object.quality = 0;
        object.itemId -= 4;
      }
      this.world.refreshObject(object);
      changed = true;
    }
    return changed;
  }

  private advanceActiveSpellStabilityTick(): boolean {
    let changed = false;
    const changedEffects = new Set<string>();
    for (let index = this.activeSpellSlots.length - 1; index >= 0; index -= 1) {
      const [effect, remaining] = this.activeSpellSlots[index]!;
      const next = remaining - SOURCE_PLAYER_STATUS_TICK_SECONDS;
      if (next > 0) {
        this.activeSpellSlots[index] = [effect, next];
      } else {
        this.activeSpellSlots.splice(index, 1);
        changed = true;
      }
      changedEffects.add(effect);
    }
    for (const effect of changedEffects) this.refreshActiveSpellEffect(effect);
    const hallucination = this.activeSpellEffects.get("hallucination");
    if (hallucination !== undefined) {
      const next = hallucination - SOURCE_PLAYER_STATUS_TICK_SECONDS;
      if (next > 0) {
        this.activeSpellEffects.set("hallucination", next);
        this.callbacks.applyPlayerSpellEffect?.("hallucination", next);
      } else {
        this.activeSpellEffects.delete("hallucination");
        this.callbacks.applyPlayerSpellEffect?.("hallucination", 0);
        changed = true;
      }
    }
    return changed;
  }

  private refreshActiveSpellEffect(effect: string): void {
    const remaining = sourceActiveSpellDuration(this.activeSpellSlots, effect);
    if (remaining > 0) this.activeSpellEffects.set(effect, remaining);
    else this.activeSpellEffects.delete(effect);
    this.callbacks.applyPlayerSpellEffect?.(effect, remaining);
  }

  private addActiveSpellSlot(effect: string, duration: number): boolean {
    if (!sourceAddActiveSpellSlot(this.activeSpellSlots, effect, duration)) return false;
    this.refreshActiveSpellEffect(effect);
    if (["light", "night-vision", "daylight"].includes(effect)) this.updateLightLevel();
    return true;
  }

  setCompassHeading(heading: number): void {
    const normalized = heading & 15;
    if (normalized === this.compassHeading) return;
    this.compassHeading = normalized;
    this.render();
  }

  update(deltaSeconds: number): void {
    let changed = false;
    if (this.panelTransition) {
      this.panelTransition.elapsed += deltaSeconds;
      changed = true;
      if (this.panelTransition.elapsed >= PANEL_ROTATE_SECONDS) {
        this.panelMode = this.panelTransition.to;
        this.panelTransition = undefined;
      }
    }
    if (this.attackCharging) {
      const weapon = this.equippedMeleeWeapon();
      this.attackCharge = Math.min(100, this.attackCharge + 10 * weapon.attackSpeed * deltaSeconds);
      const nextPowerFrame = this.attackCharge >= 100
        ? 10 + Math.floor(this.maximumPowerElapsed / 0.1) % 4
        : Math.floor(this.attackCharge / 10);
      this.maximumPowerElapsed += deltaSeconds;
      if (nextPowerFrame !== this.powerGemFrame) {
        this.powerGemFrame = nextPowerFrame;
        changed = true;
      }
    } else if (this.powerGemFrame !== 0) {
      this.powerGemFrame = 0;
      this.maximumPowerElapsed = 0;
      changed = true;
    }
    if (this.pendingAttack) {
      this.pendingAttack.remaining -= deltaSeconds;
      if (this.pendingAttack.remaining <= 0) {
        const { damage, attackScore, damageResolver, screenPoint } = this.pendingAttack;
        this.pendingAttack = undefined;
        const strike = this.playerMeleeStrike(screenPoint);
        const object = strike?.value;
        if (object) {
          const bodyPart = this.playerMeleeBodyPart(object, strike.bottomRaw, strike.topRaw);
          const result = this.world.attackObject(
            object,
            damage,
            attackScore,
            4,
            true,
            bodyPart,
            damageResolver,
          );
          if (result.hit) {
            this.callbacks.playSound?.(4);
          } else {
            const defenderSoundClass = object.itemId >= 0x40 && object.itemId < 0x80
              ? this.assets.specificObjectProperties.critters[object.itemId - 0x40]?.defenderImpactSoundClass ?? 0
              : 0;
            this.callbacks.playSound?.(sourceMeleeImpactSound(1, defenderSoundClass));
          }
          if (result.killed) this.callbacks.worldChanged();
        } else {
          const surface = this.callbacks.worldSurfaceTarget?.(
            screenPoint,
            (this.playerMeleeWeaponRadius() + 3) / 8,
          );
          if (
            surface && surface.worldX !== undefined &&
            surface.mapY !== undefined && surface.height !== undefined
          ) {
            this.world.spawnMeleeWallImpact(surface.worldX, surface.mapY, surface.height);
            this.callbacks.playSound?.(7);
          } else {
            this.callbacks.playSound?.(10);
          }
        }
      }
    }
    if (this.weaponAnimation) {
      this.weaponAnimation.elapsed += deltaSeconds;
      while (this.weaponAnimation.elapsed >= 0.2) {
        this.weaponAnimation.elapsed -= 0.2;
        this.weaponAnimation.position += 1;
        changed = true;
        if (this.weaponAnimation.position >= this.weaponAnimation.frames.length) {
          if (this.weaponAnimation.holdLast) {
            this.weaponAnimation.position = this.weaponAnimation.frames.length - 1;
            this.weaponAnimation.elapsed = 0;
          } else {
            this.weaponAnimation = undefined;
          }
          break;
        }
      }
    }
    changed = this.updateWards() || changed;
    if (changed) {
      this.updateLightLevel();
      this.render();
    }
  }

  handleHudPoint(x: number, y: number, mouseButton = 0): boolean {
    if (this.mapVisible) {
      this.handleMapPoint(x, y);
      return true;
    }
    if (x >= 3 && x <= 39) {
      if (this.commandMenu !== "actions") {
        this.handleCommandMenuPoint(y);
        return true;
      }
      if (y >= 10 && y < 27) {
        this.openOptions();
        return true;
      }
      const button = BUTTON_HIT_AREAS.find((area) => y >= area.top && y <= area.bottom);
      if (button) {
        this.setMode(button.mode);
        return true;
      }
    }

    if (x >= 52 && x < 103 && y >= 136 && y < 154) {
      const effects = this.activeSpellSlots
        .map(([effect, remaining], slotIndex) => ({ effect, remaining, slotIndex }))
        .filter(({ effect }) => SPELL_EFFECT_ICON.has(effect));
      const selected = effects[Math.floor((x - 52) / 17)];
      if (!selected) return true;
      const { effect, remaining, slotIndex } = selected;
      const name = UW1_SPELLS.find((definition) => definition.effect === effect)?.name ??
        (effect === "luck" ? "Luck" : effect);
      if (mouseButton === 2) {
        this.show(`${name}${this.assets.strings.get(1, sourceSpellStabilityStringIndex(remaining))}`);
      } else {
        const replacement = sourceManualSpellCancellation(effect, remaining);
        if (replacement) {
          this.activeSpellSlots[slotIndex] = [replacement.effect, replacement.remaining];
          this.refreshActiveSpellEffect(replacement.effect);
        } else this.activeSpellSlots.splice(slotIndex, 1);
        this.refreshActiveSpellEffect(effect);
        if (["light", "night-vision", "daylight"].includes(effect)) this.updateLightLevel();
        this.render();
      }
      return true;
    }

    if (
      x >= CHAIN_X && x < CHAIN_X + 10 &&
      y >= CHAIN_HANDLE_Y && y < CHAIN_HANDLE_Y + 18
    ) {
      this.flipPanel();
      return true;
    }

    if (x >= 174 && x < 224 && y >= 135 && y < 154 && this.activeRunes.length > 0) {
      this.castPreparedSpell();
      return true;
    }

    if (this.panelMode === "stats" && y >= 112 && y <= 120) {
      if (x >= 264 && x < 278) {
        this.statsOffset = Math.max(0, this.statsOffset - 1);
        this.render();
        return true;
      }
      if (x >= 278 && x <= 291) {
        this.statsOffset = Math.min(14, this.statsOffset + 1);
        this.render();
        return true;
      }
    }

    if (this.panelMode === "runes") {
      const column = Math.floor((x - 243) / 18);
      const row = Math.floor((y - 13) / 15);
      if (
        column >= 0 && column < 4 && row >= 0 && row < 6 &&
        y < 102 && x < 243 + column * 18 + 18 && y < 13 + row * 15 + 15
      ) {
        const rune = row * 4 + column;
        if (this.knownRunes[rune]) {
          if (mouseButton === 2) {
            this.show(`You see ${objectNoun(this.assets.strings, 0xe8 + rune)}`);
          } else if (this.activeRunes.length < 3) {
            this.activeRunes.push(rune);
          } else {
            this.activeRunes.shift();
            this.activeRunes.push(rune);
          }
          this.render();
        }
        return true;
      }
      if (x >= 256 && x < 303 && y >= 102 && y < 117) {
        this.activeRunes.splice(0);
        this.render();
        return true;
      }
    }

    if (this.panelMode !== "inventory" || this.panelTransition) return false;

    if (x >= 240 && x <= 259 && y >= 66 && y <= 81 && this.inventory.openContainer) {
      const result = this.inventory.hand
        ? this.inventory.placeInParent()
        : this.inventory.close();
      this.handleInventoryResult(result);
      return true;
    }

    if (this.inventory.openContainer && y >= 70 && y <= 81) {
      if (x >= 296 && x <= 305) {
        this.inventory.scrollRows(-1);
        this.render();
        return true;
      }
      if (x >= 306 && x <= 315) {
        this.inventory.scrollRows(1);
        this.render();
        return true;
      }
    }

    const equipmentArea = EQUIPMENT_HIT_AREAS.find((area) => (
      x >= area.left && x <= area.right && y >= area.top && y <= area.bottom
    ));
    if (equipmentArea) {
      this.handleEquipment(equipmentArea.slot, mouseButton);
      return true;
    }

    const column = Math.floor((x - SLOT_LEFT) / SLOT_STEP_X);
    const row = Math.floor((y - SLOT_TOP) / SLOT_STEP_Y);
    if (
      column >= 0 && column < 4 && row >= 0 && row < 2 &&
      x < SLOT_LEFT + column * SLOT_STEP_X + SLOT_WIDTH &&
      y < SLOT_TOP + row * SLOT_STEP_Y + SLOT_HEIGHT
    ) {
      this.handleSlot(row * 4 + column, mouseButton);
      return true;
    }
    return false;
  }

  canBeginInventoryDrag(x: number, y: number, mouseButton = 0): boolean {
    if (
      mouseButton !== 0 || this.panelMode !== "inventory" || this.panelTransition ||
      this.mapVisible || this.pendingSpell || this.useTool ||
      this.inventory.hand
    ) return false;
    const hit = this.inventoryHit(x, y);
    if (!hit) return false;
    return hit.kind === "equipment"
      ? this.inventory.equipmentObject(hit.slot) !== undefined
      : this.inventory.visibleObject(hit.index) !== undefined;
  }

  beginInventoryDrag(x: number, y: number): boolean {
    if (!this.canBeginInventoryDrag(x, y, 0)) return false;
    const hit = this.inventoryHit(x, y)!;
    if (hit.kind === "slot") {
      const object = this.inventory.visibleObject(hit.index);
      if (object && isInventoryStack(object)) {
        this.requestQuantity(inventoryObjectQuantity(object), (quantity) => {
          const result = this.inventory.takeVisibleQuantity(hit.index, quantity);
          this.handleInventoryResult(result);
          this.finishPendingQuantityDrop(result);
        });
        return true;
      }
    }
    const result = hit.kind === "equipment"
      ? this.inventory.interactEquipment(hit.slot)
      : this.inventory.interactVisible(hit.index);
    this.handleInventoryResult(result);
    return result === "picked-up";
  }

  private castPreparedSpell(): void {
    const definition = preparedSpell(this.activeRunes);
    const result = spellCastResult(
      definition,
      this.playerLevel,
      this.mana,
      this.playerSkills[9] ?? 0,
      sourceRandomModulo(this.nextRandom, 31),
    );
    if (result === "not-a-spell" || result === "level" || result === "mana") {
      const messageIndex = result === "level"
        ? 210
        : result === "mana"
          ? 211
          : 212;
      this.show(this.assets.strings.get(1, messageIndex));
      this.callbacks.playSound?.(22);
      return;
    }
    if (!definition) return;
    const cost = definition.circle * 3;
    const manaTiming = sourceSpellManaTiming(definition, result);
    if (manaTiming === "immediate" && !this.spendSpellMana(cost)) return;
    if (result === "failure") {
      this.show(this.assets.strings.get(1, 212));
      this.callbacks.playSound?.(22);
      this.render();
      return;
    }
    if (result === "backfire") this.show(this.assets.strings.get(1, 214));
    if (!this.playerMagicAllowed()) {
      this.show(this.assets.strings.get(1, 213));
      this.callbacks.playSound?.(22);
      this.render();
      return;
    }
    if (result === "backfire") {
      this.callbacks.cursePlayer?.(sourceBackfireCurseDice(definition));
      this.callbacks.flashViewport?.(0xa8, 0.1);
      this.callbacks.playSound?.(16);
      this.render();
      return;
    }
    if (
      definition.target === "duration" &&
      this.activeSpellSlots.length >= 3
    ) {
      this.show("You cannot maintain another spell.");
      this.callbacks.playSound?.(22);
      return;
    }
    this.callbacks.playSound?.(16);
    if (definition.target === "target") {
      this.pendingSpell = definition;
      this.pendingSpellManaCost = manaTiming === "release" ? cost : 0;
    }
    else this.executeSpell(definition, undefined);
    const preservesResultMessage = definition.effect === "detect-monster" ||
      definition.effect === "name-enchantment" ||
      (definition.effect === "gate-travel" && this.moonstoneLevel === 0);
    if (!preservesResultMessage) this.show(`Casting ${definition.words}`);
    this.render();
  }

  private showMonsterActivity(skillValue: number, rangeExclusive: number): void {
    const detections = this.world.detectMonsterActivity(
      this.camera.position.x,
      -this.camera.position.z,
      rangeExclusive,
      skillValue,
    );
    const reports = sourceDetectMonsterReports(detections, this.nextRandom);
    if (reports.length === 0) {
      this.show(this.assets.strings.get(1, 62));
      return;
    }
    for (const report of reports) {
      const quantityString = report.count > 4 ? 0x3d : report.count > 1 ? 0x3c : 0x3b;
      this.show(
        `${this.assets.strings.get(1, quantityString)}` +
        `${this.assets.strings.get(1, 0x24 + report.direction)}`,
      );
    }
  }

  releasePendingSpell(screenPoint?: THREE.Vector2): boolean {
    const definition = this.pendingSpell;
    if (!definition) return false;
    if (sourceSpellTargetingCursor(definition) === 9) {
      this.pendingSpell = undefined;
      const deferredManaCost = this.pendingSpellManaCost;
      this.pendingSpellManaCost = 0;
      const itemId = definition.effect === "magic-arrow" ? 0x17
        : definition.effect === "lightning" ? 0x15
          : definition.effect === "acid" ? 0x16
            : 0x14;
      if (this.launchSourceMagicProjectile(itemId, this.pointerProjectileDirection(screenPoint))) {
        if (deferredManaCost > 0) this.spendSpellMana(deferredManaCost);
      } else {
        this.show(this.assets.strings.get(1, 255));
      }
      this.render();
      return true;
    }
    const target = this.interactionTarget(true, screenPoint)?.object;
    if (target && !this.canReach(target)) {
      this.pendingSpell = undefined;
      this.pendingSpellManaCost = 0;
      this.show(this.assets.strings.get(1, 94));
      this.render();
      return true;
    }
    if (sourcePromptedTargetClick(target !== undefined) === "apply") {
      this.castPendingSpellOn(target!);
    } else {
      this.pendingSpell = undefined;
      this.pendingSpellManaCost = 0;
      this.render();
    }
    return true;
  }

  private castPendingSpellOn(target: LevelObject): boolean {
    const definition = this.pendingSpell;
    if (!definition || sourceSpellTargetingCursor(definition) !== 10) return false;
    this.pendingSpell = undefined;
    this.pendingSpellManaCost = 0;
    this.executeSpell(definition, target);
    this.render();
    return true;
  }

  private spendSpellMana(cost: number): boolean {
    if (this.callbacks.spendMana && !this.callbacks.spendMana(cost)) {
      this.show(this.assets.strings.get(1, 211));
      this.callbacks.playSound?.(22);
      return false;
    }
    if (!this.callbacks.spendMana) this.mana -= cost;
    return true;
  }

  private playerMagicAllowed(): boolean {
    const tile = tileAt(
      this.assets.level,
      Math.floor(this.camera.position.x),
      Math.floor(-this.camera.position.z),
    );
    return sourcePlayerMagicAllowed(this.assets.level.index, tile?.magicDisabled ?? false);
  }

  private executeSpell(definition: SpellDefinition, target: LevelObject | undefined): void {
    if (definition.target === "duration") {
      const duration = sourceRunicSpellDuration(definition, this.nextRandom);
      this.addActiveSpellSlot(definition.effect, duration);
      return;
    }

    if (
      !target && ["fear", "poison", "paralyze", "ally"].includes(definition.effect)
    ) {
      target = this.world.firstCritterInSourceClass7Area(
        this.camera.position.x,
        -this.camera.position.z,
        this.camera.rotation.y,
      );
    }

    switch (definition.effect) {
      case "create-food": {
        const deviation = sourceRandomModulo(this.nextRandom, 26) - 13;
        const placement = sourceSpellPlacement(
          this.camera.position.x,
          -this.camera.position.z,
          this.camera.rotation.y,
          deviation,
          9,
        );
        const tile = tileAt(this.assets.level, placement.tileX, placement.tileY);
        const itemId = 0xb0 + sourceRandomModulo(this.nextRandom, 7);
        if (
          !tile ||
          !this.world.canPlaceSourceSpellObject(itemId, placement.rawX, placement.rawY, tile.floorHeight)
        ) {
          this.show(this.assets.strings.get(1, 277));
          break;
        }
        this.world.createObject({
          listIndex: 0,
          itemId,
          flags: 0,
          enchanted: false,
          doorDirection: false,
          tileX: placement.tileX,
          tileY: placement.tileY,
          x: placement.x,
          y: placement.y,
          z: tile.floorHeight,
          heading: 0,
          next: 0,
          owner: 0,
          specialLink: 1,
          quality: 0x3f,
          hidden: false,
          quantityFlag: true,
        }, placement.tileX, placement.tileY);
        break;
      }
      case "ward":
        this.createWard();
        break;
      case "gate-travel":
        if (this.moonstoneLevel === 0) this.show(this.assets.strings.get(1, 0x111));
        else this.callbacks.gateTravel?.(this.moonstoneLevel - 1);
        break;
      case "armageddon":
        this.inventory.clearAll();
        this.knownRunes.fill(false);
        this.activeRunes.splice(0);
        this.assets.level.automap.fill(0xff);
        this.silverTreeLevel = 0;
        this.armageddon = true;
        this.syncEquippedCurses(false);
        this.updateLightLevel();
        break;
      case "magic-arrow":
        this.launchSourceMagicProjectile(0x17);
        break;
      case "lightning":
        this.launchSourceMagicProjectile(0x15);
        break;
      case "fireball":
        this.launchSourceMagicProjectile(0x14);
        break;
      case "fear":
        if (target?.mobile) {
          if (sourceAttitudeSpellTransition(
            "fear",
            target.mobile,
            this.sourceSpellAffectsTarget(target, 3),
          )) {
            this.world.spawnAnimoAtObject(target, 7);
          }
        }
        break;
      case "lesser-heal":
        this.callbacks.healPlayer?.(this.diceRoll(2, 8));
        break;
      case "heal":
        this.callbacks.healPlayer?.(this.diceRoll(4, 8));
        break;
      case "greater-heal":
        this.callbacks.healPlayer?.(this.maximumVitality);
        break;
      case "cure-poison":
        this.callbacks.curePoison?.();
        break;
      case "poison":
        if (target?.mobile) {
          this.world.spawnAnimoAtObject(target, 7, 7);
          this.world.attackObject(target, this.diceRoll(5, 4), undefined, 0x13);
        }
        break;
      case "paralyze":
        if (target?.mobile && sourceAttitudeSpellTransition(
          "paralyze",
          target.mobile,
          this.sourceSpellAffectsTarget(target, 3),
        )) {
          this.world.spawnAnimoAtObject(target, 7);
        }
        break;
      case "ally":
        if (target?.mobile && sourceAttitudeSpellTransition(
          "ally",
          target.mobile,
          this.sourceSpellAffectsTarget(target, 3),
        )) {
          this.world.spawnAnimoAtObject(target, 7);
        }
        break;
      case "open":
        if (target) {
          this.show(this.assets.strings.get(
            1,
            sourceOpenSpellStringIndex(this.activation.unlockWithSpell(target)),
          ));
        }
        break;
      case "strengthen-door":
        break;
      case "remove-trap":
        if (target) {
          const trap = this.activation.disarmTrapWithSpell(target);
          if (trap) {
            const trapType = trap.itemId === 0x180 && trap.owner !== 0
              ? "poison trap"
              : objectNoun(this.assets.strings, trap.itemId);
            this.show(`The ${trapType} on the ${objectNoun(this.assets.strings, target.itemId)}${this.assets.strings.get(1, 0x168)}`);
          }
        }
        break;
      case "name-enchantment":
        if (target) this.showNameEnchantment(target);
        break;
      case "detect-monster":
        this.showMonsterActivity(0x2d, 10);
        break;
      case "flame-wind":
      case "tremor":
      case "confusion":
        if (definition.effect === "tremor") {
          this.world.spawnTremor(this.camera);
          this.callbacks.shakeScreen?.(0x28);
          this.callbacks.playSound?.(0x12);
          break;
        }
        if (definition.effect === "flame-wind") {
          this.world.visitSourceClass6SpellTiles(
            this.camera.position.x,
            -this.camera.position.z,
            this.camera.rotation.y,
            this.diceRoll(3, 4),
            (tileX, tileY) => {
              const tiles = sourceSpellCrossTiles(tileX, tileY);
              this.world.spawnAnimoOnTiles(tiles, 2);
              for (const tile of tiles) {
                this.world.affectObjectsInSourceTile(tile.tileX, tile.tileY, (object) => {
                  this.world.attackObject(object, this.diceRoll(10, 6), undefined, 0x0b);
                });
              }
            },
          );
          break;
        }
        for (const object of this.world.crittersInSourceDirectionalSpellArea(
          this.camera.position.x,
          -this.camera.position.z,
          this.camera.rotation.y,
          this.diceRoll(3, 4),
        )) {
          if (object.mobile && sourceAttitudeSpellTransition(
              "confusion",
              object.mobile,
              this.sourceSpellAffectsTarget(object, 3),
          )) this.world.spawnAnimoAtObject(object, 7);
        }
        break;
      case "reveal":
        {
          let remaining = this.diceRoll(3, 4);
          for (const object of this.world.objectsInSourceDirectionalSpellArea(
            this.camera.position.x,
            -this.camera.position.z,
            this.camera.rotation.y,
          )) {
            if (!this.activation.revealLookTrigger(object)) continue;
            remaining -= 1;
            if (remaining <= 0) break;
          }
        }
        break;
      default:
        break;
    }
    this.callbacks.worldChanged();
  }

  private prepareInventoryObjectGraph(object: LevelObject): LevelObject[] {
    const visited = new Set<LevelObject>();
    const prepare = (candidate: LevelObject): LevelObject[] => {
      if (visited.has(candidate)) return [];
      visited.add(candidate);
      captureSourceObjectMagic(candidate, this.assets.level.objectTable);
      if (!this.assets.objectProperties[candidate.itemId]?.isContainer) return [];
      const contents = containerContents(this.assets.level, candidate);
      this.inventory.registerContainer(candidate, contents);
      for (const child of contents) prepare(child);
      return contents;
    };
    return prepare(object);
  }

  private quaffPotion(object: LevelObject): void {
    if (!this.inventory.allObjects().includes(object)) {
      this.show(this.assets.strings.get(1, 152));
      return;
    }
    captureSourceObjectMagic(object, this.assets.level.objectTable);
    this.show(this.assets.strings.get(1, 240));
    if (object.sourceDamageTrap) {
      if (object.sourceDamageTrap.poison) this.callbacks.poisonPlayer?.(object.sourceDamageTrap.damage);
      else this.callbacks.damagePlayer?.(object.sourceDamageTrap.damage);
    } else if (object.sourceSpell) {
      const spell = decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags);
      if (spell && this.beginSourceMagicObjectCast()) this.castSourceUseSpell(spell);
    }
    this.inventory.consume(object);
    this.render();
  }

  private useWand(object: LevelObject): void {
    if (!this.inventory.allObjects().includes(object)) {
      this.show(this.assets.strings.get(1, 152));
      return;
    }
    captureSourceObjectMagic(object, this.assets.level.objectTable);
    this.show(this.assets.strings.get(1, 215));
    const spell = object.sourceSpell
      ? decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags)
      : undefined;
    if (!spell) return;
    if (!this.beginSourceMagicObjectCast()) return;
    const charge = spendWandCharge(object, this.nextRandom);
    if (charge.cast) {
      this.callbacks.playSound?.(16);
      this.castSourceUseSpell(spell);
    }
    if (charge.cracked) {
      this.show(this.assets.strings.get(1, 125));
      object.itemId += 4;
      object.specialLink = 0;
      object.enchanted = false;
      object.sourceSpell = undefined;
    }
    this.render();
  }

  private castSourceUseSpell(spell: DecodedObjectSpell): boolean {
    if (!this.playerMagicAllowed()) return true;
    const definition = sourceObjectSpellDefinition(spell);
    if (definition?.target === "target") {
      this.pendingSpell = definition;
      this.pendingSpellManaCost = 0;
      return true;
    }
    if (definition?.target === "duration") {
      this.applySourceDuration(
        definition.effect,
        sourceSpellDurationFromMinor(spell.minor, this.nextRandom),
      );
      return true;
    }
    if (definition) {
      this.executeSpell(definition, undefined);
      return true;
    }
    return this.executeSourceObjectSpell(spell);
  }

  private beginSourceMagicObjectCast(): boolean {
    const timing = sourceMagicObjectCastTiming(
      this.elapsedGameSeconds,
      this.nextMagicObjectCastTime,
    );
    this.nextMagicObjectCastTime = timing.nextCastTime;
    if (!timing.cast) this.callbacks.playSound?.(0x15);
    return timing.cast;
  }

  private decrementSourceUseSpellCharge(object: LevelObject): void {
    const spell = object.sourceSpell;
    const linkedIndex = spell?.linkedObjectIndex;
    if (!spell || linkedIndex === undefined || spell.charges === undefined) return;
    const linked = this.assets.level.objectTable[linkedIndex];
    if (spell.charges > 0) {
      spell.charges -= 1;
      if (linked) linked.quality = spell.charges;
      return;
    }
    if (Math.floor(this.nextRandom() * 10) >= 4) return;
    if (linked) {
      if (!this.inventory.removeObject(linked)) {
        if (object.specialLink === linkedIndex) {
          object.specialLink = linked.next;
        } else {
          const visited = new Set<number>();
          let index = object.specialLink;
          while (index !== 0 && !visited.has(index)) {
            visited.add(index);
            const previous = this.assets.level.objectTable[index];
            if (!previous) break;
            if (previous.next === linkedIndex) {
              previous.next = linked.next;
              break;
            }
            index = previous.next;
          }
        }
      }
      releaseLevelObject(this.assets.level, linked);
    }
    object.sourceSpell = undefined;
  }

  private executeSourceObjectSpell(spell: DecodedObjectSpell): boolean {
    if (spell.kind === "special") {
      const cutsceneNumber = sourceObjectCutsceneNumber(spell);
      if (cutsceneNumber !== undefined) {
        const cutscene = this.callbacks.playSourceCutscene?.(cutsceneNumber);
        if (cutscene) void cutscene.catch((error: unknown) => console.error("Object cutscene failed", error));
        return true;
      }
      if (spell.major === 13 && spell.minor === 3) {
        if (this.activation.resetBullfrogPuzzle()) {
          this.show(this.assets.strings.get(1, 193));
          this.callbacks.worldChanged();
        } else {
          this.show(this.assets.strings.get(1, 191));
        }
        return true;
      }
      if (spell.major === 13 && spell.minor === 5) {
        this.show(this.assets.strings.get(1, 228));
        this.activeSpellEffects.set("hallucination", SOURCE_HALLUCINATION_DURATION);
        this.callbacks.applyPlayerSpellEffect?.("hallucination", SOURCE_HALLUCINATION_DURATION);
        return true;
      }
      this.show(this.assets.strings.get(1, 271));
      return false;
    }

    switch (spell.index) {
      case 2:
        return this.launchSourceMagicProjectile(0x17);
      case 15:
        return this.launchSourceMagicProjectile(0x15);
      case 24:
        return this.launchSourceMagicProjectile(0x14);
      case 49:
        return this.launchSourceMagicProjectile(0x16);
      case 50:
        return true;
      case 21:
      case 25:
      case 26: {
        const target = spell.index === 26
          ? this.world.target(this.camera, 8)?.object
          : this.world.firstCritterInSourceClass7Area(
              this.camera.position.x,
              -this.camera.position.z,
              this.camera.rotation.y,
            );
        if (!target) {
          if (spell.index === 26) this.show(this.assets.strings.get(1, 152));
          return spell.index !== 26;
        }
        if (spell.index === 21) {
          if (target.mobile) this.world.spawnAnimoAtObject(target, 7, 7);
          this.world.attackObject(target, this.diceRoll(5, 4), undefined, 0x13);
          this.callbacks.worldChanged();
        } else if (spell.index === 25) {
          if (isSourceUndead(this.assets.objectProperties, target.itemId)) {
            this.world.attackObject(target, 100, undefined, 3);
            this.callbacks.worldChanged();
          }
        } else {
          this.showNameEnchantment(target);
        }
        return true;
      }
      case 31: {
        this.world.visitSourceClass6SpellTiles(
          this.camera.position.x,
          -this.camera.position.z,
          this.camera.rotation.y,
          this.diceRoll(3, 4),
          (tileX, tileY) => {
            this.world.spawnAnimoOnTiles([{ tileX, tileY }], 5);
            this.world.affectObjectsInSourceTile(tileX, tileY, (target) => {
              this.world.attackObject(target, this.diceRoll(6, 5), undefined, 3);
            });
          },
        );
        this.callbacks.worldChanged();
        return true;
      }
      case 40:
        this.world.affectCrittersInRadius(
          this.camera.position.x,
          -this.camera.position.z,
          4,
          (target) => {
            if (spell.index === 40 && target.mobile && sourceAttitudeSpellTransition(
              "confusion",
              target.mobile,
              this.sourceSpellAffectsTarget(target, 3),
            )) {
              this.world.spawnAnimoAtObject(target, 7);
            }
          },
        );
        this.callbacks.worldChanged();
        return true;
      case 45:
        this.world.visitSourceClass6SpellTiles(
          this.camera.position.x,
          -this.camera.position.z,
          this.camera.rotation.y,
          this.diceRoll(3, 4),
          (tileX, tileY) => {
            const tiles = sourceSpellCrossTiles(tileX, tileY);
            this.world.spawnAnimoOnTiles(tiles, 2);
            for (const tile of tiles) {
              this.world.affectObjectsInSourceTile(tile.tileX, tile.tileY, (target) => {
                this.world.attackObject(target, this.diceRoll(10, 6), undefined, 0x0b);
              });
            }
          },
        );
        this.callbacks.worldChanged();
        return true;
      case 48:
        for (const target of this.world.crittersInSourceDirectionalSpellArea(
          this.camera.position.x,
          -this.camera.position.z,
          this.camera.rotation.y,
          this.diceRoll(3, 4),
        )) {
          if (target.mobile && sourceAttitudeSpellTransition(
            "paralyze",
            target.mobile,
            this.sourceSpellAffectsTarget(target, 3),
          )) this.world.spawnAnimoAtObject(target, 7);
        }
        this.callbacks.worldChanged();
        return true;
      case 38: {
        const summoned = this.world.summonPlayerMonster(this.camera, this.playerSkills[9] ?? 0);
        if (!summoned) this.show(this.assets.strings.get(1, 277));
        else this.callbacks.worldChanged();
        return summoned !== undefined;
      }
      case 51:
        this.callbacks.restoreMana?.(3);
        return true;
      case 52:
        this.callbacks.restoreMana?.(9);
        return true;
      default:
        this.show(this.assets.strings.get(1, 271));
        return false;
    }
  }

  private applySourceDuration(effect: string, duration: number): void {
    this.addActiveSpellSlot(effect, duration);
  }

  private launchSourceMagicProjectile(itemId: number, direction?: THREE.Vector3): boolean {
    const damage = this.assets.specificObjectProperties.rangedProjectiles[itemId - 0x10]?.damage ?? 1;
    const playerHeight = this.assets.objectProperties[0x7f]?.height ?? 0x17;
    const heightAdjustment = this.callbacks.playerProjectileCameraAdjustment?.(playerHeight) ?? 0;
    return this.world.launchPlayerProjectile(
      this.camera,
      itemId,
      damage,
      100,
      undefined,
      heightAdjustment,
      direction ?? this.callbacks.playerProjectileDirection?.(),
    ) !== undefined;
  }

  private pointerProjectileDirection(screenPoint?: THREE.Vector2): THREE.Vector3 | undefined {
    if (!screenPoint) return this.callbacks.playerProjectileDirection?.();
    this.camera.updateMatrixWorld();
    return new THREE.Vector3(screenPoint.x, screenPoint.y, 0.5)
      .unproject(this.camera)
      .sub(this.camera.position)
      .normalize();
  }

  private sourceSpellAffectsTarget(target: LevelObject, damageType: number): boolean {
    const scaleFlags = this.assets.objectProperties[target.itemId]?.damageScaleFlags ?? 0;
    return sourceScaledDamage(1, scaleFlags, damageType, this.nextRandom) !== 0;
  }

  private diceRoll(count: number, sides: number): number {
    return sourceDiceRoll(count, sides, this.nextRandom);
  }

  private pickup(object: LevelObject, quantity?: number): void {
    if (this.inventory.hand) {
      this.show(this.assets.strings.get(1, 246));
      return;
    }
    if (!this.assets.objectProperties[object.itemId]?.canBePickedUp) {
      this.show(this.assets.strings.get(1, 96));
      return;
    }
    if (quantity === undefined && isInventoryStack(object)) {
      this.requestQuantity(inventoryObjectQuantity(object), (amount) => this.pickup(object, amount));
      return;
    }
    const containsMoonstone = sourceObjectGraphContainsItem(
      object,
      this.assets.level.objectTable,
      0x126,
    );
    const originalQuantity = inventoryObjectQuantity(object);
    const initialContents = this.prepareInventoryObjectGraph(object);
    const result = quantity === undefined || quantity >= originalQuantity
      ? this.inventory.pickupWorld(object, initialContents)
      : this.inventory.pickupWorldQuantity(object, quantity);
    if (result === "too-heavy") {
      this.show(this.assets.strings.get(1, 95));
      return;
    }
    const removesWorldObject = quantity === undefined || quantity >= originalQuantity;
    if (result !== "picked-up" || (removesWorldObject && !this.world.removeFromWorld(object))) {
      if (result === "picked-up" && removesWorldObject) this.inventory.takeHand();
      this.show(this.assets.strings.get(1, 96));
      return;
    }
    if (containsMoonstone) this.moonstoneLevel = 0;
    this.show(sourcePunctuatedLookText(lookAtObjectText(this.assets.strings, this.inventory.hand ?? object)));
    this.activation.notify("pickup", object);
    this.render();
  }

  private talk(object: LevelObject): void {
    if (object.itemId < 0x40 || object.itemId >= 0x80 || !object.mobile) {
      this.show(this.assets.strings.get(1, 156));
      return;
    }
    const slot = object.mobile.whoAmI === 0
      ? 0x100 + object.itemId - 0x40
      : object.mobile.whoAmI;
    const record = this.assets.conversations[slot];
    if (!record) {
      this.show(this.assets.strings.get(1, 156));
      return;
    }
    const status: PlayerStatus = {
      vitality: this.vitality,
      maximumVitality: this.maximumVitality,
      mana: this.mana,
      maximumMana: this.maximumMana,
      poisoned: this.poisoned,
      poisonStrength: this.poisonStrength,
      name: this.playerName,
      classIndex: this.playerClassIndex,
      gender: this.playerGender,
      level: this.playerLevel,
      strength: this.playerStrength,
      dexterity: this.playerDexterity,
      intelligence: this.playerIntelligence,
      experience: this.playerExperience,
      trainingPoints: this.playerTrainingPoints,
      skills: this.playerSkills,
      foodLevel: this.foodLevel,
      elapsedGameSeconds: this.elapsedGameSeconds,
    };
    const services: ConversationServices = {
      playerItems: () => this.inventory.allObjects(),
      npcItems: (npc) => this.npcInventory(npc),
      npcItemsChanged: (npc) => this.syncNpcInventory(npc),
      objectByIndex: (listIndex) => this.assets.level.objectTable[listIndex],
      floorHeightAtTile: (tileX, tileY) =>
        tileAt(this.assets.level, tileX, tileY)?.floorHeight,
      objectPositionChanged: (item, previous) => {
        this.world.repositionObject(item, previous);
        this.callbacks.worldChanged();
      },
      addPlayerItem: (item) => {
        this.prepareInventoryObjectGraph(item);
        const result = this.inventory.addObject(item);
        if (result === "merged") releaseLevelObject(this.assets.level, item);
        return result === "placed" || result === "merged";
      },
      removePlayerItem: (item) => this.inventory.removeObject(item),
      splitPlayerItemForTransfer: (item, quantity) =>
        this.inventory.splitPlayerTransferQuantity(item, quantity),
      takeNpcItemToHand: (item) => this.inventory.pickupWorld(
        item,
        containerContents(this.assets.level, item),
      ) as "picked-up" | "hand-occupied" | "too-heavy",
      createNpcItem: (npc, itemId, options) => {
        const item = this.createConversationObject(itemId);
        if (options?.quality !== undefined) item.quality = options.quality & 0x3f;
        const inventory = this.npcInventory(npc);
        const stackTarget = options?.merge
          ? sourceConversationStackTarget(item, inventory)
          : undefined;
        if (stackTarget) {
          stackTarget.specialLink += item.specialLink;
          releaseLevelObject(this.assets.level, item);
          this.syncNpcInventory(npc);
          return stackTarget;
        }
        inventory.push(item);
        this.syncNpcInventory(npc);
        return item;
      },
      deleteNpcItem: (_npc, item) => releaseLevelObject(this.assets.level, item),
      placeNpcItem: (npc, item, tileX, tileY) => {
        const inventory = this.npcInventory(npc);
        const index = inventory.indexOf(item);
        if (index >= 0) inventory.splice(index, 1);
        this.syncNpcInventory(npc);
        const playerPosition = this.callbacks.playerMapPosition?.();
        const placeAtPlayer = tileX < 0;
        const placed = placeAtPlayer && playerPosition
          ? this.world.placeConversationObjectAtPlayer(
              item,
              playerPosition.worldX,
              playerPosition.mapY,
              playerPosition.height ?? 0,
            )
          : !placeAtPlayer && tileX >= 1 && tileX < 64 && tileY >= 1 && tileY < 64 &&
            this.world.placeConversationObjectAtTile(item, tileX, tileY);
        if (placeAtPlayer) {
          if (placed) this.callbacks.worldChanged();
          return true;
        }
        if (!placed) return false;
        this.callbacks.worldChanged();
        return true;
      },
      gronkDoor: (action, tileY, tileX) => {
        const door = this.world.doorAtTile(tileX, tileY);
        if (!door) return 0;
        const opening = sourceGronkDoorOpenState(
          action,
          this.world.isDoorOpen(door) ?? false,
        );
        if (opening !== undefined) this.world.setDoorOpen(door, opening);
        return 1;
      },
      removeTalker: (npc) => {
        this.world.deleteObject(npc);
        this.callbacks.worldChanged();
      },
      setRaceAttitude: (npc, radius, attitude, race) => {
        for (const candidate of this.assets.level.objects) {
          const category = this.assets.specificObjectProperties.critters[candidate.itemId - 0x40]?.category;
          if (sourceRaceAttitudeApplies(npc, candidate, radius, race, category)) {
            candidate.mobile!.attitude = attitude & 3;
          }
        }
      },
      setAttitude: (attitude, whoAmI) => {
        for (const candidate of this.assets.level.objects) {
          if (candidate.mobile?.whoAmI === whoAmI) candidate.mobile.attitude = attitude & 3;
        }
      },
      setPlayerSkill: (skill, value) => {
        const updated = this.callbacks.playerSkillChanged?.(skill, value) ?? value;
        const skills = [...this.playerSkills];
        skills[skill] = updated;
        this.playerSkills = skills;
        return updated;
      },
      objectValue: (item) => this.assets.objectProperties[item.itemId]?.monetaryValue ?? 0,
      objectRenderType: (item) => this.assets.objectProperties[item.itemId]?.renderType ?? 0,
      gameVariable: (index) => this.activation.gameVariable(index),
      setGameVariable: (index, value) => this.activation.setGameVariable(index, value),
      questVariable: (index) => this.activation.questVariable(index),
      setQuestVariable: (index, value) => this.activation.setQuestVariable(index, value),
      identifyObject: (item, loreCheck) => {
        captureSourceObjectMagic(item, this.assets.level.objectTable);
        const suffix = sourceEnchantmentSuffix(item);
        const cursed = isSourceObjectCursed(item);
        const poisonSuffix = item.sourceDamageTrap?.poison ? suffix : undefined;
        return sourceObjectDescription(
          this.assets.strings,
          this.assets.objectProperties,
          item,
          {
            magical: loreCheck === 2 && Boolean(suffix || cursed),
            cursed: loreCheck === 3 && cursed,
            suffix: loreCheck === 3 ? suffix : poisonSuffix,
          },
        );
      },
      tradeProfile: (npc) => {
        const property = this.assets.specificObjectProperties.critters[npc.itemId - 0x40];
        return {
          threshold: property?.tradeThreshold ?? 0,
          patience: property?.tradePatience ?? 0,
          appraisal: property?.tradeAppraisal ?? 0,
          level: property?.conversationLevel ?? npc.mobile?.level ?? 0,
          vitality: property?.vitality ?? npc.mobile?.hitPoints ?? 0,
          arms: property?.attackChanceToHit[0] ?? 0,
          power: (property?.strength ?? 0) + (property?.spellPower ?? 0),
        };
      },
      weaponDrawn: () => this.mode === "attack" ? 1 : 0,
      commitPlayerUpdate: (update) => {
        this.vitality = update.vitality;
        this.mana = update.mana;
        this.poisonStrength = update.poisonStrength;
        this.poisoned = update.poisonStrength !== 0;
        this.foodLevel = update.foodLevel;
        this.playerExperience += update.experienceDelta;
        this.callbacks.conversationPlayerUpdate?.(update);
      },
      transcriptLineCount: (text) => this.wrapConversationText(text, 161).length,
      schedulePause: (milliseconds, resume) => {
        globalThis.setTimeout(() => {
          resume();
          this.render();
        }, milliseconds);
      },
      printMessage: (text) => this.show(text),
      random: this.nextRandom,
      reseedRandom: (seed) => this.callbacks.reseedRandom?.(seed),
    };
    const session = new ConversationSession(
      slot,
      record,
      this.assets.strings,
      object,
      status,
      this.conversationStorage,
      this.assets.level.index + 1,
      services,
    );
    this.conversation = session;
    this.conversationDraft = "";
    this.callbacks.conversationChanged?.(true);
    try {
      session.start();
      this.render();
    } catch (error) {
      session.closeBarter();
      this.conversation = undefined;
      this.callbacks.conversationChanged?.(false);
      this.show(error instanceof Error ? error.message : String(error));
      console.error(error);
    }
  }

  private npcInventory(npc: LevelObject): LevelObject[] {
    let inventory = this.npcInventories.get(npc);
    if (!inventory) {
      inventory = [...containerContents(this.assets.level, npc)];
      if (npc.mobile && !npc.mobile.lootSpawned && npc.itemId !== 0x40) {
        const property = this.assets.specificObjectProperties.critters[npc.itemId - 0x40];
        if (property) {
          for (const drop of sourceCritterLootDrops(
            property,
            this.assets.objectProperties,
            this.assets.level.index,
          )) {
            const item = this.createConversationObject(drop.itemId);
            item.quality = drop.quality;
            item.specialLink = drop.quantity;
            item.quantityFlag = sourceObjectUsesQuantity(
              this.assets.objectProperties[drop.itemId]?.stackable,
              drop.quantity,
            );
            inventory.push(item);
          }
          npc.mobile.lootSpawned = true;
        }
      }
      this.npcInventories.set(npc, inventory);
    }
    return inventory;
  }

  private syncNpcInventory(npc: LevelObject): void {
    const inventory = this.npcInventories.get(npc);
    if (!inventory) return;
    npc.specialLink = inventory[0]?.listIndex ?? 0;
    for (let index = 0; index < inventory.length; index += 1) {
      inventory[index]!.next = inventory[index + 1]?.listIndex ?? 0;
    }
  }

  private createConversationObject(itemId: number): LevelObject {
    const normalizedItemId = itemId & 0x1ff;
    const quantityFlag = sourceObjectUsesQuantity(
      this.assets.objectProperties[normalizedItemId]?.stackable,
      1,
    );
    const listIndex = allocateLevelObjectIndex(this.assets.level, false);
    if (listIndex === undefined) throw new RangeError("The UW1 static object table has no free conversation slot");
    const object: LevelObject = {
      listIndex,
      itemId: normalizedItemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: -1,
      tileY: -1,
      x: 3,
      y: 3,
      z: 0,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: quantityFlag ? 1 : 0,
      quality: 40,
      hidden: false,
      quantityFlag,
    };
    registerLevelObject(this.assets.level, object, false);
    return object;
  }

  private closeConversation(): void {
    if (!this.conversation) return;
    if (this.conversation.state !== "ended") this.conversation.finish();
    this.conversation.closeBarter();
    this.conversation = undefined;
    if (this.temporaryConversationNpc) {
      this.world.deleteObject(this.temporaryConversationNpc);
      this.temporaryConversationNpc = undefined;
    }
    this.conversationDraft = "";
    this.callbacks.conversationChanged?.(false);
    const afterConversation = this.afterTemporaryConversation;
    this.afterTemporaryConversation = undefined;
    afterConversation?.();
    this.render();
  }

  startConversation(object: LevelObject): void {
    if (this.conversation) return;
    this.talk(object);
  }

  startTemporaryConversation(whoAmI: number, afterConversation?: () => void): void {
    if (this.conversation) return;
    const listIndex = allocateLevelObjectIndex(this.assets.level, true);
    if (listIndex === undefined) return;
    const object: LevelObject = {
      listIndex,
      itemId: 0x40,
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
      specialLink: 0,
      quality: 0,
      hidden: true,
      quantityFlag: false,
      mobile: {
        hitPoints: 1,
        goal: 10,
        goalTarget: 0,
        level: 0,
        targetZHeight: 0,
        targetX: 0,
        targetY: 0,
        swingChargeIndex: 0,
        spawnedCritter: true,
        powerful: false,
        talkedTo: false,
        attitude: 3,
        homeX: 0,
        homeY: 0,
        npcHeading: 0,
        hunger: 0,
        whoAmI: whoAmI & 0xff,
      },
    };
    registerLevelObject(this.assets.level, object, false);
    this.temporaryConversationNpc = object;
    this.afterTemporaryConversation = afterConversation;
    this.talk(object);
    if (!this.conversation) {
      this.world.deleteObject(object);
      this.temporaryConversationNpc = undefined;
      this.afterTemporaryConversation = undefined;
      afterConversation?.();
    }
  }

  handleCritterDeath(object: LevelObject): void {
    const inventory = this.npcInventories.get(object);
    if (inventory) {
      const worldX = object.tileX + (object.x + 1) / 8;
      const mapY = object.tileY + (object.y + 1) / 8;
      for (const item of inventory) {
        if (item.listIndex > 0 && this.assets.level.objectTable[item.listIndex] === item) {
          this.world.dropObjectAt(worldX, mapY, item);
          continue;
        }
        const created = this.world.createObject(item, object.tileX, object.tileY);
        if (created) this.world.dropObjectAt(worldX, mapY, created);
      }
      inventory.length = 0;
      object.specialLink = 0;
      this.npcInventories.delete(object);
    }
    const whoAmI = object.mobile?.whoAmI;
    if (whoAmI === undefined) return;
    applySourceUw1DeathQuestFlags(this.conversationStorage.questFlags, whoAmI);
    if (whoAmI !== 0xe7) return;
    this.activation.deactivateMoveTriggersAt(0x17, 0x38);
    this.world.removeCrittersByIdentity(new Set([0xde, 0xd1, 0xd8, 0xd2, 0xdc, 0xd5, 0xd4, 0xd3, 0xdd]));
    const cutscene = this.callbacks.playSourceCutscene?.(2);
    if (cutscene) void cutscene.catch((error: unknown) => console.error("Tybal death cutscene failed", error));
  }

  handleCritterFatalHit(object: LevelObject): number | undefined {
    const mobile = object.mobile;
    if (!mobile) return undefined;
    const result = sourceUw1FatalNpcResult(mobile.whoAmI, mobile.specialDeathState ?? 0);
    if (!result) return undefined;
    mobile.specialDeathState = result.specialDeathState;
    if (result.awardExperience > 0) this.callbacks.grantExperience?.(result.awardExperience);
    if (mobile.whoAmI === 0x16) {
      mobile.goal = 8;
      mobile.goalTarget = 0;
      mobile.attitude = 2;
    }
    this.startConversation(object);
    return result.health;
  }

  handleLevelEnter(levelIndex: number): void {
    if (this.armageddon) this.assets.level.automap.fill(0xff);
    if (levelIndex === 6 && !this.tybalOrbDestroyed) {
      this.callbacks.tybalManaChanged?.("enter");
    }
  }

  handleLevelExit(levelIndex: number): void {
    if (levelIndex === 6 && !this.tybalOrbDestroyed) {
      this.callbacks.tybalManaChanged?.("exit");
    }
  }

  handleProjectileHit(projectile: LevelObject, target: LevelObject): boolean {
    if (projectile.itemId !== 0x112 || target.itemId !== 0x117) return false;
    return this.destroyTybalOrb(projectile, target, true);
  }

  handleProjectileLanded(object: LevelObject): void {
    const remaining = sourceUw1TalismanSacrifice(
      this.assets.level.index,
      object.tileX,
      object.tileY,
      object.itemId,
      this.garamonBuried,
      this.conversationStorage.questFlags[36] ?? 0,
    );
    if (remaining === undefined || !this.world.deleteObject(object)) return;
    this.conversationStorage.questFlags[36] = remaining;
    this.callbacks.playSound?.(4);
    this.callbacks.worldChanged();
    if (remaining === 0) {
      this.show(this.assets.strings.get(1, 0x116));
      this.callbacks.launchIntoVoid?.();
    }
    this.render();
  }

  handleWorldObjectBroken(object: LevelObject): void {
    this.activation.notify("use", object);
    if (this.assets.objectProperties[object.itemId]?.isContainer) {
      spillSourceWorldContainer(
        this.assets.level,
        object,
        (child, worldX, mapY) => this.world.dropObjectAt(worldX, mapY, child),
        () => { this.activation.notify("use", object); },
        this.nextRandom,
        true,
      );
      this.world.refreshObject(object);
    }
  }

  private use(object: LevelObject): void {
    if (this.repairInProgress) return;
    if (
      object === this.inventory.hand && sourceHeadFoodEffect(object.itemId) &&
      !sourceHeldFoodStackAllowed(inventoryObjectQuantity(object))
    ) {
      this.show(this.assets.strings.get(1, 0x77));
      return;
    }
    let notifyUse = true;
    let objectSpellHandled = false;
    let fallbackSpell: DecodedObjectSpell | undefined;
    if (!this.useTool && sourceObjectAllowsUseSpell(object.itemId)) {
      captureSourceObjectMagic(object, this.assets.level.objectTable);
      fallbackSpell = object.sourceSpell
        ? decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags)
        : undefined;
    }
    try {
    if (this.useTool) {
      const tool = this.useTool;
      this.useTool = undefined;
      if (tool.itemId === 0xd7) this.useAnvilOn(object);
      else if (tool.itemId === 0xd8) this.usePoleOn(object);
      else if (tool.itemId === 0xe7) this.useKeyOfInfinityOn(object);
      else if (isSourceKeyItemId(tool.itemId)) this.useKeyOn(tool, object);
      else if (tool.itemId === 0x127) this.useSpikeOn(tool, object);
      else if (tool.itemId === 0x128) this.useRockHammerOn(object);
      else if (tool.itemId === 0x12d) this.useOilOn(object);
      else if (tool.itemId >= 0xc2 && tool.itemId <= 0xc6) this.useBonesOn(tool, object);
      else if (tool.itemId === 0x112) this.destroyTybalOrb(tool, object, false);
      else if (tool.itemId === 0x101) this.useLockpickOn(tool, object);
      this.render();
      return;
    }
    if (this.activation.handlesUseDirectly(object)) {
      notifyUse = false;
      if (this.activation.useObject(object, this.inventory.hand, this.inventory.allObjects())) return;
    }
    if (object.itemId === 0xd7) {
      this.useTool = object;
      this.show(`Use ${objectNoun(this.assets.strings, object.itemId)} on?`);
      this.render();
      return;
    }
    if ((isSourceKeyItemId(object.itemId) ||
      [0xd8, 0xe7, 0x101, 0x112, 0x127, 0x128, 0x12d].includes(object.itemId) ||
      (object.itemId >= 0xc2 && object.itemId <= 0xc6)) &&
      this.inventory.allObjects().includes(object)) {
      this.useTool = object;
      this.show(
        object.itemId === 0x127
          ? this.assets.strings.get(1, 0x82)
          : object.itemId === 0x101
            ? this.assets.strings.get(1, 8)
            : isSourceKeyItemId(object.itemId)
              ? this.assets.strings.get(1, 7)
              : `Use ${objectNoun(this.assets.strings, object.itemId)} on?`,
      );
      this.render();
      return;
    }
    if (object.itemId === 0x125 && this.inventory.allObjects().includes(object)) {
      this.useLeeches(object);
      return;
    }
    if (object.itemId === 0x129 && !this.inventory.allObjects().includes(object)) {
      this.useGlowingRock(object);
      return;
    }
    if (object.itemId === 0x114 && this.inventory.allObjects().includes(object)) {
      this.useExplodingBook(object);
      return;
    }
    if (object.itemId === 0x115 && this.inventory.allObjects().includes(object)) {
      this.useIncense(object);
      return;
    }
    if ((object.itemId === 0x123 || object.itemId === 0x124) &&
      this.inventory.allObjects().includes(object)) {
      this.instrument = { itemId: object.itemId, notes: "" };
      this.show(this.assets.strings.get(1, 250));
      return;
    }
    if (object.itemId === 0x12e) {
      objectSpellHandled = true;
      this.useFountain(object);
      return;
    }
    if (object.itemId === 0x12f && !this.inventory.allObjects().includes(object)) {
      this.show(this.assets.strings.get(1, 0x112));
      return;
    }
    if (object.itemId === 0x12b && this.inventory.allObjects().includes(object)) {
      this.useFishingPole();
      return;
    }
    if (object.itemId === 0x121) {
      this.useBedroll(true);
      return;
    }
    if (object.itemId === 0x122 && this.inventory.allObjects().includes(object)) {
      this.useSilverSeed(object);
      return;
    }
    if (object.itemId === 0x1ca) {
      this.useSilverTree(object);
      return;
    }
    if (object.itemId === 0x1c9) {
      const fountain = sourceAnimatedFountainTarget(object, this.assets.level.objectTable);
      if (fountain) this.useFountain(fountain);
      return;
    }
    if (object.itemId >= 0x164 && object.itemId <= 0x166) {
      this.lookAtSourceClass5Model(object, true);
      return;
    }
    if (object.itemId === 0x157) {
      this.beginShrineMantra();
      return;
    }
    if (object.itemId === 0x11b && this.inventory.allObjects().includes(object)) {
      this.consumeSpecialFood(object, 64, 235);
      return;
    }
    if ([0xce, 0xcf, 0xd9].includes(object.itemId) && this.inventory.allObjects().includes(object)) {
      const food = sourceHeadFoodEffect(object.itemId);
      if (food && food !== "normal-use") {
        this.consumeSpecialFood(object, food.nutrition, food.stringIndex);
        return;
      }
    }
    if (isWorkingWand(object.itemId)) {
      notifyUse = false;
      objectSpellHandled = true;
      this.useWand(object);
      return;
    }
    if (isBrokenWand(object.itemId)) {
      notifyUse = false;
      objectSpellHandled = true;
      this.show(this.assets.strings.get(1, 152));
      return;
    }
    if (isPotion(object.itemId)) {
      objectSpellHandled = true;
      this.quaffPotion(object);
      if (object.sourceDamageTrap) notifyUse = false;
      return;
    }
    if (object.itemId >= 0x90 && object.itemId <= 0x97) {
      this.useLightSource(object);
      return;
    }
    if ((object.itemId >= 0xb0 && object.itemId <= 0xba) ||
      (object.itemId >= 0xbd && object.itemId <= 0xbf)) {
      notifyUse = false;
      objectSpellHandled = true;
      this.consumeFood(object, () => {
        if (fallbackSpell) this.castFallbackObjectSpell(object, fallbackSpell);
        this.activation.notify("use", object);
      });
      return;
    }
    if (object.itemId === 0x8f && this.inventory.allObjects().includes(object)) {
      if (this.placeHeldRuneInBag()) return;
      this.transitionPanel("runes");
      return;
    }
    if (object.itemId === 0x13b) {
      if (this.inventory.allObjects().includes(object)) this.openMap();
      return;
    }
    if (object.itemId >= 0x130 && object.itemId <= 0x13f) {
      notifyUse = false;
      objectSpellHandled = true;
      if (this.useReadableObject(object)) return;
    }
    if (this.assets.objectProperties[object.itemId]?.isContainer) {
      if (this.inventory.allObjects().includes(object)) {
        this.open(object);
      } else {
        const result = spillSourceWorldContainer(
          this.assets.level,
          object,
          (child, worldX, mapY) => this.world.dropObjectAt(worldX, mapY, child),
          () => { this.activation.notify("use", object); },
        );
        if (result.locked) {
          this.show(`The ${objectNoun(this.assets.strings, object.itemId)} is locked.`);
        } else {
          this.world.refreshObject(object);
          this.callbacks.worldChanged();
          this.render();
        }
      }
      return;
    }
    if (object.itemId >= 0x140 && object.itemId <= 0x17f) return;
    } finally {
      if (notifyUse) this.activation.notify("use", object);
      if (fallbackSpell && !objectSpellHandled) {
        this.castFallbackObjectSpell(object, fallbackSpell);
      }
    }
  }

  private castFallbackObjectSpell(object: LevelObject, spell: DecodedObjectSpell): void {
    if (this.beginSourceMagicObjectCast()) {
      this.callbacks.playSound?.(16);
      this.castSourceUseSpell(spell);
      this.decrementSourceUseSpellCharge(object);
    }
    this.render();
  }

  private useLeeches(object: LevelObject): void {
    const nextVitality = sourceLeechVitality(this.vitality, this.nextRandom);
    this.callbacks.setPlayerVitality?.(nextVitality);
    if (this.poisoned) {
      this.callbacks.curePoison?.();
      this.show(this.assets.strings.get(1, 224));
    }
    this.inventory.consume(object);
    this.callbacks.flashViewport?.(0xa8, 0.2);
    this.render();
  }

  private useBedroll(directBedrollUse = false): void {
    const hasBedroll = this.inventory.allObjects().some((object) => object.itemId === 0x121);
    const result = this.callbacks.sleepWithBedroll?.(directBedrollUse || hasBedroll ? 1 : 0);
    if (!result || result === "unsafe-terrain") {
      this.show(this.assets.strings.get(1, 0x14));
      return;
    }
    if (result === "enemies-nearby") {
      this.show(this.assets.strings.get(1, 0x0e));
      return;
    }
    const sleeping = [
      this.assets.strings.get(1, 0x0f),
      this.assets.strings.get(1, 0x10),
    ];
    if (!result.completed) {
      if (result.interrupted) sleeping.push(this.assets.strings.get(1, 0x15));
      this.show(sleeping.join("\n"));
      return;
    }
    if (result.starved) sleeping.push(this.assets.strings.get(1, 0x11));
    const waking = this.assets.strings.get(1, 0x13 - result.foodFactor);
    const stage = sourceUw1DreamStage(
      this.conversationStorage.questFlags[37] ?? 0,
      this.assets.level.index,
      result.foodFactor,
      this.garamonBuried,
      this.nextRandom,
    );
    if (stage === undefined) {
      this.callbacks.flashViewport?.(1, 2);
      this.show([...sleeping, waking].join("\n"));
      return;
    }
    this.conversationStorage.questFlags[37] =
      (this.conversationStorage.questFlags[37] ?? 0) ^ (1 << stage);
    this.show(sleeping.join("\n"));
    const dream = this.callbacks.playSourceCutscene?.(0x18 + stage);
    if (!dream) {
      this.show([...sleeping, waking].join("\n"));
      return;
    }
    void dream.then(() => this.show(waking)).catch((error: unknown) => {
      console.error("Dream cutscene failed", error);
      this.show(waking);
    });
  }

  private useSilverTree(tree: LevelObject): void {
    if (this.inventory.hand || !this.world.deleteObject(tree)) return;
    this.show(this.assets.strings.get(1, 9));
    const seed = this.createConversationObject(0x122);
    seed.doorDirection = true;
    if (this.inventory.pickupWorld(seed) !== "picked-up") {
      releaseLevelObject(this.assets.level, seed);
      return;
    }
    this.silverTreeLevel = 0;
    this.callbacks.worldChanged();
    this.render();
  }

  private useBonesOn(bones: LevelObject, target: LevelObject): void {
    const result = sourceBonesUseResult(bones, target);
    if (result === "no-effect") {
      this.show(this.assets.strings.get(1, 132));
      return;
    }
    if (result === "garamon-wrong-grave") {
      this.show(this.assets.strings.get(1, 259));
      return;
    }
    this.inventory.consume(bones);
    if (result === "ordinary-buried") {
      this.show(this.assets.strings.get(1, 134));
      this.render();
      return;
    }
    target.specialLink = 0x222;
    this.garamonBuried = true;
    this.callbacks.worldChanged();
    this.render();
    this.startTemporaryConversation(27, () => {
      const trigger = this.assets.level.objects.find((candidate) =>
        candidate.itemId === 0x1a0 && candidate.tileX === 54 && candidate.tileY === 52);
      if (trigger) this.activation.activateMoveTrigger(trigger);
      this.callbacks.worldChanged();
    });
  }

  private destroyTybalOrb(rock: LevelObject, orb: LevelObject, rockIsInWorld: boolean): boolean {
    if (this.assets.level.index !== 6 || this.tybalOrbDestroyed || orb.itemId !== 0x117) return false;
    if (!rockIsInWorld) {
      const worldX = orb.tileX + (orb.x + 1) / 8;
      const mapY = orb.tileY + (orb.y + 1) / 8;
      if (!this.world.dropObjectAt(worldX, mapY, rock)) return false;
      if (!this.inventory.removeObject(rock)) {
        this.world.removeFromWorld(rock);
        return false;
      }
    }
    if (!this.world.deleteObject(orb)) return false;
    this.tybalOrbDestroyed = true;
    this.callbacks.tybalManaChanged?.("destroy");
    this.callbacks.playSound?.(4);
    this.show(this.assets.strings.get(1, 133));
    this.callbacks.worldChanged();
    this.render();
    return true;
  }

  private usePoleOn(target: LevelObject): void {
    if (!isSourcePoleSwitch(target.itemId, !this.inventory.allObjects().includes(target))) {
      this.show(this.assets.strings.get(1, 158));
      return;
    }
    this.show(this.assets.strings.get(1, 157));
    this.activation.useObject(target, undefined, this.inventory.allObjects(), false);
  }

  private useKeyOfInfinityOn(target: LevelObject): void {
    if (this.inventory.allObjects().includes(target) || target.specialLink === 0) return;
    this.activation.notify("open", target);
  }

  triggerExplodingBook(): boolean {
    const position = this.callbacks.playerMapPosition?.();
    if (!position) return false;
    const object = sourceExplodingBookAtPlayerTile(
      this.assets.level.objects,
      position.worldX,
      position.mapY,
    );
    if (!object) return false;
    this.useExplodingBook(object);
    return true;
  }

  private useExplodingBook(object: LevelObject): void {
    this.show("The book explodes in your face!");
    this.callbacks.cursePlayer?.(3);
    this.callbacks.flashViewport?.(0xa8, 0.1);
    this.conversationStorage.questFlags[8] = 1;
    if (!this.inventory.consume(object)) this.world.deleteObject(object);
    this.render();
  }

  private useIncense(object: LevelObject): void {
    const vision = sourceIncenseVision(this.incenseCounter, this.nextRandom);
    this.incenseCounter = vision.counter;
    object.itemId = 0xd5;
    const cutscene = this.callbacks.playSourceCutscene?.(vision.cutsceneNumber);
    if (cutscene) void cutscene.catch((error: unknown) => console.error("Incense cutscene failed", error));
    this.render();
  }

  private stopInstrument(): void {
    const instrument = this.instrument;
    if (!instrument) return;
    this.instrument = undefined;
    this.show(this.assets.strings.get(1, 251));
    const position = this.callbacks.playerMapPosition?.();
    if (!position || !sourceCupOfWonderPuzzle(
      instrument.itemId,
      instrument.notes,
      position.levelIndex,
      Math.floor(position.worldX),
      Math.floor(position.mapY),
      this.gotCupOfWonder,
    )) return;
    const cup = this.createConversationObject(174);
    if (this.inventory.pickupWorld(cup) !== "picked-up") {
      this.show(this.assets.strings.get(1, 246));
      return;
    }
    this.gotCupOfWonder = true;
    this.show(this.assets.strings.get(1, 136));
    this.render();
  }

  private useFountain(object: LevelObject): void {
    captureSourceObjectMagic(object, this.assets.level.objectTable);
    if (object.sourceSpell) {
      const spell = decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags);
      if (spell) {
        this.castSourceUseSpell(spell);
        this.show(this.assets.strings.get(1, sourceFountainUseStringIndex(spell.major)));
        return;
      }
    }
    this.show(this.assets.strings.get(1, sourceFountainUseStringIndex()));
  }

  private useGlowingRock(rock: LevelObject): void {
    const recipient = sourceGlowingRockRecipient(this.inventory.allObjects(), this.inventory.hand);
    if (!recipient) return;
    const quantity = sourceGlowingRockCombinedQuantity(recipient, rock);
    if (!this.world.deleteObject(rock)) return;
    recipient.quantityFlag = true;
    recipient.specialLink = quantity;
    this.callbacks.worldChanged();
    this.render();
  }

  private useFishingPole(): void {
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    const targetX = this.camera.position.x + direction.x * 1.375;
    const targetY = -this.camera.position.z - direction.z * 1.375;
    const tileX = Math.floor(targetX);
    const tileY = Math.floor(targetY);
    const tile = tileX >= 0 && tileX < 64 && tileY >= 0 && tileY < 64
      ? this.assets.level.tiles[tileY * 64 + tileX]
      : undefined;
    const playerHeight = (this.callbacks.playerMapPosition?.().height ?? 0) / HEIGHT_SCALE;
    const result = tile && tile.type !== TileType.Solid
      ? sourceFishingResult(tile.isWater, playerHeight, tile.floorHeight, this.nextRandom)
      : "cannot-fish";
    if (result === "cannot-fish") {
      this.show(this.assets.strings.get(1, 101));
      return;
    }
    if (result === "no-luck") {
      this.show(this.assets.strings.get(1, 100));
      return;
    }
    const fish = this.createConversationObject(182);
    if (this.inventory.pickupWorld(fish) !== "picked-up") {
      this.show(this.assets.strings.get(1, 102));
      return;
    }
    this.show(this.assets.strings.get(1, 99));
    this.render();
  }

  private useSilverSeed(seed: LevelObject): void {
    const position = this.callbacks.playerMapPosition?.();
    if (!position || position.levelIndex === 8) {
      this.show(this.assets.strings.get(1, 10));
      return;
    }
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    const targetX = position.worldX + direction.x * 1.375;
    const targetY = position.mapY - direction.z * 1.375;
    const tileX = Math.floor(targetX);
    const tileY = Math.floor(targetY);
    const tile = tileX >= 0 && tileX < 64 && tileY >= 0 && tileY < 64
      ? this.assets.level.tiles[tileY * 64 + tileX]
      : undefined;
    if (!tile || tile.type !== TileType.Open || !sourceSilverSeedTerrain(tile.floorTexture)) {
      this.show(this.assets.strings.get(1, 10));
      return;
    }
    const localX = Math.max(0, Math.min(7, Math.floor((targetX - tileX) * 8)));
    const localY = Math.max(0, Math.min(7, Math.floor((targetY - tileY) * 8)));
    const tree = this.createConversationObject(0x1ca);
    tree.x = localX;
    tree.y = localY;
    tree.z = tile.floorHeight;
    tree.owner = 13;
    if (!this.world.dropObjectAt(targetX, targetY, tree)) {
      releaseLevelObject(this.assets.level, tree);
      this.show(this.assets.strings.get(1, 10));
      return;
    }
    tree.x = localX;
    tree.y = localY;
    tree.z = tile.floorHeight;
    this.world.refreshObject(tree);
    this.silverTreeLevel = position.levelIndex + 1;
    this.inventory.consume(seed);
    this.show(this.assets.strings.get(1, 12));
    this.callbacks.worldChanged();
    this.render();
  }

  private createWard(): void {
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    const randomAngle = (sourceRandomModulo(this.nextRandom, 26) - 13) * Math.PI * 2 / 256;
    const xDirection = direction.x * Math.cos(randomAngle) + direction.z * Math.sin(randomAngle);
    const zDirection = direction.z * Math.cos(randomAngle) - direction.x * Math.sin(randomAngle);
    const targetX = this.camera.position.x + xDirection * 1.125;
    const targetY = -this.camera.position.z - zDirection * 1.125;
    const tileX = Math.floor(targetX);
    const tileY = Math.floor(targetY);
    const tile = tileX >= 0 && tileX < 64 && tileY >= 0 && tileY < 64
      ? this.assets.level.tiles[tileY * 64 + tileX]
      : undefined;
    if (!tile || tile.type === TileType.Solid) {
      this.show(this.assets.strings.get(1, 271));
      return;
    }
    let ward: LevelObject | undefined;
    let trap: LevelObject;
    try {
      ward = this.createConversationObject(0x1a0);
      trap = this.createConversationObject(0x189);
    } catch {
      if (ward) releaseLevelObject(this.assets.level, ward);
      this.show(this.assets.strings.get(1, 271));
      return;
    }
    configureSourceWardGraph(ward, trap, tileX, tileY);
    if (
      this.world.placeSourceTrapAt(trap, tileX, tileY) &&
      this.world.placeSourceTrapAt(ward, tileX, tileY)
    ) {
      this.callbacks.worldChanged();
    } else {
      this.world.deleteObject(trap);
      this.world.deleteObject(ward);
    }
  }

  triggerWardForCritterAt(target: LevelObject, tileX: number, tileY: number): boolean {
    const ward = this.assets.level.objects.find((object) =>
      object.itemId === 0x1a0 &&
      object.enchanted &&
      object.doorDirection &&
      object.quantityFlag &&
      object.tileX === tileX &&
      object.tileY === tileY &&
      !this.world.isRemovedFromWorld(object));
    if (!ward) return false;
    const trap = this.assets.level.objectTable[ward.specialLink];
    if (
      trap &&
      (trap.itemId !== 0x189 || (trap.quality !== 0x3f && trap.quality !== (target.itemId & 0x0f)))
    ) return false;
    const targetX = target.mobile?.homeX ?? target.tileX;
    const targetY = target.mobile?.homeY ?? target.tileY;
    const direction = sourceDirectionStringOffset(
      Math.floor(this.camera.position.x),
      Math.floor(-this.camera.position.z),
      targetX,
      targetY,
    );
    this.show(
      this.assets.strings.get(1, 245) +
      this.assets.strings.get(1, 36 + direction),
    );
    this.world.attackObject(
      target,
      sourceWardDamage(this.playerSkills[9] ?? 0, this.nextRandom),
      undefined,
      4,
      false,
    );
    if (trap) this.world.deleteObject(trap);
    this.world.deleteObject(ward);
    this.callbacks.worldChanged();
    return true;
  }

  private updateWards(): boolean {
    const wards = this.assets.level.objects.filter((object) =>
      object.itemId === 0x1a0 &&
      object.enchanted &&
      object.doorDirection &&
      object.quantityFlag &&
      !this.world.isRemovedFromWorld(object));
    for (const ward of wards) {
      const worldX = ward.tileX + (ward.x + 1) / 8;
      const mapY = ward.tileY + (ward.y + 1) / 8;
      const target = this.world.critterNear(worldX, mapY, 0.5);
      if (!target) continue;
      if (this.triggerWardForCritterAt(target, ward.tileX, ward.tileY)) return true;
    }
    return false;
  }

  private beginShrineMantra(): void {
    this.configurePromptInput("text", "Mantra");
    this.mantraPrompt = true;
    this.show("Chant the mantra");
    this.quantityInput.value = "";
    this.quantityInput.hidden = false;
    this.quantityInput.focus();
  }

  private submitMantra(): void {
    const chant = this.quantityInput.value.trim().toUpperCase();
    this.cancelMantra();
    let mantra = -1;
    for (let index = 0; index < 26; index += 1) {
      if (this.assets.strings.get(2, 51 + index).trim().toUpperCase() === chant) {
        mantra = index;
        break;
      }
    }
    if (mantra < 0) {
      this.show(this.assets.strings.get(1, 25));
      return;
    }
    if (mantra < 20) {
      this.advanceShrineSkill(mantra);
      return;
    }
    this.processSpecialMantra(mantra - 20);
  }

  private cancelMantra(): void {
    this.mantraPrompt = false;
    this.quantityInput.hidden = true;
    this.configurePromptInput("number", "Quantity");
    this.canvas.focus();
  }

  private advanceShrineSkill(skillIndex: number): void {
    if (this.playerTrainingPoints <= 0) {
      this.show(this.assets.strings.get(1, 24));
      return;
    }
    const first = this.improveShrineSkill(skillIndex);
    const second = this.improveShrineSkill(skillIndex);
    if (!first && !second) {
      this.show(this.assets.strings.get(1, 27));
      return;
    }
    this.spendShrineTrainingPoint();
    this.show(
      this.assets.strings.get(1, 26) +
      this.assets.strings.get(1, 28) +
      this.assets.strings.get(2, 31 + skillIndex) + ".",
    );
    this.render();
  }

  private improveShrineSkill(skillIndex: number): boolean {
    const result = sourceShrineSkillIncrease(
      skillIndex,
      this.playerSkills[skillIndex] ?? 0,
      this.playerStrength,
      this.playerDexterity,
      this.playerIntelligence,
      this.nextRandom,
    );
    if (!result.improved) return false;
    const skills = [...this.playerSkills];
    skills[skillIndex] = this.callbacks.playerSkillChanged?.(skillIndex, result.value) ?? result.value;
    this.playerSkills = skills;
    return true;
  }

  private spendShrineTrainingPoint(): void {
    if (this.callbacks.spendTrainingPoint?.() === false) return;
    this.playerTrainingPoints = Math.max(0, this.playerTrainingPoints - 1);
  }

  private processSpecialMantra(mantra: number): void {
    if (mantra === 0) {
      if (this.gotCupOfWonder) return;
      const position = this.callbacks.playerMapPosition?.();
      if (!position) return;
      const direction = sourceDirectionStringOffset(
        Math.floor(position.worldX),
        Math.floor(position.mapY),
        24,
        45,
      );
      const levelText = position.levelIndex === 2
        ? "very near"
        : this.assets.strings.get(1, position.levelIndex + 49);
      this.show(
        this.assets.strings.get(1, 35) +
        this.assets.strings.get(1, 36 + direction) +
        ` and ${levelText}`,
      );
      return;
    }
    if (mantra === 1) {
      if (this.gotKeyOfTruth) return;
      const key = this.createConversationObject(0xe1);
      if (this.inventory.pickupWorld(key) !== "picked-up") {
        releaseLevelObject(this.assets.level, key);
        return;
      }
      this.gotKeyOfTruth = true;
      this.show(this.assets.strings.get(1, 30));
      this.render();
      return;
    }
    if (mantra === 2) return;
    const group = mantra === 3
      ? { base: 0, count: 7, attempts: 3 }
      : mantra === 4
        ? { base: 7, count: 3, attempts: 2 }
        : { base: 10, count: 10, attempts: 4 };
    if (this.playerTrainingPoints <= 0) {
      this.show(this.assets.strings.get(1, 24));
      return;
    }
    const improved: number[] = [];
    let attemptsRemaining = group.count;
    let improvementsRemaining = group.attempts;
    while (attemptsRemaining > 0 && improvementsRemaining > 0) {
      const skill = sourceShrineGroupSkillCandidate(
        group.base,
        group.count,
        this.playerSkills[7] ?? 0,
        this.nextRandom,
      );
      if (this.improveShrineSkill(skill)) {
        improved.push(skill);
        improvementsRemaining -= 1;
      }
      attemptsRemaining -= 1;
    }
    this.spendShrineTrainingPoint();
    if (improved.length === 0) {
      this.show(this.assets.strings.get(1, 30));
      return;
    }
    const names = improved.map((skill) => this.assets.strings.get(2, 31 + skill).trim());
    const list = names.length === 1
      ? names[0]!
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    this.show(`${this.assets.strings.get(1, 29)}${list}.`);
    this.render();
  }

  private consumeSpecialFood(object: LevelObject, nutrition: number, stringIndex: number): void {
    if (
      object === this.inventory.hand &&
      !sourceHeldFoodStackAllowed(inventoryObjectQuantity(object))
    ) {
      this.show(this.assets.strings.get(1, 0x77));
      return;
    }
    const result = this.callbacks.consumeFood(nutrition, object.itemId);
    if (!result.consumed) {
      this.show(this.assets.strings.get(1, 126));
      return;
    }
    this.show(this.assets.strings.get(1, stringIndex));
    this.applySourceFoodConsumption(result);
    this.inventory.consume(object);
    this.render();
  }

  private applySourceFoodConsumption(result: SourceFoodConsumptionResult): void {
    if (result.hallucinationDuration !== undefined) {
      this.activeSpellEffects.set("hallucination", result.hallucinationDuration);
      this.callbacks.applyPlayerSpellEffect?.("hallucination", result.hallucinationDuration);
    }
    if (result.alcoholOutcome === "shaken") {
      this.callbacks.shakeScreen?.(Math.floor((result.intoxication ?? 0) / 6));
    } else if (result.alcoholOutcome === "healed") {
      this.show(this.assets.strings.get(1, 0xf2));
    } else if (result.alcoholOutcome === "collapse") {
      this.show(this.assets.strings.get(1, 0xf1));
      const sleep = this.callbacks.sleepFromAlcohol?.();
      if (sleep && sleep.vitality > 0) {
        if (sleep.interrupted) this.show(this.assets.strings.get(1, 0x15));
        this.show(this.assets.strings.get(1, 0xf3));
        this.callbacks.shakeScreen?.(0x0a + Math.floor(sleep.intoxication / 6));
      }
    }
  }

  private useSpikeOn(spike: LevelObject, target: LevelObject): void {
    const isWorldObject = !this.inventory.allObjects().includes(target);
    if (!isWorldObject || target.itemId < 0x140 || target.itemId > 0x14f) {
      this.show(this.assets.strings.get(1, 152));
      return;
    }
    if (this.world.isDoorOpen(target) ?? target.itemId >= 0x148) {
      this.show(this.assets.strings.get(1, 0x80));
      return;
    }
    target.owner = 63;
    this.show(this.assets.strings.get(1, 0x81));
    this.inventory.consume(spike);
    this.callbacks.worldChanged();
  }

  private useLockpickOn(_lockpick: LevelObject, target: LevelObject): void {
    const door = target.itemId >= 0x140 && target.itemId <= 0x14f;
    if (door && this.world.isDoorOpen(target)) {
      this.show(this.assets.strings.get(1, 6));
      return;
    }
    const lock = this.activation.lockFor(target);
    if (!lock) {
      this.show(this.assets.strings.get(1, 3));
      return;
    }
    if ((lock.flags & 1) === 0) {
      this.show(this.assets.strings.get(1, 122));
      return;
    }
    const result = sourceLockpickAttempt(
      this.playerSkills[16] ?? 0,
      lock.z,
      this.nextRandom,
    );
    if (result === "success") {
      this.activation.unlockWithSpell(target);
      this.callbacks.playSound?.(0x13);
      this.show(this.assets.strings.get(1, 121));
      this.callbacks.worldChanged();
      return;
    }
    this.show(this.assets.strings.get(1, 120));
  }

  private useKeyOn(key: LevelObject, target: LevelObject): void {
    const door = target.itemId >= 0x140 && target.itemId <= 0x14f;
    const lock = this.activation.lockFor(target);
    const action = sourceExplicitKeyAction(
      key.owner,
      lock,
      door,
      door && (this.world.isDoorOpen(target) ?? false),
    );
    if (action === "already-open") {
      this.show(this.assets.strings.get(1, 6));
      return;
    }
    if (action === "no-lock") {
      this.show(this.assets.strings.get(1, 3));
      return;
    }
    if (action === "wrong-key") {
      this.show(this.assets.strings.get(1, 2));
      return;
    }
    if (!lock) return;
    if (action === "lock") {
      lock.flags |= 1;
      this.show(this.assets.strings.get(1, 4));
    } else {
      this.activation.unlockWithSpell(target);
      this.show(this.assets.strings.get(1, 5));
    }
    this.callbacks.worldChanged();
  }

  private useRockHammerOn(target: LevelObject): void {
    const isWorldObject = !this.inventory.allObjects().includes(target);
    const fragment = isWorldObject
      ? sourceRockHammerFragment(target.itemId, this.nextRandom)
      : undefined;
    if (!fragment) {
      this.show(this.assets.strings.get(1, 132));
      return;
    }
    const created = this.world.createObject({
      ...target,
      listIndex: 0,
      itemId: fragment.itemId,
      next: 0,
      specialLink: fragment.quantity,
      quantityFlag: fragment.quantity > 1,
      hidden: false,
      mobile: undefined,
    }, target.tileX, target.tileY);
    if (!created) return;
    this.world.deleteObject(target);
    this.show(this.assets.strings.get(1, 135));
    this.callbacks.worldChanged();
  }

  private useOilOn(target: LevelObject): void {
    if (!this.inventory.allObjects().includes(target)) {
      this.show(this.assets.strings.get(1, 177));
      return;
    }
    if (target.itemId === 0xcc || target.itemId === 0xcd) {
      if (inventoryObjectQuantity(target) > 1) {
        target.specialLink = inventoryObjectQuantity(target) - 1;
        target.quality = 40;
        const torch = this.createConversationObject(0x91);
        torch.quality = 40;
        if (this.inventory.pickupWorld(torch) !== "picked-up") {
          target.specialLink += 1;
          this.show(this.assets.strings.get(1, 246));
          return;
        }
        this.show(this.assets.strings.get(1, 181));
        return;
      }
      target.itemId = 0x91;
      target.quality = 40;
      this.show(this.assets.strings.get(1, 181));
      return;
    }
    if (target.itemId === 0x94 || target.itemId === 0x95) {
      this.show(this.assets.strings.get(1, target.itemId === 0x94 ? 178 : 182));
      return;
    }
    if (target.itemId !== 0x90 && target.itemId !== 0x91) {
      this.show(this.assets.strings.get(1, 177));
      return;
    }
    if (inventoryObjectQuantity(target) > 1) {
      const previousQuantity = inventoryObjectQuantity(target);
      target.specialLink = previousQuantity - 1;
      const splitLight = this.createConversationObject(target.itemId);
      splitLight.quality = target.quality;
      if (this.inventory.pickupWorld(splitLight) !== "picked-up") {
        target.specialLink = previousQuantity;
        this.show(this.assets.strings.get(1, 246));
        return;
      }
      this.refuelLight(splitLight);
      return;
    }
    this.refuelLight(target);
  }

  private refuelLight(target: LevelObject): void {
    const stringOffset = target.itemId === 0x90 ? 0 : 4;
    if (target.quality === 63) {
      this.show(this.assets.strings.get(1, 180 + stringOffset));
      return;
    }
    target.quality = Math.min(target.quality + 32, 63);
    this.show(this.assets.strings.get(1, 179 + stringOffset));
  }

  private useAnvilOn(object: LevelObject): void {
    if (!this.inventory.allObjects().includes(object)) return;
    const durability = sourceObjectDurability(object, this.assets.specificObjectProperties);
    if (durability < 0) {
      this.show(this.assets.strings.get(1, 142));
      return;
    }
    const repairSkill = this.playerSkills[14] ?? 0;
    const difficulty = repairDifficultyIndex(durability, repairSkill);
    const prompt = this.assets.strings.get(1, 216) +
      this.assets.strings.get(1, 219 + difficulty) +
      this.assets.strings.get(1, 217) +
      objectNoun(this.assets.strings, object.itemId) +
      this.assets.strings.get(1, 218);
    this.requestConfirmation(prompt, (confirmed) => {
      if (confirmed) this.beginRepair(object, durability, repairSkill);
    });
  }

  private beginRepair(object: LevelObject, durability: number, repairSkill: number): void {
    if (!this.inventory.allObjects().includes(object)) return;
    const seconds = repairDurationSeconds(durability, repairSkill, object.quality);
    const attempt = repairObjectSkillCheck(
      repairSkill,
      object.quality,
      durability,
      this.nextRandom,
    );
    this.repairInProgress = true;
    this.render();
    const playCutscene = this.callbacks.playRepairCutscene?.() ?? Promise.resolve();
    void playCutscene
      .catch((error: unknown) => console.error("Repair cutscene failed", error))
      .then(() => this.finishRepair(object, seconds, attempt));
  }

  private finishRepair(
    object: LevelObject,
    seconds: number,
    attempt: ReturnType<typeof repairObjectSkillCheck>,
  ): void {
    this.repairInProgress = false;
    this.callbacks.advanceTime?.(seconds);
    object.quality = attempt.quality;
    const noun = objectNoun(this.assets.strings, object.itemId);
    if (attempt.destroyed) {
      if (this.inventory.removeObject(object)) releaseLevelObject(this.assets.level, object);
      this.show(`${this.assets.strings.get(1, 140)}${noun}`);
    } else {
      const resultString = attempt.result === -1
        ? 141
        : attempt.result === 1
          ? 143
          : attempt.result === 2
            ? 144
            : attempt.result === 3
              ? 145
              : undefined;
      if (resultString !== undefined) this.show(`${this.assets.strings.get(1, resultString)}${noun}`);
    }
    this.updateLightLevel();
    this.render();
  }

  beginAttack(screenPoint?: THREE.Vector2): boolean {
    if (this.pendingSpell) return true;
    if (this.mode !== "attack") return false;
    if (this.weaponAnimation && !this.attackCharging) return true;
    if (this.attackCharging) return true;
    this.attackScreenPoint = screenPoint?.clone();
    this.attackStrike = sourceAttackStrikeForScreenY(screenPoint?.y);
    const equippedWeapon = this.primaryHandObject();
    if (equippedWeapon && equippedWeapon.itemId >= 0x18 && equippedWeapon.itemId < 0x20) {
      this.attackCharging = true;
      this.attackCharge = 0;
      this.maximumPowerElapsed = 0;
      this.render();
      return true;
    }
    const weapon = this.equippedMeleeWeapon();
    const familyFrame = weapon.skill === 3 ? 0 : weapon.skill === 4 ? 28 : weapon.skill === 5 ? 56 : 84;
    const strikeOffset = [0, 9, 18][this.attackStrike]!;
    this.weaponAnimation = {
      frames: [0, 1, 2, 3].map((offset) => familyFrame + strikeOffset + offset),
      position: 0,
      elapsed: 0,
      holdLast: true,
    };
    this.attackCharging = true;
    this.attackCharge = 0;
    this.maximumPowerElapsed = 0;
    this.render();
    return true;
  }

  releaseAttack(screenPoint?: THREE.Vector2): boolean {
    if (this.mode !== "attack" || !this.attackCharging) return false;
    this.attackCharging = false;
    const attackScreenPoint = screenPoint ?? this.attackScreenPoint;
    this.attackScreenPoint = undefined;
    const equippedWeapon = this.primaryHandObject();
    if (equippedWeapon && equippedWeapon.itemId >= 0x18 && equippedWeapon.itemId < 0x20) {
      const property = this.assets.specificObjectProperties.rangedWeapons[equippedWeapon.itemId - 0x18];
      const ammunition = property?.ammunitionItemId === undefined
        ? undefined
        : this.inventory.allObjects().find((item) => item.itemId === property.ammunitionItemId);
      if (!property || property.ammunitionItemId === undefined || !ammunition) {
        const noun = property?.ammunitionItemId === undefined
          ? "ammunition"
          : objectNoun(this.assets.strings, property.ammunitionItemId);
        this.show(`Sorry, you have no ${noun}`);
        return true;
      }
      if (this.world.launchPlayerProjectile(
        this.camera,
        property.ammunitionItemId,
        property.damage,
        this.attackCharge,
        this.playerSkills[6] ?? 0,
        this.callbacks.playerProjectileCameraAdjustment?.(
          this.assets.objectProperties[0x7f]?.height ?? 0x17,
        ) ?? 0,
        this.pointerProjectileDirection(attackScreenPoint),
        property.motionType,
      )) {
        const releaseSound = sourceRangedReleaseSound(equippedWeapon.itemId);
        if (releaseSound !== undefined) this.callbacks.playSound?.(releaseSound);
        this.inventory.consume(ammunition);
        this.render();
      }
      return true;
    }

    const weapon = this.equippedMeleeWeapon();
    const equippedMelee = equippedWeapon?.itemId !== undefined && equippedWeapon.itemId < 0x10;
    if (equippedMelee) captureSourceObjectMagic(equippedWeapon, this.assets.level.objectTable);
    const enchantment = sourceWeaponEnchantmentBonus(equippedMelee ? equippedWeapon : undefined);
    const strikeDamage = [weapon.slash, weapon.bash, weapon.stab][this.attackStrike]!;
    const baseDamage = sourcePlayerMeleeMaximumDamage(
      this.playerStrength,
      this.playerSkills[2] ?? 0,
      strikeDamage,
      enchantment.damage,
      equippedMelee,
    );
    const attackTarget = this.playerMeleeStrike(attackScreenPoint)?.value;
    const flank = attackTarget?.mobile
      ? flankingBonus(this.compassHeading >> 1, attackTarget.heading)
      : 0;
    const weaponSkillIndex = weapon.skill >= 2 && weapon.skill < 6 ? weapon.skill : 2;
    const attackScore = sourcePlayerMeleeAttackScore(
      this.playerSkills[0] ?? 0,
      this.playerSkills[weaponSkillIndex] ?? 0,
      this.playerDexterity,
      flank,
      enchantment.accuracy,
      this.playerDifficulty === 1,
    );
    const familyFrame = weapon.skill === 3 ? 0 : weapon.skill === 4 ? 28 : weapon.skill === 5 ? 56 : 84;
    const strikeOffset = [4, 13, 22][this.attackStrike]!;
    const finalChargePercent = this.attackCharge;
    this.weaponAnimation = {
      frames: [0, 1, 2, 3, 4].map((offset) => familyFrame + strikeOffset + offset),
      position: 0,
      elapsed: 0,
      holdLast: false,
    };
    this.pendingAttack = {
      damage: baseDamage,
      attackScore,
      damageResolver: (rollResult) => sourcePlayerMeleeDamage(
        baseDamage,
        finalChargePercent,
        weapon.minimumCharge,
        weapon.maximumCharge,
        flank,
        rollResult === SkillRollResult.CriticalSuccess,
        this.nextRandom,
      ),
      remaining: 0.4,
      screenPoint: attackScreenPoint?.clone(),
    };
    this.render();
    return true;
  }

  private equippedMeleeWeapon() {
    const equipped = this.primaryHandObject();
    const weaponIndex = equipped && equipped.itemId < 0x10 ? equipped.itemId : 0x0f;
    return this.assets.specificObjectProperties.meleeWeapons[weaponIndex]!;
  }

  private primaryHandObject(): LevelObject | undefined {
    return this.inventory.equipmentObject(this.playerHandedness === 0 ? "leftHand" : "rightHand");
  }

  private playerMeleeWeaponRadius(): number {
    const playerProperty = this.assets.objectProperties[0x7f];
    const weapon = this.primaryHandObject();
    return weapon && weapon.itemId < 0x10
      ? this.assets.objectProperties[weapon.itemId]?.radius ?? playerProperty?.radius ?? 2
      : playerProperty?.radius ?? 2;
  }

  private playerMeleeStrike(screenPoint?: THREE.Vector2) {
    const playerProperty = this.assets.objectProperties[0x7f];
    const position = this.callbacks.playerMapPosition?.() ?? {
      worldX: this.camera.position.x,
      mapY: -this.camera.position.z,
      height: this.camera.position.y - 20 * HEIGHT_SCALE,
      levelIndex: this.assets.level.index,
    };
    const baseHeight = position.height ?? this.camera.position.y - 20 * HEIGHT_SCALE;
    const candidates = this.assets.level.objects.flatMap((object) => {
      const property = this.assets.objectProperties[object.itemId];
      if (
        object.tileX < 0 || object.tileY < 0 || object.hidden || this.world.isRemovedFromWorld(object) ||
        (object.itemId >> 6) === 6 || !property || property.noCollision || property.height === 0
      ) return [];
      return [{
        value: object,
        x: object.tileX + (object.x + 1) / 8,
        y: object.tileY + (object.y + 1) / 8,
        zRaw: object.z,
        heightRaw: property.height,
        radiusRaw: property.radius,
      }];
    });
    const heading = (Math.round(-this.camera.rotation.y / (Math.PI * 2) * 256) + 256) & 0xff;
    return sourceClosestNpcMeleeStrike(
      position.worldX,
      position.mapY,
      Math.round(baseHeight / HEIGHT_SCALE),
      playerProperty?.height ?? 23,
      heading,
      sourceAttackSegmentForScreenPoint(screenPoint?.x, screenPoint?.y),
      candidates,
      this.playerMeleeWeaponRadius(),
    );
  }

  private playerMeleeBodyPart(
    object: LevelObject,
    strikeBottomRaw: number,
    strikeTopRaw: number,
  ): number {
    return sourceBodyPartHit(
      object.z,
      object.z + (this.assets.objectProperties[object.itemId]?.height ?? 0),
      strikeBottomRaw,
      strikeTopRaw,
      this.nextRandom,
    );
  }

  private wornArmourEnchantmentBonus(bodyPart: number): { protection: number; toughness: number } {
    const slot = (bodyPart & 3) === 0 ? "chest" : (bodyPart & 3) === 3 ? "head" : undefined;
    if (!slot) return { protection: 0, toughness: 0 };
    const object = this.inventory.equipmentObject(slot);
    if (!object) return { protection: 0, toughness: 0 };
    captureSourceObjectMagic(object, this.assets.level.objectTable);
    return sourceArmourEnchantmentBonuses(object);
  }

  private readyWeaponFrame(): number | undefined {
    if (this.mode !== "attack") return undefined;
    if (this.weaponAnimation) return this.weaponAnimation.frames[this.weaponAnimation.position];
    const equippedWeapon = this.primaryHandObject();
    if (!equippedWeapon) return 111;
    if (equippedWeapon.itemId >= 0x10) return undefined;
    const skill = this.assets.specificObjectProperties.meleeWeapons[equippedWeapon.itemId]?.skill;
    return skill === 3 ? 27 : skill === 4 ? 55 : skill === 5 ? 83 : 111;
  }

  private useLightSource(object: LevelObject): void {
    const carried = this.inventory.allObjects().includes(object);
    const lit = object.itemId >= 0x94;
    if (!carried) {
      this.show(this.assets.strings.get(1, 123));
      return;
    }
    if (object.quality <= 0) {
      this.show(this.assets.strings.get(1, 124));
      return;
    }
    if (!lit && !this.inventory.equipOneInFirstAvailableSlot(object, SOURCE_LIGHT_EQUIPMENT_SLOTS)) {
      this.show(this.assets.strings.get(1, 246));
      return;
    }
    object.itemId += lit ? -4 : 4;
    this.world.refreshObject(object);
    this.syncEquippedCurses(true);
    this.updateLightLevel();
    this.render();
  }

  private updateLightLevel(): void {
    let brightness = 0;
    const sourceLightObjects = [
      this.inventory.equipment.rightShoulder,
      this.inventory.equipment.leftShoulder,
      this.inventory.equipment.rightHand,
      this.inventory.equipment.leftHand,
      this.inventory.hand,
    ];
    for (const item of sourceLightObjects) {
      if (!item) continue;
      if (item.itemId >= 0x94 && item.itemId <= 0x97) {
        brightness = Math.max(
          brightness,
          this.assets.specificObjectProperties.lightSources[item.itemId - 0x90]?.brightness ?? 0,
        );
      }
    }
    if (this.activeSpellEffects.has("light")) brightness = Math.max(brightness, 3);
    if (this.activeSpellEffects.has("night-vision")) brightness = Math.max(brightness, 5);
    if (this.activeSpellEffects.has("daylight")) brightness = Math.max(brightness, 6);
    const equipment = this.sourceEquipmentEffects;
    brightness = Math.max(brightness, equipment.lightBrightness);
    const monochrome = this.activeSpellEffects.has("night-vision") || equipment.monochromeVision;
    this.callbacks.lightChanged(brightness, monochrome);
    this.activeLightBrightness = brightness;
  }

  private get sourceEquipmentEffects(): SourceEquipmentEffects {
    const effects = emptySourceEquipmentEffects();
    for (const slot of SOURCE_MAGIC_EQUIPMENT_SLOTS) {
      const object = this.inventory.equipmentObject(slot);
      if (!object) continue;
      captureSourceObjectMagic(object, this.assets.level.objectTable);
      applySourceEquipmentEnchantment(effects, object);
    }
    return effects;
  }

  private syncEquippedCurses(triggerNew: boolean): void {
    const current = new Set<LevelObject>();
    for (const slot of SOURCE_MAGIC_EQUIPMENT_SLOTS) {
      const object = this.inventory.equipmentObject(slot);
      if (!object) continue;
      captureSourceObjectMagic(object, this.assets.level.objectTable);
      const effects = emptySourceEquipmentEffects();
      applySourceEquipmentEnchantment(effects, object);
      if (effects.curseDice.length === 0) continue;
      current.add(object);
      if (triggerNew && !this.equippedCursedObjects.has(object)) {
        for (const dice of effects.curseDice) {
          this.callbacks.cursePlayer?.(dice);
          this.callbacks.flashViewport?.(0xa8, 0.1);
        }
      }
    }
    this.equippedCursedObjects = current;
  }

  private interactionTarget(
    reachAction = false,
    screenPoint?: THREE.Vector2,
  ): ReturnType<WorldObjects["target"]> {
    const telekinesis = this.activeSpellEffects.has("telekinesis") ||
      this.sourceEquipmentEffects.telekinesis;
    const requiresReachCheck = reachAction || this.mode === "pickup" || this.mode === "use";
    const maximumDistance = telekinesis ? 8 : requiresReachCheck ? 3 : 3;
    const target = this.world.target(
      this.camera,
      maximumDistance,
      screenPoint,
    );
    if (!target) return undefined;
    const surface = this.callbacks.worldSurfaceTarget?.(screenPoint, maximumDistance);
    return surface && surface.distance + 0.01 < target.distance ? undefined : target;
  }

  private lookAtWorld(screenPoint?: THREE.Vector2): void {
    const target = this.interactionTarget(false, screenPoint)?.object;
    if (target) {
      this.activation.notify("look", target);
      if (isSourceSpikedDoor(target)) {
        this.show(this.assets.strings.get(1, 0x83));
      } else if (this.lookAtSourceClass5Model(target, false)) {
        return;
      } else if (this.assets.objectProperties[target.itemId]?.canBeLookedAt) {
        this.show(sourcePunctuatedLookText(
          this.inventoryObjectLookText(target, false, this.canReach(target)),
        ));
      }
      return;
    }
    const surface = this.callbacks.worldSurfaceTarget?.(screenPoint, 3);
    if (!surface) {
      this.show(this.assets.strings.get(1, 154));
      return;
    }
    const description = this.assets.strings.get(
      10,
      sourceTextureLookStringIndex(surface.kind, surface.textureIndex),
    );
    this.show(`${this.assets.strings.get(1, 260)}${description}.`);
  }

  private lookAtSourceClass5Model(object: LevelObject, fromUse: boolean): boolean {
    if (object.itemId === 0x164) {
      const stringIndex = sourceBridgeLookStringIndex(object.flags, this.assets.level.floorTextureMap);
      this.show(stringIndex === undefined
        ? this.assets.strings.get(1, 0xab)
        : `${this.assets.strings.get(1, 260)}${this.assets.strings.get(10, stringIndex)}.`);
      return true;
    }
    if (object.itemId === 0x165) {
      const inscription = object.quantityFlag ? object.specialLink - 0x200 : object.quality;
      this.show(
        this.assets.strings.get(8, 0x160 + object.flags) +
        this.assets.strings.get(8, inscription),
      );
      const still = this.callbacks.showGrave?.(object.specialLink);
      if (still) void still.catch((error: unknown) => console.error("Gravestone image failed", error));
      return true;
    }
    if (object.itemId === 0x166) {
      const inscription = object.quantityFlag ? object.specialLink - 0x200 : object.quality;
      this.show(
        this.assets.strings.get(8, 0x170 + object.flags) +
        this.assets.strings.get(8, inscription),
      );
      return true;
    }
    if (object.itemId === 0x16d) return true;
    if (object.itemId !== 0x16e && object.itemId !== 0x16f) return false;
    if (fromUse) return true;
    const mappingIndex = object.owner < this.assets.level.wallTextureMap.length ? object.owner : 0;
    const textureIndex = this.assets.level.wallTextureMap[mappingIndex] ?? 0;
    this.show(
      `${this.assets.strings.get(1, 260)}` +
      `${this.assets.strings.get(10, sourceTextureLookStringIndex("wall", textureIndex))}.`,
    );
    if (textureIndex === 142) {
      const still = this.callbacks.showSourceStill?.(0x100, this.assets.level.index);
      if (still) void still.catch((error: unknown) => console.error("Abyss window image failed", error));
    }
    return true;
  }

  private canReach(target: LevelObject): boolean {
    const telekinesis = this.activeSpellEffects.has("telekinesis") ||
      this.sourceEquipmentEffects.telekinesis;
    const usingPole = this.mode === "use" && this.useTool?.itemId === 0xd8;
    const player = this.callbacks.playerMapPosition?.();
    if (!player || player.height === undefined) return true;
    return sourceCanReachObject(
      target,
      { worldX: player.worldX, mapY: player.mapY, height: player.height },
      telekinesis ? 0 : usingPole ? 0x190 : 0x90,
      this.callbacks.playerSwimCounter?.() ?? 0,
      usingPole,
    );
  }

  private consumeFood(object: LevelObject, beforeConsume?: () => void): void {
    if (object.itemId === 0xbf) {
      this.show(this.assets.strings.get(1, 127));
      return;
    }
    const nutrition = this.assets.specificObjectProperties.food[object.itemId - 0xb0]?.nutrition ?? 0;
    const result = this.callbacks.consumeFood(nutrition, object.itemId);
    if (!result.consumed) {
      this.show(this.assets.strings.get(1, 126));
      return;
    }
    if (object.itemId === 0xb8) this.show(this.assets.strings.get(1, 232));
    else if (object.itemId === 0xb9) this.show(this.assets.strings.get(1, 231));
    else if (object.itemId === 0xba) this.show(this.assets.strings.get(1, 239));
    else if (object.itemId === 0xbd) this.show(this.assets.strings.get(1, 237));
    else if (object.itemId === 0xbe) this.show(this.assets.strings.get(1, 238));
    else {
      const tasteString = sourceFoodTasteStringIndex(object.quality, this.nextRandom);
      this.show(`That ${objectNoun(this.assets.strings, object.itemId)}${this.assets.strings.get(1, tasteString)}`);
    }
    this.applySourceFoodConsumption(result);
    beforeConsume?.();
    if (!this.inventory.consume(object)) this.world.deleteObject(object);
    this.render();
  }

  private open(object: LevelObject): void {
    this.inventory.open(object, containerContents(this.assets.level, object));
    this.render();
  }

  private visibleSlots(): Array<LevelObject | undefined> {
    return this.inventory.visiblePage();
  }

  private conversationTradeHit(
    x: number,
    y: number,
  ): { side: "player" | "npc"; slot: number } | undefined {
    if (y < 9 || y >= 47) return undefined;
    const row = y < 28 ? 0 : 1;
    if (x >= 82 && x < 139) {
      return { side: "npc", slot: row * 2 + (x < 111 ? 0 : 1) };
    }
    if (x >= 139 && x < 196) {
      return { side: "player", slot: row * 2 + (x < 168 ? 0 : 1) };
    }
    return undefined;
  }

  private placeHandInPlayerTradeSlot(slot: number): boolean {
    const conversation = this.conversation;
    if (!conversation) return false;
    const object = this.inventory.takeHand();
    if (!object) return false;
    const result = conversation.placePlayerTradeObject(slot, object);
    if (!result.placed) {
      this.inventory.pickupWorld(object);
      return false;
    }
    if (result.merged) releaseLevelObject(this.assets.level, result.merged);
    if (result.displaced) {
      const pickupResult = this.inventory.pickupWorld(result.displaced);
      if (pickupResult !== "picked-up") {
        conversation.takeTradeSlot("player", slot);
        conversation.placePlayerTradeObject(slot, result.displaced);
        this.inventory.pickupWorld(object);
        this.handleInventoryResult(pickupResult);
        return false;
      }
    }
    this.syncEquippedCurses(true);
    this.updateLightLevel();
    this.render();
    return true;
  }

  private inventoryHit(x: number, y: number): InventoryHit | undefined {
    const equipmentArea = EQUIPMENT_HIT_AREAS.find((area) => (
      x >= area.left && x <= area.right && y >= area.top && y <= area.bottom
    ));
    if (equipmentArea) return { kind: "equipment", slot: equipmentArea.slot };
    const column = Math.floor((x - SLOT_LEFT) / SLOT_STEP_X);
    const row = Math.floor((y - SLOT_TOP) / SLOT_STEP_Y);
    if (
      column < 0 || column >= 4 || row < 0 || row >= 2 ||
      x >= SLOT_LEFT + column * SLOT_STEP_X + SLOT_WIDTH ||
      y >= SLOT_TOP + row * SLOT_STEP_Y + SLOT_HEIGHT
    ) return undefined;
    return { kind: "slot", index: row * 4 + column };
  }

  private handleSlot(index: number, mouseButton: number): void {
    const object = this.inventory.visibleObject(index);
    if (this.pendingSpell) {
      if (sourcePromptedTargetClick(object !== undefined) === "apply") this.castPendingSpellOn(object!);
      else {
        this.pendingSpell = undefined;
        this.pendingSpellManaCost = 0;
        this.render();
      }
      return;
    }
    if (this.useTool && sourcePromptedTargetClick(object !== undefined) === "cancel") {
      this.useTool = undefined;
      this.render();
      return;
    }
    if (object?.itemId === 0x8f && this.placeHeldRuneInBag()) return;
    if (this.inventory.hand) {
      this.handleInventoryResult(this.inventory.interactVisible(index));
      return;
    }
    const command = sourceInventorySlotCommand(this.mode, mouseButton);
    if (command === "look") {
      this.show(object
        ? sourcePunctuatedLookText(this.inventoryObjectLookText(object))
        : this.assets.strings.get(1, 154));
      if (object) this.activation.notify("look", object);
      return;
    }
    if (command === "use") {
      if (object) this.use(object);
      return;
    }
  }

  private handleEquipment(slot: EquipmentSlot, mouseButton: number): void {
    const object = this.inventory.equipmentObject(slot);
    if (this.pendingSpell) {
      if (sourcePromptedTargetClick(object !== undefined) === "apply") this.castPendingSpellOn(object!);
      else {
        this.pendingSpell = undefined;
        this.pendingSpellManaCost = 0;
        this.render();
      }
      return;
    }
    if (this.useTool && sourcePromptedTargetClick(object !== undefined) === "cancel") {
      this.useTool = undefined;
      this.render();
      return;
    }
    if (object?.itemId === 0x8f && this.placeHeldRuneInBag()) return;
    const hand = this.inventory.hand;
    const headFood = slot === "head" && hand ? sourceHeadFoodEffect(hand.itemId) : undefined;
    if (hand && headFood) {
      if (headFood === "normal-use") this.use(hand);
      else this.consumeSpecialFood(hand, headFood.nutrition, headFood.stringIndex);
      return;
    }
    if (hand) {
      this.handleInventoryResult(this.inventory.interactEquipment(slot));
      return;
    }
    const command = sourceInventorySlotCommand(this.mode, mouseButton);
    if (command === "look") {
      this.show(object
        ? sourcePunctuatedLookText(this.inventoryObjectLookText(object))
        : this.assets.strings.get(1, 154));
      if (object) this.activation.notify("look", object);
      return;
    }
    if (command === "use") {
      const primarySlot = this.playerHandedness === 0 ? "leftHand" : "rightHand";
      if (slot === primarySlot && sourceEquippedSlotTogglesWeapon(object?.itemId)) {
        this.setMode("attack");
      } else if (object) {
        this.use(object);
      }
      return;
    }
  }

  private handleInventoryResult(result: InventoryResult): void {
    if (result === "does-not-fit") this.show(this.assets.strings.get(1, 248));
    if (result === "too-heavy") this.show(this.assets.strings.get(1, 95));
    this.syncEquippedCurses(true);
    this.updateLightLevel();
    this.render();
  }

  private handleEquipmentDamage(result: ReturnType<PlayerInventory["damageArmour"]>): void {
    if (!result) return;
    const noun = objectNoun(this.assets.strings, result.originalItemId);
    if (result.destroyed) {
      this.show(`Your ${noun} was destroyed`);
      this.world.dropObject(this.camera, result.object);
    } else {
      this.show(`Your ${noun} was damaged`);
    }
    this.updateLightLevel();
    this.render();
  }

  private inventoryObjectLookText(
    object: LevelObject,
    forceIdentification = false,
    contextualDetails = true,
  ): string {
    if (contextualDetails && isSourceKeyItemId(object.itemId)) {
      const detail = this.assets.strings.get(5, object.owner + 100).trimEnd();
      const base = lookAtObjectText(this.assets.strings, object);
      return detail ? `${base}\n${detail}` : base;
    }
    const bonesIdentity = contextualDetails
      ? sourceBonesIdentityText(this.assets.strings, object)
      : undefined;
    if (bonesIdentity) return `${lookAtObjectText(this.assets.strings, object)}\n${bonesIdentity}`;
    if (!contextualDetails) return lookAtObjectText(this.assets.strings, object);
    captureSourceObjectMagic(object, this.assets.level.objectTable);
    const suffix = sourceEnchantmentSuffix(object);
    const cursed = isSourceObjectCursed(object);
    if (!suffix && !cursed) return lookAtObjectText(this.assets.strings, object);

    let identification = object.heading & 3;
    if (forceIdentification) {
      identification = 3;
    } else if ((object.heading & 4) === 0) {
      const result = skillRoll(this.playerSkills[8] ?? 0, 8);
      const attempted = result === SkillRollResult.CriticalFailure ? 1 : result + 1;
      identification = Math.max(identification, attempted);
      object.heading = 4 | identification;
    }
    const base = lookAtObjectText(this.assets.strings, object);
    if (identification !== 3) return base;
    if (cursed) {
      const prefix = this.assets.strings.get(1, 260);
      return base.startsWith(prefix) ? `${prefix}cursed ${base.slice(prefix.length)}` : `cursed ${base}`;
    }
    return `${base}${suffix}`;
  }

  private showNameEnchantment(object: LevelObject): void {
    const text = sourcePunctuatedLookText(this.inventoryObjectLookText(object, true));
    const renderType = this.assets.objectProperties[object.itemId]?.renderType ?? 0;
    if (sourceNameEnchantmentIdentifies(object.itemId, renderType)) object.heading = 7;
    this.show(text);
  }

  private readObject(object: LevelObject): boolean {
    if (!this.inventory.allObjects().includes(object)) return false;
    const cutsceneNumber = sourceReadableCutsceneNumber(object);
    if (cutsceneNumber !== undefined) {
      const cutscene = this.callbacks.playSourceCutscene?.(cutsceneNumber);
      if (cutscene) void cutscene.catch((error: unknown) => console.error("Readable cutscene failed", error));
    } else if (object.itemId >= 0x130 && object.itemId <= 0x137 && object.specialLink >= 0x200) {
      this.show(this.assets.strings.get(3, object.specialLink - 0x200));
    } else {
      this.show(this.assets.strings.get(1, 151));
    }
    return true;
  }

  private useReadableObject(object: LevelObject): boolean {
    const carried = this.inventory.allObjects().includes(object);
    if (object.specialLink === 0x301) {
      this.mixRotwormStew();
      return true;
    }
    captureSourceObjectMagic(object, this.assets.level.objectTable);
    const spell = object.sourceSpell
      ? decodeObjectSpell(object.sourceSpell.encodedLink, object.sourceSpell.flags)
      : undefined;
    if (!spell) {
      if (carried) return this.readObject(object);
      this.show(sourcePunctuatedLookText(lookAtObjectText(this.assets.strings, object)));
      return true;
    }
    if (!carried || this.beginSourceMagicObjectCast()) {
      this.callbacks.playSound?.(16);
      this.castSourceUseSpell(spell);
    }
    if (carried) this.inventory.consume(object);
    else this.world.deleteObject(object);
    this.render();
    return true;
  }

  private mixRotwormStew(): void {
    const bowl = this.inventory.allObjects().find((object) => object.itemId === 0x8e);
    if (!bowl) {
      this.show(this.assets.strings.get(1, 150));
      return;
    }
    const contents = [...this.inventory.containerItems(bowl)];
    if (!sourceRotwormStewIngredients(contents)) {
      this.show(this.assets.strings.get(1, 148));
      return;
    }
    for (const ingredient of contents) this.inventory.consume(ingredient);
    this.inventory.unregisterEmptyContainer(bowl);
    bowl.itemId = 0x11b;
    bowl.quantityFlag = true;
    bowl.specialLink = 1;
    this.show(this.assets.strings.get(1, 149));
    this.render();
  }

  private requestQuantity(maximum: number, action: (quantity: number) => void): void {
    this.pendingQuantityDrop = undefined;
    this.configurePromptInput("number", "Quantity");
    this.quantityAction = action;
    this.show("Move how many?");
    this.quantityInput.max = String(maximum);
    this.quantityInput.value = String(maximum);
    this.quantityInput.hidden = false;
    this.quantityInput.focus();
    this.quantityInput.select();
  }

  private submitQuantity(): void {
    const maximum = Number(this.quantityInput.max);
    const requested = Math.floor(Number(this.quantityInput.value));
    const quantity = Number.isFinite(requested)
      ? THREE.MathUtils.clamp(requested, 1, maximum)
      : maximum;
    const action = this.quantityAction;
    this.cancelQuantity(true);
    action?.(quantity);
  }

  private cancelQuantity(preservePendingDrop = false): void {
    this.quantityAction = undefined;
    if (!preservePendingDrop) this.pendingQuantityDrop = undefined;
    this.quantityInput.hidden = true;
    this.canvas.focus();
  }

  private finishPendingQuantityDrop(result: InventoryResult): void {
    const drop = this.pendingQuantityDrop;
    this.pendingQuantityDrop = undefined;
    if (result !== "picked-up" || !drop) return;
    if (drop.kind === "conversation" && this.conversation) {
      this.endConversationDrag(drop.x, drop.y);
    } else if (drop.kind === "hud") {
      this.handleHudPoint(drop.x, drop.y, 0);
    } else if (drop.kind === "world") {
      this.throwHeldInWorld(drop.screenPoint);
    }
  }

  private requestConfirmation(prompt: string, action: (confirmed: boolean) => void): void {
    this.configurePromptInput("text", "Yes or no");
    this.confirmationAction = action;
    this.show(prompt);
    this.quantityInput.value = "Yes";
    this.quantityInput.hidden = false;
    this.quantityInput.focus();
    this.quantityInput.select();
  }

  private submitConfirmation(): void {
    const confirmed = this.quantityInput.value.trim().toUpperCase() === "YES";
    const action = this.confirmationAction;
    this.cancelConfirmation();
    action?.(confirmed);
  }

  private cancelConfirmation(): void {
    this.confirmationAction = undefined;
    this.quantityInput.hidden = true;
    this.configurePromptInput("number", "Quantity");
    this.canvas.focus();
  }

  private configurePromptInput(type: "number" | "text", label: string): void {
    this.quantityInput.type = type;
    this.quantityInput.setAttribute("aria-label", label);
    if (type === "number") {
      this.quantityInput.min = "1";
      this.quantityInput.inputMode = "numeric";
    } else {
      this.quantityInput.removeAttribute("min");
      this.quantityInput.removeAttribute("max");
      this.quantityInput.inputMode = "text";
    }
  }

  private show(text: string): void {
    postBitmapMessage(this.message, text);
  }

  private drawFrame(frame: GraphicFrame | null | undefined, x: number, y: number): void {
    if (!frame) return;
    const source = expandIndexedPixels(frame.pixels, this.assets.palette);
    const destination = this.context.getImageData(x, y, frame.width, frame.height);
    for (let offset = 0; offset < source.length; offset += 4) {
      if (source[offset + 3] === 0) continue;
      destination.data[offset] = source[offset]!;
      destination.data[offset + 1] = source[offset + 1]!;
      destination.data[offset + 2] = source[offset + 2]!;
      destination.data[offset + 3] = source[offset + 3]!;
    }
    this.context.putImageData(destination, x, y);
  }

  private drawFrameCrop(
    frame: GraphicFrame | null | undefined,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    if (!frame) return;
    const cropped = new Uint8Array(width * height);
    for (let row = 0; row < height; row += 1) {
      cropped.set(frame.pixels.subarray(row * frame.width, row * frame.width + width), row * width);
    }
    this.drawFrame({ width, height, pixels: cropped }, x, y);
  }

  private drawOpaqueFrame(frame: GraphicFrame, x: number, y: number, width = frame.width): void {
    const source = expandIndexedPixels(frame.pixels, this.assets.palette);
    const destinationWidth = Math.max(1, Math.round(width));
    const pixels = new Uint8ClampedArray(destinationWidth * frame.height * 4);
    for (let destinationY = 0; destinationY < frame.height; destinationY += 1) {
      for (let destinationX = 0; destinationX < destinationWidth; destinationX += 1) {
        const sourceX = Math.min(frame.width - 1, Math.floor(destinationX * frame.width / destinationWidth));
        const sourceOffset = (destinationY * frame.width + sourceX) * 4;
        const destinationOffset = (destinationY * destinationWidth + destinationX) * 4;
        pixels[destinationOffset] = source[sourceOffset]!;
        pixels[destinationOffset + 1] = source[sourceOffset + 1]!;
        pixels[destinationOffset + 2] = source[sourceOffset + 2]!;
        pixels[destinationOffset + 3] = 255;
      }
    }
    this.context.putImageData(new ImageData(pixels, destinationWidth, frame.height), Math.round(x), y);
  }

  private transitionPanel(to: PanelMode): void {
    if (to === this.panelMode || this.panelTransition) return;
    this.panelTransition = { from: this.panelMode, to, elapsed: 0 };
    this.render();
  }

  private drawPanel(): PanelMode {
    const frameIndex: Record<PanelMode, number> = { inventory: 0, runes: 1, stats: 2 };
    let mode = this.panelMode;
    if (this.panelTransition) {
      const progress = Math.min(1, this.panelTransition.elapsed / PANEL_ROTATE_SECONDS);
      mode = progress < 0.5 ? this.panelTransition.from : this.panelTransition.to;
    }
    const frame = this.assets.panelFrames[frameIndex[mode]]!;
    this.drawOpaqueFrame(frame, PANEL_IMAGE_LEFT, PANEL_IMAGE_TOP);
    if (mode === "stats") this.drawStats();
    if (mode === "runes") this.drawRunes();
    return mode;
  }

  private finishPanelTransitionFrame(): void {
    if (!this.panelTransition) return;
    const progress = Math.min(1, this.panelTransition.elapsed / PANEL_ROTATE_SECONDS);
    let angle = Math.floor(progress * 8) / 8 * Math.PI;
    if (Math.abs(angle - Math.PI / 2) < 0.001) angle = 87 / 180 * Math.PI;
    const width = Math.max(1, Math.floor(83 * Math.abs(Math.cos(angle))));
    const source = this.context.getImageData(PANEL_IMAGE_LEFT, PANEL_IMAGE_TOP, 83, 114);
    const scaled = new ImageData(width, 114);
    for (let y = 0; y < 114; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const sourceX = Math.min(82, Math.floor(x * 83 / width));
        const sourceOffset = (y * 83 + sourceX) * 4;
        const destinationOffset = (y * width + x) * 4;
        scaled.data.set(source.data.subarray(sourceOffset, sourceOffset + 4), destinationOffset);
      }
    }
    this.context.fillStyle = "#000004";
    this.context.fillRect(PANEL_IMAGE_LEFT, PANEL_IMAGE_TOP, 83, 114);
    this.context.putImageData(scaled, PANEL_IMAGE_LEFT + Math.floor((83 - width) / 2), PANEL_IMAGE_TOP);

    const chainFrame = Math.min(7, Math.floor(progress * 8));
    this.context.fillRect(CHAIN_X, CHAIN_TOP_Y, 10, 4);
    this.context.fillRect(CHAIN_X, CHAIN_HANDLE_Y, 10, 18);
    this.drawFrame(this.assets.chainFrames[8 + chainFrame], CHAIN_X, CHAIN_TOP_Y);
    this.drawFrame(this.assets.chainFrames[chainFrame], CHAIN_X, CHAIN_HANDLE_Y);
  }

  private placeHeldRuneInBag(): boolean {
    const rune = this.inventory.hand;
    if (!rune || rune.itemId < 0xe8 || rune.itemId > 0xff) return false;
    this.knownRunes[rune.itemId - 0xe8] = true;
    this.inventory.takeHand();
    this.show(`You place ${objectNoun(this.assets.strings, rune.itemId)} in the rune bag.`);
    this.render();
    return true;
  }

  private drawRunes(): void {
    for (let rune = 0; rune < this.knownRunes.length; rune += 1) {
      if (!this.knownRunes[rune]) continue;
      const column = rune & 3;
      const row = rune >> 2;
      this.drawFrameCrop(this.assets.objectFrames[0xe8 + rune], 244 + column * 18, 12 + row * 15, 14, 14);
    }
  }

  private drawRuneShelf(): void {
    for (let index = 0; index < this.activeRunes.length; index += 1) {
      this.drawFrameCrop(
        this.assets.objectFrames[0xe8 + this.activeRunes[index]!],
        176 + index * 15,
        138,
        14,
        14,
      );
    }
  }

  private drawActiveSpells(): void {
    let slot = 0;
    for (const [effect] of this.activeSpellSlots) {
      const icon = SPELL_EFFECT_ICON.get(effect);
      if (icon === undefined) continue;
      this.drawFrame(this.assets.spellFrames[icon], 52 + slot * 17, 136);
      slot += 1;
      if (slot >= 3) break;
    }
  }

  private async changeMapLevel(levelIndex: number): Promise<void> {
    if (!this.mapVisible || levelIndex < 0 || levelIndex >= 9 || !this.callbacks.requestMapLevel) return;
    this.mapAssets = await this.callbacks.requestMapLevel(levelIndex);
    if (this.mapVisible) this.render();
  }

  private handleMapPoint(x: number, y: number): void {
    const mapAssets = this.mapAssets;
    if (!mapAssets) return;
    if (x >= 290 && y < 22) {
      void this.changeMapLevel(mapAssets.level.index - 1);
      return;
    }
    if (x >= 290 && y >= 178) {
      void this.changeMapLevel(mapAssets.level.index + 1);
      return;
    }
    if (x >= 272 && x < 301 && y >= 118 && y < 144) {
      this.mapEraseMode = true;
      this.render();
      return;
    }
    if (x >= 263 && x < 311 && y >= 150 && y < 178) {
      this.closeMap();
      return;
    }
    if (x >= 256) return;
    if (this.mapEraseMode) {
      const noteIndex = mapAssets.level.mapNotes.findIndex((note) => (
        x >= note.x && x <= note.x + bitmapTextWidth(mapAssets.mapNoteFont, note.text) + 2 &&
        y >= note.y && y <= note.y + mapAssets.mapNoteFont.height + 2
      ));
      if (noteIndex >= 0) mapAssets.level.mapNotes.splice(noteIndex, 1);
      this.mapEraseMode = false;
      this.render();
      return;
    }
    this.mapNotePosition = { x: Math.max(1, Math.floor(x)), y: Math.max(1, Math.floor(y)) };
    this.configurePromptInput("text", "Map note");
    this.quantityInput.value = "";
    this.quantityInput.style.left = `${x / 3.2}%`;
    this.quantityInput.style.top = `${y / 2}%`;
    this.quantityInput.style.bottom = "auto";
    this.quantityInput.style.width = `${Math.max(10, (255 - x) / 3.2)}%`;
    this.quantityInput.hidden = false;
    this.quantityInput.focus();
  }

  private submitMapNote(): void {
    if (!this.mapNotePosition || !this.mapAssets) return;
    const text = this.quantityInput.value.trim().slice(0, 49);
    if (text) this.mapAssets.level.mapNotes.push({ text, ...this.mapNotePosition });
    this.cancelMapNote();
    this.render();
  }

  private cancelMapNote(): void {
    this.mapNotePosition = undefined;
    this.quantityInput.hidden = true;
    this.configurePromptInput("number", "Quantity");
    this.quantityInput.style.left = "";
    this.quantityInput.style.top = "";
    this.quantityInput.style.bottom = "";
    this.quantityInput.style.width = "";
  }

  private closeMap(): void {
    if (!this.mapVisible) return;
    this.cancelMapNote();
    this.mapVisible = false;
    this.mapAssets = undefined;
    this.mapEraseMode = false;
    this.callbacks.mapChanged?.(false);
    this.render();
  }

  private commandMenuRow(y: number): number {
    const top = this.commandMenu === "details" ? 9 : 10;
    return Math.floor((y - top - 2) / 15);
  }

  private handleCommandMenuPoint(y: number): void {
    const row = this.commandMenuRow(y);
    if (row < 0 || row > 6) return;
    if (this.commandMenu === "options") {
      if (row === 0 || row === 1) {
        this.openSaveRestoreMenu(row === 0 ? "save" : "restore");
      }
      if (row === 2) this.commandMenu = "music";
      if (row === 3) this.commandMenu = "sound";
      if (row === 4) this.commandMenu = "details";
      if (row === 5) this.commandMenu = "actions";
      if (row === 6) this.commandMenu = "quit";
    } else if (this.commandMenu === "save" || this.commandMenu === "restore") {
      if (row >= 1 && row <= 4) {
        if (this.commandMenu === "save") this.callbacks.saveGame?.(row);
        else this.callbacks.restoreGame?.(row);
        this.commandMenu = "actions";
      }
      if (row === 5) this.commandMenu = "options";
    } else if (this.commandMenu === "quit") {
      if (row === 2) this.callbacks.quitGame?.();
      if (row === 2 || row === 3) this.commandMenu = "actions";
    } else if (this.commandMenu === "music") {
      if (row === 2 || row === 3) this.musicEnabled = row === 2;
      if (row === 2 || row === 3) this.callbacks.audioChanged?.(this.musicEnabled, this.soundEnabled);
      if (row === 4) this.commandMenu = "options";
    } else if (this.commandMenu === "sound") {
      if (row === 2 || row === 3) this.soundEnabled = row === 2;
      if (row === 2 || row === 3) this.callbacks.audioChanged?.(this.musicEnabled, this.soundEnabled);
      if (row === 4) this.commandMenu = "options";
    } else if (this.commandMenu === "details") {
      if (row >= 2 && row <= 5) this.detailLevel = row - 2;
      if (row >= 2 && row <= 5) this.callbacks.detailChanged?.(this.detailLevel);
      if (row === 6) this.commandMenu = "options";
    }
    this.render();
  }

  private openSaveRestoreMenu(menu: "save" | "restore"): void {
    this.commandMenu = menu;
    const names = this.callbacks.saveNames?.() ?? [];
    const roman = ["I", "II", "III", "IV"];
    this.show(names.map((name, index) => `${roman[index]}- ${name ?? "<not used yet>"}`).join("\n"));
    this.render();
  }

  private drawCommandMenu(): boolean {
    if (this.commandMenu === "actions") return false;
    const bases: Record<Exclude<CommandMenu, "actions">, { frame: number; x: number; y: number }> = {
      options: { frame: 1, x: 4, y: 10 },
      save: { frame: 2, x: 4, y: 10 },
      restore: { frame: 2, x: 4, y: 10 },
      quit: { frame: 3, x: 4, y: 10 },
      music: { frame: 4, x: 3, y: 10 },
      sound: { frame: 4, x: 3, y: 10 },
      details: { frame: 5, x: 3, y: 9 },
    };
    const menu = bases[this.commandMenu];
    this.drawFrame(this.assets.optionFrames[menu.frame], menu.x, menu.y);
    const positions = [2, 17, 32, 47, 62, 77, 92];
    let frames: number[];
    if (this.commandMenu === "options") frames = [6, 8, 10, 12, 14, 16, 18];
    else if (this.commandMenu === "save") frames = [6, 30, 32, 34, 36, 24, 0];
    else if (this.commandMenu === "restore") frames = [46, 30, 32, 34, 36, 24, 0];
    else if (this.commandMenu === "quit") frames = [0, 0, 57, 59, 0, 0, 0];
    else if (this.commandMenu === "music") frames = [this.musicEnabled ? 47 : 48, 51, 20, 22, 26, 0, 0];
    else if (this.commandMenu === "sound") frames = [this.soundEnabled ? 49 : 50, 52, 20, 22, 26, 0, 0];
    else frames = [53 + this.detailLevel, 0, 38, 40, 42, 44, 28];
    for (let row = 0; row < frames.length; row += 1) {
      const frame = frames[row]!;
      if (frame === 0) continue;
      const label = (this.commandMenu === "music" || this.commandMenu === "sound") && row < 2;
      const x = this.commandMenu === "details" && row === 0 ? menu.x : menu.x + (label ? 2 : 1);
      this.drawFrame(this.assets.optionFrames[frame], x, menu.y + positions[row]!);
    }
    return true;
  }

  private drawAutomap(): void {
    const mapAssets = this.mapAssets ?? this.assets;
    const indices = renderAutomapIndices(mapAssets.level, mapAssets.automapBackground);
    const pixels = new Uint8ClampedArray(expandIndexedPixels(indices, mapAssets.mapPalette));
    for (let index = 3; index < pixels.length; index += 4) pixels[index] = 255;
    this.context.putImageData(new ImageData(pixels, 320, 200), 0, 0);
    const colorOffset = 45 * 4;
    const ink = `rgb(${mapAssets.mapPalette[colorOffset]} ${mapAssets.mapPalette[colorOffset + 1]} ${mapAssets.mapPalette[colorOffset + 2]})`;
    drawBitmapText(this.context, mapAssets.mapFont, String(mapAssets.level.index + 1), 286, 5, ink);
    for (const note of mapAssets.level.mapNotes) {
      drawBitmapText(this.context, mapAssets.mapNoteFont, note.text, note.x + 1, note.y + 1, ink);
    }
    const position = this.callbacks.playerMapPosition?.();
    if (position?.levelIndex === mapAssets.level.index) {
      const pin = mapAssets.buttonFrames[63];
      if (pin) this.drawFrame(pin, Math.floor(position.worldX) * 3 + 6, (63 - Math.floor(position.mapY)) * 3 + 5 - pin.height);
    }
    this.canvas.dataset.mapLevel = String(mapAssets.level.index + 1);
    this.canvas.dataset.mapEraseMode = String(this.mapEraseMode);
    this.canvas.dataset.mapNoteCount = String(mapAssets.level.mapNotes.length);
  }

  private drawStats(): void {
    const font = this.assets.statsFont;
    const paletteColor = (index: number): string => {
      const offset = index * 4;
      return `rgb(${this.assets.palette[offset]} ${this.assets.palette[offset + 1]} ${this.assets.palette[offset + 2]})`;
    };
    const mainColor = paletteColor(1);
    const skillColor = paletteColor(104);
    const centered = (text: string, y: number): void => {
      drawBitmapText(this.context, font, text, 235 + Math.floor((83 - bitmapTextWidth(font, text)) / 2), y, mainColor);
    };
    const right = (text: string, y: number, color = mainColor): void => {
      drawBitmapText(this.context, font, text, 312 - bitmapTextWidth(font, text), y, color);
    };
    centered(this.playerName, 13);
    drawBitmapText(
      this.context,
      font,
      this.assets.strings.get(2, 23 + this.playerClassIndex).trim().toUpperCase(),
      242,
      21,
      mainColor,
    );
    const values = [
      `${this.playerLevel}TH`,
      String(this.playerStrength),
      String(this.playerDexterity),
      String(this.playerIntelligence),
      `${this.vitality}/${this.maximumVitality}`,
      `${this.mana}/${this.maximumMana}`,
      String(this.playerExperience),
    ];
    values.forEach((value, index) => right(value, 21 + index * 7));
    for (let row = 0; row < 6; row += 1) {
      const index = this.statsOffset + row;
      const skillName = this.assets.strings.get(2, 31 + index).trim().toUpperCase();
      drawBitmapText(this.context, font, skillName, 242, 71 + row * 7, skillColor);
      right(String(this.playerSkills[index] ?? 0), 71 + row * 7, skillColor);
    }
  }

  private drawObject(object: LevelObject | undefined, x: number, y: number, centered = false): void {
    if (!object) return;
    const frame = this.assets.objectFrames[object.itemId];
    if (!frame) return;
    this.drawFrame(frame, centered ? x - Math.floor(frame.width / 2) : x, centered ? y - Math.floor(frame.height / 2) : y);
  }

  private drawEquipment(): void {
    for (const slot of [
      "leftHand",
      "rightHand",
      "leftShoulder",
      "rightShoulder",
      "leftFinger",
      "rightFinger",
    ] as const) {
      const position = EQUIPMENT_DRAW_POSITIONS[slot];
      this.drawObject(this.inventory.equipmentObject(slot), position.x, position.y);
    }

    for (const slot of ["legs", "chest", "hands", "feet", "head"] as const) {
      const object = this.inventory.equipmentObject(slot);
      if (!object) continue;
      const frameIndex = object.itemId < 0x2f
        ? object.itemId - 0x20 + 45
        : object.itemId - 0x2f + 60;
      const position = EQUIPMENT_DRAW_POSITIONS[slot];
      const armourFrames = this.playerGender === 1 ? this.assets.femaleArmourFrames : this.assets.armourFrames;
      this.drawFrame(armourFrames[frameIndex], position.x, position.y);
    }
  }

  private drawInventoryPanelContents(): void {
    this.drawFrame(this.assets.bodyFrames[this.playerGender * 5 + this.playerAppearance], 260, 11);
    const slots = this.visibleSlots();
    if (this.inventory.openContainer) {
      this.drawFrame(this.assets.inventoryFrames[6], PANEL_LEFT + 1, PANEL_TOP + 74);
      if (this.inventory.scrollOffset > 0) this.drawFrame(this.assets.buttonFrames[27], 296, 70);
      if (this.inventory.scrollOffset + 8 < this.inventory.currentItemCount) {
        this.drawFrame(this.assets.buttonFrames[28], 306, 70);
      }
    }
    for (let index = 0; index < 8; index += 1) {
      this.drawObject(
        slots[index],
        242 + (index & 3) * SLOT_STEP_X,
        82 + (index >> 2) * SLOT_STEP_Y,
      );
    }
    if (this.inventory.openContainer) this.drawObject(this.inventory.openContainer, 241, 64);
    this.drawEquipment();
  }

  private drawFlask(vitality: boolean): void {
    const x = vitality ? 248 : 284;
    const value = vitality ? this.vitality : this.mana;
    const maximum = vitality ? this.maximumVitality : this.maximumMana;
    const fill = maximum === 0 ? 0 : Math.floor(value * 13 / maximum);
    const offset = vitality ? (this.poisoned ? 50 : 0) : 25;
    this.drawFrame(this.assets.flaskFrames[75], x, 125);
    for (let index = 0; index < Math.min(13, fill); index += 1) {
      this.drawFrame(this.assets.flaskFrames[offset + index], x, 125 + FLASK_SLICE_Y[index]!);
    }
  }

  private drawCompass(): void {
    const heading = this.compassHeading;
    const baseFrameIndex = heading % 4 === 0
      ? 0
      : heading % 2 === 0
        ? 2
        : [3, 7, 11, 15].includes(heading)
          ? 1
          : 3;
    this.drawFrame(this.assets.compassFrames[baseFrameIndex], COMPASS_X, COMPASS_Y);
    const indicator = this.assets.compassFrames[4 + heading];
    const center = COMPASS_INDICATOR_CENTERS[heading]!;
    if (indicator) {
      this.drawFrame(
        indicator,
        COMPASS_X + Math.round(center[0] - indicator.width / 2),
        COMPASS_Y + Math.round(center[1] - indicator.height / 2),
      );
    }
  }

  private paletteColor(index: number): string {
    const offset = index * 4;
    return `rgb(${this.assets.palette[offset]} ${this.assets.palette[offset + 1]} ${this.assets.palette[offset + 2]})`;
  }

  private wrapConversationText(text: string, maximumWidth: number): string[] {
    const lines: string[] = [];
    for (const paragraph of text.replaceAll("\r", "").split("\n")) {
      let line = "";
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const candidate = line ? `${line} ${word}` : word;
        if (line && bitmapTextWidth(this.assets.messageFont, candidate) > maximumWidth) {
          lines.push(line);
          line = word;
        } else {
          line = candidate;
        }
      }
      if (line) lines.push(line);
    }
    return lines;
  }

  private drawConversation(): void {
    const conversation = this.conversation;
    if (!conversation) return;
    const background = new Uint8ClampedArray(this.assets.hudPixels);
    for (let offset = 3; offset < background.length; offset += 4) background[offset] = 255;
    this.context.putImageData(new ImageData(background, 320, 200), 0, 0);
    const visiblePanelMode = this.drawPanel();
    if (visiblePanelMode === "inventory") this.drawInventoryPanelContents();
    this.drawFlask(true);
    this.drawFlask(false);

    this.context.fillStyle = this.paletteColor(1);
    this.context.fillRect(43, 0, 190, 47);
    this.drawFrame(this.assets.conversationFrames[0], 43, 0);
    this.drawFrame(this.assets.conversationFrames[0], 139, 0);
    this.drawFrame(this.assets.conversationFrames[1], 82, 9);
    this.drawFrame(this.assets.conversationFrames[1], 139, 9);
    this.drawFrame(this.assets.conversationFrames[2], 43, 9);
    this.drawFrame(this.assets.conversationFrames[2], 195, 9);

    const npcTradeCenters = [[96, 19], [124, 19], [96, 38], [124, 38]] as const;
    const playerTradeCenters = [[153, 19], [181, 19], [153, 38], [181, 38]] as const;
    for (let index = 0; index < 4; index += 1) {
      const npcObject = conversation.npcTrade[index];
      const playerObject = conversation.playerTrade[index];
      this.drawObject(npcObject, npcTradeCenters[index]![0], npcTradeCenters[index]![1], true);
      this.drawObject(playerObject, playerTradeCenters[index]![0], playerTradeCenters[index]![1], true);
      if (npcObject && conversation.npcTradeSelected[index]) {
        this.context.strokeStyle = this.paletteColor(38);
        this.context.strokeRect(npcTradeCenters[index]![0] - 10.5, npcTradeCenters[index]![1] - 7.5, 21, 15);
      }
      if (playerObject && conversation.playerTradeSelected[index]) {
        this.context.strokeStyle = this.paletteColor(38);
        this.context.strokeRect(playerTradeCenters[index]![0] - 10.5, playerTradeCenters[index]![1] - 7.5, 21, 15);
      }
      const npcQuantity = npcObject ? inventoryObjectQuantity(npcObject) : 0;
      const playerQuantity = playerObject ? inventoryObjectQuantity(playerObject) : 0;
      if (npcQuantity > 1) {
        drawBitmapText(this.context, this.assets.messageFont, String(npcQuantity), npcTradeCenters[index]![0] + 6, npcTradeCenters[index]![1] + 3, this.paletteColor(46));
      }
      if (playerQuantity > 1) {
        drawBitmapText(this.context, this.assets.messageFont, String(playerQuantity), playerTradeCenters[index]![0] + 6, playerTradeCenters[index]![1] + 3, this.paletteColor(46));
      }
    }

    if (conversation.slot >= 1 && conversation.slot <= 28) {
      this.drawFrame(this.assets.characterHeadFrames[conversation.slot - 1], 45, 11);
    } else {
      const genericHead = Math.min(59, Math.max(0, conversation.npc.itemId - 0x40));
      this.drawFrame(this.assets.genericHeadFrames[genericHead], 45, 11);
    }
    this.drawFrame(this.assets.playerHeadFrames[0], 197, 11);

    const npcName = conversation.slot >= 0x100
      ? objectNoun(this.assets.strings, conversation.npc.itemId)
      : this.assets.strings.get(7, 16 + conversation.slot).trim();
    drawBitmapText(this.context, this.assets.messageFont, npcName, 48, 2, this.paletteColor(101));
    drawBitmapText(this.context, this.assets.messageFont, this.playerName, 144, 2, this.paletteColor(101));

    this.drawFrame(this.assets.conversationFrames[3], 42, 48);
    this.drawFrame(this.assets.conversationFrames[4], 42, 126);
    this.context.fillStyle = this.paletteColor(42);
    this.context.fillRect(56, 51, 164, 81);

    const transcript = conversation.lines.flatMap((entry) => this.wrapConversationText(entry.text, 161)
      .map((text) => ({ text, color: entry.speaker === "player" ? 38 : 46 })));
    const transcriptStart = conversation.transcriptPage * 13;
    const visibleTranscript = transcript.slice(transcriptStart, transcriptStart + 13);
    visibleTranscript.forEach((line, index) => {
      drawBitmapText(
        this.context,
        this.assets.messageFont,
        line.text,
        58,
        51 + index * 6,
        this.paletteColor(line.color),
      );
    });
    if (conversation.state === "more") {
      drawBitmapText(this.context, this.assets.messageFont, "[MORE]", 181, 51 + 12 * 6, this.paletteColor(11));
    }

    this.context.fillStyle = this.paletteColor(42);
    this.context.fillRect(15, 169, 289, 30);
    let menuY = 169;
    if (conversation.state === "menu") {
      const menuLines = conversation.options.flatMap((option, index) =>
        this.wrapConversationText(`${index + 1}. ${option.text}`, 289));
      for (const line of menuLines.slice(0, 5)) {
        drawBitmapText(this.context, this.assets.messageFont, line, 15, menuY, this.paletteColor(46));
        menuY += 6;
      }
    } else if (conversation.state === "input") {
      drawBitmapText(
        this.context,
        this.assets.messageFont,
        `>${this.conversationDraft}_`,
        16,
        170,
        this.paletteColor(46),
      );
    }
  }

  private render(): void {
    this.canvas.dataset.mode = this.mode;
    this.canvas.dataset.handObject = this.inventory.hand ? String(this.inventory.hand.listIndex) : "";
    this.canvas.dataset.openContainer = this.inventory.openContainer
      ? String(this.inventory.openContainer.listIndex)
      : "";
    this.canvas.dataset.inventoryWeight = String(this.inventory.inventoryWeightTenths);
    this.canvas.dataset.inventoryScroll = String(this.inventory.scrollOffset);
    this.canvas.dataset.inventoryVisible = Array.from(
      this.inventory.visiblePage(),
      (object) => object?.listIndex ?? 0,
    ).join(",");
    this.canvas.dataset.inventoryEquipment = [
      "leftHand", "rightHand", "leftShoulder", "rightShoulder", "leftFinger", "rightFinger",
      "head", "chest", "hands", "legs", "feet",
    ].map((slot) => this.inventory.equipmentObject(slot as EquipmentSlot)?.listIndex ?? 0).join(",");
    this.canvas.dataset.vitality = String(this.vitality);
    this.canvas.dataset.mana = String(this.mana);
    this.canvas.dataset.poisoned = String(this.poisoned);
    this.canvas.dataset.trainingPoints = String(this.playerTrainingPoints);
    this.canvas.dataset.skills = this.playerSkills.join(",");
    this.canvas.dataset.lightBrightness = String(this.activeLightBrightness);
    this.canvas.dataset.attackCharging = String(this.attackCharging);
    this.canvas.dataset.attackCharge = String(Math.round(this.attackCharge));
    this.canvas.dataset.attackStrike = String(this.attackStrike);
    this.canvas.dataset.compassHeading = String(this.compassHeading);
    this.canvas.dataset.panelMode = this.panelMode;
    this.canvas.dataset.panelTransition = this.panelTransition ? this.panelTransition.to : "";
    this.canvas.dataset.statsOffset = String(this.statsOffset);
    this.canvas.dataset.knownRunes = this.knownRunes.map((known) => known ? "1" : "0").join("");
    this.canvas.dataset.activeRunes = this.activeRunes.join(",");
    this.canvas.dataset.activeSpellEffects = [
      ...this.activeSpellSlots.map(([effect]) => effect),
      ...this.activeSpellEffects.has("hallucination") ? ["hallucination"] : [],
    ].join(",");
    this.canvas.dataset.pendingSpell = this.pendingSpell?.effect ?? "";
    this.canvas.dataset.mapVisible = String(this.mapVisible);
    this.canvas.dataset.commandMenu = this.commandMenu;
    this.canvas.dataset.musicEnabled = String(this.musicEnabled);
    this.canvas.dataset.soundEnabled = String(this.soundEnabled);
    this.canvas.dataset.detailLevel = String(this.detailLevel);
    this.canvas.dataset.garamonBuried = String(this.garamonBuried);
    this.canvas.dataset.handedness = String(this.playerHandedness);
    this.canvas.dataset.difficulty = String(this.playerDifficulty);
    this.canvas.dataset.conversation = this.conversation ? "true" : "false";
    this.canvas.dataset.conversationState = this.conversation?.state ?? "";
    this.canvas.dataset.conversationSlot = this.conversation ? String(this.conversation.slot) : "";
    this.canvas.dataset.conversationOptions = String(this.conversation?.options.length ?? 0);
    this.canvas.dataset.conversationPlayerTrade = this.conversation
      ? Array.from(this.conversation.playerTrade, (object) => object?.listIndex ?? 0).join(",")
      : "";
    this.canvas.dataset.conversationNpcTrade = this.conversation
      ? Array.from(this.conversation.npcTrade, (object) => object?.listIndex ?? 0).join(",")
      : "";
    this.canvas.dataset.conversationPlayerSelected = this.conversation
      ? this.conversation.playerTradeSelected.map((selected) => selected ? "1" : "0").join("")
      : "";
    this.canvas.dataset.conversationNpcSelected = this.conversation
      ? this.conversation.npcTradeSelected.map((selected) => selected ? "1" : "0").join("")
      : "";
    this.canvas.dataset.conversationUnsupported = this.conversation
      ? [...this.conversation.unsupportedImports].sort().join(",")
      : "";
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.conversation) {
      this.drawConversation();
      return;
    }
    if (this.mapVisible) {
      this.drawAutomap();
      return;
    }
    const readyWeaponFrame = this.readyWeaponFrame();
    const weaponFrame = readyWeaponFrame === undefined
      ? undefined
      : weaponFrameForHandedness(readyWeaponFrame, this.playerHandedness);
    this.canvas.dataset.weaponFrame = weaponFrame === undefined ? "" : String(weaponFrame);
    if (weaponFrame !== undefined) this.drawFrame(this.assets.weaponFrames[weaponFrame], 52, 19);
    if (!this.drawCommandMenu()) {
      const selected = SELECTED_BUTTONS[this.mode];
      if (selected) this.drawFrame(this.assets.actionFrames[selected.frame], selected.x, selected.y);
    }
    const visiblePanelMode = this.drawPanel();
    if (visiblePanelMode === "inventory") this.drawInventoryPanelContents();
    this.finishPanelTransitionFrame();
    this.drawCompass();
    this.drawFrame(this.assets.powerFrames[this.powerGemFrame], POWER_X, POWER_Y);
    this.drawRuneShelf();
    this.drawActiveSpells();
    this.drawFlask(true);
    this.drawFlask(false);
    this.drawObject(this.inventory.hand, HELD_X, HELD_Y, true);
  }
}
