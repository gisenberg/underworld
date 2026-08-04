import { ConversationVm } from "./conversation-vm";
import type { LevelObject } from "./formats";
import type { ConversationRecord, GameStrings } from "./game-data";
import { sourceConversationGameTime, type PlayerStatus } from "./player";
import { inventoryObjectQuantity } from "./inventory";
import { sourceRandomModulo, type SourceRandomFunction } from "./rng";

export type ConversationSpeaker = "npc" | "player" | "narrator";
export type ConversationState = "running" | "menu" | "input" | "more" | "ended";

export interface ConversationLine {
  speaker: ConversationSpeaker;
  text: string;
}

export interface ConversationOption {
  stringIndex: number;
  value: number;
  text: string;
}

export interface ConversationStorage {
  readonly globals: Map<number, number[]>;
  readonly questFlags: Uint16Array;
  readonly trapFlags: Uint16Array;
}

export interface ConversationTradeProfile {
  threshold: number;
  patience: number;
  appraisal: number;
  level: number;
  vitality: number;
  arms: number;
  power: number;
}

export interface ConversationPlayerUpdate {
  vitality: number;
  mana: number;
  poisonStrength: number;
  foodLevel: number;
  experienceDelta: number;
}

export interface ConversationObjectPosition {
  x: number;
  y: number;
  z: number;
}

export interface ConversationServices {
  playerItems(): readonly LevelObject[];
  npcItems(npc: LevelObject): LevelObject[];
  npcItemsChanged?(npc: LevelObject): void;
  objectByIndex?(listIndex: number): LevelObject | undefined;
  floorHeightAtTile?(tileX: number, tileY: number): number | undefined;
  objectPositionChanged?(object: LevelObject, previous: ConversationObjectPosition): void;
  addPlayerItem(object: LevelObject): boolean;
  removePlayerItem(object: LevelObject): boolean;
  splitPlayerItemForTransfer?(object: LevelObject, quantity: number): boolean;
  takeNpcItemToHand?(object: LevelObject): "picked-up" | "hand-occupied" | "too-heavy";
  createNpcItem(
    npc: LevelObject,
    itemId: number,
    options?: { quality?: number; merge?: boolean },
  ): LevelObject;
  deleteNpcItem?(npc: LevelObject, object: LevelObject): void;
  placeNpcItem(npc: LevelObject, object: LevelObject, tileX: number, tileY: number): boolean;
  gronkDoor(action: number, tileY: number, tileX: number): number;
  removeTalker(npc: LevelObject): void;
  setRaceAttitude(npc: LevelObject, radius: number, attitude: number, race: number): void;
  setAttitude(attitude: number, whoAmI: number): void;
  setPlayerSkill?(skill: number, value: number): number;
  objectValue?(object: LevelObject): number;
  objectRenderType?(object: LevelObject): number;
  identifyObject?(object: LevelObject, loreCheck: number): string;
  gameVariable?(index: number): number;
  setGameVariable?(index: number, value: number): void;
  questVariable?(index: number): number;
  setQuestVariable?(index: number, value: number): void;
  tradeProfile?(npc: LevelObject): ConversationTradeProfile;
  weaponDrawn?(): number;
  commitPlayerUpdate?(update: ConversationPlayerUpdate): void;
  transcriptLineCount?(text: string): number;
  schedulePause?(milliseconds: number, resume: () => void): void;
  printMessage?(text: string): void;
  random?(): number;
  reseedRandom?(seed: number): void;
}

export function createConversationStorage(): ConversationStorage {
  return {
    globals: new Map<number, number[]>(),
    questFlags: new Uint16Array(256),
    trapFlags: new Uint16Array(512),
  };
}

export function sourceConversationTrapValue(storage: ConversationStorage, selector: number): number {
  if (!Number.isInteger(selector) || selector < 0 || selector >= storage.trapFlags.length) return 0;
  return storage.trapFlags[selector] ?? 0;
}

export function sourceSetConversationTrapValue(
  storage: ConversationStorage,
  selector: number,
  value: number,
): void {
  if (!Number.isInteger(selector) || selector < 0 || selector >= storage.trapFlags.length) return;
  if (value >= 0 && value <= 0x3f) storage.trapFlags[selector] = value;
}

export function sourceConversationRandom(
  maximum: number,
  random: () => number = Math.random,
): number {
  const limit = Math.max(1, Math.floor(maximum));
  return 1 + sourceRandomModulo(random, limit);
}

export function sourceBarterTotal(
  objects: readonly (LevelObject | undefined)[],
  itemId: number,
): { listIndices: number[]; totalQuantity: number } {
  const matching = objects.filter((object): object is LevelObject => object?.itemId === itemId);
  return {
    listIndices: matching.map((object) => object.listIndex),
    totalQuantity: matching.reduce((sum, object) => sum + inventoryObjectQuantity(object), 0),
  };
}

export function sourceConversationGiveSelection(
  requestedListIndices: readonly number[],
  selected: readonly LevelObject[],
): LevelObject[] | undefined {
  const used = new Set<number>();
  const matched: LevelObject[] = [];
  for (const listIndex of requestedListIndices) {
    const selectedIndex = selected.findIndex((object, index) =>
      !used.has(index) && object.listIndex === listIndex
    );
    if (selectedIndex < 0) return undefined;
    used.add(selectedIndex);
    matched.push(selected[selectedIndex]!);
  }
  return matched;
}

export function sourceConversationContains(haystack: string, needle: string): boolean {
  const sourceLowercase = (text: string): string => {
    let result = "";
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      result += String.fromCharCode(code >= 0x41 && code <= 0x5a ? code + 0x20 : code);
    }
    return result;
  };
  const sourceBoundary = (character: string | undefined): boolean => {
    if (character === undefined) return true;
    const code = character.charCodeAt(0);
    return code >= 0x09 && code <= 0x0d
      || code === 0x20
      || code >= 0x21 && code <= 0x2f
      || code >= 0x3a && code <= 0x40
      || code >= 0x5b && code <= 0x60
      || code >= 0x7b && code <= 0x7e;
  };
  const normalizedHaystack = sourceLowercase(haystack);
  const normalizedNeedle = sourceLowercase(needle);
  if (normalizedNeedle.length === 0) return false;
  let offset = 0;
  while (offset <= normalizedHaystack.length) {
    const found = normalizedHaystack.indexOf(normalizedNeedle, offset);
    if (found < 0) return false;
    const before = found === 0 ? undefined : normalizedHaystack[found - 1];
    const afterIndex = found + normalizedNeedle.length;
    const after = afterIndex >= normalizedHaystack.length ? undefined : normalizedHaystack[afterIndex];
    if (sourceBoundary(before) && sourceBoundary(after)) return true;
    offset = found + normalizedNeedle.length;
  }
  return false;
}

