import * as THREE from "three";
import { ActivationSystem } from "./activation";
import { renderAutomapIndices } from "./automap";
import type { GameAssets } from "./assets";
import { bitmapTextWidth, drawBitmapText } from "./bitmap-font";
import { chargeDamage, damageRoll, flankingBonus } from "./combat";
import {
  ConversationSession,
  createConversationStorage,
  type ConversationServices,
} from "./conversation";
import { expandIndexedPixels, type GraphicFrame, type LevelObject } from "./formats";
import {
  containerContents,
  lookAtObjectText,
  objectNoun,
} from "./game-data";
import {
  PlayerInventory,
  inventoryObjectQuantity,
  isInventoryStack,
  type EquipmentSlot,
  type InventorySnapshot,
  type InventoryResult,
} from "./inventory";
import { WorldObjects } from "./objects";
import type { PlayerStatus } from "./player";
import { UW1_SPELLS, preparedSpell, spellCastResult, type SpellDefinition } from "./spells";

export type InteractionMode = "default" | "talk" | "look" | "pickup" | "use" | "attack";
export type PanelMode = "inventory" | "stats" | "runes";
type CommandMenu = "actions" | "options" | "quit" | "music" | "sound" | "details";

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
const POWER_X = 124;
const POWER_Y = 144;
const COMPASS_INDICATOR_CENTERS: ReadonlyArray<readonly [number, number]> = [
  [26.02, 13.98], [33.01, 13.99], [40.46, 12.51], [44, 12.01],
  [48.52, 8.5], [46.51, 7.02], [42, 4.5], [33.49, 3.5],
  [26, 2.49], [18.5, 3.49], [9.99, 4.49], [5.04, 7.01],
  [3.49, 8.49], [5.98, 10.51], [11.99, 11.97], [19.03, 13.5],
];
const FLASK_SLICE_Y = [26, 24, 22, 20, 18, 16, 15, 14, 13, 11, 9, 7, 5] as const;
const SPELL_EFFECT_ICON = new Map<string, number>([
  ["slow-fall", 1], ["levitate", 2], ["fly", 4], ["stealth", 6], ["conceal", 7],
  ["invisibility", 8], ["missile-protection", 9], ["resist-fire", 10], ["freeze-time", 11],
  ["roaming-sight", 12], ["speed", 13], ["telekinesis", 14], ["resist-blows", 15],
  ["light", 17], ["iron-flesh", 18], ["night-vision", 19], ["daylight", 20],
]);

export interface InteractionCallbacks {
  consumeFood(nutrition: number, itemId: number): boolean;
  lightChanged(brightness: number, monochrome?: boolean): void;
  worldChanged(): void;
  conversationChanged?(active: boolean): void;
  playerSkillChanged?(skill: number, value: number): number;
  spendMana?(amount: number): boolean;
  healPlayer?(amount: number): void;
  curePoison?(): void;
  damagePlayer?(amount: number): void;
  applyPlayerSpellEffect?(effect: string, duration: number): void;
  mapChanged?(active: boolean): void;
  requestMapLevel?(levelIndex: number): Promise<GameAssets>;
  playerMapPosition?(): { worldX: number; mapY: number; levelIndex: number };
  saveGame?(): void;
  restoreGame?(): void;
  audioChanged?(musicEnabled: boolean, soundEnabled: boolean): void;
  detailChanged?(detailLevel: number): void;
  quitGame?(): void;
}

