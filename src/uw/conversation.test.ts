import { describe, expect, it } from "vitest";
import {
  ConversationSession,
  createConversationStorage,
  sourceBarterTotal,
  sourceConversationAppraisedValue,
  sourceConversationItemTradeValue,
  sourceConversationTradePreference,
  sourceConversationTradeState,
  sourceConversationRandom,
  sourceConversationGiveSelection,
  sourceConversationContains,
  sourceConversationTrapValue,
  sourceIncreasedSkillValue,
  sourceNpcDemandScore,
  sourcePlayerDemandScore,
  sourceTradeOffer,
  sourceTradeJudgement,
  sourceSetConversationTrapValue,
  type ConversationServices,
} from "./conversation";
import type { LevelObject } from "./formats";
import { GameStrings, type ConversationRecord } from "./game-data";
import type { PlayerStatus } from "./player";

const player: PlayerStatus = {
  vitality: 70,
  maximumVitality: 70,
  mana: 0,
  maximumMana: 0,
  poisoned: false,
  name: "Avatar",
  classIndex: 0,
  level: 1,
  strength: 20,
  dexterity: 16,
  intelligence: 12,
  experience: 0,
  trainingPoints: 1,
  skills: new Array(20).fill(0),
};

const npc: LevelObject = {
  listIndex: 1,
  itemId: 0x45,
  flags: 0,
  enchanted: false,
  doorDirection: false,
  tileX: 1,
  tileY: 1,
  x: 4,
  y: 4,
  z: 0,
  heading: 0,
  next: 0,
  owner: 0,
  specialLink: 0,
  quality: 0,
  hidden: false,
  quantityFlag: false,
  mobile: {
    hitPoints: 20,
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
    homeX: 1,
    homeY: 1,
    npcHeading: 0,
    hunger: 0,
    whoAmI: 1,
  },
};

const emptyServices: ConversationServices = {
  playerItems: () => [],
  npcItems: () => [],
  addPlayerItem: () => false,
  removePlayerItem: () => false,
  createNpcItem: () => npc,
  placeNpcItem: () => false,
  gronkDoor: () => 0,
  removeTalker: () => undefined,
  setRaceAttitude: () => undefined,
  setAttitude: () => undefined,
};

function importedCallRecord(name: string, argumentCount: number): ConversationRecord {
  const instructions: number[] = [];
  for (let index = argumentCount - 1; index >= 0; index -= 1) instructions.push(0x16, index);
  instructions.push(0x16, argumentCount, 0x14, 99, 0x26);
  return {
    stringBlock: 100,
    memorySlotCount: argumentCount,
    imports: [{ name, idOrAddress: 99, importType: 0x111, returnType: 0x129 }],
    instructions: Int16Array.from(instructions),
  };
}

