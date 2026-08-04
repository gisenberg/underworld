import {
  HEIGHT_SCALE,
  TileType,
  allocateLevelObjectIndex,
  isLevelObjectAllocated,
  registerLevelObject,
  releaseLevelObject,
  tileAt,
  type Level,
  type LevelObject,
} from "./formats";
import { SkillRollResult, skillRoll } from "./combat";
import { objectNoun, type GameStrings } from "./game-data";
import { sourceRandomModulo } from "./rng";

const DOOR_FIRST = 0x140;
const DOOR_LAST = 0x14f;
const ROTARY_SWITCH_FIRST = 0x161;
const ROTARY_SWITCH_LAST = 0x162;
const SWITCH_FIRST = 0x170;
const SWITCH_LAST = 0x17f;
const TRAP_FIRST = 0x180;
const TRAP_LAST = 0x190;
const TRIGGER_FIRST = 0x1a0;
const TRIGGER_LAST = 0x1a6;
const TELEPORT_TRAP = 0x181;
const DAMAGE_TRAP = 0x180;
const ARROW_TRAP = 0x182;
const DO_TRAP = 0x183;
const PIT_TRAP = 0x184;
const CHANGE_TERRAIN_TRAP = 0x185;
const SPELL_TRAP = 0x186;
const CREATE_OBJECT_TRAP = 0x187;
const DOOR_TRAP = 0x188;
const WARD_TRAP = 0x189;
const TELL_TRAP = 0x18a;
const DELETE_OBJECT_TRAP = 0x18b;
const INVENTORY_TRAP = 0x18c;
const SET_VARIABLE_TRAP = 0x18d;
const CHECK_VARIABLE_TRAP = 0x18e;
const COMBINATION_TRAP = 0x18f;
const TEXT_STRING_TRAP = 0x190;
const PICKUP_TRIGGER = 0x1a1;
const USE_TRIGGER = 0x1a2;
const LOOK_TRIGGER = 0x1a3;
const LOCK = 0x10f;

export interface ActivationWorld {
  isDoorOpen(object: LevelObject): boolean | undefined;
  doorMotionState?(object: LevelObject): "opening" | "closing" | "settled" | undefined;
  setDoorOpen(object: LevelObject, open: boolean): boolean;
  setDoorOpenFromTrap?(object: LevelObject, open: boolean): boolean;
  doorAtTile(tileX: number, tileY: number): LevelObject | undefined;
  refreshObject(object: LevelObject): void;
  removeFromWorld(object: LevelObject): boolean;
  deleteObject?(object: LevelObject): boolean;
  createObject?(template: LevelObject, tileX: number, tileY: number): LevelObject | undefined;
  teleportObject?(object: LevelObject, tileX: number, tileY: number): boolean;
  crushObject?(object: LevelObject): boolean;
  objectHeight?(itemId: number): number;
  objectRadius?(itemId: number): number;
}

export interface TeleportDestination {
  levelIndex: number;
  tileX: number;
  tileY: number;
  heading?: number;
  dropFromAbove: boolean;
}

export interface ActivationCallbacks {
  showMessage(text: string): void;
  teleport(destination: TeleportDestination): void;
  inventory?(): readonly LevelObject[];
  terrainChanged?(): void;
  damagePlayer?(amount: number, poison: boolean, damageType?: number): void;
  damageObject?(object: LevelObject, amount: number, damageType: number): void;
  launchProjectile?(event: ProjectileTrapEvent): void;
  castSpell?(major: number, minor: number, trap: LevelObject): void;
  doTrap?(action: number, owner: number, trap: LevelObject): void;
  explodeBook?(): void;
  remoteView?(trap: LevelObject): void;
  trespass?(owner: number): readonly LevelObject[];
  endGame?(): void;
  talkToIdentity?(whoAmI: number): void;
  talkToObject?(listIndex: number, whoAmI: number): void;
  playCutscene?(cutsceneNumber: number): void;
  quake?(shake: boolean, bounceIntensity?: number): void;
  playSound?(soundId: number, source?: LevelObject): void;
  random?(): number;
  searchSkill?(): number;
  playerPosition?(): { worldX: number; mapY: number; height?: number };
  raisePlayerTo?(floorHeight: number): void;
  objectCreated?(object: LevelObject): void;
}

export interface ProjectileTrapEvent {
  itemId: number;
  tileX: number;
  tileY: number;
  offsetX: number;
  offsetY: number;
  height: number;
  heading: number;
  force: number;
  sourceMotionType?: number;
  sourcePitch?: number;
}

export interface ActivationState {
  variables: Uint8Array;
  bitVariables: Set<number>;
}

export function createActivationState(): ActivationState {
  return { variables: new Uint8Array(256), bitVariables: new Set<number>() };
}

interface ActivationContext {
  source?: LevelObject;
  origin?: LevelObject;
  triggeredObject?: LevelObject;
  triggerX: number;
  triggerY: number;
  state: number;
  switchOn?: boolean;
}

export type ObjectEvent = "look" | "pickup" | "use" | "open" | "unlock";

function isDoor(object: LevelObject): boolean {
  return object.itemId >= DOOR_FIRST && object.itemId <= DOOR_LAST;
}

function isSwitch(object: LevelObject): boolean {
  return (
    (object.itemId >= ROTARY_SWITCH_FIRST && object.itemId <= ROTARY_SWITCH_LAST) ||
    (object.itemId >= SWITCH_FIRST && object.itemId <= SWITCH_LAST)
  );
}