export function sourceTradeJudgement(
  playerValue: number,
  npcValue: number,
  appraiseSkill: number,
): { evaluation: number; certaintyString: number; evaluationString: number } {
  const evaluation = npcValue === 0
    ? 100
    : Math.trunc((playerValue - npcValue) * 100 / npcValue);
  const certainty = Math.max(0, Math.min(4, Math.floor(appraiseSkill / 6)));
  const evaluationBand = evaluation > 50 ? 0
    : evaluation > 35 ? 1
      : evaluation > 25 ? 2
        : evaluation > 10 ? 3
          : evaluation > -10 ? 4
            : evaluation > -25 ? 5
              : evaluation > -35 ? 6
                : evaluation > -50 ? 7
                  : 8;
  return {
    evaluation,
    certaintyString: 3 + certainty,
    evaluationString: 8 + evaluationBand,
  };
}

export interface SourceConversationTradeState {
  seed: number;
  threshold: number;
  patience: number;
  appraisalAccuracy: number;
}

function sourceConversationRngNext(seed: number, maximum: number): { seed: number; value: number } {
  const nextSeed = (Math.imul(seed >>> 0, 0x015a4e35) + 1) >>> 0;
  const sourceRandom = nextSeed >>> 16 & 0x7fff;
  return {
    seed: nextSeed,
    value: maximum > 0 ? Math.floor(sourceRandom * maximum / 0x8000) : 0,
  };
}

function sourceConversationRandomOffset(
  seed: number,
  baseValue: number,
  lowerPercent: number,
  upperPercent: number,
): { seed: number; value: number } {
  const result = sourceConversationRngNext(seed, upperPercent - lowerPercent);
  return {
    seed: result.seed,
    value: baseValue + Math.trunc(baseValue * (lowerPercent + result.value) / 100),
  };
}

export function sourceConversationTradeState(
  npcListIndex: number,
  profile: Pick<ConversationTradeProfile, "threshold" | "patience" | "appraisal">,
): SourceConversationTradeState {
  const threshold = sourceConversationRandomOffset(
    npcListIndex,
    profile.threshold * 6,
    -25,
    25,
  );
  const patience = sourceConversationRandomOffset(threshold.seed, profile.patience, -20, 100);
  const appraisal = sourceConversationRandomOffset(
    patience.seed,
    (15 - profile.appraisal) * 6,
    -25,
    50,
  );
  return {
    seed: appraisal.seed,
    threshold: threshold.value,
    patience: patience.value,
    appraisalAccuracy: appraisal.value,
  };
}

export function sourceConversationAppraisedValue(
  objectListIndex: number,
  value: number,
  errorPercent: number,
): number {
  return sourceConversationRandomOffset(
    objectListIndex,
    value,
    -errorPercent,
    errorPercent,
  ).value;
}

export function sourceConversationItemTradeValue(
  object: Pick<LevelObject, "quantityFlag" | "specialLink" | "quality">,
  monetaryValue: number,
  liked: boolean,
): number {
  const signedWord = (value: number): number => {
    const normalized = value & 0xffff;
    return normalized < 0x8000 ? normalized : normalized - 0x10000;
  };
  let value = signedWord(monetaryValue);
  if (liked) value = signedWord(value * 3) >> 1;
  const quantity = object.quantityFlag && (object.specialLink & 0x200) === 0
    ? object.specialLink
    : 1;
  value = signedWord(value * quantity);
  if (value <= 0) return value;
  if (object.quality <= 0) return 0;
  value = signedWord(value * object.quality) >> 6;
  return value === 0 ? 1 : value;
}

export function sourceConversationTradePreference(
  itemId: number,
  likes: readonly number[],
  dislikes: readonly number[],
): -1 | 0 | 1 {
  let preference: -1 | 0 | 1 = 0;
  for (const selector of likes) {
    if (selector < 1000 && selector === itemId) return 1;
    if (selector >= 1000 && selector - 1000 === itemId >> 4) preference = 1;
  }
  for (const selector of dislikes) {
    if (selector < 1000 && selector === itemId) return -1;
    if (selector >= 1000 && selector - 1000 === itemId >> 4) preference = -1;
  }
  return preference;
}

export type SourceTradeOfferResponse = "accept" | "bad" | "insult" | "none" | "tired" | "no-items";

export function sourceTradeOffer(
  playerValue: number,
  npcValue: number,
  threshold: number,
  patience: number,
  previousEvaluation: number,
  hasPlayerItems = true,
  hasNpcItems = true,
): {
  accepted: boolean;
  response: SourceTradeOfferResponse;
  evaluation: number;
  patience: number;
  previousEvaluation: number;
} {
  if (patience < 0) {
    return {
      accepted: false,
      response: "tired",
      evaluation: previousEvaluation,
      patience,
      previousEvaluation,
    };
  }
  if (!hasPlayerItems || !hasNpcItems) {
    return {
      accepted: false,
      response: "no-items",
      evaluation: previousEvaluation,
      patience,
      previousEvaluation,
    };
  }
  const evaluation = npcValue <= 0
    ? 100
    : Math.trunc((playerValue - npcValue) * 100 / npcValue);
  if (evaluation >= threshold) {
    return {
      accepted: true,
      response: "accept",
      evaluation,
      patience,
      previousEvaluation,
    };
  }

  let response: SourceTradeOfferResponse = "none";
  let patienceCost = 0;
  if (previousEvaluation !== 0) {
    if (evaluation >= previousEvaluation) {
      const priorGapTimesThreeHalves = Math.trunc((threshold - previousEvaluation) * 3 / 2);
      if (priorGapTimesThreeHalves > threshold - evaluation) {
        response = "bad";
        patienceCost = 1;
      }
    } else {
      response = "insult";
      patienceCost = 2;
    }
  } else if (evaluation * 2 < threshold) {
    response = "bad";
    patienceCost = 1;
  } else if (evaluation >= previousEvaluation) {
    const priorGapTimesThreeHalves = Math.trunc((threshold - previousEvaluation) * 3 / 2);
    if (priorGapTimesThreeHalves > threshold - evaluation) {
      response = "bad";
      patienceCost = 1;
    }
  } else {
    response = "insult";
    patienceCost = 2;
  }
  return {
    accepted: false,
    response,
    evaluation,
    patience: patience - patienceCost,
    previousEvaluation: evaluation,
  };
}

export function sourcePlayerDemandScore(
  vitality: number,
  maximumVitality: number,
  level: number,
  weaponDrawn: number,
  charm: number,
): number {
  let score = 1;
  if (maximumVitality > 0) {
    score = 2 - Math.trunc(((maximumVitality - vitality) << 1) / maximumVitality);
  }
  return score + level + weaponDrawn + Math.trunc(charm / 6);
}

