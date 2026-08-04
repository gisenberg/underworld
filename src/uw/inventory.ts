import type { LevelObject } from "./formats";
import { sourceRandomModulo } from "./rng";
import {
  ArmourCategory,
  type CommonObjectProperty,
  type ItemCombinationRule,
  type ObjectProperties,
} from "./game-data";

const CONTAINER_FIRST = 0x80;
const CONTAINER_LAST = 0x8f;
const ARMOUR_FIRST = 0x20;
const ARMOUR_LAST = 0x3f;
const KEY_FIRST = 0x100;
const KEY_LAST = 0x10e;
const TOP_LEVEL_SLOT_COUNT = 8;

export type EquipmentSlot =
  | "leftHand"
  | "rightHand"
  | "leftShoulder"
  | "rightShoulder"
  | "leftFinger"
  | "rightFinger"
  | "legs"
  | "chest"
  | "hands"
  | "feet"
  | "head";

export const EQUIPMENT_SLOTS: readonly EquipmentSlot[] = [
  "leftHand",
  "rightHand",
  "leftShoulder",
  "rightShoulder",
  "leftFinger",
  "rightFinger",
  "legs",
  "chest",
  "hands",
  "feet",
  "head",
];

export type InventoryResult =
  | "picked-up"
  | "placed"
  | "swapped"
  | "merged"
  | "combined"
  | "opened"
  | "closed"
  | "empty"
  | "hand-occupied"
  | "too-heavy"
  | "does-not-fit";

export interface InventoryObjectRegistry {
  allocate(): number;
  register(object: LevelObject): void;
  release?(object: LevelObject): void;
}

export interface EquipmentDamageResult {
  object: LevelObject;
  originalItemId: number;
  damage: number;
  destroyed: boolean;
}

export interface InventorySnapshot {
  objects: LevelObject[];
  backpack: Array<number | null>;
  equipment: Partial<Record<EquipmentSlot, number>>;
  held: number | null;
  contents: Array<[number, number[]]>;
  openContainers: number[];
  scrollOffset: number;
}

function isContainer(object: LevelObject): boolean {
  return object.itemId >= CONTAINER_FIRST && object.itemId <= CONTAINER_LAST;
}

function isHiddenContainerRecord(object: LevelObject): boolean {
  return object.itemId === 0x10f || object.itemId === 0x120;
}

function isKey(object: LevelObject): boolean {
  return object.itemId >= KEY_FIRST && object.itemId <= KEY_LAST && object.itemId !== 0x101;
}

export function inventoryObjectQuantity(object: LevelObject): number {
  const readable = object.itemId >= 0x130 && object.itemId <= 0x13f;
  return object.quantityFlag && !object.enchanted && !readable ? Math.max(1, object.specialLink) : 1;
}

export function isInventoryStack(object: LevelObject): boolean {
  return inventoryObjectQuantity(object) > 1;
}

function canMerge(into: LevelObject, from: LevelObject): boolean {
  const intoReadable = into.itemId >= 0x130 && into.itemId <= 0x13f;
  const fromReadable = from.itemId >= 0x130 && from.itemId <= 0x13f;
  if (intoReadable || fromReadable) return false;
  if (!into.quantityFlag || into.enchanted || !from.quantityFlag || from.enchanted) return false;
  const sameItem = into.itemId === from.itemId ||
    (into.itemId === 0xa0 && from.itemId === 0xa1) ||
    (into.itemId === 0xa1 && from.itemId === 0xa0);
  return sameItem && into.quality === from.quality &&
    (!isKey(into) || !isKey(from) || into.owner === from.owner);
}

function acceptedByClass(acceptedObjectClass: number, itemId: number): boolean {
  switch (acceptedObjectClass) {
    case -1: return true;
    case 0: return itemId >= 0xe8 && itemId <= 0xff;
    case 1: return itemId === 0x151 || itemId === 0x152;
    case 2: return itemId >= 0x138 && itemId <= 0x13f;
    case 3: return itemId >= 0xb0 && itemId <= 0xbf;
    default: return false;
  }
}