function isTrigger(object: LevelObject): boolean {
  return object.itemId >= TRIGGER_FIRST && object.itemId <= TRIGGER_LAST;
}

function isTrap(object: LevelObject): boolean {
  return object.itemId >= TRAP_FIRST && object.itemId <= TRAP_LAST;
}

export function isKey(object: LevelObject): boolean {
  return object.itemId === 0x100 || (object.itemId >= 0x102 && object.itemId <= 0x10e);
}

export class ActivationSystem {
  private readonly activeMoveTriggers = new Set<number>();
  private readonly activeObjectMoveTriggers = new Map<number, Set<number>>();
  private readonly dynamicObjects = new Map<number, LevelObject>();

  constructor(
    private readonly level: Level,
    private readonly world: ActivationWorld,
    private readonly strings: GameStrings,
    private readonly callbacks: ActivationCallbacks,
    private readonly state: ActivationState = createActivationState(),
  ) {}

  gameVariable(index: number): number {
    return this.state.variables[index] ?? 0;
  }

  setGameVariable(index: number, value: number): void {
    if (index >= 0 && index < this.state.variables.length) this.state.variables[index] = value & 0xff;
  }

  questVariable(index: number): number {
    return this.state.bitVariables.has(index) ? 1 : 0;
  }

  setQuestVariable(index: number, value: number): void {
    if (value !== 0) this.state.bitVariables.add(index);
    else this.state.bitVariables.delete(index);
  }

  resetBullfrogPuzzle(): boolean {
    if (this.level.index !== 3) return false;
    this.state.variables[26] = 0x3f;
    for (let tileY = 0x30; tileY <= 0x37; tileY += 1) {
      for (let tileX = 0x30; tileX <= 0x37; tileX += 1) {
        this.setTileFloorHeight(tileX, tileY, 4 << 3);
      }
    }
    this.callbacks.terrainChanged?.();
    return true;
  }

  runCreateObjectTraps(worldX: number, mapY: number, duringSleep = false): number {
    let created = 0;
    for (const trap of [...this.level.objects]) {
      if (trap.itemId !== CREATE_OBJECT_TRAP || trap.flags !== 0 || trap.tileX < 0 || trap.tileY < 0) continue;
      const template = this.objectAt(trap.specialLink);
      if (!template?.mobile) continue;
      template.mobile.spawnedCritter = true;
      if (
        !duringSleep &&
        Math.abs(trap.tileX - Math.floor(worldX)) < 8 &&
        Math.abs(trap.tileY - Math.floor(mapY)) < 8
      ) continue;
      if (this.activateCreateObjectTrap(trap, {
        source: trap,
        origin: trap,
        triggerX: trap.tileX,
        triggerY: trap.tileY,
        state: trap.flags,
      })) created += 1;
    }
    return created;
  }

  deactivateMoveTriggersAt(tileX: number, tileY: number): number {
    let count = 0;
    for (const object of this.level.objects) {
      if (object.itemId !== TRIGGER_FIRST || object.tileX !== tileX || object.tileY !== tileY) continue;
      object.flags &= ~4;
      this.activeMoveTriggers.delete(object.listIndex);
      count += 1;
    }
    return count;
  }

  unlockWithSpell(object: LevelObject): boolean {
    const lock = this.lockForObject(object);
    if (!lock || (lock.flags & 1) === 0) return false;
    this.completeUnlock(object, lock);
    return true;
  }

  lockFor(object: LevelObject): LevelObject | undefined {
    return this.lockForObject(object);
  }

  disarmTrapWithSpell(object: LevelObject): LevelObject | undefined {
    let index = object.specialLink;
    const chain = new Set<number>();
    while (index !== 0 && !chain.has(index)) {
      chain.add(index);
      const candidate = this.objectAt(index);
      if (!candidate) break;
      if (isTrigger(candidate) && candidate.specialLink !== 0) {
        const trap = this.objectAt(candidate.specialLink);
        if (trap && trap.itemId >= DAMAGE_TRAP && trap.itemId <= ARROW_TRAP) {
          candidate.specialLink = 0;
          return trap;
        }
      } else if (candidate.itemId >= DAMAGE_TRAP && candidate.itemId <= ARROW_TRAP) {
        return candidate;
      }
      index = candidate.next;
    }
    return undefined;
  }

  useObject(
    object: LevelObject,
    heldObject: LevelObject | undefined,
    inventory: readonly LevelObject[],
    notifyUse = true,
  ): boolean {
    if (isDoor(object)) {
      const result = this.useDoor(object, heldObject, inventory);
      if (notifyUse) this.notify("use", object);
      return result;
    }
    if (isSwitch(object)) {
      const switchOn = this.useSwitch(object);
      if (notifyUse) this.notify("use", object, switchOn);
      return true;
    }
    return notifyUse && this.notify("use", object);
  }

  handlesUseDirectly(object: LevelObject): boolean {
    return isDoor(object) || isSwitch(object);
  }