export function sourceNpcDemandScore(
  selectedValue: number,
  vitality: number,
  hitPoints: number,
  level: number,
  hunger: number,
  attitude: number,
): number {
  let healthScore = 1;
  if (vitality > 0) healthScore = 2 - Math.trunc(((vitality - hitPoints) << 1) / vitality);
  const disposition = (hunger & 0x40) !== 0 ? -1 : attitude < 2 ? 1 : 0;
  return Math.trunc(selectedValue / 10) + level + disposition + healthScore;
}

export function sourceIncreasedSkillValue(
  skill: number,
  current: number,
  strength: number,
  dexterity: number,
  intelligence: number,
  randomIndex: (maximum: number) => number,
): number {
  const governingAttribute = skill < 7 ? 0 : skill < 10 ? 2 : 1;
  const attribute = governingAttribute === 0 ? strength
    : governingAttribute === 1 ? dexterity
      : intelligence;
  if (attribute * 2 < current || current >= 30) return current;
  let next = current + 1;
  if (governingAttribute !== 0) {
    if (Math.trunc(attribute / 2) > next) next += 1;
    const randomRange = governingAttribute === 1 ? 0x28 : 0x0a;
    if (next < attribute && randomIndex(randomRange) < attribute - next) next += 1;
  }
  return next;
}

function word(value: number): number {
  return value & 0xffff;
}

export class ConversationSession {
  readonly lines: ConversationLine[] = [];
  readonly options: ConversationOption[] = [];
  readonly unsupportedImports = new Set<string>();
  readonly vm: ConversationVm;
  readonly playerTrade: Array<LevelObject | undefined> = new Array(4);
  readonly playerTradeSelected: boolean[] = new Array(4).fill(false);
  readonly npcTrade: Array<LevelObject | undefined> = new Array(4);
  readonly npcTradeSelected: boolean[] = new Array(4).fill(false);
  state: ConversationState = "running";
  transcriptPage = 0;
  private readonly localStrings: string[];
  private transcriptLineCount = 0;
  private likedItemSelectors: number[] = [];
  private dislikedItemSelectors: number[] = [];
  private tradeThreshold: number;
  private tradePatience: number;
  private tradeAppraisalAccuracy: number;
  private previousTradeEvaluation = 0;
  private playerExperienceDelta = 0;
  private readonly conversationSkills: number[];
  private barterExchangeComplete = false;

  constructor(
    readonly slot: number,
    record: ConversationRecord,
    private readonly strings: GameStrings,
    readonly npc: LevelObject,
    private readonly player: PlayerStatus,
    private readonly storage: ConversationStorage,
    private readonly dungeonLevel: number,
    private readonly services?: ConversationServices,
  ) {
    this.localStrings = [...strings.getBlock(record.stringBlock)];
    this.conversationSkills = [...player.skills];
    const profile = services?.tradeProfile?.(npc) ?? {
      threshold: 0,
      patience: 0,
      appraisal: 0,
      level: npc.mobile?.level ?? 0,
      vitality: npc.mobile?.hitPoints ?? 0,
      arms: 0,
      power: 0,
    };
    const tradeState = sourceConversationTradeState(npc.listIndex, profile);
    services?.reseedRandom?.(Math.floor(Date.now() / 1000));
    const appraiseSkill = this.conversationSkills[18] ?? 0;
    this.tradeThreshold = tradeState.threshold - appraiseSkill * 2;
    this.tradePatience = tradeState.patience + Math.trunc(appraiseSkill / 2);
    this.tradeAppraisalAccuracy = Math.max(
      1,
      tradeState.appraisalAccuracy - Math.trunc(appraiseSkill / 6),
    );
    const globals = storage.globals.get(slot) ?? new Array(record.memorySlotCount).fill(0);
    this.vm = new ConversationVm(record, {
      say: (stringIndex, vm) => this.appendLine("npc", stringIndex, vm),
      call: (name, vm) => this.call(name, vm),
      getVariable: (name) => this.getVariable(name),
      setVariable: (name, value) => this.setVariable(name, value),
    }, globals);
  }

  start(): void {
    this.run();
  }

  choose(optionIndex: number): boolean {
    if (this.state !== "menu" || optionIndex < 0 || optionIndex >= this.options.length) return false;
    const option = this.options[optionIndex]!;
    this.appendText("player", option.text);
    this.options.splice(0);
    this.vm.setResult(option.value);
    if ((this.state as ConversationState) === "more") return true;
    this.state = "running";
    this.vm.resume();
    this.run();
    return true;
  }

  submit(text: string): boolean {
    if (this.state !== "input") return false;
    const stringIndex = this.localStrings.length;
    const submitted = text.toUpperCase();
    this.localStrings.push(submitted);
    this.appendText("player", submitted);
    this.vm.setResult(stringIndex);
    if ((this.state as ConversationState) === "more") return true;
    this.state = "running";
    this.vm.resume();
    this.run();
    return true;
  }

  continueMore(): boolean {
    if (this.state !== "more") return false;
    this.transcriptPage += 1;
    if (this.transcriptLineCount > (this.transcriptPage + 1) * 13) return true;
    this.state = "running";
    this.vm.resume();
    this.run();
    return true;
  }

  togglePlayerTradeSlot(slot: number): boolean {
    if (slot < 0 || slot >= this.playerTrade.length || !this.playerTrade[slot]) return false;
    this.playerTradeSelected[slot] = !this.playerTradeSelected[slot];
    return true;
  }

  toggleNpcTradeSlot(slot: number): boolean {
    if (slot < 0 || slot >= this.npcTrade.length || !this.npcTrade[slot]) return false;
    this.npcTradeSelected[slot] = !this.npcTradeSelected[slot];
    return true;
  }

  tradeSlotObject(side: "player" | "npc", slot: number): LevelObject | undefined {
    if (slot < 0 || slot >= 4) return undefined;
    if (side === "npc" && !this.barterExchangeComplete) return undefined;
    return side === "player" ? this.playerTrade[slot] : this.npcTrade[slot];
  }

  takeTradeSlot(side: "player" | "npc", slot: number): LevelObject | undefined {
    const object = this.tradeSlotObject(side, slot);
    if (!object) return undefined;
    if (side === "player") {
      this.playerTrade[slot] = undefined;
      this.playerTradeSelected[slot] = false;
    } else {
      this.npcTrade[slot] = undefined;
      this.npcTradeSelected[slot] = false;
    }
    return object;
  }

  placePlayerTradeObject(
    slot: number,
    object: LevelObject,
  ): { placed: boolean; displaced?: LevelObject; merged?: LevelObject } {
    if (slot < 0 || slot >= this.playerTrade.length) return { placed: false };
    const target = this.playerTrade[slot];
    if (!target) {
      this.playerTrade[slot] = object;
      this.playerTradeSelected[slot] = true;
      return { placed: true };
    }
    if (
      target.quantityFlag && object.quantityFlag &&
      (target.specialLink & 0x200) === 0 && (object.specialLink & 0x200) === 0 &&
      target.itemId === object.itemId && target.specialLink + object.specialLink < 999
    ) {
      target.specialLink += object.specialLink;
      this.playerTradeSelected[slot] = true;
      return { placed: true, merged: object };
    }
    this.playerTrade[slot] = object;
    this.playerTradeSelected[slot] = true;
    return { placed: true, displaced: target };
  }

