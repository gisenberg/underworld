import { HEIGHT_SCALE, TileType, tileAt, type Level, type LevelObject } from "./formats";
import { objectNoun, type GameStrings } from "./game-data";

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
  setDoorOpen(object: LevelObject, open: boolean): boolean;
  doorAtTile(tileX: number, tileY: number): LevelObject | undefined;
  refreshObject(object: LevelObject): void;
  removeFromWorld(object: LevelObject): boolean;
  createObject?(template: LevelObject, tileX: number, tileY: number): LevelObject | undefined;
}

export interface TeleportDestination {
  levelIndex: number;
  tileX: number;
  tileY: number;
  heading: number;
  dropFromAbove: boolean;
}

export interface ActivationCallbacks {
  showMessage(text: string): void;
  teleport(destination: TeleportDestination): void;
  inventory?(): readonly LevelObject[];
  terrainChanged?(): void;
  damagePlayer?(amount: number, poison: boolean): void;
  launchProjectile?(event: ProjectileTrapEvent): void;
  castSpell?(spellId: number, trap: LevelObject): void;
  doTrap?(action: number, owner: number, trap: LevelObject): void;
  random?(): number;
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
}

export interface ActivationState {
  variables: Uint8Array;
  bitVariables: Set<number>;
}

export function createActivationState(): ActivationState {
  return { variables: new Uint8Array(64), bitVariables: new Set<number>() };
}

interface ActivationContext {
  source?: LevelObject;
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
  private readonly inactive = new Set<number>();
  private readonly activeMoveTriggers = new Set<number>();
  private readonly dynamicObjects = new Map<number, LevelObject>();
  private nextDynamicIndex = -1;

  constructor(
    private readonly level: Level,
    private readonly world: ActivationWorld,
    private readonly strings: GameStrings,
    private readonly callbacks: ActivationCallbacks,
    private readonly state: ActivationState = createActivationState(),
  ) {}

  useObject(
    object: LevelObject,
    heldObject: LevelObject | undefined,
    inventory: readonly LevelObject[],
  ): boolean {
    if (isDoor(object)) return this.useDoor(object, heldObject, inventory);
    if (isSwitch(object)) {
      this.useSwitch(object);
      return true;
    }
    return this.notify("use", object);
  }

  notify(event: ObjectEvent, object: LevelObject): boolean {
    const linked = this.objectAt(object.specialLink);
    const expected = event === "pickup"
      ? PICKUP_TRIGGER
      : event === "look"
        ? LOOK_TRIGGER
        : event === "use"
          ? USE_TRIGGER
          : event === "open"
            ? 0x1a5
            : 0x1a6;
    if (!linked || linked.itemId !== expected) return false;
    this.activate(linked, {
      source: object,
      triggerX: linked.quality,
      triggerY: linked.owner,
      state: linked.flags,
    }, new Set());
    return true;
  }

  activateMoveTrigger(trigger: LevelObject): void {
    if (trigger.itemId !== TRIGGER_FIRST) return;
    this.activate(trigger, {
      triggerX: trigger.quality,
      triggerY: trigger.owner,
      state: trigger.flags,
    }, new Set());
  }