  notify(
    event: ObjectEvent,
    object: LevelObject,
    switchOn?: boolean,
    searchSkillOverride?: number,
    triggeredObject?: LevelObject,
  ): boolean {
    if (
      object.quantityFlag &&
      (object.itemId < 0x180 || object.itemId > 0x190) &&
      (object.itemId < 0x1a0 || object.itemId > 0x1a6)
    ) return false;
    const expected = event === "pickup"
      ? PICKUP_TRIGGER
      : event === "look"
        ? LOOK_TRIGGER
        : event === "use"
          ? USE_TRIGGER
          : event === "open"
            ? 0x1a5
            : 0x1a6;
    let index = object.specialLink;
    let activated = false;
    const chain = new Set<number>();
    while (index !== 0 && !chain.has(index)) {
      chain.add(index);
      const linked = this.objectAt(index);
      if (!linked) break;
      const next = linked.next;
      if (linked.itemId === expected) {
        const searchDifficulty = linked.z & 0x7f;
        if (
          event === "look" && searchDifficulty > 0 &&
          skillRoll(
            searchSkillOverride ?? this.callbacks.searchSkill?.() ?? 0,
            searchDifficulty,
            this.callbacks.random,
          ) <= SkillRollResult.Failure
        ) {
          index = next;
          continue;
        }
        this.activate(linked, {
          source: object,
          origin: object,
          triggeredObject,
          triggerX: linked.quality,
          triggerY: linked.owner,
          state: linked.flags,
          switchOn,
        }, new Set());
        activated = true;
      } else if (event === "use" && isTrap(linked) && linked.flags === 0 && linked.itemId !== DOOR_TRAP) {
        this.activate(linked, {
          source: object,
          origin: object,
          triggeredObject,
          triggerX: object.tileX,
          triggerY: object.tileY,
          state: linked.flags,
        }, new Set());
        this.removeTrapChain(linked);
        activated = true;
        break;
      }
      index = next;
    }
    return activated;
  }

  revealLookTrigger(object: LevelObject, searchSkill = 45): boolean {
    if (object.quantityFlag || object.specialLink === 0 || (object.itemId >> 6) === 6) return false;
    let index = object.specialLink;
    const chain = new Set<number>();
    while (index !== 0 && !chain.has(index)) {
      chain.add(index);
      const linked = this.objectAt(index);
      if (!linked) return false;
      if (linked.itemId === LOOK_TRIGGER) {
        const searchDifficulty = linked.z & 0x7f;
        if (
          searchDifficulty === 0 ||
          skillRoll(searchSkill, searchDifficulty, this.callbacks.random) > SkillRollResult.Failure
        ) {
          this.activate(linked, {
            source: object,
            origin: object,
            triggerX: linked.quality,
            triggerY: linked.owner,
            state: linked.flags,
          }, new Set());
        }
        return true;
      }
      index = linked.next;
    }
    return false;
  }

  activateMoveTrigger(trigger: LevelObject): void {
    if (trigger.itemId !== TRIGGER_FIRST) return;
    this.activate(trigger, {
      origin: trigger,
      triggerX: trigger.quality,
      triggerY: trigger.owner,
      state: trigger.flags,
    }, new Set());
  }

  updatePlayerPosition(worldX: number, mapY: number, baseHeight: number): void {
    for (const trigger of this.level.objects) {
      if (trigger.itemId !== TRIGGER_FIRST || (trigger.flags & 4) === 0) continue;
      const triggerX = trigger.tileX + (trigger.x + 0.5) / 8;
      const triggerY = trigger.tileY + (trigger.y + 0.5) / 8;
      const triggerHeight = trigger.z * HEIGHT_SCALE;
      const distance = Math.hypot(triggerX - worldX, triggerY - mapY, triggerHeight - baseHeight);
      if (distance < 0.5) {
        if (!this.activeMoveTriggers.has(trigger.listIndex)) {
          this.activeMoveTriggers.add(trigger.listIndex);
          this.activateMoveTrigger(trigger);
        }
      } else {
        this.activeMoveTriggers.delete(trigger.listIndex);
      }
    }
  }

  updateObjectPosition(object: LevelObject, worldX: number, mapY: number, baseHeight: number): void {
    let active = this.activeObjectMoveTriggers.get(object.listIndex);
    if (!active) {
      active = new Set<number>();
      this.activeObjectMoveTriggers.set(object.listIndex, active);
    }
    for (const trigger of this.level.objects) {
      if (
        trigger.itemId !== TRIGGER_FIRST || !trigger.enchanted ||
        (trigger.flags & 4) === 0
      ) continue;
      const triggerX = trigger.tileX + (trigger.x + 0.5) / 8;
      const triggerY = trigger.tileY + (trigger.y + 0.5) / 8;
      const triggerHeight = trigger.z * HEIGHT_SCALE;
      const distance = Math.hypot(triggerX - worldX, triggerY - mapY, triggerHeight - baseHeight);
      if (distance < 0.5) {
        if (!active.has(trigger.listIndex)) {
          active.add(trigger.listIndex);
          this.activate(trigger, {
            origin: trigger,
            triggeredObject: object,
            triggerX: trigger.quality,
            triggerY: trigger.owner,
            state: trigger.flags,
          }, new Set());
        }
      } else {
        active.delete(trigger.listIndex);
      }
    }
    if (active.size === 0) this.activeObjectMoveTriggers.delete(object.listIndex);
  }

  isInactive(object: LevelObject): boolean {
    if (object.listIndex <= 0 || this.level.objectTable[object.listIndex] !== object) return true;
    return isTrigger(object) && (object.flags & 4) === 0;
  }