function emptyEquipment(): Record<EquipmentSlot, LevelObject | undefined> {
  return {
    leftHand: undefined,
    rightHand: undefined,
    leftShoulder: undefined,
    rightShoulder: undefined,
    leftFinger: undefined,
    rightFinger: undefined,
    legs: undefined,
    chest: undefined,
    hands: undefined,
    feet: undefined,
    head: undefined,
  };
}

export class PlayerInventory {
  readonly backpack: Array<LevelObject | undefined> = new Array(TOP_LEVEL_SLOT_COUNT);
  readonly equipment = emptyEquipment();
  private readonly contents = new Map<LevelObject, LevelObject[]>();
  private readonly hiddenContents = new Map<LevelObject, LevelObject[]>();
  private readonly containerStack: LevelObject[] = [];
  private held: LevelObject | undefined;
  private slotStart = 0;

  constructor(
    private readonly commonProperties: readonly CommonObjectProperty[],
    private readonly objectProperties: ObjectProperties,
    readonly strength = 20,
    private readonly combinationRules: readonly ItemCombinationRule[] = [],
    private readonly objectRegistry?: InventoryObjectRegistry,
  ) {}

  get hand(): LevelObject | undefined {
    return this.held;
  }

  get openContainer(): LevelObject | undefined {
    return this.containerStack.at(-1);
  }

  get scrollOffset(): number {
    return this.slotStart;
  }

  get currentItemCount(): number {
    return this.openContainer ? this.currentContainerItems().length : TOP_LEVEL_SLOT_COUNT;
  }

  get carryLimitTenths(): number {
    return this.strength * 20;
  }

  get armourProtection(): number {
    let protection = 0;
    for (const slot of ["head", "chest", "legs", "feet", "hands"] as const) {
      const object = this.equipment[slot];
      if (!object || object.itemId < 0x20 || object.itemId >= 0x40) continue;
      const property = this.objectProperties.armour[object.itemId - 0x20];
      if (property) protection += 1 + ((property.protection * object.quality) >> 6);
    }
    return protection;
  }

  armourToughness(bodyPart: number): number {
    const slots = [["chest"], ["hands"], ["legs", "feet"], ["head"]][bodyPart & 3] as
      | readonly EquipmentSlot[]
      | undefined;
    let toughness = 0;
    for (const slot of slots ?? []) {
      const object = this.equipment[slot];
      if (!object || object.itemId < ARMOUR_FIRST || object.itemId > ARMOUR_LAST) continue;
      toughness += this.objectProperties.armour[object.itemId - ARMOUR_FIRST]?.protection ?? 0;
    }
    return toughness;
  }

  registerContainer(container: LevelObject, items: readonly LevelObject[]): void {
    if (!isContainer(container) || this.contents.has(container)) return;
    this.contents.set(container, items.filter((object) => !isHiddenContainerRecord(object)));
    this.hiddenContents.set(container, items.filter(isHiddenContainerRecord));
    this.syncSourceLinks();
  }

  containerItems(container: LevelObject): readonly LevelObject[] {
    return this.contents.get(container) ?? [];
  }

  unregisterEmptyContainer(container: LevelObject): boolean {
    const children = this.contents.get(container);
    const hidden = this.hiddenContents.get(container);
    if ((children && children.length > 0) || (hidden && hidden.length > 0)) return false;
    this.contents.delete(container);
    this.hiddenContents.delete(container);
    for (let index = this.containerStack.length - 1; index >= 0; index -= 1) {
      if (this.containerStack[index] === container) this.containerStack.splice(index, 1);
    }
    this.slotStart = 0;
    this.syncSourceLinks();
    return true;
  }

  objectTreeSome(
    root: LevelObject,
    predicate: (object: LevelObject) => boolean,
  ): boolean {
    const visited = new Set<LevelObject>();
    const visit = (object: LevelObject): boolean => {
      if (visited.has(object)) return false;
      visited.add(object);
      if (predicate(object)) return true;
      return (this.contents.get(object) ?? []).some(visit);
    };
    return visit(root);
  }