  updatePlayerPosition(worldX: number, mapY: number, baseHeight: number): void {
    for (const trigger of this.level.objects) {
      if (trigger.itemId !== TRIGGER_FIRST || this.inactive.has(trigger.listIndex)) continue;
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

  isInactive(object: LevelObject): boolean {
    return this.inactive.has(object.listIndex);
  }

  private useDoor(
    door: LevelObject,
    heldObject: LevelObject | undefined,
    inventory: readonly LevelObject[],
  ): boolean {
    const lock = this.lockForDoor(door);
    const locked = lock ? (lock.flags & 1) !== 0 : false;
    if (heldObject && isKey(heldObject)) {
      if (!lock) {
        this.callbacks.showMessage(this.strings.get(1, 3));
      } else if ((lock.specialLink & 0x3f) !== heldObject.owner) {
        this.callbacks.showMessage(this.strings.get(1, 2));
      } else {
        lock.flags ^= 1;
        this.callbacks.showMessage(this.strings.get(1, (lock.flags & 1) !== 0 ? 4 : 5));
        if ((lock.flags & 1) === 0) this.notify("unlock", door);
      }
      return true;
    }

    if (locked && lock) {
      const keyId = lock.specialLink & 0x3f;
      const automaticKey = inventory.find((item) => isKey(item) && item.owner === keyId);
      if (automaticKey) {
        lock.flags &= ~1;
        this.callbacks.showMessage(this.strings.get(1, 5));
        this.notify("unlock", door);
      } else {
        this.callbacks.showMessage(`The ${objectNoun(this.strings, door.itemId)} is locked.`);
      }
      return true;
    }

    const opening = !(this.world.isDoorOpen(door) ?? false);
    this.world.setDoorOpen(door, opening);
    if (opening) this.notify("open", door);
    this.activateDoorLink(door, lock);
    return true;
  }

  private lockForDoor(door: LevelObject): LevelObject | undefined {
    const linked = this.objectAt(door.specialLink);
    return linked?.itemId === LOCK ? linked : undefined;
  }

  private activateDoorLink(door: LevelObject, lock: LevelObject | undefined): void {
    if (!lock) {
      const linked = this.objectAt(door.specialLink);
      if (linked && (isTrigger(linked) || isTrap(linked))) {
        this.activate(linked, {
          source: door,
          triggerX: linked.quality,
          triggerY: linked.owner,
          state: linked.flags,
        }, new Set());
      }
      return;
    }

    let index = lock.next;
    const chain = new Set<number>();
    while (index !== 0 && !chain.has(index)) {
      chain.add(index);
      const linked = this.objectAt(index);
      if (!linked) break;
      if (isTrigger(linked) || isTrap(linked)) {
        this.activate(linked, {
          source: door,
          triggerX: linked.quality,
          triggerY: linked.owner,
          state: linked.flags,
        }, new Set());
      }
      index = linked.next;
    }
  }

  private useSwitch(object: LevelObject): void {
    const rotary = object.itemId === ROTARY_SWITCH_FIRST || object.itemId === ROTARY_SWITCH_LAST;
    const switchOn = !rotary && object.itemId >= 0x178;
    const linked = this.objectAt(object.specialLink);
    if (linked) {
      this.activate(linked, {
        source: object,
        triggerX: linked.quality,
        triggerY: linked.owner,
        state: linked.flags,
        switchOn,
      }, new Set());
    }

    if (rotary) {
      object.flags = (object.flags + 1) & 7;
    } else {
      const style = object.itemId & 7;
      const messageIndex = (switchOn ? 202 : 194) + style;
      this.callbacks.showMessage(this.strings.get(1, messageIndex));
      object.itemId += switchOn ? -8 : 8;
    }
    this.world.refreshObject(object);
  }

  private activate(object: LevelObject, context: ActivationContext, visited: Set<number>): void {
    if (this.inactive.has(object.listIndex) || visited.has(object.listIndex)) return;
    visited.add(object.listIndex);
    if (isTrigger(object)) this.activateTrigger(object, context, visited);
    else if (isTrap(object)) this.activateTrap(object, context, visited);
    else if (isDoor(object)) this.world.setDoorOpen(object, !(this.world.isDoorOpen(object) ?? false));
    else if (isSwitch(object)) this.useSwitch(object);
  }

  private activateTrigger(trigger: LevelObject, context: ActivationContext, visited: Set<number>): void {
    let targetIndex = trigger.specialLink;
    if (trigger.itemId === USE_TRIGGER && context.switchOn === false && trigger.next !== 0) {
      targetIndex = trigger.next;
    }
    if ((trigger.flags & 4) !== 0) {
      const target = this.objectAt(targetIndex);
      if (target) {
        this.activate(target, {
          source: trigger,
          triggerX: trigger.quality,
          triggerY: trigger.owner,
          state: trigger.flags,
          switchOn: context.switchOn,
        }, visited);
      }
    }
    if ((trigger.flags & 2) === 0) this.deactivate(trigger, context.source);
  }

  private activateTrap(trap: LevelObject, context: ActivationContext, visited: Set<number>): void {
    let followLink = true;
    switch (trap.itemId) {
      case DAMAGE_TRAP: {
        const roll = Math.floor((this.callbacks.random?.() ?? Math.random()) * 11);
        if (trap.owner !== 0) this.callbacks.damagePlayer?.(trap.quality, true);
        else if (roll >= 7) this.callbacks.damagePlayer?.(trap.quality, false);
        break;
      }
      case TELEPORT_TRAP:
        this.callbacks.teleport({
          levelIndex: trap.z === 0 ? this.level.index : trap.z - 1,
          tileX: trap.quality,
          tileY: trap.owner,
          heading: trap.heading,
          dropFromAbove: (trap.x & 1) !== 0,
        });
        break;
      case ARROW_TRAP:
        this.callbacks.launchProjectile?.({
          itemId: (trap.quality << 5) | trap.owner,
          tileX: trap.tileX >= 0 ? trap.tileX : context.triggerX,
          tileY: trap.tileY >= 0 ? trap.tileY : context.triggerY,
          offsetX: trap.x,
          offsetY: trap.y,
          height: trap.z,
          heading: trap.heading,
          force: trap.owner,
        });
        break;
      case DO_TRAP:
        this.callbacks.doTrap?.(trap.quality, trap.owner, trap);
        if (trap.quality === 0x18 && this.level.index !== 4) {
          this.callbacks.showMessage("There is a pained whining sound.");
        }
        break;
      case PIT_TRAP:
        this.activatePitTrap(trap, context);
        break;
      case CHANGE_TERRAIN_TRAP:
        this.activateTerrainTrap(trap, context);
        break;
      case SPELL_TRAP:
        this.callbacks.castSpell?.(((trap.quality & 0x0f) << 4) | (trap.owner & 0x0f), trap);
        break;
      case CREATE_OBJECT_TRAP:
        this.activateCreateObjectTrap(trap, context);
        followLink = false;
        break;
      case DOOR_TRAP:
        this.activateDoorTrap(trap, context);
        break;
      case WARD_TRAP:
      case TELL_TRAP:
      case COMBINATION_TRAP:
        break;
      case DELETE_OBJECT_TRAP: {
        const target = this.objectAt(trap.specialLink);
        if (target) {
          this.world.removeFromWorld(target);
          this.inactive.add(target.listIndex);
        }
        followLink = false;
        break;
      }
      case INVENTORY_TRAP: {
        const itemId = (trap.quality << 5) | trap.owner;
        const found = trap.z !== 0 && (this.callbacks.inventory?.() ?? []).some((item) => item.itemId === itemId);
        followLink = found;
        break;
      }
      case SET_VARIABLE_TRAP:
        this.activateSetVariableTrap(trap);
        break;
      case CHECK_VARIABLE_TRAP:
        followLink = this.checkVariableTrap(trap);
        break;
      case TEXT_STRING_TRAP:
        this.callbacks.showMessage(this.strings.get(9, this.level.index * 64 + trap.owner));
        break;
      default:
        break;
    }

    if (followLink) {
      const next = this.objectAt(trap.specialLink);
      if (next) this.activate(next, context, visited);
    }

    const alwaysRepeats = trap.itemId === TELEPORT_TRAP || trap.itemId === ARROW_TRAP ||
      trap.itemId === DOOR_TRAP || trap.itemId === CHECK_VARIABLE_TRAP;
    const textRepeats = trap.itemId === TEXT_STRING_TRAP && (trap.flags & 4) === 0;
    if (!alwaysRepeats && !textRepeats && (trap.flags & 1) === 0) this.deactivate(trap, context.source);
  }

  private activateDoorTrap(trap: LevelObject, context: ActivationContext): void {
    const door = this.world.doorAtTile(context.triggerX, context.triggerY);
    if (!door) return;
    const lock = this.lockForDoor(door);
    if (trap.quality === 0) {
      if (trap.specialLink !== 0) {
        const template = this.objectAt(trap.specialLink);
        if (template?.itemId === LOCK) {
          const dynamicLock = this.cloneDynamicObject(template);
          dynamicLock.next = door.specialLink;
          door.specialLink = dynamicLock.listIndex;
        }
      } else if (lock) {
        door.specialLink = lock.next;
        this.inactive.add(lock.listIndex);
      }
    } else if (trap.quality === 1) {
      if (lock) lock.flags &= ~1;
      this.world.setDoorOpen(door, true);
    } else if (trap.quality === 2) {
      this.world.setDoorOpen(door, false);
      if (lock) lock.flags |= 1;
    } else if (trap.quality === 3) {
      this.world.setDoorOpen(door, !(this.world.isDoorOpen(door) ?? false));
    }
  }

  private activatePitTrap(trap: LevelObject, context: ActivationContext): void {
    const tile = tileAt(this.level, context.triggerX, context.triggerY);
    if (!tile) return;
    if (tile.floorHeight === 0) {
      tile.floorHeight = (trap.z >> 2) << 3;
      tile.floorTexture = this.level.floorTextureMap[trap.owner & 0x0f] ?? tile.floorTexture;
    } else {
      tile.floorHeight = 0;
      tile.floorTexture = this.level.floorTextureMap[trap.quality & 0x0f] ?? tile.floorTexture;
    }
    this.callbacks.terrainChanged?.();
  }

  private activateTerrainTrap(trap: LevelObject, context: ActivationContext): void {
    const textureIndex = (trap.quality >> 1) & 0x0f;
    const encodedType = ((trap.heading & 7) << 1) | (trap.quality & 1);
    const type = encodedType <= TileType.SlopeW ? encodedType as TileType : TileType.Solid;
    const sourceHeight = trap.z === 120 ? context.source?.z ?? trap.z : trap.z;
    const floorHeight = (sourceHeight >> 2) << 3;
    for (let offsetX = 0; offsetX <= trap.x; offsetX += 1) {
      for (let offsetY = 0; offsetY <= trap.y; offsetY += 1) {
        const tile = tileAt(this.level, context.triggerX + offsetX, context.triggerY + offsetY);
        if (!tile) continue;
        tile.type = type;
        tile.floorHeight = floorHeight;
        if (textureIndex < this.level.floorTextureMap.length) {
          tile.floorTexture = this.level.floorTextureMap[textureIndex]!;
        }
        if (trap.owner < this.level.wallTextureMap.length) {
          tile.wallTexture = this.level.wallTextureMap[trap.owner]!;
        }
      }
    }
    this.callbacks.terrainChanged?.();
  }

  private activateCreateObjectTrap(trap: LevelObject, context: ActivationContext): void {
    const template = this.objectAt(trap.specialLink);
    if (!template) return;
    const roll = Math.floor((this.callbacks.random?.() ?? Math.random()) * 64);
    if (roll <= trap.quality) return;
    const created = this.world.createObject?.(template, context.triggerX, context.triggerY);
    if (created) {
      this.dynamicObjects.set(created.listIndex, created);
      this.callbacks.objectCreated?.(created);
    }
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
    if (trap.z === 0) return this.state.bitVariables.has(expected);
    if (trap.heading === 0) return this.state.variables[trap.z] === expected;
    let actual = 0;
    for (let index = trap.z; index < trap.z + trap.heading; index += 1) {
      const value = this.state.variables[index] ?? 0;
      if (trap.x !== 0) actual += value;
      else actual = (actual << 3) | (value & 7);
    }
    return actual === expected;
  }

  private variableTrapValue(trap: LevelObject): number {
    return ((trap.quality & 0x3f) << 8) | ((trap.owner & 0x1f) << 3) | (trap.y & 7);
  }

  private cloneDynamicObject(template: LevelObject): LevelObject {
    const clone = { ...template, listIndex: this.nextDynamicIndex-- };
    this.dynamicObjects.set(clone.listIndex, clone);
    return clone;
  }

  private deactivate(object: LevelObject, source: LevelObject | undefined): void {
    this.inactive.add(object.listIndex);
    if (source?.specialLink === object.listIndex) source.specialLink = 0;
  }

  private objectAt(index: number): LevelObject | undefined {
    const dynamic = this.dynamicObjects.get(index);
    if (dynamic) return dynamic;
    return index > 0 && index < this.level.objectTable.length
      ? this.level.objectTable[index]
      : undefined;
  }
}