  private useDoor(
    door: LevelObject,
    heldObject: LevelObject | undefined,
    _inventory: readonly LevelObject[],
  ): boolean {
    const lock = this.lockForObject(door);
    const locked = lock ? (lock.flags & 1) !== 0 : false;
    if (heldObject && isKey(heldObject)) {
      if (!lock) {
        this.callbacks.showMessage(this.strings.get(1, 3));
      } else if (!locked && (this.world.isDoorOpen(door) ?? false)) {
        this.callbacks.showMessage(this.strings.get(1, 6));
      } else if ((lock.specialLink & 0x1ff) !== heldObject.owner) {
        this.callbacks.showMessage(this.strings.get(1, 2));
      } else {
        const locking = !locked;
        if (locking) lock.flags |= 1;
        else this.completeUnlock(door, lock);
        this.callbacks.showMessage(this.strings.get(1, locking ? 4 : 5));
      }
      return true;
    }

    if (locked && lock) {
      this.callbacks.showMessage(`The ${objectNoun(this.strings, door.itemId)} is locked.`);
      return true;
    }

    const opening = !(this.world.isDoorOpen(door) ?? false);
    const wasClosing = this.world.doorMotionState?.(door) === "closing";
    if (!this.world.setDoorOpen(door, opening)) return true;
    this.callbacks.playSound?.((door.itemId & 7) === 6 ? 20 : 11, door);
    if (opening && !wasClosing) this.notify("open", door);
    return true;
  }

  private lockForObject(object: LevelObject): LevelObject | undefined {
    let index = object.specialLink;
    const chain = new Set<number>();
    while (index !== 0 && !chain.has(index)) {
      chain.add(index);
      const linked = this.objectAt(index);
      if (!linked) return undefined;
      if (linked.itemId === LOCK) return linked;
      index = linked.next;
    }
    return undefined;
  }

  private completeUnlock(object: LevelObject, lock: LevelObject): void {
    this.notify("unlock", object);
    if ((lock.flags & 2) === 0 && this.world.deleteObject?.(lock)) return;
    lock.flags &= ~1;
  }

  private useSwitch(object: LevelObject): boolean {
    if (!object.hidden) this.callbacks.playSound?.(19, object);
    const rotary = object.itemId === ROTARY_SWITCH_FIRST || object.itemId === ROTARY_SWITCH_LAST;
    const switchOn = !rotary && object.itemId >= 0x178;

    if (rotary) {
      object.flags = (object.flags + 1) & 7;
    } else {
      const style = object.itemId & 7;
      const messageIndex = (switchOn ? 202 : 194) + style;
      this.callbacks.showMessage(this.strings.get(1, messageIndex));
      object.itemId += switchOn ? -8 : 8;
    }
    this.world.refreshObject(object);
    return switchOn;
  }

  private activate(object: LevelObject, context: ActivationContext, visited: Set<number>): void {
    if (visited.has(object.listIndex)) return;
    visited.add(object.listIndex);
    if (isTrigger(object)) this.activateTrigger(object, context, visited);
    else if (isTrap(object)) this.activateTrap(object, context, visited);
    else if (isDoor(object)) this.world.setDoorOpen(object, !(this.world.isDoorOpen(object) ?? false));
    else if (isSwitch(object)) this.useSwitch(object);
  }

  private activateTrigger(trigger: LevelObject, context: ActivationContext, visited: Set<number>): void {
    if ((trigger.flags & 4) === 0) return;
    let targetIndex = trigger.specialLink;
    if (trigger.itemId === USE_TRIGGER && context.switchOn === false && trigger.next !== 0) {
      targetIndex = trigger.next;
    }
    const target = this.objectAt(targetIndex);
    if (target) {
      this.activate(target, {
        source: trigger,
        origin: context.origin ?? context.source ?? trigger,
        triggeredObject: context.triggeredObject,
        triggerX: trigger.quality,
        triggerY: trigger.owner,
        state: trigger.flags,
        switchOn: context.switchOn,
      }, visited);
      if ((trigger.flags & 2) === 0 && isTrap(target)) this.removeTrapChain(target);
    }
  }