  closeBarter(): void {
    this.endBarter();
  }

  finish(): void {
    this.storage.globals.set(this.slot, this.vm.globals());
    if (this.npc.mobile) this.npc.mobile.talkedTo = true;
    this.services?.commitPlayerUpdate?.({
      vitality: this.player.vitality,
      mana: this.player.mana,
      poisonStrength: this.player.poisonStrength ?? (this.player.poisoned ? 1 : 0),
      foodLevel: this.player.foodLevel ?? 0,
      experienceDelta: this.playerExperienceDelta,
    });
    this.state = "ended";
  }

  localString(index: number): string {
    if (index > 0x1ff) return this.strings.get(index >> 9, index & 0x1ff);
    return this.localStrings[index] ?? "";
  }

  private allocateString(text: string): number {
    const index = this.localStrings.length;
    this.localStrings.push(text);
    return index;
  }

  private run(): void {
    const result = this.vm.run();
    if (result.finished) this.finish();
  }

  private appendLine(speaker: ConversationSpeaker, stringIndex: number, vm?: ConversationVm): void {
    const text = this.vm.replacePlaceholders(this.localString(stringIndex), (index) => this.localString(index));
    this.appendText(speaker, text.trimEnd(), vm);
  }

  private appendText(speaker: ConversationSpeaker, text: string, vm?: ConversationVm): void {
    this.lines.push({ speaker, text });
    this.transcriptLineCount += Math.max(1, this.services?.transcriptLineCount?.(text) ?? 1);
    if (this.transcriptLineCount > (this.transcriptPage + 1) * 13) {
      this.state = "more";
      vm?.suspend();
    }
  }

  private readTerminatedArray(address: number): number[] {
    const values: number[] = [];
    for (let index = 0; index < 1024; index += 1) {
      const value = this.vm.readMemory(address + index);
      if (value === 0) return values;
      values.push(value);
    }
    throw new Error("Conversation array has no terminator");
  }

  private readTerminatedList(address: number, terminator: number): number[] {
    const values: number[] = [];
    for (let index = 0; index < 1024; index += 1) {
      const value = this.vm.readMemory(address + index);
      if (word(value) === word(terminator)) return values;
      values.push(value);
    }
    throw new Error("Conversation list has no terminator");
  }

  private matchesItem(object: LevelObject, selector: number): boolean {
    if (selector < 1000) return object.itemId === selector;
    const first = (selector - 1000) * 16;
    return object.itemId >= first && object.itemId < first + 16;
  }

  private findObject(listIndex: number): LevelObject | undefined {
    const indexed = this.services?.objectByIndex?.(listIndex);
    if (indexed) return indexed;
    return [...(this.services?.playerItems() ?? []), ...(this.services?.npcItems(this.npc) ?? [])]
      .find((object) => object.listIndex === listIndex);
  }

  private tradeValue(object: LevelObject): number {
    const baseValue = this.services?.objectValue?.(object) ?? 0;
    const preference = sourceConversationTradePreference(
      object.itemId,
      this.likedItemSelectors,
      this.dislikedItemSelectors,
    );
    if (preference < 0) return 0;
    const value = sourceConversationItemTradeValue(object, baseValue, preference > 0);
    return sourceConversationAppraisedValue(
      object.listIndex,
      value,
      this.tradeAppraisalAccuracy,
    );
  }

  private appraisalTradeValue(object: LevelObject): number {
    const baseValue = this.services?.objectValue?.(object) ?? 1;
    const value = sourceConversationItemTradeValue(object, baseValue, false);
    const errorPercent = 50 - Math.trunc((this.conversationSkills[18] ?? 0) * 45 / 30);
    return sourceConversationAppraisedValue(object.listIndex, value, errorPercent);
  }

  private stringsName(itemId: number): string {
    return this.strings.get(4, itemId).split("&", 1)[0]!.replaceAll("_", " ").trim();
  }

  private transferNpcObjectToPlayer(object: LevelObject): boolean {
    if (!this.services?.addPlayerItem(object)) return false;
    const inventory = this.services.npcItems(this.npc);
    const index = inventory.indexOf(object);
    if (index >= 0) inventory.splice(index, 1);
    this.services!.npcItemsChanged?.(this.npc);
    const tradeIndex = this.npcTrade.indexOf(object);
    if (tradeIndex >= 0) {
      this.npcTrade[tradeIndex] = undefined;
      this.npcTradeSelected[tradeIndex] = false;
    }
    return true;
  }

  private transferPlayerObjectToNpc(object: LevelObject): boolean {
    const tradeIndex = this.playerTrade.indexOf(object);
    if (tradeIndex < 0 && !this.services?.removePlayerItem(object)) return false;
    const inventory = this.services!.npcItems(this.npc);
    const coinTarget = object.itemId === 0xa1
      ? inventory.find((candidate) => (
        candidate.quantityFlag && object.quantityFlag &&
        (candidate.specialLink & 0x200) === 0 && (object.specialLink & 0x200) === 0 &&
        candidate.itemId === object.itemId && candidate.specialLink + object.specialLink < 999
      ))
      : undefined;
    if (coinTarget) {
      coinTarget.specialLink += object.specialLink;
      this.services!.deleteNpcItem?.(this.npc, object);
    } else {
      inventory.push(object);
    }
    this.services!.npcItemsChanged?.(this.npc);
    if (tradeIndex >= 0) {
      this.playerTrade[tradeIndex] = undefined;
      this.playerTradeSelected[tradeIndex] = false;
    }
    return true;
  }

  private takeNpcObject(object: LevelObject): number {
    const handResult = this.services?.takeNpcItemToHand?.(object);
    if (handResult === undefined) return this.transferNpcObjectToPlayer(object) ? 1 : 0;
    if (handResult === "hand-occupied") return 0;
    const inventory = this.services!.npcItems(this.npc);
    const inventoryIndex = inventory.indexOf(object);
    if (inventoryIndex >= 0) inventory.splice(inventoryIndex, 1);
    this.services!.npcItemsChanged?.(this.npc);
    if (handResult === "picked-up") return 1;
    const tradeIndex = this.playerTrade.findIndex((candidate) => candidate === undefined);
    if (tradeIndex >= 0) {
      this.playerTrade[tradeIndex] = object;
      this.playerTradeSelected[tradeIndex] = true;
      return 1;
    }
    return this.services!.placeNpcItem(
      this.npc,
      object,
      this.npc.tileX,
      this.npc.tileY,
    ) ? 2 : 3;
  }