describe("conversation session", () => {
  it("uses the source one-based conversation random intrinsic", () => {
    expect(sourceConversationRandom(5, () => 0)).toBe(1);
    expect(sourceConversationRandom(5, () => 0.999)).toBe(5);
  });

  it("reports source barter match count, object indices, and total stack quantity separately", () => {
    const coinStack = {
      ...npc,
      listIndex: 41,
      itemId: 0xa0,
      quantityFlag: true,
      specialLink: 5,
      mobile: undefined,
    };
    const singleCoin = { ...coinStack, listIndex: 42, specialLink: 1 };
    expect(sourceBarterTotal([coinStack, undefined, singleCoin], 0xa0)).toEqual({
      listIndices: [41, 42],
      totalQuantity: 6,
    });
    expect(sourceBarterTotal([coinStack], 0x9f)).toEqual({
      listIndices: [],
      totalQuantity: 0,
    });
  });

  it("validates every requested NPC gift against a distinct selected trade item", () => {
    const first = { ...npc, listIndex: 41, mobile: undefined };
    const second = { ...npc, listIndex: 42, mobile: undefined };
    expect(sourceConversationGiveSelection([42, 41], [first, second])).toEqual([second, first]);
    expect(sourceConversationGiveSelection([41, 41], [first, second])).toBeUndefined();
    expect(sourceConversationGiveSelection([43], [first, second])).toBeUndefined();
  });

  it("uses native string, plural, append, and array-find intrinsic semantics", () => {
    expect(sourceConversationContains("The sword, yes.", "SWORD")).toBe(true);
    expect(sourceConversationContains("The swordsman", "sword")).toBe(false);
    expect(sourceConversationContains("A\tsword\nrests here.", "SWORD")).toBe(true);
    expect(sourceConversationContains("Take_the-sword!", "sword")).toBe(true);
    expect(sourceConversationContains("sword2", "sword")).toBe(false);
    expect(sourceConversationContains("2sword", "sword")).toBe(false);
    expect(sourceConversationContains("\u0001sword\u0002", "sword")).toBe(false);
    expect(sourceConversationContains("\u007fsword\u007f", "sword")).toBe(false);
    expect(sourceConversationContains("Éswordé", "SWORD")).toBe(false);
    expect(sourceConversationContains("Sword", "")).toBe(false);

    const strings = new GameStrings(new Map([[100, ["", "skulls", "skull", "world", "hello "]]]));
    const run = (
      name: string,
      globals: number[],
      argumentCount: number,
      memorySlotCount = argumentCount,
    ): ConversationSession => {
      const storage = createConversationStorage();
      storage.globals.set(1, globals);
      const session = new ConversationSession(
        1,
        { ...importedCallRecord(name, argumentCount), memorySlotCount },
        strings,
        npc,
        player,
        storage,
        1,
        emptyServices,
      );
      session.start();
      return session;
    };
    expect(run("plural", [1, 2, 0], 3).vm.result).toBe(2);
    expect(run("plural", [1, 2, 2], 3).vm.result).toBe(1);
    const appended = run("append", [3, 4], 2);
    expect(appended.localString(appended.vm.result)).toBe("hello world");
    expect(run("find", [42, 3, 10, 42, 20], 3, 5).vm.result).toBe(2);
  });

  it("uses the source appraisal certainty and trade evaluation bands", () => {
    expect(sourceTradeJudgement(151, 100, 0)).toEqual({
      evaluation: 51,
      certaintyString: 3,
      evaluationString: 8,
    });
    expect(sourceTradeJudgement(100, 100, 18)).toEqual({
      evaluation: 0,
      certaintyString: 6,
      evaluationString: 12,
    });
    expect(sourceTradeJudgement(50, 100, 30)).toEqual({
      evaluation: -50,
      certaintyString: 7,
      evaluationString: 16,
    });
    expect(sourceTradeJudgement(90, 100, 6).evaluationString).toBe(13);
    expect(sourceTradeJudgement(110, 100, 12).evaluationString).toBe(12);
    expect(sourceTradeJudgement(111, 100, 17).evaluationString).toBe(11);
  });

  it("initializes source barter temperament from the NPC-seeded random stream", () => {
    expect(sourceConversationTradeState(0x45, {
      threshold: 7,
      patience: 9,
      appraisal: 11,
    })).toEqual({
      seed: 3983402544,
      threshold: 46,
      patience: 13,
      appraisalAccuracy: 33,
    });
    expect(sourceConversationAppraisedValue(0x45, 100, 25)).toBe(111);
    expect(sourceConversationItemTradeValue({
      quantityFlag: true,
      specialLink: 4,
      quality: 32,
    }, 10, true)).toBe(30);
    expect(sourceConversationItemTradeValue({
      quantityFlag: false,
      specialLink: 0,
      quality: 1,
    }, 1, false)).toBe(1);
    expect(sourceConversationTradePreference(0x45, [1004], [0x45])).toBe(-1);
    expect(sourceConversationTradePreference(0x45, [0x45], [1004])).toBe(1);
  });

  it("applies source offer patience and repeated-offer responses", () => {
    expect(sourceTradeOffer(100, 100, 10, 2, 0)).toEqual({
      accepted: false,
      response: "bad",
      evaluation: 0,
      patience: 1,
      previousEvaluation: 0,
    });
    expect(sourceTradeOffer(105, 100, 10, 3, 8)).toEqual({
      accepted: false,
      response: "insult",
      evaluation: 5,
      patience: 1,
      previousEvaluation: 5,
    });
    expect(sourceTradeOffer(120, 100, 10, 1, 5).response).toBe("accept");
    expect(sourceTradeOffer(120, 100, 10, -1, 5).response).toBe("tired");
    expect(sourceTradeOffer(120, 100, 10, 1, 5, false, true).response).toBe("no-items");
  });

  it("uses source health, charm, hunger, and attitude demand scores", () => {
    expect(sourcePlayerDemandScore(70, 70, 4, 1, 18)).toBe(10);
    expect(sourceNpcDemandScore(100, 20, 20, 3, 0x40, 3)).toBe(14);
    expect(sourceNpcDemandScore(0, 20, 10, 3, 0, 1)).toBe(5);
  });

  it("detaches only the final four native NPC barter records and drops them on exit", () => {
    const items = Array.from({ length: 5 }, (_value, index) => ({
      ...npc,
      listIndex: 100 + index,
      itemId: 0x90 + index,
      quality: 63,
      mobile: undefined,
    }));
    const dropped: Array<[number, number, number]> = [];
    const session = new ConversationSession(
      1,
      importedCallRecord("setup_to_barter", 0),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      createConversationStorage(),
      1,
      {
        ...emptyServices,
        npcItems: () => items,
        npcItemsChanged: () => undefined,
        objectValue: () => 1,
        random: () => 0.999,
        placeNpcItem: (_talker, object, tileX, tileY) => {
          dropped.push([object.listIndex, tileX, tileY]);
          return true;
        },
      },
    );
    session.start();
    expect(items.map((object) => object.listIndex)).toEqual([100]);
    expect(session.npcTrade.map((object) => object?.listIndex)).toEqual([104, 101, 102, 103]);
    session.closeBarter();
    expect(dropped).toEqual([
      [104, 1, 1],
      [101, 1, 1],
      [102, 1, 1],
      [103, 1, 1],
    ]);
    expect(session.npcTrade.every((object) => object === undefined)).toBe(true);
  });

  it("accepts only active player goods and leaves selected NPC goods for collection", () => {
    const playerOffer = { ...npc, listIndex: 201, itemId: 0x90, quality: 63, mobile: undefined };
    const playerInactive = { ...npc, listIndex: 202, itemId: 0x91, quality: 63, mobile: undefined };
    const npcSelected = { ...npc, listIndex: 203, itemId: 0x92, quality: 63, mobile: undefined };
    const npcUnselected = { ...npc, listIndex: 204, itemId: 0x93, quality: 63, mobile: undefined };
    const npcItems: LevelObject[] = [];
    const playerItems: LevelObject[] = [];
    const dropped: Array<[number, number, number]> = [];
    const storage = createConversationStorage();
    storage.globals.set(1, [0, 0, 0, 0, 0]);
    const session = new ConversationSession(
      1,
      importedCallRecord("do_offer", 5),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      storage,
      1,
      {
        ...emptyServices,
        playerItems: () => playerItems,
        npcItems: () => npcItems,
        npcItemsChanged: () => undefined,
        objectValue: () => 100,
        tradeProfile: () => ({ threshold: -100, patience: 100, appraisal: 0, level: 1, vitality: 20, arms: 0, power: 0 }),
        placeNpcItem: (_talker, object, tileX, tileY) => {
          dropped.push([object.listIndex, tileX, tileY]);
          return true;
        },
      },
    );
    session.playerTrade[0] = playerOffer;
    session.playerTradeSelected[0] = true;
    session.playerTrade[1] = playerInactive;
    session.npcTrade[0] = npcSelected;
    session.npcTradeSelected[0] = true;
    session.npcTrade[1] = npcUnselected;
    session.start();
    expect(session.vm.result).toBe(1);
    expect(npcItems.map((object) => object.listIndex)).toEqual([204, 201]);
    expect(session.tradeSlotObject("npc", 0)).toBe(npcSelected);
    expect(session.playerTrade[1]).toBe(playerInactive);
    session.closeBarter();
    expect(dropped).toEqual([[202, -1, 0], [203, 1, 1]]);
  });

  it("uses governing attributes for source conversation skill training", () => {
    expect(sourceIncreasedSkillValue(0, 5, 20, 16, 12, () => 0)).toBe(6);
    expect(sourceIncreasedSkillValue(10, 2, 20, 16, 12, () => 0)).toBe(5);
    expect(sourceIncreasedSkillValue(10, 2, 20, 16, 12, () => 39)).toBe(4);
    expect(sourceIncreasedSkillValue(7, 20, 20, 16, 12, () => 0)).toBe(21);
    expect(sourceIncreasedSkillValue(0, 25, 10, 16, 12, () => 0)).toBe(25);
  });

  it("reads and writes native x_traps bytes only for values zero through 63", () => {
    const storage = createConversationStorage();
    sourceSetConversationTrapValue(storage, 7, 0x23);
    sourceSetConversationTrapValue(storage, 8, 0x40);
    sourceSetConversationTrapValue(storage, 9, -1);
    sourceSetConversationTrapValue(storage, 0x106, 0x3f);
    expect(sourceConversationTrapValue(storage, 7)).toBe(0x23);
    expect(sourceConversationTrapValue(storage, 8)).toBe(0);
    expect(sourceConversationTrapValue(storage, 9)).toBe(0);
    expect(sourceConversationTrapValue(storage, 0x106)).toBe(0x3f);
    expect(sourceConversationTrapValue(storage, 0x200)).toBe(0);
  });

  it("ignores set_quest writes to the native read-only talisman counter", () => {
    const storage = createConversationStorage();
    storage.questFlags[36] = 8;
    storage.globals.set(1, [1, 36]);
    const session = new ConversationSession(
      1,
      importedCallRecord("set_quest", 2),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      storage,
      1,
      emptyServices,
    );
    session.start();
    expect(storage.questFlags[36]).toBe(8);
  });

  it("retrieves and sets every shipped UW1 x_obj_stuff field in source argument order", () => {
    const object = {
      ...npc,
      listIndex: 321,
      itemId: 0,
      flags: 5,
      enchanted: true,
      heading: 4,
      owner: 9,
      specialLink: 0x2bc,
      quality: 44,
      mobile: undefined,
    };
    const services = { ...emptyServices, objectByIndex: (listIndex: number) => listIndex === 321 ? object : undefined };
    const retrieveStorage = createConversationStorage();
    retrieveStorage.globals.set(1, [0, 0, 0, 0, 0, 0, 0, 0, 321]);
    const retrieve = new ConversationSession(
      1,
      importedCallRecord("x_obj_stuff", 9),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      retrieveStorage,
      1,
      services,
    );
    retrieve.start();
    expect(retrieve.vm.globals()).toEqual([44, 1, 0, 0xbc, 13, 9, 4, 0, 321]);

    const setStorage = createConversationStorage();
    setStorage.globals.set(2, [12, 1, 1, 5, 8, 7, 6, 1, 321]);
    const set = new ConversationSession(
      2,
      importedCallRecord("x_obj_stuff", 9),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      setStorage,
      1,
      services,
    );
    set.start();
    expect(object).toMatchObject({
      flags: 3,
      enchanted: true,
      heading: 6,
      owner: 7,
      specialLink: 0x205,
      quality: 12,
    });
  });

  it("retrieves and sets packed object position fields with the native floor sentinel", () => {
    const object = {
      ...npc,
      listIndex: 321,
      x: 4,
      y: 6,
      z: 24,
      mobile: undefined,
    };
    const changes: Array<{ x: number; y: number; z: number }> = [];
    const services = {
      ...emptyServices,
      objectByIndex: (listIndex: number) => listIndex === 321 ? object : undefined,
      floorHeightAtTile: (tileX: number, tileY: number) => tileX === 2 && tileY === 3 ? 56 : undefined,
      objectPositionChanged: (_object: LevelObject, previous: { x: number; y: number; z: number }) => {
        changes.push(previous);
      },
    };
    const retrieveStorage = createConversationStorage();
    retrieveStorage.globals.set(1, [321, 0, 0, -1, 0]);
    const retrieve = new ConversationSession(
      1,
      importedCallRecord("x_obj_pos", 5),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      retrieveStorage,
      1,
      services,
    );
    retrieve.start();
    expect(retrieve.vm.globals()).toEqual([321, 0, 4, -1, 24]);
    expect(changes).toHaveLength(0);

    const setStorage = createConversationStorage();
    setStorage.globals.set(2, [321, 1, 2, 3, 0x80]);
    const set = new ConversationSession(
      2,
      importedCallRecord("x_obj_pos", 5),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      setStorage,
      1,
      services,
    );
    set.start();
    expect(object).toMatchObject({ x: 2, y: 3, z: 56 });
    expect(changes).toEqual([{ x: 4, y: 6, z: 24 }]);
  });

  it("places a globally indexed object with native tile argument ordering", () => {
    const object = { ...npc, listIndex: 321, mobile: undefined };
    let placement: [number, number, number] | undefined;
    const storage = createConversationStorage();
    storage.globals.set(1, [23, 17, 321]);
    const session = new ConversationSession(
      1,
      importedCallRecord("place_object", 3),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      storage,
      1,
      {
        ...emptyServices,
        objectByIndex: (listIndex) => listIndex === 321 ? object : undefined,
        placeNpcItem: (_talker, placed, tileX, tileY) => {
          placement = [placed.listIndex, tileX, tileY];
          return true;
        },
      },
    );
    session.start();
    expect(placement).toEqual([321, 17, 23]);
  });

  it("requests native quality and stack merging when a conversation creates an item", () => {
    const created = { ...npc, listIndex: 322, quality: 17, mobile: undefined };
    let request: [number, { quality?: number; merge?: boolean } | undefined] | undefined;
    const storage = createConversationStorage();
    storage.globals.set(1, [0xa0]);
    const session = new ConversationSession(
      1,
      importedCallRecord("do_inv_create", 1),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      storage,
      1,
      {
        ...emptyServices,
        createNpcItem: (_talker, itemId, options) => {
          request = [itemId, options];
          return created;
        },
      },
    );
    session.start();
    expect(request).toEqual([0xa0, { quality: 0x3f, merge: true }]);
    expect(created.quality).toBe(17);
  });

  it("returns native hand, trade-slot, and NPC-drop statuses when taking an item", () => {
    const run = (
      handResult: "picked-up" | "hand-occupied" | "too-heavy",
      fillTrade = false,
      placed = false,
    ): { result: number; retained: boolean; tradeItem: LevelObject | undefined } => {
      const item = { ...npc, listIndex: 322, itemId: 0xa0, mobile: undefined };
      const items = [item];
      const storage = createConversationStorage();
      storage.globals.set(1, [322]);
      const session = new ConversationSession(
        1,
        importedCallRecord("take_id_from_npc", 1),
        new GameStrings(new Map([[100, [""]]])),
        npc,
        player,
        storage,
        1,
        {
          ...emptyServices,
          npcItems: () => items,
          takeNpcItemToHand: () => handResult,
          placeNpcItem: () => placed,
        },
      );
      if (fillTrade) session.playerTrade.fill(npc);
      session.start();
      return {
        result: session.vm.result,
        retained: items.includes(item),
        tradeItem: session.playerTrade[0],
      };
    };
    expect(run("picked-up")).toMatchObject({ result: 1, retained: false });
    expect(run("hand-occupied")).toMatchObject({ result: 0, retained: true });
    expect(run("too-heavy")).toMatchObject({ result: 1, retained: false, tradeItem: { listIndex: 322 } });
    expect(run("too-heavy", true, true)).toMatchObject({ result: 2, retained: false });
    expect(run("too-heavy", true, false)).toMatchObject({ result: 3, retained: false });
  });

  it("suspends the VM for native half-second pause units and resumes with one", () => {
    let scheduled: { milliseconds: number; resume: () => void } | undefined;
    const storage = createConversationStorage();
    storage.globals.set(1, [2]);
    const session = new ConversationSession(
      1,
      importedCallRecord("pause", 1),
      new GameStrings(new Map([[100, [""]]])),
      npc,
      player,
      storage,
      1,
      {
        ...emptyServices,
        schedulePause: (milliseconds, resume) => {
          scheduled = { milliseconds, resume };
        },
      },
    );
    session.start();
    expect(session.vm.isSuspended).toBe(true);
    expect(scheduled?.milliseconds).toBe(1000);
    scheduled?.resume();
    expect(session.state).toBe("ended");
    expect(session.vm.result).toBe(1);
  });

  it("routes conversation print output to the native game message scroll", () => {
    let printed = "";
    const storage = createConversationStorage();
    storage.globals.set(1, [1]);
    const session = new ConversationSession(
      1,
      importedCallRecord("print", 1),
      new GameStrings(new Map([[100, ["", "A distant mechanism moves. "]]])),
      npc,
      player,
      storage,
      1,
      { ...emptyServices, printMessage: (text) => { printed = text; } },
    );
    session.start();
    expect(printed).toBe("A distant mechanism moves.");
    expect(session.lines).toEqual([]);
  });

  it("imports scaled source actor variables and commits exported player state", () => {
    const importedNpc = {
      ...npc,
      quality: 27,
      owner: 18,
      mobile: { ...npc.mobile!, hitPoints: 20, goal: 5, goalTarget: 1, whoAmI: 0 },
    };
    const importedPlayer = { ...player, gender: 1, foodLevel: 77, poisonStrength: 3 };
    const record: ConversationRecord = {
      stringBlock: 100,
      memorySlotCount: 9,
      imports: [
        ["play_health", 0],
        ["new_player_exp", 1],
        ["npc_health", 2],
        ["npc_xhome", 3],
        ["npc_yhome", 4],
        ["npc_name", 5],
        ["npc_attitude", 6],
        ["play_sex", 7],
        ["play_hunger", 8],
      ].map(([name, idOrAddress]) => ({
        name: String(name),
        idOrAddress: Number(idOrAddress),
        importType: 0x10f,
        returnType: 0x129,
      })),
      instructions: Int16Array.from([0x26]),
    };
    let committed: Parameters<NonNullable<ConversationServices["commitPlayerUpdate"]>>[0] | undefined;
    const strings = new GameStrings(new Map([
      [4, Array.from({ length: 0x80 }, (_value, index) => `object ${index}`)],
      [100, [""]],
    ]));
    const session = new ConversationSession(
      1,
      record,
      strings,
      importedNpc,
      importedPlayer,
      createConversationStorage(),
      1,
      {
        ...emptyServices,
        tradeProfile: () => ({
          threshold: 0,
          patience: 0,
          appraisal: 0,
          level: 4,
          vitality: 40,
          arms: 12,
          power: 18,
        }),
        commitPlayerUpdate: (update) => { committed = update; },
      },
    );
    expect(Array.from({ length: 9 }, (_value, index) => session.vm.stackAt(index))).toEqual([
      256, 0, 128, 27, 18, 0x845, 0, 1, 77,
    ]);
    expect(session.localString(0x845)).toBe("object 69");
    session.vm.setImportedVariable("play_hp", 40);
    session.vm.setImportedVariable("play_mana", 12);
    session.vm.setImportedVariable("play_poison", 5);
    session.vm.setImportedVariable("play_hunger", 66);
    session.vm.setImportedVariable("new_player_exp", 150);
    session.finish();
    expect(committed).toEqual({
      vitality: 40,
      mana: 12,
      poisonStrength: 5,
      foodLevel: 66,
      experienceDelta: 150,
    });
  });

  it("pauses for an original menu list and resumes with its one-based answer", () => {
    const record: ConversationRecord = {
      stringBlock: 100,
      memorySlotCount: 3,
      imports: [{ name: "babl_menu", idOrAddress: 42, importType: 0x111, returnType: 0x129 }],
      instructions: Int16Array.from([
        0x16, 3, 0x27,
        0x16, 0, 0x16, 1, 0x14, 42,
        0x24, 0x23, 0x26,
      ]),
    };
    const strings = new GameStrings(new Map([[100, ["", "First", "Second", "Welcome"]]]));
    const storage = createConversationStorage();
    storage.globals.set(1, [1, 2, 0]);
    const session = new ConversationSession(1, record, strings, npc, player, storage, 1);

    session.start();
    expect(session.lines).toEqual([{ speaker: "npc", text: "Welcome" }]);
    expect(session.options.map((option) => option.text)).toEqual(["First", "Second"]);
    expect(session.state).toBe("menu");
    expect(session.choose(1)).toBe(true);
    expect(session.state).toBe("ended");
    expect(session.vm.result).toBe(2);
    expect(npc.mobile!.talkedTo).toBe(true);
  });

  it("suspends bytecode at a full native thirteen-line conversation scroll", () => {
    const record: ConversationRecord = {
      stringBlock: 100,
      memorySlotCount: 1,
      imports: [],
      instructions: Int16Array.from([0x16, 1, 0x27, 0x26]),
    };
    const strings = new GameStrings(new Map([[100, ["", "A long speech"]]]));
    const session = new ConversationSession(
      1,
      record,
      strings,
      npc,
      player,
      createConversationStorage(),
      1,
      {
        playerItems: () => [],
        npcItems: () => [],
        addPlayerItem: () => false,
        removePlayerItem: () => false,
        createNpcItem: () => npc,
        placeNpcItem: () => false,
        gronkDoor: () => 0,
        removeTalker: () => undefined,
        setRaceAttitude: () => undefined,
        setAttitude: () => undefined,
        transcriptLineCount: () => 14,
      },
    );

    session.start();
    expect(session.state).toBe("more");
    expect(session.vm.isSuspended).toBe(true);
    expect(session.continueMore()).toBe(true);
    expect(session.state).toBe("ended");
  });
});