  private activateTrap(trap: LevelObject, context: ActivationContext, visited: Set<number>): void {
    let followLink = true;
    let nextIndex = trap.specialLink;
    switch (trap.itemId) {
      case DAMAGE_TRAP: {
        // The executable performs this roll before every damage trap even though
        // the computed auxiliary argument is ignored by DamageTrap_ovr107_CB2.
        this.callbacks.random?.();
        if (context.triggeredObject) {
          this.callbacks.damageObject?.(context.triggeredObject, trap.quality, 4);
        } else if (trap.owner !== 0) this.callbacks.damagePlayer?.(trap.quality, true);
        else this.callbacks.damagePlayer?.(trap.quality, false, 4);
        break;
      }
      case TELEPORT_TRAP: {
        const levelIndex = trap.z === 0 ? this.level.index : trap.z - 1;
        if (context.triggeredObject) {
          if (levelIndex === this.level.index) {
            this.world.teleportObject?.(context.triggeredObject, trap.quality, trap.owner);
          }
        } else {
          this.callbacks.teleport({
            levelIndex,
            tileX: trap.quality,
            tileY: trap.owner,
            heading: undefined,
            dropFromAbove: false,
          });
        }
        break;
      }
      case ARROW_TRAP:
        this.callbacks.launchProjectile?.({
          itemId: (trap.quality << 5) | trap.owner,
          tileX: trap.tileX >= 0 ? trap.tileX : context.triggerX,
          tileY: trap.tileY >= 0 ? trap.tileY : context.triggerY,
          offsetX: trap.x,
          offsetY: trap.y,
          height: trap.z,
          heading: trap.heading + 1 / 16,
          force: 0,
          sourceMotionType: 0x14,
          sourcePitch: 2,
        });
        break;
      case DO_TRAP:
        this.callbacks.doTrap?.(trap.quality, trap.owner, trap);
        if (trap.quality === 2) this.callbacks.remoteView?.(trap);
        if (trap.quality === 0x3f) this.callbacks.endGame?.();
        if (trap.quality === 3 || trap.quality === 4) this.activatePlatformTrap(trap, context);
        if (trap.quality === 5) {
          const angered = this.callbacks.trespass?.(trap.owner) ?? [];
          for (const critter of angered) {
            this.callbacks.showMessage(`${objectNoun(this.strings, critter.itemId)}${this.strings.get(1, 225)}`);
          }
        }
        if (trap.quality === 0x18) this.activateBullfrogTrap(trap, context);
        if (trap.quality === 0x28) this.activateEmeraldPuzzle(trap, context);
        if (trap.quality === 0x29) this.callbacks.explodeBook?.();
        if (trap.quality === 0x2a) this.callbacks.talkToIdentity?.(25);
        if (trap.quality === 0x32) this.callbacks.talkToObject?.(251, 216);
        if (trap.quality === 0x39) this.callbacks.playCutscene?.(3);
        if (trap.quality >= 0x3c && trap.quality <= 0x3e && !context.triggeredObject) {
          const quakeType = trap.quality - 0x3b;
          this.callbacks.quake?.((quakeType & 1) !== 0, (quakeType & 2) !== 0 ? trap.owner : undefined);
        }
        break;
      case PIT_TRAP:
        break;
      case CHANGE_TERRAIN_TRAP:
        this.activateTerrainTrap(trap, context);
        break;
      case SPELL_TRAP:
        if (this.spellTrapCanCast(trap, context)) {
          this.callbacks.castSpell?.(trap.quality, trap.owner, trap);
        }
        break;
      case CREATE_OBJECT_TRAP:
        this.activateCreateObjectTrap(trap, context);
        followLink = false;
        break;
      case DOOR_TRAP:
        this.activateDoorTrap(trap, context);
        followLink = false;
        break;
      case WARD_TRAP:
      case TELL_TRAP:
        followLink = false;
        break;
      case COMBINATION_TRAP:
        break;
      case DELETE_OBJECT_TRAP: {
        const target = this.objectAt(trap.specialLink);
        if (target) {
          if (!target.quantityFlag && target.specialLink !== 0) {
            this.clearLinkedList(target.specialLink, new Set());
          }
          this.deleteObjectRecord(target);
        }
        followLink = false;
        break;
      }
      case INVENTORY_TRAP: {
        const itemId = ((trap.quality & 0x3f) << 5) | (trap.owner & 0x3f);
        const found = (this.callbacks.inventory?.() ?? []).find((item) => item.itemId === itemId);
        followLink = found !== undefined && (
          trap.z === 0 ||
          !found.quantityFlag ||
          (found.specialLink & 0x200) !== 0 ||
          found.specialLink >= trap.z
        );
        break;
      }
      case SET_VARIABLE_TRAP:
        this.activateSetVariableTrap(trap);
        break;
      case CHECK_VARIABLE_TRAP:
        if (!this.checkVariableTrap(trap)) {
          nextIndex = this.objectAt(trap.specialLink)?.next ?? 0;
          followLink = nextIndex !== 0;
        }
        break;
      case TEXT_STRING_TRAP:
        this.callbacks.showMessage(this.strings.get(
          9,
          ((trap.quality & 0x3f) << 5) | (trap.owner & 0x3f),
        ));
        break;
      default:
        break;
    }

    if (followLink) {
      const next = this.objectAt(nextIndex);
      if (next) this.activate(next, context, visited);
    }

  }

  private activateDoorTrap(trap: LevelObject, context: ActivationContext): void {
    const door = this.world.doorAtTile(context.triggerX, context.triggerY);
    if (!door) return;
    const oldLock = this.lockForObject(door);
    if (oldLock) this.deleteObjectRecord(oldLock);
    if (!trap.quantityFlag && trap.specialLink !== 0) {
      const template = this.objectAt(trap.specialLink);
      const listIndex = template ? allocateLevelObjectIndex(this.level, false) : undefined;
      if (template && listIndex !== undefined) {
        const lock: LevelObject = {
          ...template,
          listIndex,
          next: door.specialLink,
          mobile: undefined,
          sourceSpell: template.sourceSpell ? { ...template.sourceSpell } : undefined,
          sourceDamageTrap: template.sourceDamageTrap ? { ...template.sourceDamageTrap } : undefined,
        };
        registerLevelObject(this.level, lock, false);
        door.specialLink = listIndex;
      }
    }
    const open = trap.quality === 1
      ? true
      : trap.quality === 2
        ? false
        : trap.quality === 3
          ? !(this.world.isDoorOpen(door) ?? false)
          : undefined;
    if (open === undefined) return;
    const changed = this.world.setDoorOpenFromTrap?.(door, open) ?? this.world.setDoorOpen(door, open);
    if (!changed) return;
    if (open) this.notify("open", door, undefined, undefined, context.triggeredObject);
    this.callbacks.playSound?.((door.itemId & 7) === 6 ? 20 : 11, door);
  }