  open(container: LevelObject, initialItems: readonly LevelObject[] = []): InventoryResult {
    if (!isContainer(container)) return "does-not-fit";
    this.registerContainer(container, initialItems);
    const parent = this.openContainer;
    if (parent && this.containerItems(parent).includes(container)) {
      this.containerStack.push(container);
    } else {
      this.containerStack.splice(0, this.containerStack.length, container);
    }
    this.slotStart = 0;
    return "opened";
  }

  close(): InventoryResult {
    if (this.containerStack.length === 0) return "empty";
    this.containerStack.pop();
    this.slotStart = 0;
    return "closed";
  }

  closeWorldContainers(): void {
    while (this.containerStack.length > 0 && this.containerStack[0]!.tileX !== -1) {
      this.containerStack.shift();
    }
    this.slotStart = 0;
  }

  scrollRows(rows: number): void {
    const itemCount = this.openContainer ? this.currentContainerItems().length : TOP_LEVEL_SLOT_COUNT;
    const maximum = Math.max(0, Math.ceil(Math.max(0, itemCount - 8) / 4) * 4);
    this.slotStart = Math.max(0, Math.min(maximum, this.slotStart + rows * 4));
  }

  visiblePage(): Array<LevelObject | undefined> {
    if (!this.openContainer) return [...this.backpack];
    const items = this.currentContainerItems();
    return Array.from({ length: 8 }, (_, index) => items[this.slotStart + index]);
  }

  visibleObject(pageIndex: number): LevelObject | undefined {
    if (pageIndex < 0 || pageIndex >= 8) return undefined;
    return this.visiblePage()[pageIndex];
  }

  pickupWorld(object: LevelObject, initialContents: readonly LevelObject[] = []): InventoryResult {
    if (this.held) return "hand-occupied";
    if (isContainer(object)) this.registerContainer(object, initialContents);
    if (this.inventoryWeightTenths + this.objectWeightTenths(object) > this.carryLimitTenths) {
      return "too-heavy";
    }
    this.held = object;
    this.syncSourceLinks();
    return "picked-up";
  }

  takeHand(): LevelObject | undefined {
    const object = this.held;
    this.held = undefined;
    if (object) object.next = 0;
    this.syncSourceLinks();
    return object;
  }

  interactVisible(pageIndex: number): InventoryResult {
    if (pageIndex < 0 || pageIndex >= 8) return "empty";
    const actualIndex = this.openContainer ? this.slotStart + pageIndex : pageIndex;
    const target = this.openContainer
      ? this.currentContainerItems()[actualIndex]
      : this.backpack[actualIndex];

    if (!this.held) {
      if (!target) return "empty";
      this.held = target;
      if (this.openContainer) this.currentContainerItems().splice(actualIndex, 1);
      else this.backpack[actualIndex] = undefined;
      this.clampScroll();
      this.syncSourceLinks();
      return "picked-up";
    }

    if (target && isContainer(target)) return this.placeInside(target);
    const parent = this.openContainer;
    if (parent && !this.containerAccepts(parent, this.held, target)) return "does-not-fit";
    if (target && canMerge(target, this.held)) {
      target.specialLink = inventoryObjectQuantity(target) + inventoryObjectQuantity(this.held);
      target.quantityFlag = true;
      this.objectRegistry?.release?.(this.held);
      this.held = undefined;
      this.syncSourceLinks();
      return "merged";
    }
    if (target && this.tryCombine(target)) {
      this.syncSourceLinks();
      return "combined";
    }

    if (parent) {
      const items = this.currentContainerItems();
      if (target) items[actualIndex] = this.held;
      else if (actualIndex <= items.length) items.splice(actualIndex, 0, this.held);
      else items.push(this.held);
    } else {
      this.backpack[actualIndex] = this.held;
    }
    this.held = target;
    this.syncSourceLinks();
    return target ? "swapped" : "placed";
  }