  private selectedPlayerTradeItems(): LevelObject[] {
    return this.playerTrade.filter((object, index): object is LevelObject => (
      Boolean(object) && this.playerTradeSelected[index] === true
    ));
  }

  private restoreNpcTrade(preserveSelected: boolean): void {
    const inventory = this.services?.npcItems(this.npc);
    if (!inventory) return;
    for (let index = 0; index < this.npcTrade.length; index += 1) {
      const object = this.npcTrade[index];
      if (!object || (preserveSelected && this.npcTradeSelected[index])) continue;
      if (!inventory.includes(object)) inventory.push(object);
      this.npcTrade[index] = undefined;
      this.npcTradeSelected[index] = false;
    }
    this.services?.npcItemsChanged?.(this.npc);
  }

  private acceptBarter(transferPlayerItems: boolean): void {
    this.restoreNpcTrade(true);
    if (transferPlayerItems) {
      for (const object of this.selectedPlayerTradeItems()) this.transferPlayerObjectToNpc(object);
    }
    this.barterExchangeComplete = true;
  }

  private endBarter(): void {
    if (!this.services) return;
    for (let index = 0; index < this.playerTrade.length; index += 1) {
      const object = this.playerTrade[index];
      if (!object) continue;
      const placed = this.services.placeNpcItem(this.npc, object, -1, 0);
      if (!placed && !this.services.addPlayerItem(object)) continue;
      this.playerTrade[index] = undefined;
      this.playerTradeSelected[index] = false;
    }
    const inventory = this.services.npcItems(this.npc);
    for (let index = 0; index < this.npcTrade.length; index += 1) {
      const object = this.npcTrade[index];
      if (!object) continue;
      const placed = this.services.placeNpcItem(this.npc, object, this.npc.tileX, this.npc.tileY);
      if (!placed) {
        if (!inventory.includes(object)) inventory.push(object);
        this.services.npcItemsChanged?.(this.npc);
      }
      this.npcTrade[index] = undefined;
      this.npcTradeSelected[index] = false;
    }
    this.barterExchangeComplete = false;
  }