  private spellTrapCanCast(trap: LevelObject, context: ActivationContext): boolean {
    if (trap.quality <= 0x0b) {
      return tileAt(this.level, context.triggerX, context.triggerY)?.magicDisabled !== true;
    }
    if (this.level.index === 8) return false;
    return tileAt(this.level, trap.tileX, trap.tileY)?.magicDisabled !== true;
  }

  private activatePlatformTrap(trap: LevelObject, context: ActivationContext): void {
    const origin = context.origin ?? context.source;
    if (!origin) return;
    const height = trap.z + (origin.flags << 3);
    if (trap.quality === 4) {
      const linked = this.objectAt(trap.specialLink);
      if (linked) {
        linked.z = height & 0x7f;
        this.world.refreshObject(linked);
      }
      return;
    }
    if (height >= 0x68) return;
    if (this.setTileFloorHeight(context.triggerX, context.triggerY, height & ~7)) {
      this.callbacks.terrainChanged?.();
    }
  }

  private activateBullfrogTrap(trap: LevelObject, context: ActivationContext): void {
    if (this.level.index !== 3) {
      this.callbacks.showMessage(this.strings.get(1, 191));
      return;
    }
    const mode = trap.owner;
    if (mode === 2 || mode === 3) {
      const variable = mode === 2 ? 25 : 24;
      this.state.variables[variable] = ((this.state.variables[variable] ?? 0) + 1) & 7;
      return;
    }
    if (mode === 4) {
      this.resetBullfrogPuzzle();
      this.callbacks.showMessage(this.strings.get(1, 193));
      return;
    }
    if (mode !== 0 && mode !== 1) return;
    if ((this.state.variables[26] ?? 0) <= 1) {
      this.state.variables[26] = 1;
      this.callbacks.showMessage(this.strings.get(1, 192));
      return;
    }
    this.state.variables[26]!--;
    const centerX = (this.state.variables[24] ?? 0) + 0x30;
    const centerY = (this.state.variables[25] ?? 0) + 0x30;
    const minX = centerX - ((this.state.variables[24] ?? 0) === 0 ? 0 : 1);
    const minY = centerY - ((this.state.variables[25] ?? 0) === 0 ? 0 : 1);
    const maxX = minX + (((this.state.variables[24] ?? 0) === 0 || (this.state.variables[24] ?? 0) === 7) ? 1 : 2);
    const maxY = minY + (((this.state.variables[25] ?? 0) === 0 || (this.state.variables[25] ?? 0) === 7) ? 1 : 2);
    const adjustment = mode === 0 ? 8 : -8;
    for (let tileY = minY; tileY <= maxY; tileY += 1) {
      for (let tileX = minX; tileX <= maxX; tileX += 1) {
        const tile = tileAt(this.level, tileX, tileY);
        if (tile) this.setTileFloorHeight(
          tileX,
          tileY,
          Math.max(0, Math.min(0x70, tile.floorHeight + adjustment)),
        );
      }
    }
    const center = tileAt(this.level, centerX, centerY);
    if (center) this.setTileFloorHeight(
      centerX,
      centerY,
      Math.max(0, Math.min(0x70, center.floorHeight + adjustment)),
    );
    this.callbacks.terrainChanged?.();
    void context;
  }

  private activateEmeraldPuzzle(_trap: LevelObject, context: ActivationContext): void {
    const emeralds: LevelObject[] = [];
    for (const offsetX of [-4, 4]) {
      for (const offsetY of [-4, 4]) {
        const emerald = this.level.objects.find((object) => (
          object.itemId === 0xa7 && object.tileX === context.triggerX + offsetX &&
          object.tileY === context.triggerY + offsetY
        ));
        if (emerald) emeralds.push(emerald);
      }
    }
    if (emeralds.length !== 4) return;
    for (const emerald of emeralds) this.deleteObjectRecord(emerald);
    const rune: LevelObject = {
      listIndex: 0,
      itemId: 0xfd,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: context.triggerX,
      tileY: context.triggerY + 1,
      x: 6,
      y: 6,
      z: 0x40,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: 0,
      quality: 0x3f,
      hidden: false,
      quantityFlag: true,
    };
    const created = this.world.createObject?.(rune, rune.tileX, rune.tileY);
    if (!created) return;
    created.x = rune.x;
    created.y = rune.y;
    created.z = rune.z;
    this.world.refreshObject(created);
    this.dynamicObjects.set(created.listIndex, created);
    this.callbacks.objectCreated?.(created);
  }