export interface InteractionSnapshot {
  inventory: InventorySnapshot;
  knownRunes: boolean[];
  activeSpellEffects: Array<[string, number]>;
  panelMode: PanelMode;
  musicEnabled: boolean;
  soundEnabled: boolean;
  detailLevel: number;
  conversationGlobals: Array<[number, number[]]>;
  questFlags: number[];
  trapFlags: number[];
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

export class InteractionController {
  private mode: InteractionMode = "default";
  private readonly inventory: PlayerInventory;
  private readonly context: CanvasRenderingContext2D;
  private quantityAction: ((quantity: number) => void) | undefined;
  private vitality = 34;
  private maximumVitality = 34;
  private mana = 0;
  private maximumMana = 0;
  private poisoned = false;
  private activeLightBrightness = 0;
  private readonly lightTimers = new Map<LevelObject, number>();
  private weaponAnimation: {
    frames: number[];
    position: number;
    elapsed: number;
    holdLast: boolean;
  } | undefined;
  private pendingAttack: { damage: number; attackScore: number; remaining: number } | undefined;
  private attackCharging = false;
  private attackCharge = 0;
  private attackStrike = 0;
  private compassHeading = 0;
  private powerGemFrame = 0;
  private maximumPowerElapsed = 0;
  private playerName = "Avatar";
  private playerClassIndex = 0;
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
  private readonly activeSpellEffects = new Map<string, number>();
  private panelMode: PanelMode = "inventory";
  private panelTransition: {
    from: PanelMode;
    to: PanelMode;
    elapsed: number;
  } | undefined;
  private readonly conversationStorage = createConversationStorage();
  private readonly npcInventories = new WeakMap<LevelObject, LevelObject[]>();
  private conversation: ConversationSession | undefined;
  private conversationDraft = "";
  private nextConversationObjectIndex = -100_000;
  private mapVisible = false;
  private mapAssets: GameAssets | undefined;
  private mapEraseMode = false;
  private mapNotePosition: { x: number; y: number } | undefined;
  private commandMenu: CommandMenu = "actions";
  private musicEnabled = true;
  private soundEnabled = true;
  private detailLevel = 3;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private world: WorldObjects,
    private activation: ActivationSystem,
    private assets: GameAssets,
    private readonly canvas: HTMLCanvasElement,
    private readonly message: HTMLElement,
    private readonly quantityInput: HTMLInputElement,
    private readonly callbacks: InteractionCallbacks,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D interaction canvas is unavailable");
    this.context = context;
    this.inventory = new PlayerInventory(
      assets.objectProperties,
      assets.specificObjectProperties,
      20,
      assets.itemCombinationRules,
    );
    this.quantityInput.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (this.mapNotePosition) {
        if (event.key === "Enter") this.submitMapNote();
        if (event.key === "Escape") this.cancelMapNote();
        return;
      }
      if (event.key === "Enter") this.submitQuantity();
      if (event.key === "Escape") this.cancelQuantity();
    });
    this.render();
  }

  changeWorld(world: WorldObjects, activation: ActivationSystem, assets: GameAssets): void {
    this.world = world;
    this.activation = activation;
    this.assets = assets;
    this.inventory.closeWorldContainers();
    this.render();
  }

  setMode(mode: InteractionMode): void {
    if (this.conversation) return;
    this.mode = this.mode === mode ? "default" : mode;
    if (this.mode !== "attack") {
      this.attackCharging = false;
      this.weaponAnimation = undefined;
    }
    this.canvas.dataset.mode = this.mode;
    this.render();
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

  performSelectedAction(): void {
    if (this.mode === "default") return;
    if (this.mode === "attack") {
      this.beginAttack();
      this.attackCharge = 100;
      this.releaseAttack();
      return;
    }
    const target = this.world.target(this.camera)?.object;
    if (!target) {
      const messageIndex = this.mode === "look"
        ? 154
        : this.mode === "pickup"
          ? 155
          : this.mode === "talk"
            ? 156
            : 152;
      this.show(this.assets.strings.get(1, messageIndex));
      return;
    }

    switch (this.mode) {
      case "look":
        this.show(lookAtObjectText(this.assets.strings, target));
        this.activation.notify("look", target);
        break;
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

  performContextAction(): void {
    if (this.mode === "default") {
      const target = this.world.target(this.camera)?.object;
      this.show(target
        ? lookAtObjectText(this.assets.strings, target)
        : this.assets.strings.get(1, 154));
      if (target) this.activation.notify("look", target);
      return;
    }
    this.performSelectedAction();
  }

  performDirectUse(): void {
    const target = this.world.target(this.camera)?.object;
    if (!target) {
      this.show(this.assets.strings.get(1, 94));
      return;
    }
    this.use(target);
  }

  dropHeldInWorld(): boolean {
    const object = this.inventory.hand;
    if (!object || !this.world.dropObject(this.camera, object)) return false;
    this.inventory.takeHand();
    this.render();
    return true;
  }

  inventoryObjects(): readonly LevelObject[] {
    return this.inventory.allObjects();
  }

  snapshot(): InteractionSnapshot {
    return {
      inventory: this.inventory.snapshot(),
      knownRunes: [...this.knownRunes],
      activeSpellEffects: [...this.activeSpellEffects],
      panelMode: this.panelMode,
      musicEnabled: this.musicEnabled,
      soundEnabled: this.soundEnabled,
      detailLevel: this.detailLevel,
      conversationGlobals: [...this.conversationStorage.globals].map(([slot, values]) => [slot, [...values]]),
      questFlags: [...this.conversationStorage.questFlags],
      trapFlags: [...this.conversationStorage.trapFlags],
    };
  }

  restore(snapshot: InteractionSnapshot): void {
    this.inventory.restore(snapshot.inventory);
    for (let index = 0; index < this.knownRunes.length; index += 1) {
      this.knownRunes[index] = snapshot.knownRunes[index] ?? false;
    }
    this.activeSpellEffects.clear();
    for (const [effect, remaining] of snapshot.activeSpellEffects) this.activeSpellEffects.set(effect, remaining);
    this.panelMode = snapshot.panelMode;
    this.musicEnabled = snapshot.musicEnabled;
    this.soundEnabled = snapshot.soundEnabled;
    this.detailLevel = snapshot.detailLevel;
    this.commandMenu = "actions";
    this.conversationStorage.globals.clear();
    for (const [slot, values] of snapshot.conversationGlobals) this.conversationStorage.globals.set(slot, [...values]);
    this.conversationStorage.questFlags.set(snapshot.questFlags);
    this.conversationStorage.trapFlags.set(snapshot.trapFlags);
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
    if (!conversation || y < 9 || y >= 47) return false;
    const row = y < 28 ? 0 : 1;
    if (x >= 82 && x < 139) {
      const slot = row * 2 + (x < 111 ? 0 : 1);
      if (conversation.toggleNpcTradeSlot(slot)) this.render();
      return true;
    }
    if (x >= 139 && x < 196) {
      const slot = row * 2 + (x < 168 ? 0 : 1);
      if (conversation.cyclePlayerTradeSlot(slot)) this.render();
      return true;
    }
    return false;
  }

  get armourProtection(): number {
    return this.inventory.armourProtection;
  }

  get combatDefense(): number {
    const weapon = this.equippedMeleeWeapon();
    const spellProtection = (this.activeSpellEffects.has("iron-flesh") ? 20 : 0) +
      (this.activeSpellEffects.has("resist-blows") ? 10 : 0);
    return this.inventory.armourProtection + spellProtection +
      (this.playerSkills[1] ?? 0) +
      ((this.playerSkills[weapon.skill] ?? 0) >> 1);
  }

  get visibilityModifier(): number {
    if (this.activeSpellEffects.has("invisibility")) return 0.1;
    if (this.activeSpellEffects.has("conceal")) return 0.3;
    if (this.activeSpellEffects.has("stealth")) return 0.6;
    return 1;
  }

  get worldFrozen(): boolean {
    return this.activeSpellEffects.has("freeze-time");
  }

  damageArmour(equipmentDamage: number): void {
    this.handleEquipmentDamage(this.inventory.damageArmour(equipmentDamage));
  }

  damageWeapon(equipmentDamage: number): void {
    this.handleEquipmentDamage(this.inventory.damageWeapon(equipmentDamage));
  }

  setPlayerStatus(status: PlayerStatus): void {
    this.vitality = status.vitality;
    this.maximumVitality = status.maximumVitality;
    this.mana = status.mana;
    this.maximumMana = status.maximumMana;
    this.poisoned = status.poisoned;
    this.playerName = status.name;
    this.playerClassIndex = status.classIndex;
    this.playerLevel = status.level;
    this.playerStrength = status.strength;
    this.playerDexterity = status.dexterity;
    this.playerIntelligence = status.intelligence;
    this.playerExperience = status.experience;
    this.playerTrainingPoints = status.trainingPoints;
    this.playerSkills = status.skills;
    this.render();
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
        const { damage, attackScore } = this.pendingAttack;
        this.pendingAttack = undefined;
        const object = this.world.target(this.camera)?.object;
        if (object) {
          const result = this.world.attackObject(object, damage, attackScore);
          if (result.killed) this.callbacks.worldChanged();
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
    for (const object of this.inventory.allObjects()) {
      if (object.itemId < 0x94 || object.itemId > 0x97) continue;
      const property = this.assets.specificObjectProperties.lightSources[object.itemId - 0x90];
      if (!property || property.duration === 0) continue;
      const remaining = (this.lightTimers.get(object) ?? 30) - deltaSeconds;
      if (remaining > 0) {
        this.lightTimers.set(object, remaining);
        continue;
      }
      object.quality = Math.max(0, object.quality - 1);
      if (object.quality === 0) {
        object.itemId -= 4;
        this.lightTimers.delete(object);
        changed = true;
      } else {
        this.lightTimers.set(object, 30);
      }
    }
    for (const [effect, remaining] of this.activeSpellEffects) {
      const next = remaining - deltaSeconds;
      if (next > 0) {
        this.activeSpellEffects.set(effect, next);
      } else {
        this.activeSpellEffects.delete(effect);
        changed = true;
      }
    }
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
        this.commandMenu = "options";
        this.render();
        return true;
      }
      const button = BUTTON_HIT_AREAS.find((area) => y >= area.top && y <= area.bottom);
      if (button) {
        this.setMode(button.mode);
        return true;
      }
    }

    if (x >= 52 && x < 103 && y >= 136 && y < 154) {
      const effects = [...this.activeSpellEffects.keys()].filter((effect) => SPELL_EFFECT_ICON.has(effect));
      const effect = effects[Math.floor((x - 52) / 17)];
      if (!effect) return true;
      const remaining = this.activeSpellEffects.get(effect) ?? 0;
      const name = UW1_SPELLS.find((definition) => definition.effect === effect)?.name ?? effect;
      if (mouseButton === 2) {
        this.show(`${name} is ${remaining < 15 ? "unstable" : "stable"}.`);
      } else {
        this.activeSpellEffects.delete(effect);
        this.callbacks.applyPlayerSpellEffect?.(effect, 0);
        if (["light", "night-vision", "daylight"].includes(effect)) this.updateLightLevel();
        this.render();
      }
      return true;
    }

    if (
      x >= CHAIN_X && x < CHAIN_X + 10 &&
      y >= CHAIN_HANDLE_Y && y < CHAIN_HANDLE_Y + 18
    ) {
      if (!this.panelTransition) {
        this.transitionPanel(this.panelMode === "inventory" ? "stats" : "inventory");
      }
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
      this.handleEquipment(equipmentArea.slot);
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

  private castPreparedSpell(): void {
    const definition = preparedSpell(this.activeRunes);
    const result = spellCastResult(
      definition,
      this.playerLevel,
      this.mana,
      this.playerSkills[9] ?? 0,
      Math.floor(Math.random() * 31),
    );
    if (result !== "success") {
      const messageIndex = result === "level"
        ? 210
        : result === "mana"
          ? 211
          : result === "failure"
            ? 213
            : result === "backfire"
              ? 214
              : 212;
      this.show(this.assets.strings.get(1, messageIndex));
      if (result === "backfire") this.callbacks.damagePlayer?.(3);
      return;
    }
    if (!definition) return;
    if (
      definition.target === "duration" &&
      !this.activeSpellEffects.has(definition.effect) &&
      this.activeSpellEffects.size >= 3
    ) {
      this.show("You cannot maintain another spell.");
      return;
    }
    const target = definition.target === "target" ? this.world.target(this.camera, 8)?.object : undefined;
    if (definition.target === "target" && !target) {
      this.show(this.assets.strings.get(1, 152));
      return;
    }
    const cost = definition.circle * 3;
    if (this.callbacks.spendMana && !this.callbacks.spendMana(cost)) {
      this.show(this.assets.strings.get(1, 211));
      return;
    }
    if (!this.callbacks.spendMana) this.mana -= cost;
    this.executeSpell(definition, target);
    this.show(`Casting ${definition.words}`);
    this.render();
  }

  private executeSpell(definition: SpellDefinition, target: LevelObject | undefined): void {
    if (definition.target === "duration") {
      const duration = definition.circle * 30;
      this.activeSpellEffects.set(definition.effect, duration);
      this.callbacks.applyPlayerSpellEffect?.(definition.effect, duration);
      if (["light", "night-vision", "daylight"].includes(definition.effect)) this.updateLightLevel();
      return;
    }

    switch (definition.effect) {
      case "create-food": {
        const direction = this.camera.getWorldDirection(new THREE.Vector3());
        const tileX = Math.floor(this.camera.position.x + direction.x);
        const tileY = Math.floor(-this.camera.position.z - direction.z);
        const itemId = 0xb0 + Math.floor(Math.random() * 7);
        this.world.createObject({
          listIndex: 0,
          itemId,
          flags: 0,
          enchanted: false,
          doorDirection: false,
          tileX,
          tileY,
          x: 3,
          y: 3,
          z: 0,
          heading: 0,
          next: 0,
          owner: 0,
          specialLink: 1,
          quality: 40,
          hidden: false,
          quantityFlag: true,
        }, tileX, tileY);
        this.callbacks.worldChanged();
        break;
      }
      case "magic-arrow":
        this.world.launchPlayerProjectile(this.camera, 0x17, 3, 100, (this.playerSkills[9] ?? 0) + 7);
        break;
      case "lightning":
        this.world.launchPlayerProjectile(this.camera, 0x15, 8, 100, (this.playerSkills[9] ?? 0) + 7);
        break;
      case "fireball":
        this.world.launchPlayerProjectile(this.camera, 0x14, 16, 100, (this.playerSkills[9] ?? 0) + 7);
        break;
      case "fear":
        if (target?.mobile) target.mobile.goal = 6;
        break;
      case "lesser-heal":
        this.callbacks.healPlayer?.(10);
        break;
      case "heal":
        this.callbacks.healPlayer?.(30);
        break;
      case "greater-heal":
        this.callbacks.healPlayer?.(this.maximumVitality);
        break;
      case "cure-poison":
        this.callbacks.curePoison?.();
        break;
      case "poison":
        if (target) this.world.attackObject(target, 3, 40);
        break;
      case "paralyze":
        if (target?.mobile) target.mobile.goal = 15;
        break;
      case "ally":
        if (target?.mobile) {
          target.mobile.attitude = 2;
          target.mobile.goal = 3;
          target.mobile.goalTarget = 1;
        }
        break;
      case "open":
        if (target) this.world.setDoorOpen(target, true);
        break;
      case "strengthen-door":
        if (target) target.quality = 63;
        break;
      case "remove-trap":
        if (target && target.itemId >= 0x180) this.world.removeFromWorld(target);
        break;
      case "name-enchantment":
        if (target) this.show(lookAtObjectText(this.assets.strings, target));
        break;
      case "detect-monster":
        this.show(`${this.world.critterCount} creatures remain on this level.`);
        break;
      case "flame-wind":
      case "tremor":
      case "confusion":
        this.world.affectCrittersInRadius(
          this.camera.position.x,
          -this.camera.position.z,
          4,
          (object) => {
            if (definition.effect === "confusion" && object.mobile) object.mobile.goal = 8;
            else this.world.attackObject(object, definition.effect === "flame-wind" ? 16 : 8, 40);
          },
        );
        break;
      case "reveal":
        this.world.revealNearby(this.camera.position.x, -this.camera.position.z, 4);
        break;
      default:
        break;
    }
    this.callbacks.worldChanged();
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
    const originalQuantity = inventoryObjectQuantity(object);
    const initialContents = this.assets.objectProperties[object.itemId]?.isContainer
      ? containerContents(this.assets.level, object)
      : [];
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
    this.show(lookAtObjectText(this.assets.strings, this.inventory.hand ?? object));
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
      name: this.playerName,
      classIndex: this.playerClassIndex,
      level: this.playerLevel,
      strength: this.playerStrength,
      dexterity: this.playerDexterity,
      intelligence: this.playerIntelligence,
      experience: this.playerExperience,
      trainingPoints: this.playerTrainingPoints,
      skills: this.playerSkills,
    };
    const services: ConversationServices = {
      playerItems: () => this.inventory.allObjects(),
      npcItems: (npc) => this.npcInventory(npc),
      addPlayerItem: (item) => {
        const result = this.inventory.addObject(item);
        return result === "placed" || result === "merged";
      },
      removePlayerItem: (item) => this.inventory.removeObject(item),
      createNpcItem: (npc, itemId) => {
        const item = this.createConversationObject(itemId);
        this.npcInventory(npc).push(item);
        return item;
      },
      placeNpcItem: (npc, item, tileX, tileY) => {
        const inventory = this.npcInventory(npc);
        const index = inventory.indexOf(item);
        if (index >= 0) inventory.splice(index, 1);
        this.world.createObject(item, tileX, tileY);
        this.callbacks.worldChanged();
      },
      gronkDoor: (action, tileY, tileX) => {
        const door = this.world.doorAtTile(tileX, tileY);
        if (!door) return 0;
        this.world.setDoorOpen(door, action === 0);
        return door.quality === 0 ? 0 : 1;
      },
      removeTalker: (npc) => {
        this.world.removeFromWorld(npc);
        this.callbacks.worldChanged();
      },
      setRaceAttitude: (_npc, attitude, race) => {
        for (const candidate of this.assets.level.objects) {
          if (!candidate.mobile || candidate.itemId < 0x40 || candidate.itemId >= 0x80) continue;
          const category = this.assets.specificObjectProperties.critters[candidate.itemId - 0x40]?.category;
          if (category === race) candidate.mobile.attitude = attitude & 3;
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
      transcriptLineCount: (text) => this.wrapConversationText(text, 161).length,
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
      this.npcInventories.set(npc, inventory);
    }
    return inventory;
  }

  private createConversationObject(itemId: number): LevelObject {
    return {
      listIndex: this.nextConversationObjectIndex--,
      itemId: itemId & 0x1ff,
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
      specialLink: 1,
      quality: 40,
      hidden: false,
      quantityFlag: true,
    };
  }

  private closeConversation(): void {
    if (!this.conversation) return;
    if (this.conversation.state !== "ended") this.conversation.finish();
    this.conversation = undefined;
    this.conversationDraft = "";
    this.callbacks.conversationChanged?.(false);
    this.render();
  }

  startConversation(object: LevelObject): void {
    if (this.conversation) return;
    this.talk(object);
  }

  private use(object: LevelObject): void {
    if (this.activation.useObject(object, this.inventory.hand, this.inventory.allObjects())) return;
    if (object.itemId >= 0x90 && object.itemId <= 0x97) {
      this.useLightSource(object);
      return;
    }
    if ((object.itemId >= 0xb0 && object.itemId <= 0xba) ||
      (object.itemId >= 0xbd && object.itemId <= 0xbf)) {
      this.consumeFood(object);
      return;
    }
    if (object.itemId === 0x8f && this.inventory.allObjects().includes(object)) {
      if (this.placeHeldRuneInBag()) return;
      this.transitionPanel("runes");
      return;
    }
    if (object.itemId === 0x13b) {
      this.openMap();
      return;
    }
    if (object.itemId >= 0x130 && object.itemId <= 0x13f && this.readObject(object)) return;
    if (this.assets.objectProperties[object.itemId]?.isContainer) {
      this.open(object);
      return;
    }
    this.show(this.assets.strings.get(1, 152));
  }

  beginAttack(): boolean {
    if (this.mode !== "attack") return false;
    if (this.weaponAnimation && !this.attackCharging) return true;
    if (this.attackCharging) return true;
    const equippedWeapon = this.inventory.equipmentObject("rightHand") ??
      this.inventory.equipmentObject("leftHand");
    if (equippedWeapon && equippedWeapon.itemId >= 0x18 && equippedWeapon.itemId < 0x20) {
      this.attackCharging = true;
      this.attackCharge = 0;
      this.maximumPowerElapsed = 0;
      this.render();
      return true;
    }
    const weapon = this.equippedMeleeWeapon();
    const familyFrame = weapon.skill === 3 ? 0 : weapon.skill === 4 ? 28 : weapon.skill === 5 ? 56 : 84;
    this.attackStrike = Math.floor(Math.random() * 3);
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

  releaseAttack(): boolean {
    if (this.mode !== "attack" || !this.attackCharging) return false;
    this.attackCharging = false;
    const equippedWeapon = this.inventory.equipmentObject("rightHand") ??
      this.inventory.equipmentObject("leftHand");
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
        ((this.playerSkills[0] ?? 0) >> 1) +
          (this.playerSkills[6] ?? 0) +
          Math.floor(this.playerDexterity / 7) + 7,
      )) {
        this.inventory.consume(ammunition);
        this.render();
      }
      return true;
    }

    const weapon = this.equippedMeleeWeapon();
    const equippedMelee = equippedWeapon?.itemId !== undefined && equippedWeapon.itemId < 0x10;
    const strikeDamage = [weapon.slash, weapon.bash, weapon.stab][this.attackStrike]!;
    const strengthContribution = Math.floor(this.playerStrength / (equippedMelee ? 9 : 6));
    const baseDamage = strengthContribution + strikeDamage;
    const attackTarget = this.world.target(this.camera)?.object;
    const flank = attackTarget?.mobile
      ? flankingBonus(this.compassHeading >> 1, attackTarget.heading)
      : 0;
    const chargedDamage = chargeDamage(
      damageRoll(baseDamage),
      this.attackCharge,
      weapon.minimumCharge,
      weapon.maximumCharge,
    ) + flank;
    const attackScore = ((this.playerSkills[0] ?? 0) >> 1) +
      (this.playerSkills[weapon.skill] ?? 0) +
      Math.floor(this.playerDexterity / 7) + 7 + flank;
    const familyFrame = weapon.skill === 3 ? 0 : weapon.skill === 4 ? 28 : weapon.skill === 5 ? 56 : 84;
    const strikeOffset = [4, 13, 22][this.attackStrike]!;
    this.weaponAnimation = {
      frames: [0, 1, 2, 3, 4].map((offset) => familyFrame + strikeOffset + offset),
      position: 0,
      elapsed: 0,
      holdLast: false,
    };
    this.pendingAttack = { damage: chargedDamage, attackScore, remaining: 0.4 };
    this.render();
    return true;
  }

  private equippedMeleeWeapon() {
    const equipped = this.inventory.equipmentObject("rightHand") ??
      this.inventory.equipmentObject("leftHand");
    const weaponIndex = equipped && equipped.itemId < 0x10 ? equipped.itemId : 0x0f;
    return this.assets.specificObjectProperties.meleeWeapons[weaponIndex]!;
  }

  private readyWeaponFrame(): number | undefined {
    if (this.mode !== "attack") return undefined;
    if (this.weaponAnimation) return this.weaponAnimation.frames[this.weaponAnimation.position];
    const equippedWeapon = this.inventory.equipmentObject("rightHand") ??
      this.inventory.equipmentObject("leftHand");
    if (!equippedWeapon) return 111;
    if (equippedWeapon.itemId >= 0x10) return undefined;
    const skill = this.assets.specificObjectProperties.meleeWeapons[equippedWeapon.itemId]?.skill;
    return skill === 3 ? 27 : skill === 4 ? 55 : skill === 5 ? 83 : 111;
  }

  private useLightSource(object: LevelObject): void {
    const carried = this.inventory.allObjects().includes(object);
    const lit = object.itemId >= 0x94;
    if (!carried && !lit) return;
    if (!lit && object.quality <= 0) {
      this.show(this.assets.strings.get(1, 124));
      return;
    }
    object.itemId += lit ? -4 : 4;
    if (lit) this.lightTimers.delete(object);
    else this.lightTimers.set(object, 30);
    this.world.refreshObject(object);
    this.updateLightLevel();
    this.render();
  }

  private updateLightLevel(): void {
    let brightness = 0;
    for (const item of this.inventory.allObjects()) {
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
    const monochrome = this.activeSpellEffects.has("night-vision") && !this.activeSpellEffects.has("daylight");
    this.callbacks.lightChanged(brightness, monochrome);
    this.activeLightBrightness = brightness;
  }

  private consumeFood(object: LevelObject): void {
    if (object.itemId === 0xbf) {
      this.show(this.assets.strings.get(1, 127));
      return;
    }
    const nutrition = this.assets.specificObjectProperties.food[object.itemId - 0xb0]?.nutrition ?? 0;
    if (!this.callbacks.consumeFood(nutrition, object.itemId)) {
      this.show(this.assets.strings.get(1, 126));
      return;
    }
    if (object.itemId === 0xb8) this.show(this.assets.strings.get(1, 232));
    else if (object.itemId === 0xb9) this.show(this.assets.strings.get(1, 231));
    else if (object.itemId === 0xba) this.show(this.assets.strings.get(1, 239));
    else if (object.itemId === 0xbd) this.show(this.assets.strings.get(1, 237));
    else if (object.itemId === 0xbe) this.show(this.assets.strings.get(1, 238));
    else {
      const qualityIndex = object.quality === 0
        ? 0
        : object.quality < 15
          ? 1
          : object.quality < 32
            ? 2
            : object.quality < 40
              ? 3
              : object.quality < 48
                ? 4
                : 5;
      this.show(`That ${objectNoun(this.assets.strings, object.itemId)}${this.assets.strings.get(1, 172 + qualityIndex)}`);
    }
    if (!this.inventory.consume(object)) this.world.removeFromWorld(object);
    this.render();
  }

  private open(object: LevelObject): void {
    this.inventory.open(object, containerContents(this.assets.level, object));
    this.activation.notify("open", object);
    this.render();
  }

  private visibleSlots(): Array<LevelObject | undefined> {
    return this.inventory.visiblePage();
  }

  private handleSlot(index: number, mouseButton: number): void {
    const object = this.inventory.visibleObject(index);
    if (object?.itemId === 0x8f && this.placeHeldRuneInBag()) return;
    if (this.mode === "look") {
      if (object && object.itemId >= 0x130 && object.itemId <= 0x13f && this.readObject(object)) return;
      this.show(object ? lookAtObjectText(this.assets.strings, object) : this.assets.strings.get(1, 154));
      if (object) this.activation.notify("look", object);
      return;
    }
    if (this.mode === "use") {
      if (object) this.use(object);
      else this.show(this.assets.strings.get(1, 152));
      return;
    }
    if (
      mouseButton === 2 && this.mode === "pickup" && !this.inventory.hand &&
      object && isInventoryStack(object)
    ) {
      this.requestQuantity(inventoryObjectQuantity(object), (quantity) => {
        this.handleInventoryResult(this.inventory.takeVisibleQuantity(index, quantity));
      });
      return;
    }

    if (
      this.mode === "default" && !this.inventory.hand && object &&
      object.itemId === 0x13b
    ) {
      this.openMap();
      return;
    }
    if (
      this.mode === "default" && !this.inventory.hand && object &&
      this.assets.objectProperties[object.itemId]?.isContainer
    ) {
      if (object.itemId === 0x8f) {
        this.transitionPanel("runes");
        return;
      }
      this.open(object);
      return;
    }
    this.handleInventoryResult(this.inventory.interactVisible(index));
  }

  private handleEquipment(slot: EquipmentSlot): void {
    const object = this.inventory.equipmentObject(slot);
    if (object?.itemId === 0x8f && this.placeHeldRuneInBag()) return;
    if (this.mode === "look") {
      if (object && object.itemId >= 0x130 && object.itemId <= 0x13f && this.readObject(object)) return;
      this.show(object ? lookAtObjectText(this.assets.strings, object) : this.assets.strings.get(1, 154));
      if (object) this.activation.notify("look", object);
      return;
    }
    if (this.mode === "use") {
      if (object) this.use(object);
      else this.show(this.assets.strings.get(1, 152));
      return;
    }
    if (
      this.mode === "default" && !this.inventory.hand && object &&
      this.assets.objectProperties[object.itemId]?.isContainer
    ) {
      this.open(object);
      return;
    }
    this.handleInventoryResult(this.inventory.interactEquipment(slot));
  }

  private handleInventoryResult(result: InventoryResult): void {
    if (result === "does-not-fit") this.show(this.assets.strings.get(1, 248));
    if (result === "too-heavy") this.show(this.assets.strings.get(1, 95));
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
    this.render();
  }

  private readObject(object: LevelObject): boolean {
    if (!this.inventory.allObjects().includes(object)) return false;
    if (object.itemId >= 0x130 && object.itemId <= 0x137 && object.specialLink >= 0x200) {
      this.show(this.assets.strings.get(3, object.specialLink - 0x200));
    } else {
      this.show(this.assets.strings.get(1, 151));
    }
    return true;
  }

  private requestQuantity(maximum: number, action: (quantity: number) => void): void {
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
    this.cancelQuantity();
    action?.(quantity);
  }

  private cancelQuantity(): void {
    this.quantityAction = undefined;
    this.quantityInput.hidden = true;
    this.canvas.focus();
  }

  private show(text: string): void {
    this.message.textContent = text.trimEnd();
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
    for (const effect of this.activeSpellEffects.keys()) {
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
    this.quantityInput.type = "text";
    this.quantityInput.removeAttribute("min");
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
    this.quantityInput.type = "number";
    this.quantityInput.min = "1";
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
      if (row === 0) this.callbacks.saveGame?.();
      if (row === 1) this.callbacks.restoreGame?.();
      if (row === 2) this.commandMenu = "music";
      if (row === 3) this.commandMenu = "sound";
      if (row === 4) this.commandMenu = "details";
      if (row === 5) this.commandMenu = "actions";
      if (row === 6) this.commandMenu = "quit";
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

  private drawCommandMenu(): boolean {
    if (this.commandMenu === "actions") return false;
    const bases: Record<Exclude<CommandMenu, "actions">, { frame: number; x: number; y: number }> = {
      options: { frame: 1, x: 4, y: 10 },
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
      this.drawFrame(this.assets.armourFrames[frameIndex], position.x, position.y);
    }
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
    this.canvas.dataset.vitality = String(this.vitality);
    this.canvas.dataset.poisoned = String(this.poisoned);
    this.canvas.dataset.lightBrightness = String(this.activeLightBrightness);
    this.canvas.dataset.attackCharging = String(this.attackCharging);
    this.canvas.dataset.attackCharge = String(Math.round(this.attackCharge));
    this.canvas.dataset.compassHeading = String(this.compassHeading);
    this.canvas.dataset.panelMode = this.panelMode;
    this.canvas.dataset.panelTransition = this.panelTransition ? this.panelTransition.to : "";
    this.canvas.dataset.statsOffset = String(this.statsOffset);
    this.canvas.dataset.knownRunes = this.knownRunes.map((known) => known ? "1" : "0").join("");
    this.canvas.dataset.activeRunes = this.activeRunes.join(",");
    this.canvas.dataset.activeSpellEffects = [...this.activeSpellEffects.keys()].join(",");
    this.canvas.dataset.mapVisible = String(this.mapVisible);
    this.canvas.dataset.commandMenu = this.commandMenu;
    this.canvas.dataset.musicEnabled = String(this.musicEnabled);
    this.canvas.dataset.soundEnabled = String(this.soundEnabled);
    this.canvas.dataset.detailLevel = String(this.detailLevel);
    this.canvas.dataset.conversation = this.conversation ? "true" : "false";
    this.canvas.dataset.conversationState = this.conversation?.state ?? "";
    this.canvas.dataset.conversationSlot = this.conversation ? String(this.conversation.slot) : "";
    this.canvas.dataset.conversationOptions = String(this.conversation?.options.length ?? 0);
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
    const weaponFrame = this.readyWeaponFrame();
    if (weaponFrame !== undefined) this.drawFrame(this.assets.weaponFrames[weaponFrame], 52, 19);
    if (!this.drawCommandMenu()) {
      const selected = SELECTED_BUTTONS[this.mode];
      if (selected) this.drawFrame(this.assets.actionFrames[selected.frame], selected.x, selected.y);
    }
    const visiblePanelMode = this.drawPanel();
    if (visiblePanelMode === "inventory") {
      this.drawFrame(this.assets.bodyFrames[0], 260, 11);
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