  private call(name: string, vm: ConversationVm): number {
    const argument = (index: number): number => vm.importedArgument(index);
    const pointer = (index: number): number => vm.importedArgument(index, false);
    const expandedString = (index: number): string => vm.replacePlaceholders(
      this.localString(index),
      (stringIndex) => this.localString(stringIndex),
    );
    switch (name) {
      case "babl_menu": {
        const stringIndices = this.readTerminatedArray(pointer(0));
        this.setMenu(stringIndices, stringIndices.map((_value, index) => index + 1));
        vm.suspend();
        return 0xffff;
      }
      case "babl_fmenu": {
        const stringIndices = this.readTerminatedArray(pointer(0));
        const flagsAddress = pointer(1);
        const shown = stringIndices.filter((_value, index) => vm.readMemory(flagsAddress + index) !== 0);
        this.setMenu(shown, shown);
        vm.suspend();
        return 0xffff;
      }
      case "babl_ask":
        this.options.splice(0);
        this.state = "input";
        vm.suspend();
        return 0xffff;
      case "print": {
        const text = expandedString(argument(0)).trimEnd();
        if (this.services?.printMessage) this.services.printMessage(text);
        else this.appendText("narrator", text, vm);
        return 0xffff;
      }
      case "compare":
        return expandedString(argument(0)).toLocaleLowerCase() ===
          expandedString(argument(1)).toLocaleLowerCase() ? 1 : 0;
      case "contains":
        return sourceConversationContains(
          expandedString(argument(0)),
          expandedString(argument(1)),
        ) ? 1 : 0;
      case "plural":
        return argument(2) <= 1 ? argument(1) : argument(0);
      case "append":
        return this.allocateString(this.localString(argument(1)) + this.localString(argument(0)));
      case "copy":
        return this.allocateString(this.localString(argument(0)));
      case "find": {
        const target = argument(0);
        const length = argument(1);
        const address = pointer(2);
        for (let index = 0; index < length; index += 1) {
          if (vm.readMemory(address + index) === target) return index + 1;
        }
        return 0;
      }
      case "length":
        return this.localString(argument(0)).length;
      case "val": {
        const value = Number.parseInt(this.localString(argument(0)), 10);
        return Number.isFinite(value) ? word(value) : 0;
      }
      case "say":
        this.appendLine("npc", argument(0), vm);
        return 0xffff;
      case "respond":
        this.appendLine("player", argument(0), vm);
        return 0xffff;
      case "get_quest":
      {
        const quest = Math.min(36, argument(0));
        if (quest < 32) this.storage.questFlags[quest] = this.services?.questVariable?.(quest) ??
          this.storage.questFlags[quest] ?? 0;
        return this.storage.questFlags[quest] ?? 0;
      }
      case "set_quest": {
        const quest = argument(1);
        if (quest < 0 || quest >= 36) return 0xffff;
        const value = quest <= 31 ? argument(0) & 1 : argument(0) & 0xff;
        this.storage.questFlags[quest] = value;
        if (quest <= 31) this.services?.setQuestVariable?.(quest, value);
        return 0xffff;
      }
      case "random":
        return sourceConversationRandom(
          argument(0),
          (this.services?.random ?? Math.random) as SourceRandomFunction,
        );
      case "sex":
        return argument((this.player.gender ?? 0) === 0 ? 1 : 0);
      case "x_skills": {
        const mode = argument(0);
        const skill = argument(1);
        const current = this.conversationSkills[skill] ?? 0;
        let next = current;
        if (mode === 10000) {
          next = sourceIncreasedSkillValue(
            skill,
            current,
            this.player.strength,
            this.player.dexterity,
            this.player.intelligence,
            (maximum) => sourceRandomModulo(
              (this.services?.random ?? Math.random) as SourceRandomFunction,
              Math.max(1, maximum),
            ),
          );
        } else if (mode >= 0 && mode <= 30) next = mode;
        if (next !== current) {
          this.conversationSkills[skill] = this.services?.setPlayerSkill?.(skill, next) ?? next;
        }
        return this.conversationSkills[skill] ?? current;
      }
      case "x_traps": {
        const requested = argument(0);
        const selector = argument(1);
        const signedRequest = requested < 0x8000 ? requested : requested - 0x10000;
        if (selector >= 0 && selector < this.storage.trapFlags.length) {
          this.storage.trapFlags[selector] = this.services?.gameVariable?.(selector) ??
            this.storage.trapFlags[selector] ?? 0;
        }
        if (signedRequest >= 0 && signedRequest <= 0x3f) {
          sourceSetConversationTrapValue(this.storage, selector, requested);
          this.services?.setGameVariable?.(
            selector,
            sourceConversationTrapValue(this.storage, selector),
          );
        }
        return sourceConversationTrapValue(this.storage, selector);
      }
      case "show_inv": {
        const selected = this.selectedPlayerTradeItems();
        for (let slot = 0; slot < this.playerTrade.length; slot += 1) {
          const object = selected[slot];
          vm.writeMemory(pointer(0) + slot, object?.listIndex ?? 0);
          vm.writeMemory(pointer(1) + slot, object?.itemId ?? 0);
        }
        return selected.length;
      }
      case "give_to_npc": {
        const start = pointer(0);
        const count = argument(1);
        const requested = Array.from(
          { length: Math.max(0, count) },
          (_value, index) => vm.readMemory(start + index),
        );
        const selected = this.selectedPlayerTradeItems();
        if (selected.length < count) return 0;
        const matched = sourceConversationGiveSelection(requested, selected);
        if (!matched) return 0;
        for (const object of matched) this.transferPlayerObjectToNpc(object);
        return 1;
      }
      case "give_ptr_npc": {
        const objectIndex = argument(1);
        const quantity = argument(0);
        const selected = this.playerTrade.find((candidate, index) => (
          this.playerTradeSelected[index] && candidate?.listIndex === objectIndex
        ));
        if (selected) return this.transferPlayerObjectToNpc(selected) ? 1 : 0;
        const object = this.services?.playerItems().find((candidate) => candidate.listIndex === objectIndex);
        if (!object) return 0;
        const available = inventoryObjectQuantity(object);
        if (quantity <= 0 || quantity >= available || available <= 1) {
          return this.transferPlayerObjectToNpc(object) ? 1 : 0;
        }
        if (this.services?.splitPlayerItemForTransfer?.(object, quantity)) {
          this.services.npcItems(this.npc).push(object);
          this.services.npcItemsChanged?.(this.npc);
          const tradeIndex = this.playerTrade.indexOf(object);
          if (tradeIndex >= 0) {
            this.playerTrade[tradeIndex] = undefined;
            this.playerTradeSelected[tradeIndex] = false;
          }
          return 1;
        }
        const split = this.services?.createNpcItem(this.npc, object.itemId);
        if (!split) return 0;
        split.flags = object.flags;
        split.enchanted = object.enchanted;
        split.doorDirection = object.doorDirection;
        split.heading = object.heading;
        split.owner = object.owner;
        split.quality = object.quality;
        split.hidden = object.hidden;
        split.quantityFlag = true;
        split.specialLink = quantity;
        object.specialLink = available - quantity;
        return 1;
      }
      case "take_from_npc": {
        const selector = argument(0);
        const object = this.services?.npcItems(this.npc).find((candidate) => this.matchesItem(candidate, selector));
        return object ? this.takeNpcObject(object) : 0;
      }
      case "take_id_from_npc": {
        const object = this.services?.npcItems(this.npc).find((candidate) => candidate.listIndex === argument(0));
        return object ? this.takeNpcObject(object) : 0;
      }
      case "take_from_npc_inv": {
        return this.services?.npcItems(this.npc)[Math.max(0, argument(0))]?.listIndex ?? 0;
      }
      case "find_inv": {
        const inventory = argument(0) === 0
          ? this.services?.npcItems(this.npc) ?? []
          : this.services?.playerItems() ?? [];
        return inventory.find((object) => this.matchesItem(object, argument(1)))?.listIndex ?? 0;
      }
      case "find_barter":
        return this.selectedPlayerTradeItems()
          .find((object) => this.matchesItem(object, argument(0)))?.listIndex ?? 0;
      case "find_barter_total": {
        const itemId = argument(3);
        const total = sourceBarterTotal(this.selectedPlayerTradeItems(), itemId);
        vm.writeMemory(pointer(0), total.listIndices.length);
        vm.writeMemory(pointer(2), total.totalQuantity);
        total.listIndices.forEach((listIndex, index) => vm.writeMemory(pointer(1) + index, listIndex));
        return total.totalQuantity === 0 ? 0 : 1;
      }
      case "identify_inv": {
        const object = this.findObject(argument(3));
        if (!object) return 0;
        const name = this.services?.identifyObject?.(object, argument(0)) ?? this.stringsName(object.itemId);
        vm.writeMemory(pointer(1), this.allocateString(name));
        return this.tradeValue(object);
      }
      case "count_inv": {
        const listIndex = argument(0);
        const object = this.findObject(listIndex);
        return object ? inventoryObjectQuantity(object) : 0;
      }
      case "setup_to_barter": {
        const items = this.services?.npcItems(this.npc) ?? [];
        this.restoreNpcTrade(false);
        this.npcTrade.fill(undefined);
        this.npcTradeSelected.fill(false);
        this.barterExchangeComplete = false;
        let skippedPrimaryWeapon = false;
        let slotIndex = 0;
        let largeLootList = false;
        const displaced: LevelObject[] = [];
        for (let objectIndex = 0; objectIndex < items.length && objectIndex < 41; objectIndex += 1) {
          const object = items[objectIndex]!;
          let skip = false;
          if (!skippedPrimaryWeapon && (object.itemId & 0x30) === 0) {
            skippedPrimaryWeapon = true;
            skip = true;
          }
          if ((this.services?.objectValue?.(object) ?? 0) === 0) skip = true;
          if (
            largeLootList &&
            sourceRandomModulo(
              (this.services?.random ?? Math.random) as SourceRandomFunction,
              8,
            ) < 5
          ) skip = true;
          if (skip) continue;
          const prior = this.npcTrade[slotIndex];
          if (prior) displaced.push(prior);
          this.npcTrade[slotIndex] = object;
          this.npcTradeSelected[slotIndex] = false;
          slotIndex += 1;
          if (slotIndex >= this.npcTrade.length) {
            largeLootList = true;
            slotIndex = 0;
          }
        }
        const selected = new Set(this.npcTrade.filter((object): object is LevelObject => Boolean(object)));
        const displacedSet = new Set(displaced);
        const retained = items.filter((object) => !selected.has(object) && !displacedSet.has(object));
        items.splice(0, items.length, ...retained, ...displaced);
        this.services?.npcItemsChanged?.(this.npc);
        return 0xffff;
      }
      case "set_likes_dislikes":
        this.likedItemSelectors = this.readTerminatedList(pointer(0), 0xffff);
        this.dislikedItemSelectors = this.readTerminatedList(pointer(1), 0xffff);
        return 0xffff;
      case "do_offer": {
        const selectedPlayer = this.selectedPlayerTradeItems();
        const playerValue = selectedPlayer.reduce((sum, object) => sum + this.tradeValue(object), 0);
        const npcValue = this.npcTrade.reduce((sum, object, index) =>
          sum + (object && this.npcTradeSelected[index] ? this.tradeValue(object) : 0), 0);
        const offer = sourceTradeOffer(
          playerValue,
          npcValue,
          this.tradeThreshold,
          this.tradePatience,
          this.previousTradeEvaluation,
          selectedPlayer.length > 0,
          this.npcTrade.some((object, index) => Boolean(object && this.npcTradeSelected[index])),
        );
        this.tradePatience = offer.patience;
        this.previousTradeEvaluation = offer.previousEvaluation;
        const responseArgument = offer.response === "accept" ? 4
          : offer.response === "bad" ? 3
            : offer.response === "insult" ? 2
              : offer.response === "tired" ? 1
                : offer.response === "no-items" ? 0
                  : undefined;
        if (responseArgument !== undefined) this.appendLine("npc", argument(responseArgument), vm);
        if (offer.accepted) this.acceptBarter(true);
        return offer.accepted ? 1 : 0;
      }
      case "do_demand": {
        const profile = this.services?.tradeProfile?.(this.npc) ?? {
          threshold: 0,
          patience: 0,
          appraisal: 0,
          level: this.npc.mobile?.level ?? 0,
          vitality: this.npc.mobile?.hitPoints ?? 0,
          arms: 0,
          power: 0,
        };
        const npcValue = this.npcTrade.reduce((sum, object, index) =>
          sum + (object && this.npcTradeSelected[index] ? this.tradeValue(object) : 0), 0);
        const playerScore = sourcePlayerDemandScore(
          this.player.vitality,
          this.player.maximumVitality,
          this.player.level,
          this.services?.weaponDrawn?.() ?? 0,
          this.conversationSkills[15] ?? 0,
        );
        const npcScore = sourceNpcDemandScore(
          npcValue,
          profile.vitality,
          this.npc.mobile?.hitPoints ?? 0,
          profile.level,
          this.npc.mobile?.hunger ?? 0,
          this.npc.mobile?.attitude ?? 0,
        );
        const accepted = playerScore > npcScore;
        this.appendLine("npc", argument(accepted ? 1 : 0), vm);
        if (accepted) {
          const attitude = this.npc.mobile?.attitude ?? 0;
          if (attitude > 1) vm.setImportedVariable("npc_attitude", attitude - 1);
          this.acceptBarter(false);
        } else if (this.npc.mobile) {
          vm.setImportedVariable("npc_goal", 5);
          vm.setImportedVariable("npc_gtarg", 1);
        }
        return accepted ? 1 : 0;
      }
      case "do_judgement": {
        const playerValue = this.selectedPlayerTradeItems().reduce(
          (sum, object) => sum + this.appraisalTradeValue(object),
          0,
        );
        const npcValue = this.npcTrade.reduce(
          (sum, object, index) => sum + (
            object && this.npcTradeSelected[index] ? this.appraisalTradeValue(object) : 0
          ),
          0,
        );
        const judgement = sourceTradeJudgement(playerValue, npcValue, this.conversationSkills[18] ?? 0);
        const text = this.strings.get(7, judgement.certaintyString) +
          this.strings.get(7, 2) +
          this.strings.get(7, judgement.evaluationString);
        this.appendText("narrator", text.trimEnd(), vm);
        return 0xffff;
      }
      case "do_decline":
        this.restoreNpcTrade(false);
        this.barterExchangeComplete = false;
        return 0xffff;
      case "end_barter":
        this.endBarter();
        return 0xffff;
      case "do_inv_create":
      {
        const object = this.services?.createNpcItem(this.npc, argument(0), {
          quality: 0x3f,
          merge: true,
        });
        return object?.listIndex ?? 0;
      }
      case "do_inv_delete": {
        const items = this.services?.npcItems(this.npc);
        const index = items?.findIndex((object) => object.itemId === argument(0)) ?? -1;
        if (!items || index < 0) return 0;
        const [object] = items.splice(index, 1);
        this.services?.npcItemsChanged?.(this.npc);
        if (object) this.services?.deleteNpcItem?.(this.npc, object);
        return 1;
      }
      case "add_to_npc_inv": {
        const object = this.findObject(argument(0));
        if (object && !this.services?.npcItems(this.npc).includes(object)) {
          this.services?.npcItems(this.npc).push(object);
          this.services?.npcItemsChanged?.(this.npc);
        }
        return object?.listIndex ?? 0;
      }
      case "check_inv_quality": {
        const object = this.findObject(argument(0));
        return object?.quality ?? 0;
      }
      case "set_inv_quality": {
        const object = this.findObject(argument(1));
        if (object) object.quality = argument(0) & 0x3f;
        return object?.quality ?? 0;
      }
      case "place_object": {
        const object = this.findObject(argument(2));
        if (!object) return 0;
        return this.services?.placeNpcItem(this.npc, object, argument(1), argument(0)) ? 1 : 0;
      }
      case "x_obj_stuff": {
        const object = this.findObject(argument(8));
        if (!object) return 0;
        const canIdentify = object.itemId >> 6 !== 5 && object.itemId >> 6 !== 6 &&
          (this.services?.objectRenderType?.(object) ?? 0) !== 2;
        const fullFlags = (): number => object.flags | (object.enchanted ? 8 : 0);
        const setFullFlags = (value: number): void => {
          object.flags = value & 7;
          object.enchanted = (value & 8) !== 0;
        };
        const mode = argument(7);
        if (mode === 0) {
          const retrieve = (index: number, value: number, enabled = true): void => {
            if (enabled && argument(index) !== -1) vm.writeMemory(pointer(index), value);
          };
          retrieve(6, object.heading, canIdentify);
          retrieve(5, object.owner);
          retrieve(4, fullFlags());
          retrieve(3, object.specialLink & 0x1ff);
          retrieve(2, fullFlags() >> 1 & 1);
          retrieve(1, fullFlags() & 1);
          retrieve(0, object.quality);
        } else {
          const supplied = (index: number): number | undefined => {
            const value = argument(index);
            return value === -1 ? undefined : value;
          };
          const identification = supplied(6);
          if (identification !== undefined && canIdentify) object.heading = identification & 7;
          const owner = supplied(5);
          if (owner !== undefined) object.owner = owner & 0x3f;
          const flags = supplied(4);
          if (flags !== undefined) setFullFlags(flags);
          const link = supplied(3);
          if (link !== undefined) object.specialLink = (link | 0x200) & 0x3ff;
          const flag1 = supplied(2);
          if (flag1 !== undefined) setFullFlags(fullFlags() & 0x0d | (flag1 & 1) << 1);
          const flag0 = supplied(1);
          if (flag0 !== undefined) setFullFlags(fullFlags() & 0x0e | flag0 & 1);
          const quality = supplied(0);
          if (quality !== undefined) object.quality = quality & 0x3f;
        }
        return 0xffff;
      }
      case "x_obj_pos": {
        const object = this.findObject(argument(0));
        if (!object) return 0xffff;
        const setting = argument(1) !== 0;
        const xAddress = pointer(2);
        const yAddress = pointer(3);
        const zAddress = pointer(4);
        if (!setting) {
          if (vm.readMemory(xAddress) !== -1) vm.writeMemory(xAddress, object.x & 7);
          if (vm.readMemory(yAddress) !== -1) vm.writeMemory(yAddress, object.y & 7);
          if (vm.readMemory(zAddress) !== -1) vm.writeMemory(zAddress, object.z & 0x7f);
          return 0xffff;
        }
        const previous = { x: object.x, y: object.y, z: object.z };
        const x = vm.readMemory(xAddress);
        const y = vm.readMemory(yAddress);
        const z = vm.readMemory(zAddress);
        if (x !== -1) object.x = x & 7;
        if (y !== -1) object.y = y & 7;
        if (z !== -1) {
          object.z = z > 0x7f
            ? (this.services?.floorHeightAtTile?.(x, y) ?? object.z) & 0x7f
            : z & 0x7f;
        }
        if (object.x !== previous.x || object.y !== previous.y || object.z !== previous.z) {
          this.services?.objectPositionChanged?.(object, previous);
        }
        return 0xffff;
      }
      case "gronk_door":
        return this.services?.gronkDoor(argument(0), argument(1), argument(2)) ?? 0;
      case "set_race_attitude":
        this.services?.setRaceAttitude(this.npc, argument(0), argument(1), argument(2));
        return 0xffff;
      case "set_attitude":
        this.services?.setAttitude(argument(0), argument(1));
        return 0xffff;
      case "remove_talker":
        this.services?.removeTalker(this.npc);
        return 0xffff;
      case "pause":
      {
        const milliseconds = Math.max(0, argument(0)) * 500;
        vm.suspend();
        const resume = (): void => {
          if (this.state === "ended") return;
          vm.resume(1);
          this.run();
        };
        if (this.services?.schedulePause) this.services.schedulePause(milliseconds, resume);
        else globalThis.setTimeout(resume, milliseconds);
        return 1;
      }
      default:
        this.unsupportedImports.add(name);
        return 0;
    }
  }