  interactEquipment(slot: EquipmentSlot): InventoryResult {
    const target = this.equipment[slot];
    if (!this.held) {
      if (!target) return "empty";
      this.equipment[slot] = undefined;
      this.held = target;
      this.syncSourceLinks();
      return "picked-up";
    }
    if (!this.itemFitsEquipment(this.held, slot)) return "does-not-fit";
    if (target && canMerge(target, this.held)) {
      target.specialLink = inventoryObjectQuantity(target) + inventoryObjectQuantity(this.held);
      target.quantityFlag = true;
      this.objectRegistry?.release?.(this.held);
      this.held = undefined;
      this.syncSourceLinks();
      return "merged";
    }
    if (target && this.tryCombine(target)) {
      this.syncSourceLinks();
      return "combined";
    }
    this.equipment[slot] = this.held;
    this.held = target;
    this.syncSourceLinks();
    return target ? "swapped" : "placed";
  }

  placeInside(container: LevelObject): InventoryResult {
    if (!this.held || !isContainer(container)) return "empty";
    if (!this.containerAccepts(container, this.held) || this.containsRecursively(this.held, container)) {
      return "does-not-fit";
    }
    const items = this.mutableContainerItems(container);
    const mergeTarget = items.find((item) => canMerge(item, this.held!));
    if (mergeTarget) {
      mergeTarget.specialLink = inventoryObjectQuantity(mergeTarget) + inventoryObjectQuantity(this.held);
      mergeTarget.quantityFlag = true;
      this.objectRegistry?.release?.(this.held);
      this.held = undefined;
      this.syncSourceLinks();
      return "merged";
    }
    items.push(this.held);
    this.held = undefined;
    this.syncSourceLinks();
    return "placed";
  }

  placeInParent(): InventoryResult {
    if (!this.held || !this.openContainer) return "empty";
    const parent = this.containerStack.at(-2);
    if (parent) return this.placeInside(parent);
    const emptyIndex = this.backpack.findIndex((object) => object === undefined);
    if (emptyIndex < 0) return "does-not-fit";
    this.backpack[emptyIndex] = this.held;
    this.held = undefined;
    this.syncSourceLinks();
    return "placed";
  }

  equipmentObject(slot: EquipmentSlot): LevelObject | undefined {
    return this.equipment[slot];
  }

  equipOneInFirstAvailableSlot(
    object: LevelObject,
    slots: readonly EquipmentSlot[],
  ): EquipmentSlot | undefined {
    const quantity = inventoryObjectQuantity(object);
    if (quantity === 1) {
      const currentSlot = slots.find((slot) => this.equipment[slot] === object);
      if (currentSlot) return currentSlot;
    }
    const destination = slots.find((slot) => (
      this.equipment[slot] === undefined && this.itemFitsEquipment(object, slot)
    ));
    if (!destination) return undefined;
    const removed = quantity > 1
      ? this.splitPlayerTransferQuantity(object, 1)
      : this.removeObject(object);
    if (!removed) return undefined;
    this.equipment[destination] = object;
    object.next = 0;
    this.syncSourceLinks();
    return destination;
  }

  takeVisibleQuantity(pageIndex: number, quantity: number): InventoryResult {
    if (this.held || pageIndex < 0 || pageIndex >= 8) return this.held ? "hand-occupied" : "empty";
    const object = this.visibleObject(pageIndex);
    if (!object) return "empty";
    const available = inventoryObjectQuantity(object);
    if (quantity >= available) return this.interactVisible(pageIndex);
    if (quantity < 1 || available <= 1) return "empty";
    object.specialLink = available - quantity;
    this.held = this.cloneStack(object, quantity);
    this.syncSourceLinks();
    return "picked-up";
  }