  private activateTerrainTrap(trap: LevelObject, context: ActivationContext): void {
    const textureIndex = (trap.quality & 0x3f) >> 1;
    const encodedType = ((trap.heading & 7) << 1) | (trap.quality & 1);
    const floorHeightIndex = trap.z >> 3;
    for (let offsetX = 0; offsetX <= trap.x; offsetX += 1) {
      for (let offsetY = 0; offsetY <= trap.y; offsetY += 1) {
        const tileX = context.triggerX + offsetX;
        const tileY = context.triggerY + offsetY;
        const tile = tileAt(this.level, tileX, tileY);
        if (!tile) continue;
        if (encodedType <= TileType.SlopeW) tile.type = encodedType as TileType;
        if (floorHeightIndex <= 0x0d) this.setTileFloorHeight(tileX, tileY, floorHeightIndex << 3);
        if (textureIndex < this.level.floorTextureMap.length) {
          tile.floorTexture = this.level.floorTextureMap[textureIndex]!;
          const terrainType = this.level.terrainTypes?.[tile.floorTexture];
          if (terrainType !== undefined) {
            tile.terrainType = terrainType;
            tile.isWater = [0x10, 0x40, 72, 80, 88, 96].includes(terrainType);
            tile.isLava = terrainType === 0x20 || terrainType === 0x80;
          }
        }
        if (trap.owner < this.level.wallTextureMap.length) {
          tile.wallTexture = this.level.wallTextureMap[trap.owner]!;
        }
      }
    }
    this.callbacks.terrainChanged?.();
  }

  private setTileFloorHeight(tileX: number, tileY: number, floorHeight: number): boolean {
    const tile = tileAt(this.level, tileX, tileY);
    if (!tile) return false;
    const previousHeight = tile.floorHeight;
    if (previousHeight === floorHeight) return true;
    tile.floorHeight = floorHeight;
    for (const object of [...this.level.objects]) {
      const majorClass = object.itemId >> 6;
      if (majorClass === 5 || majorClass === 6) continue;
      if (!this.objectMovesWithChangedTile(object, tileX, tileY, previousHeight, floorHeight)) continue;
      let moved = false;
      if (floorHeight > previousHeight) {
        const destroyed = floorHeight + (this.world.objectHeight?.(object.itemId) ?? 0) >= 0x7f
          ? this.world.crushObject?.(object) ?? false
          : false;
        if (destroyed) continue;
        if (object.z < floorHeight) {
          object.z = floorHeight;
          moved = true;
        }
      } else if (floorHeight < previousHeight && object.z === previousHeight) {
        object.z = floorHeight;
        moved = true;
      }
      if (!moved) continue;
      if (tile.type === TileType.Solid && object.listIndex >= 0x100) this.deleteObjectRecord(object);
      else this.world.refreshObject(object);
    }
    const player = this.callbacks.playerPosition?.();
    if (player?.height !== undefined) {
      const playerTileX = Math.floor(player.worldX);
      const playerTileY = Math.floor(player.mapY);
      const playerZ = Math.round(player.height / HEIGHT_SCALE);
      const playerX = Math.max(0, Math.min(7, Math.round((player.worldX - playerTileX) * 8 - 1)));
      const playerY = Math.max(0, Math.min(7, Math.round((player.mapY - playerTileY) * 8 - 1)));
      const playerObject: LevelObject = {
        listIndex: 0,
        itemId: 0x7f,
        flags: 0,
        enchanted: false,
        doorDirection: false,
        tileX: playerTileX,
        tileY: playerTileY,
        x: playerX,
        y: playerY,
        z: playerZ,
        heading: 0,
        next: 0,
        owner: 0,
        specialLink: 0,
        quality: 0,
        hidden: false,
        quantityFlag: true,
      };
      if (this.objectMovesWithChangedTile(playerObject, tileX, tileY, previousHeight, floorHeight)) {
        if (
          floorHeight > previousHeight &&
          floorHeight + (this.world.objectHeight?.(0x7f) ?? 32) >= 0x7f
        ) this.callbacks.damagePlayer?.(0xff, false);
        if (floorHeight > previousHeight && playerZ < floorHeight) {
          this.callbacks.raisePlayerTo?.(floorHeight);
        }
      }
    }
    return true;
  }

  private objectMovesWithChangedTile(
    object: LevelObject,
    changedTileX: number,
    changedTileY: number,
    previousHeight: number,
    floorHeight: number,
  ): boolean {
    if (Math.abs(object.tileX - changedTileX) > 1 || Math.abs(object.tileY - changedTileY) > 1) return false;
    if (object.tileX === changedTileX && object.tileY === changedTileY) return true;
    if (previousHeight <= floorHeight) {
      if (object.z < previousHeight || object.z >= floorHeight) return false;
    } else if (object.z !== previousHeight) {
      return false;
    }
    const radius = this.world.objectRadius?.(object.itemId) ?? 0;
    const relativeX = (object.tileX - changedTileX) * 8 + object.x;
    const relativeY = (object.tileY - changedTileY) * 8 + object.y;
    const overlapsX = relativeX >= -radius && relativeX <= 7 + radius;
    const overlapsY = relativeY >= -radius && relativeY <= 7 + radius;
    return overlapsX && overlapsY;
  }

  private activateCreateObjectTrap(trap: LevelObject, context: ActivationContext): boolean {
    const random = this.callbacks.random ?? Math.random;
    if (sourceRandomModulo(random, 63) < trap.quality) return false;
    if (trap.specialLink === 0 || trap.quantityFlag) return false;
    const template = this.objectAt(trap.specialLink);
    if (!template) return false;
    if (template.mobile) {
      const centerX = template.mobile.homeX ?? context.triggerX;
      const centerY = template.mobile.homeY ?? context.triggerY;
      if (this.level.objects.some((object) => (
        object !== template && object.mobile?.spawnedCritter === true &&
        Math.abs(object.tileX - centerX) <= 4 &&
        Math.abs(object.tileY - centerY) <= 4
      ))) return false;
    }
    const created = this.world.createObject?.(template, context.triggerX, context.triggerY);
    if (created) {
      this.dynamicObjects.set(created.listIndex, created);
      this.callbacks.objectCreated?.(created);
      return true;
    }
    return false;
  }