  private setMenu(stringIndices: readonly number[], values: readonly number[]): void {
    this.options.splice(0);
    stringIndices.forEach((stringIndex, index) => {
      this.options.push({
        stringIndex,
        value: values[index]!,
        text: this.vm.replacePlaceholders(this.localString(stringIndex), (value) => this.localString(value)).trimEnd(),
      });
    });
    this.state = "menu";
  }

  private getVariable(name: string): number {
    const mobile = this.npc.mobile;
    if (name === "play_name") {
      const index = this.localStrings.length;
      this.localStrings.push(this.player.name);
      return index;
    }
    if (name === "play_health") {
      return this.player.maximumVitality > 0
        ? Math.trunc((this.player.vitality << 8) / this.player.maximumVitality)
        : 0;
    }
    if (name === "play_hp") return this.player.vitality;
    if (name === "play_mana") return this.player.mana;
    if (name === "play_level") return this.player.level;
    if (name === "new_player_exp") return 0;
    if (name === "play_poison") return this.player.poisonStrength ?? (this.player.poisoned ? 1 : 0);
    if (name === "play_hunger") return this.player.foodLevel ?? 0;
    if (name === "play_arms") return this.player.strength + (this.conversationSkills[0] ?? 0);
    if (name === "play_power") {
      return this.player.dexterity + this.player.mana + (this.conversationSkills[6] ?? 0);
    }
    if (name === "play_drawn") return this.services?.weaponDrawn?.() ?? 0;
    if (name === "play_sex") return this.player.gender ?? 0;
    if (name === "dungeon_level") return this.dungeonLevel;
    const gameTime = sourceConversationGameTime(this.player.elapsedGameSeconds ?? 0);
    if (name === "game_time") return gameTime.time;
    if (name === "game_mins") return gameTime.minutes;
    if (name === "game_days") return gameTime.days;
    if (!mobile) return 0;
    const profile = this.services?.tradeProfile?.(this.npc);
    if (name === "npc_xhome") return this.npc.quality;
    if (name === "npc_yhome") return this.npc.owner;
    if (name === "npc_attitude") {
      if (mobile.goal === 5 && mobile.goalTarget === 1) return 0;
      return mobile.allied ? 6 : mobile.attitude;
    }
    if (name === "npc_goal") return mobile.goal;
    if (name === "npc_gtarg") return mobile.goalTarget;
    if (name === "npc_hp") return mobile.hitPoints;
    if (name === "npc_health") {
      const vitality = profile?.vitality ?? 0;
      return vitality === 0 ? 128 : Math.trunc((mobile.hitPoints << 8) / vitality);
    }
    if (name === "npc_hunger") return (mobile.hunger & 0x80) !== 0 ? 16 : 192;
    if (name === "npc_arms") return profile?.arms ?? 0;
    if (name === "npc_power") return profile?.power ?? 0;
    if (name === "npc_level") return profile?.level ?? mobile.level;
    if (name === "npc_name") {
      return mobile.whoAmI === 0
        ? 0x800 | this.npc.itemId
        : 0xe00 | (0x10 + mobile.whoAmI);
    }
    if (name === "npc_talkedto") return mobile.talkedTo ? 1 : 0;
    if (name === "npc_whoami") return mobile.whoAmI;
    return 0;
  }