  pickupWorldQuantity(object: LevelObject, quantity: number): InventoryResult {
    if (this.held) return "hand-occupied";
    const available = inventoryObjectQuantity(object);
    if (quantity >= available) return this.pickupWorld(object);
    if (quantity < 1 || available <= 1) return "empty";
    const split = this.cloneStack(object, quantity);
    if (this.inventoryWeightTenths + this.objectWeightTenths(split) > this.carryLimitTenths) {
      return "too-heavy";
    }
    object.specialLink = available - quantity;
    this.held = split;
    this.syncSourceLinks();
    return "picked-up";
  }

  allObjects(): LevelObject[] {
    const result: LevelObject[] = [];
    const visited = new Set<LevelObject>();
    const add = (object: LevelObject | undefined): void => {
      if (!object || visited.has(object)) return;
      visited.add(object);
      result.push(object);
      for (const child of this.hiddenContents.get(object) ?? []) add(child);
      for (const child of this.contents.get(object) ?? []) add(child);
    };
    for (const object of this.backpack) add(object);
    for (const slot of EQUIPMENT_SLOTS) add(this.equipment[slot]);
    add(this.held);
    return result;
  }

  syncSourceLinks(): void {
    const objects = this.allObjects();
    for (const object of objects) object.next = 0;
    for (const [container, children] of this.contents) {
      const chain = [...(this.hiddenContents.get(container) ?? []), ...children];
      container.specialLink = chain[0]?.listIndex ?? 0;
      for (let index = 0; index < chain.length; index += 1) {
        chain[index]!.next = chain[index + 1]?.listIndex ?? 0;
      }
    }
  }

  snapshot(): InventorySnapshot {
    this.syncSourceLinks();
    const objects = this.allObjects();
    const ids = new Map(objects.map((object, index) => [object, index]));
    const equipment: Partial<Record<EquipmentSlot, number>> = {};
    for (const slot of EQUIPMENT_SLOTS) {
      const object = this.equipment[slot];
      if (object) equipment[slot] = ids.get(object)!;
    }
    const contents: Array<[number, number[]]> = [];
    for (const [container, children] of this.contents) {
      const containerId = ids.get(container);
      if (containerId === undefined) continue;
      const chain = [...(this.hiddenContents.get(container) ?? []), ...children];
      contents.push([containerId, chain.map((child) => ids.get(child)!).filter((id) => id !== undefined)]);
    }
    return {
      objects: objects.map((object) => ({
        ...object,
        mobile: object.mobile ? { ...object.mobile } : undefined,
        sourceSpell: object.sourceSpell ? { ...object.sourceSpell } : undefined,
        sourceDamageTrap: object.sourceDamageTrap ? { ...object.sourceDamageTrap } : undefined,
      })),
      backpack: this.backpack.map((object) => object ? ids.get(object)! : null),
      equipment,
      held: this.held ? ids.get(this.held)! : null,
      contents,
      openContainers: this.containerStack.map((object) => ids.get(object)!).filter((id) => id !== undefined),
      scrollOffset: this.slotStart,
    };
  }

  restore(snapshot: InventorySnapshot): void {
    for (const object of this.allObjects()) this.objectRegistry?.release?.(object);
    const objects = snapshot.objects.map((object) => ({
      ...object,
      mobile: object.mobile ? { ...object.mobile } : undefined,
      sourceSpell: object.sourceSpell ? { ...object.sourceSpell } : undefined,
      sourceDamageTrap: object.sourceDamageTrap ? { ...object.sourceDamageTrap } : undefined,
    }));
    for (const object of objects) this.objectRegistry?.register(object);
    this.backpack.fill(undefined);
    for (let index = 0; index < this.backpack.length; index += 1) {
      const id = snapshot.backpack[index];
      this.backpack[index] = id === null || id === undefined ? undefined : objects[id];
    }
    for (const slot of EQUIPMENT_SLOTS) this.equipment[slot] = undefined;
    for (const slot of EQUIPMENT_SLOTS) {
      const id = snapshot.equipment[slot];
      if (id !== undefined) this.equipment[slot] = objects[id];
    }
    this.contents.clear();
    this.hiddenContents.clear();
    for (const [containerId, childIds] of snapshot.contents) {
      const container = objects[containerId];
      if (!container) continue;
      const children = childIds.map((id) => objects[id]).filter((object) => object !== undefined);
      this.contents.set(container, children.filter((object) => !isHiddenContainerRecord(object)));
      this.hiddenContents.set(container, children.filter(isHiddenContainerRecord));
    }
    this.containerStack.splice(0, this.containerStack.length, ...snapshot.openContainers
      .map((id) => objects[id]).filter((object) => object !== undefined));
    this.held = snapshot.held === null ? undefined : objects[snapshot.held];
    this.slotStart = Math.max(0, snapshot.scrollOffset);
    this.clampScroll();
    this.syncSourceLinks();
    const minimumListIndex = objects.reduce((minimum, object) => Math.min(minimum, object.listIndex), 0);
    PlayerInventory.nextSyntheticObjectIndex = Math.min(PlayerInventory.nextSyntheticObjectIndex, minimumListIndex - 1);
  }

