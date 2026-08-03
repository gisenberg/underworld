import { ConversationVm } from "./conversation-vm";
import type { LevelObject } from "./formats";
import type { ConversationRecord, GameStrings } from "./game-data";
import type { PlayerStatus } from "./player";
import { inventoryObjectQuantity } from "./inventory";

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

export interface ConversationServices {
  playerItems(): readonly LevelObject[];
  npcItems(npc: LevelObject): LevelObject[];
  addPlayerItem(object: LevelObject): boolean;
  removePlayerItem(object: LevelObject): boolean;
  createNpcItem(npc: LevelObject, itemId: number): LevelObject;
  placeNpcItem(npc: LevelObject, object: LevelObject, tileX: number, tileY: number): void;
  gronkDoor(action: number, tileY: number, tileX: number): number;
  removeTalker(npc: LevelObject): void;
  setRaceAttitude(npc: LevelObject, attitude: number, race: number): void;
  setAttitude(attitude: number, whoAmI: number): void;
  setPlayerSkill?(skill: number, value: number): number;
  objectValue?(object: LevelObject): number;
  transcriptLineCount?(text: string): number;
}

export function createConversationStorage(): ConversationStorage {
  return {
    globals: new Map<number, number[]>(),
    questFlags: new Uint16Array(256),
    trapFlags: new Uint16Array(64),
  };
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
  readonly npcTrade: Array<LevelObject | undefined> = new Array(4);
  readonly npcTradeSelected: boolean[] = new Array(4).fill(false);
  state: ConversationState = "running";
  transcriptPage = 0;
  private readonly localStrings: string[];
  private transcriptLineCount = 0;
  private likedItemSelectors: number[] = [];
  private dislikedItemSelectors: number[] = [];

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
    this.localStrings.push(text);
    this.appendText("player", text);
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

  cyclePlayerTradeSlot(slot: number): boolean {
    if (!this.services || slot < 0 || slot >= this.playerTrade.length) return false;
    const candidates = this.services.playerItems()
      .filter((object) => !this.playerTrade.some((selected, index) => index !== slot && selected === object));
    const current = this.playerTrade[slot];
    const currentIndex = current ? candidates.indexOf(current) : -1;
    this.playerTrade[slot] = currentIndex + 1 < candidates.length ? candidates[currentIndex + 1] : undefined;
    return true;
  }

  toggleNpcTradeSlot(slot: number): boolean {
    if (slot < 0 || slot >= this.npcTrade.length || !this.npcTrade[slot]) return false;
    this.npcTradeSelected[slot] = !this.npcTradeSelected[slot];
    return true;
  }

  finish(): void {
    this.storage.globals.set(this.slot, this.vm.globals());
    if (this.npc.mobile) this.npc.mobile.talkedTo = true;
    this.state = "ended";
  }

  localString(index: number): string {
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
      if (value === terminator) return values;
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
    return [...(this.services?.playerItems() ?? []), ...(this.services?.npcItems(this.npc) ?? [])]
      .find((object) => object.listIndex === listIndex);
  }

  private tradeValue(object: LevelObject): number {
    let value = (this.services?.objectValue?.(object) ?? 1) * inventoryObjectQuantity(object);
    if (this.likedItemSelectors.some((selector) => this.matchesItem(object, selector))) value *= 2;
    if (this.dislikedItemSelectors.some((selector) => this.matchesItem(object, selector))) value = Math.floor(value / 2);
    return value;
  }

  private stringsName(itemId: number): string {
    return this.strings.get(4, itemId).split("&", 1)[0]!.replaceAll("_", " ").trim();
  }

  private transferNpcObjectToPlayer(object: LevelObject): boolean {
    if (!this.services?.addPlayerItem(object)) return false;
    const inventory = this.services.npcItems(this.npc);
    const index = inventory.indexOf(object);
    if (index >= 0) inventory.splice(index, 1);
    const tradeIndex = this.npcTrade.indexOf(object);
    if (tradeIndex >= 0) {
      this.npcTrade[tradeIndex] = undefined;
      this.npcTradeSelected[tradeIndex] = false;
    }
    return true;
  }

  private transferPlayerObjectToNpc(object: LevelObject): boolean {
    if (!this.services?.removePlayerItem(object)) return false;
    this.services.npcItems(this.npc).push(object);
    const tradeIndex = this.playerTrade.indexOf(object);
    if (tradeIndex >= 0) this.playerTrade[tradeIndex] = undefined;
    return true;
  }

  private call(name: string, vm: ConversationVm): number {
    const argument = (index: number): number => vm.importedArgument(index);
    const pointer = (index: number): number => vm.importedArgument(index, false);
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
      case "print":
        this.appendLine("narrator", argument(0), vm);
        return 0xffff;
      case "compare":
        return this.localString(argument(0)).toLocaleLowerCase() ===
          this.localString(argument(1)).toLocaleLowerCase() ? 1 : 0;
      case "contains":
        return this.localString(argument(0)).toLocaleLowerCase()
          .includes(this.localString(argument(1)).toLocaleLowerCase()) ? 1 : 0;
      case "plural":
        return argument(0) === 1 ? argument(1) : argument(2);
      case "append":
        return this.allocateString(this.localString(argument(0)) + this.localString(argument(1)));
      case "copy":
        return this.allocateString(this.localString(argument(0)));
      case "find":
        return Math.max(0, this.localString(argument(0)).toLocaleLowerCase()
          .indexOf(this.localString(argument(1)).toLocaleLowerCase()) + 1);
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
        return this.storage.questFlags[argument(0)] ?? 0;
      case "set_quest":
        this.storage.questFlags[argument(1)] = word(argument(0));
        return 0xffff;
      case "sex":
        return argument(1);
      case "x_skills": {
        const mode = argument(0);
        const skill = argument(1);
        const current = this.player.skills[skill] ?? 0;
        if (mode === 10001) return current;
        const next = Math.min(30, current + (mode === 10000 ? 6 : mode));
        return this.services?.setPlayerSkill?.(skill, next) ?? next;
      }
      case "x_traps": {
        const requested = argument(0);
        const index = argument(1);
        if (requested <= 0x3f) this.storage.trapFlags[index] = requested;
        return this.storage.trapFlags[index] ?? 0;
      }
      case "show_inv": {
        let count = 0;
        for (const object of this.playerTrade) {
          if (!object) continue;
          vm.writeMemory(pointer(0) + count, object.listIndex);
          vm.writeMemory(pointer(1) + count, object.itemId);
          count += 1;
        }
        return count;
      }
      case "give_to_npc": {
        const start = pointer(0);
        const count = argument(1);
        let transferred = false;
        for (let index = 0; index < count; index += 1) {
          const listIndex = vm.readMemory(start + index);
          const object = this.services?.playerItems().find((candidate) => candidate.listIndex === listIndex);
          if (object && this.transferPlayerObjectToNpc(object)) transferred = true;
        }
        return transferred ? 1 : 0;
      }
      case "give_ptr_npc": {
        const object = this.services?.playerItems().find((candidate) => candidate.listIndex === argument(1));
        return object && this.transferPlayerObjectToNpc(object) ? 1 : 0;
      }
      case "take_from_npc": {
        const selector = argument(0);
        const matches = this.services?.npcItems(this.npc).filter((object) => this.matchesItem(object, selector)) ?? [];
        for (const object of matches) if (!this.transferNpcObjectToPlayer(object)) return 2;
        return 1;
      }
      case "take_id_from_npc": {
        const object = this.services?.npcItems(this.npc).find((candidate) => candidate.listIndex === argument(0));
        return object && this.transferNpcObjectToPlayer(object) ? 1 : 2;
      }
      case "take_from_npc_inv": {
        const object = this.services?.npcItems(this.npc)[Math.max(0, argument(0) - 1)];
        if (!object || !this.transferNpcObjectToPlayer(object)) return 0;
        return object.listIndex;
      }
      case "find_inv": {
        const inventory = argument(0) === 0
          ? this.services?.npcItems(this.npc) ?? []
          : this.services?.playerItems() ?? [];
        return inventory.find((object) => this.matchesItem(object, argument(1)))?.listIndex ?? 0;
      }
      case "find_barter":
        return this.playerTrade.find((object) => object && this.matchesItem(object, argument(0)))?.listIndex ?? 0;
      case "find_barter_total": {
        const itemId = argument(3);
        const matching = this.playerTrade.filter((object): object is LevelObject => object?.itemId === itemId);
        vm.writeMemory(pointer(0), matching.reduce((sum, object) => sum + inventoryObjectQuantity(object), 0));
        vm.writeMemory(pointer(2), matching.length);
        matching.forEach((object, index) => vm.writeMemory(pointer(1) + index, object.listIndex));
        return vm.readMemory(pointer(0));
      }
      case "identify_inv": {
        const object = this.findObject(argument(3));
        if (!object) return 0;
        const name = this.stringsName(object.itemId);
        vm.writeMemory(pointer(1), this.allocateString(name));
        vm.writeMemory(pointer(2), object.itemId);
        return (this.services?.objectValue?.(object) ?? 0) * inventoryObjectQuantity(object);
      }
      case "count_inv": {
        const listIndex = argument(0);
        const object = [...(this.services?.playerItems() ?? []), ...(this.services?.npcItems(this.npc) ?? [])]
          .find((candidate) => candidate.listIndex === listIndex);
        return object ? inventoryObjectQuantity(object) : 0;
      }
      case "setup_to_barter": {
        const items = this.services?.npcItems(this.npc) ?? [];
        for (let index = 0; index < 4; index += 1) {
          this.npcTrade[index] = items[index];
          this.npcTradeSelected[index] = false;
        }
        return 0xffff;
      }
      case "set_likes_dislikes":
        this.likedItemSelectors = this.readTerminatedList(pointer(0), 0xffff);
        this.dislikedItemSelectors = this.readTerminatedList(pointer(1), 0xffff);
        return 0xffff;
      case "do_offer": {
        const playerValue = this.playerTrade.reduce((sum, object) => sum + (object ? this.tradeValue(object) : 0), 0);
        const npcValue = this.npcTrade.reduce((sum, object, index) =>
          sum + (object && this.npcTradeSelected[index] ? this.tradeValue(object) : 0), 0);
        const accepted = playerValue > 0 && playerValue >= npcValue;
        if (accepted) {
          this.appendLine("npc", argument(Math.min(4, vm.importedArgumentCount() - 1)), vm);
          for (let index = 0; index < 4; index += 1) {
            const npcObject = this.npcTradeSelected[index] ? this.npcTrade[index] : undefined;
            if (npcObject) this.transferNpcObjectToPlayer(npcObject);
          }
          for (const playerObject of [...this.playerTrade]) if (playerObject) this.transferPlayerObjectToNpc(playerObject);
        } else {
          this.appendLine("npc", argument(Math.floor(Math.random() * Math.min(4, vm.importedArgumentCount()))), vm);
        }
        return accepted ? 1 : 0;
      }
      case "do_demand": {
        const accepted = Math.floor(Math.random() * 30) < (this.player.skills[15] ?? 0);
        this.appendLine("npc", argument(accepted ? 1 : 0), vm);
        if (accepted) {
          for (let index = 0; index < 4; index += 1) {
            const object = this.npcTradeSelected[index] ? this.npcTrade[index] : undefined;
            if (object) this.transferNpcObjectToPlayer(object);
          }
        }
        return accepted ? 1 : 0;
      }
      case "do_judgement": {
        const playerCount = this.playerTrade.filter(Boolean).length;
        const npcCount = this.npcTradeSelected.filter(Boolean).length;
        const text = playerCount < npcCount
          ? "Player has the better deal"
          : playerCount === npcCount
            ? "It is an even deal"
            : "NPC has the better deal";
        this.appendText("narrator", text, vm);
        return 0xffff;
      }
      case "do_decline":
      case "end_barter":
        this.playerTrade.fill(undefined);
        this.npcTrade.fill(undefined);
        this.npcTradeSelected.fill(false);
        return 0xffff;
      case "do_inv_create":
        return this.services?.createNpcItem(this.npc, argument(0)).listIndex ?? 0;
      case "do_inv_delete": {
        const items = this.services?.npcItems(this.npc);
        const index = items?.findIndex((object) => object.itemId === argument(0)) ?? -1;
        if (items && index >= 0) items.splice(index, 1);
        return 0xffff;
      }
      case "add_to_npc_inv": {
        const object = this.findObject(argument(0));
        if (object && !this.services?.npcItems(this.npc).includes(object)) {
          this.services?.npcItems(this.npc).push(object);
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
        if (object) this.services?.placeNpcItem(this.npc, object, argument(1), argument(0));
        return 0xffff;
      }
      case "x_obj_stuff": {
        const object = this.findObject(vm.readMemory(pointer(8)));
        if (!object) return 0xffff;
        const update = (argumentIndex: number, current: number, apply: (value: number) => void): void => {
          const address = pointer(argumentIndex);
          const value = vm.readMemory(address);
          if (value === 0 || value === 0xffff) vm.writeMemory(address, current);
          else apply(value);
        };
        update(3, object.specialLink, (value) => { object.specialLink = value; });
        update(5, object.owner, (value) => { object.owner = value & 0x3f; });
        update(6, object.quality, (value) => { object.quality = value & 0x3f; });
        update(7, object.itemId, (value) => { object.itemId = value & 0x1ff; });
        return 0xffff;
      }
      case "x_obj_pos":
        return 0xffff;
      case "gronk_door":
        return this.services?.gronkDoor(argument(0), argument(1), argument(2)) ?? 0;
      case "set_race_attitude":
        this.services?.setRaceAttitude(this.npc, argument(1), argument(2));
        return 0xffff;
      case "set_attitude":
        this.services?.setAttitude(argument(0), argument(1));
        return 0xffff;
      case "remove_talker":
        this.services?.removeTalker(this.npc);
        return 0xffff;
      case "pause":
        return 0xffff;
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
    if (name === "play_hp" || name === "play_health") return this.player.vitality;
    if (name === "play_mana") return this.player.mana;
    if (name === "play_level") return this.player.level;
    if (name === "new_player_exp") return this.player.experience;
    if (name === "play_poison") return this.player.poisoned ? 1 : 0;
    if (name === "play_sex") return 0;
    if (name === "dungeon_level") return this.dungeonLevel;
    if (!mobile) return 0;
    if (name === "npc_xhome") return mobile.homeX;
    if (name === "npc_yhome") return mobile.homeY;
    if (name === "npc_attitude") return mobile.attitude;
    if (name === "npc_goal") return mobile.goal;
    if (name === "npc_gtarg") return mobile.goalTarget;
    if (name === "npc_hp" || name === "npc_health") return mobile.hitPoints;
    if (name === "npc_hunger") return mobile.hunger;
    if (name === "npc_level") return mobile.level;
    if (name === "npc_talkedto") return mobile.talkedTo ? 1 : 0;
    if (name === "npc_whoami") return mobile.whoAmI;
    return 0;
  }

  private setVariable(name: string, value: number): void {
    const mobile = this.npc.mobile;
    if (!mobile) return;
    if (name === "npc_xhome") mobile.homeX = value & 0x3f;
    if (name === "npc_yhome") mobile.homeY = value & 0x3f;
    if (name === "npc_attitude") mobile.attitude = value & 3;
    if (name === "npc_goal") mobile.goal = value & 0x0f;
    if (name === "npc_gtarg") mobile.goalTarget = value & 0xff;
    if (name === "npc_hp" || name === "npc_health") mobile.hitPoints = value & 0xff;
    if (name === "npc_hunger") mobile.hunger = value & 0x3f;
    if (name === "npc_level") mobile.level = value & 0x0f;
    if (name === "npc_talkedto") mobile.talkedTo = value !== 0;
    if (name === "npc_whoami") mobile.whoAmI = value & 0xff;
  }
}