  private setVariable(name: string, value: number): void {
    if (name === "play_hp") this.player.vitality = value & 0xff;
    if (name === "play_mana") this.player.mana = value & 0xff;
    if (name === "play_poison") {
      this.player.poisonStrength = value & 0xff;
      this.player.poisoned = (value & 0xff) !== 0;
    }
    if (name === "play_hunger") this.player.foodLevel = value & 0xff;
    if (name === "new_player_exp") {
      this.playerExperienceDelta = value < 0x8000 ? value : value - 0x10000;
    }
    const mobile = this.npc.mobile;
    if (!mobile) return;
    if (name === "npc_xhome") this.npc.quality = value & 0x3f;
    if (name === "npc_yhome") this.npc.owner = value & 0x3f;
    if (name === "npc_attitude") {
      mobile.allied = value > 3;
      mobile.attitude = value > 3 ? 3 : value & 3;
    }
    if (name === "npc_goal") mobile.goal = value & 0x0f;
    if (name === "npc_gtarg") mobile.goalTarget = value & 0xff;
    if (name === "npc_hp") mobile.hitPoints = value & 0xff;
    if (name === "npc_hunger") {
      mobile.hunger = value >= 32 ? mobile.hunger | 0x80 : mobile.hunger & 0x7f;
    }
    if (name === "npc_level") mobile.level = value & 0x0f;
    if (name === "npc_talkedto") mobile.talkedTo = value !== 0;
    if (name === "npc_whoami") mobile.whoAmI = value & 0xff;
  }
}