  clearAll(): void {
    this.restore({
      objects: [],
      backpack: new Array(this.backpack.length).fill(null),
      equipment: {},
      held: null,
      contents: [],
      openContainers: [],
      scrollOffset: 0,
    });
  }

  objectByListIndex(listIndex: number): LevelObject | undefined {
    return this.allObjects().find((object) => object.listIndex === listIndex);
  }

  addObject(object: LevelObject): InventoryResult {
    if (this.inventoryWeightTenths + this.objectWeightTenths(object) > this.carryLimitTenths) {
      return "too-heavy";
    }
    const mergeTarget = this.backpack.find((candidate) => candidate && canMerge(candidate, object));
    if (mergeTarget) {
      mergeTarget.specialLink = inventoryObjectQuantity(mergeTarget) + inventoryObjectQuantity(object);
      mergeTarget.quantityFlag = true;
      this.objectRegistry?.release?.(object);
      this.syncSourceLinks();
      return "merged";
    }
    const slot = this.backpack.findIndex((candidate) => candidate === undefined);
    if (slot < 0) return "does-not-fit";
    object.tileX = -1;
    object.tileY = -1;
    object.next = 0;
    this.backpack[slot] = object;
    this.syncSourceLinks();
    return "placed";
  }

  removeObject(object: LevelObject): boolean {
    if (this.held === object) {
      this.held = undefined;
      object.next = 0;
      this.syncSourceLinks();
      return true;
    }
    const backpackIndex = this.backpack.indexOf(object);
    if (backpackIndex >= 0) {
      this.backpack[backpackIndex] = undefined;
      object.next = 0;
      this.syncSourceLinks();
      return true;
    }
    for (const slot of EQUIPMENT_SLOTS) {
      if (this.equipment[slot] === object) {
        this.equipment[slot] = undefined;
        object.next = 0;
        this.syncSourceLinks();
        return true;
      }
    }
    for (const items of this.contents.values()) {
      const index = items.indexOf(object);
      if (index >= 0) {
        items.splice(index, 1);
        this.clampScroll();
        object.next = 0;
        this.syncSourceLinks();
        return true;
      }
    }
    for (const items of this.hiddenContents.values()) {
      const index = items.indexOf(object);
      if (index >= 0) {
        items.splice(index, 1);
        object.next = 0;
        this.syncSourceLinks();
        return true;
      }
    }
    return false;
  }

  splitPlayerTransferQuantity(object: LevelObject, quantity: number): boolean {
    const available = inventoryObjectQuantity(object);
    if (quantity <= 0 || quantity >= available || available <= 1) return false;
    const remainder = this.cloneStack(object, available - quantity);
    let replaced = false;
    if (this.held === object) {
      this.held = remainder;
      replaced = true;
    }
    const backpackIndex = this.backpack.indexOf(object);
    if (backpackIndex >= 0) {
      this.backpack[backpackIndex] = remainder;
      replaced = true;
    }
    for (const slot of EQUIPMENT_SLOTS) {
      if (this.equipment[slot] !== object) continue;
      this.equipment[slot] = remainder;
      replaced = true;
    }
    for (const items of [...this.contents.values(), ...this.hiddenContents.values()]) {
      const index = items.indexOf(object);
      if (index < 0) continue;
      items[index] = remainder;
      replaced = true;
    }
    if (!replaced) {
      this.objectRegistry?.release?.(remainder);
      return false;
    }
    object.specialLink = quantity;
    object.next = 0;
    this.syncSourceLinks();
    return true;
  }

