import { describe, expect, it } from "vitest";
import { ConversationSession, createConversationStorage } from "./conversation";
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
    talkedTo: false,
    attitude: 0,
    height: 16,
    homeX: 1,
    homeY: 1,
    npcHeading: 0,
    hunger: 0,
    whoAmI: 1,
  },
};

describe("conversation session", () => {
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
        placeNpcItem: () => undefined,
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