  private activateSetVariableTrap(trap: LevelObject): void {
    const value = this.variableTrapValue(trap);
    const operation = trap.heading & 7;
    if (trap.z === 0) {
      if (operation === 1) this.state.bitVariables.delete(value);
      else if (operation === 5) {
        if (this.state.bitVariables.has(value)) this.state.bitVariables.delete(value);
        else this.state.bitVariables.add(value);
      } else {
        this.state.bitVariables.add(value);
      }
      return;
    }

    const original = this.state.variables[trap.z] ?? 0;
    let result = original;
    if (operation === 0) result += value;
    else if (operation === 1) result -= value;
    else if (operation === 2) result = value;
    else if (operation === 3) result &= value;
    else if (operation === 4) result |= value;
    else if (operation === 5) result ^= value;
    else if (operation === 6) result <<= value;
    this.state.variables[trap.z] = result & 0x3f;
  }

  private checkVariableTrap(trap: LevelObject): boolean {
    const expected = this.variableTrapValue(trap);
    let actual = 0;
    for (let index = trap.z; index <= trap.z + trap.heading; index += 1) {
      const value = this.state.variables[index] ?? 0;
      if (trap.x !== 0) actual += value;
      else actual = (actual << 3) | (value & 7);
    }
    return actual === expected;
  }

  private variableTrapValue(trap: LevelObject): number {
    return ((trap.quality & 0x3f) << 8) | ((trap.owner & 0x3f) << 3) | (trap.y & 7);
  }

  private removeTrapChain(trap: LevelObject, removing = new Set<number>()): void {
    if (removing.has(trap.listIndex)) return;
    removing.add(trap.listIndex);
    let references = trap.flags;
    if (references > 0) {
      for (const object of this.reachableObjectsInSourceOrder()) {
        if (references === 0) break;
        if (!isTrigger(object) || object.specialLink !== trap.listIndex) continue;
        this.deleteObjectRecord(object);
        references -= 1;
      }
    }
    const linkedHead = trap.specialLink;
    trap.specialLink = 0;
    this.clearLinkedList(linkedHead, removing);
    this.deleteObjectRecord(trap);
  }

  private removeTriggerChain(trigger: LevelObject, removing: Set<number>): void {
    if (removing.has(trigger.listIndex)) return;
    removing.add(trigger.listIndex);
    const trap = this.objectAt(trigger.specialLink);
    if (trap && isTrap(trap) && trap.flags === 1) {
      removing.delete(trigger.listIndex);
      this.removeTrapChain(trap, removing);
      return;
    }
    this.deleteObjectRecord(trigger);
    if (trap && isTrap(trap) && trap.flags > 0) trap.flags -= 1;
  }

  private clearLinkedList(headIndex: number, removing: Set<number>): void {
    const object = this.objectAt(headIndex);
    if (!object || removing.has(object.listIndex)) return;
    if (object.next !== 0) this.clearLinkedList(object.next, removing);
    if (isTrap(object)) {
      this.removeTrapChain(object, removing);
      return;
    }
    if (isTrigger(object)) {
      this.removeTriggerChain(object, removing);
      return;
    }
    removing.add(object.listIndex);
    if (!object.quantityFlag && object.specialLink !== 0) {
      this.clearLinkedList(object.specialLink, removing);
    }
    this.deleteObjectRecord(object);
  }

  private reachableObjectsInSourceOrder(): LevelObject[] {
    const result: LevelObject[] = [];
    const visited = new Set<number>();
    const visitList = (headIndex: number): void => {
      let index = headIndex;
      const chain = new Set<number>();
      while (index !== 0 && !chain.has(index)) {
        chain.add(index);
        if (visited.has(index)) return;
        const object = this.objectAt(index);
        if (!object) return;
        visited.add(index);
        result.push(object);
        if (!object.quantityFlag && object.specialLink !== 0) visitList(object.specialLink);
        index = object.next;
      }
    };
    for (let tileX = 0; tileX < 64; tileX += 1) {
      for (let tileY = 0; tileY < 64; tileY += 1) {
        visitList(this.level.tiles[tileY * 64 + tileX]?.objectList ?? 0);
      }
    }
    for (const object of this.level.objects) visitList(object.listIndex);
    return result;
  }

  private deleteObjectRecord(object: LevelObject): void {
    this.activeMoveTriggers.delete(object.listIndex);
    this.activeObjectMoveTriggers.delete(object.listIndex);
    this.dynamicObjects.delete(object.listIndex);
    if (this.world.deleteObject) this.world.deleteObject(object);
    else this.world.removeFromWorld(object);
    if (object.listIndex > 0 && this.level.objectTable[object.listIndex] === object) {
      releaseLevelObject(this.level, object);
    }
  }

  private objectAt(index: number): LevelObject | undefined {
    const dynamic = this.dynamicObjects.get(index);
    if (dynamic) return dynamic;
    return isLevelObjectAllocated(this.level, index)
      ? this.level.objectTable[index]
      : undefined;
  }
}