  damageWeapon(equipmentDamage: number, random = Math.random): EquipmentDamageResult | undefined {
    const slot = this.equipment.rightHand?.itemId !== undefined && this.equipment.rightHand.itemId < 0x10
      ? "rightHand"
      : this.equipment.leftHand?.itemId !== undefined && this.equipment.leftHand.itemId < 0x10
        ? "leftHand"
        : undefined;
    if (!slot) return undefined;
    const object = this.equipment[slot];
    if (!object || [0x0a].includes(object.itemId)) return undefined;
    const durability = this.objectProperties.meleeWeapons[object.itemId]?.durability ?? 31;
    if (durability > 30) return undefined;
    const damage = Math.max(0, sourceRandomModulo(random, equipmentDamage + 1) - durability);
    return this.applyEquipmentDamage(slot, object, damage);
  }

  damageArmour(equipmentDamage: number, random = Math.random): EquipmentDamageResult | undefined {
    const candidates = EQUIPMENT_SLOTS.filter((slot) => {
      const object = this.equipment[slot];
      return object && object.itemId >= 0x20 && object.itemId < 0x40;
    });
    if (candidates.length === 0) return undefined;
    const slot = candidates[Math.min(candidates.length - 1, sourceRandomModulo(random, candidates.length))]!;
    const object = this.equipment[slot]!;
    if ([0x2f, 0x30, 0x31, 0x32, 0x37].includes(object.itemId)) return undefined;
    const durability = this.objectProperties.armour[object.itemId - 0x20]?.durability ?? 31;
    if (durability > 30) return undefined;
    return this.applyEquipmentDamage(slot, object, Math.max(0, equipmentDamage - durability));
  }

  consume(object: LevelObject): boolean {
    const quantity = inventoryObjectQuantity(object);
    if (quantity > 1) {
      object.specialLink = quantity - 1;
      return true;
    }
    if (!this.removeObject(object)) return false;
    this.objectRegistry?.release?.(object);
    return true;
  }

  get inventoryWeightTenths(): number {
    const visited = new Set<LevelObject>();
    let weight = 0;
    for (const object of this.backpack) weight += this.objectWeightTenths(object, visited);
    for (const slot of EQUIPMENT_SLOTS) weight += this.objectWeightTenths(this.equipment[slot], visited);
    return weight;
  }

  objectWeightTenths(object: LevelObject | undefined, visited = new Set<LevelObject>()): number {
    if (!object || visited.has(object)) return 0;
    visited.add(object);
    let weight = (this.commonProperties[object.itemId]?.mass ?? 0) * inventoryObjectQuantity(object);
    for (const child of this.contents.get(object) ?? []) {
      weight += this.objectWeightTenths(child, visited);
    }
    return weight;
  }

  private currentContainerItems(): LevelObject[] {
    return this.mutableContainerItems(this.openContainer!);
  }

  private mutableContainerItems(container: LevelObject): LevelObject[] {
    let items = this.contents.get(container);
    if (!items) {
      items = [];
      this.contents.set(container, items);
    }
    return items;
  }

  private containerAccepts(
    container: LevelObject,
    object: LevelObject,
    replacing?: LevelObject,
  ): boolean {
    const property = this.objectProperties.containers[container.itemId - CONTAINER_FIRST];
    if (!property || !acceptedByClass(property.acceptedObjectClass, object.itemId)) return false;
    const occupiedSlots = this.mutableContainerItems(container)
      .filter((child) => child !== replacing).length;
    if (property.sourceSlotValue >= 0 && occupiedSlots >= property.sourceSlotValue) return false;
    if (property.capacity === 0) return true;
    const visited = new Set<LevelObject>();
    let contentsWeight = 0;
    for (const child of this.mutableContainerItems(container)) {
      if (child !== replacing) contentsWeight += this.objectWeightTenths(child, visited);
    }
    return contentsWeight + this.objectWeightTenths(object, visited) <= property.capacity;
  }

  private itemFitsEquipment(object: LevelObject, slot: EquipmentSlot): boolean {
    if (["leftHand", "rightHand", "leftShoulder", "rightShoulder"].includes(slot)) return true;
    const category = object.itemId >= ARMOUR_FIRST && object.itemId <= ARMOUR_LAST
      ? this.objectProperties.armour[object.itemId - ARMOUR_FIRST]?.category ?? ArmourCategory.None
      : ArmourCategory.None;
    if (slot === "leftFinger" || slot === "rightFinger") return category === ArmourCategory.Ring;
    const categories: Partial<Record<EquipmentSlot, ArmourCategory>> = {
      legs: ArmourCategory.Leggings,
      chest: ArmourCategory.Body,
      hands: ArmourCategory.Gloves,
      feet: ArmourCategory.Boots,
      head: ArmourCategory.Hat,
    };
    return category === categories[slot];
  }

  private containsRecursively(container: LevelObject, wanted: LevelObject): boolean {
    if (container === wanted) return true;
    const visited = new Set<LevelObject>();
    const visit = (object: LevelObject): boolean => {
      if (visited.has(object)) return false;
      visited.add(object);
      for (const child of this.contents.get(object) ?? []) {
        if (child === wanted || visit(child)) return true;
      }
      return false;
    };
    return visit(container);
  }

  private clampScroll(): void {
    const count = this.openContainer ? this.currentContainerItems().length : TOP_LEVEL_SLOT_COUNT;
    const maximum = Math.max(0, Math.ceil(Math.max(0, count - 8) / 4) * 4);
    this.slotStart = Math.min(this.slotStart, maximum);
  }

  private cloneStack(object: LevelObject, quantity: number): LevelObject {
    const clone = {
      ...object,
      listIndex: this.objectRegistry?.allocate() ?? PlayerInventory.nextSyntheticObjectIndex--,
      tileX: -1,
      tileY: -1,
      next: 0,
      specialLink: quantity,
      quantityFlag: true,
    };
    this.objectRegistry?.register(clone);
    return clone;
  }

  private applyEquipmentDamage(
    slot: EquipmentSlot,
    object: LevelObject,
    damage: number,
  ): EquipmentDamageResult | undefined {
    if (damage <= 0) return undefined;
    const originalItemId = object.itemId;
    object.quality = Math.max(0, object.quality - damage);
    const destroyed = object.quality === 0;
    if (destroyed) {
      this.equipment[slot] = undefined;
      object.itemId = 0xd0;
      object.enchanted = false;
      object.specialLink = 1;
      object.quantityFlag = false;
    }
    return { object, originalItemId, damage, destroyed };
  }

  private tryCombine(target: LevelObject): boolean {
    if (!this.held) return false;
    for (const rule of this.combinationRules) {
      let mask = rule.destroyedMask;
      if (target.itemId === rule.secondItemId && this.held.itemId === rule.firstItemId) {
        mask = ((mask & 1) << 1) | ((mask & 2) >> 1);
      } else if (target.itemId !== rule.firstItemId || this.held.itemId !== rule.secondItemId) {
        continue;
      }
      if (mask === 1 || mask === 3) target.itemId = rule.resultItemId;
      if (mask === 2) this.held.itemId = rule.resultItemId;
      if (mask === 3) {
        this.objectRegistry?.release?.(this.held);
        this.held = undefined;
      }
      return mask !== 0;
    }
    return false;
  }

  private static nextSyntheticObjectIndex = -1;
}
