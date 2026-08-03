import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  containerContents,
  formatObjectName,
  lookAtObjectText,
  parseCommonObjectProperties,
  parseConversationArchive,
  parseGameStrings,
  simpleObjectName,
} from "./game-data";
import { parseLevel, type LevelObject } from "./formats";

const dataPath = (name: string): Uint8Array => new Uint8Array(readFileSync(`original/UW/DATA/${name}`));

describe("original Ultima Underworld gameplay data", () => {
  it("decodes every Huffman string block and native object noun", () => {
    const strings = parseGameStrings(dataPath("STRINGS.PAK"));
    expect(strings.blockIds).toContain(4);
    expect(strings.get(1, 260)).toBe("You see ");
    expect(strings.get(4, 0)).toBe("a_hand axe");
    expect(simpleObjectName(strings, 0)).toBe("a hand axe");
  });

  it("decodes all conversation headers, imports, and signed VM instructions", () => {
    const conversations = parseConversationArchive(dataPath("CNV.ARK"));
    expect(conversations).toHaveLength(320);
    expect(conversations[0]).toBeUndefined();
    expect(conversations[1]!.stringBlock).toBe(3585);
    expect(conversations[1]!.memorySlotCount).toBe(34);
    expect(conversations[1]!.imports).toHaveLength(82);
    expect(conversations[1]!.instructions).toHaveLength(1774);
    expect(conversations[6]!.instructions[0x076e]).toBe(0x0016);
    expect(conversations[15]!.instructions[0x0584]).toBe(0x0666);
    expect(conversations[23]!.instructions[0x04fd]).toBe(3);
    expect(conversations[1]!.imports.every((entry) => entry.name.length > 0)).toBe(true);
  });

  it("applies the original object quantity grammar", () => {
    const strings = parseGameStrings(dataPath("STRINGS.PAK"));
    const object: LevelObject = {
      listIndex: 300,
      itemId: 0x10,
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
      specialLink: 3,
      quality: 0,
      hidden: false,
      quantityFlag: true,
    };
    expect(formatObjectName(strings, object)).not.toContain("_");
    expect(formatObjectName(strings, object)).toContain("3 ");
  });

  it("formats source NPC mood and known-name look text", () => {
    const strings = parseGameStrings(dataPath("STRINGS.PAK"));
    const level = parseLevel(dataPath("LEV.ARK"), 0);
    const npc = level.objects.find((object) => object.itemId >= 0x40 && object.itemId < 0x80 && object.mobile?.whoAmI === 20);
    expect(npc).toBeDefined();
    npc!.mobile!.talkedTo = true;
    const text = lookAtObjectText(strings, npc!);
    expect(text).toContain(strings.get(5, 96 + npc!.mobile!.attitude).trim());
    expect(text).toContain(strings.get(7, npc!.mobile!.whoAmI + 16).trim());
  });

  it("loads all source-authored object capabilities", () => {
    const properties = parseCommonObjectProperties(dataPath("COMOBJ.DAT"));
    expect(properties).toHaveLength(512);
    expect(properties.filter((property) => property.canBePickedUp).length).toBeGreaterThan(100);
    expect(properties.filter((property) => property.isContainer).length).toBeGreaterThan(10);
    expect(properties[0]!.mass).toBeGreaterThan(0);
  });

  it("follows native container link and item-next chains", () => {
    const properties = parseCommonObjectProperties(dataPath("COMOBJ.DAT"));
    const level = parseLevel(dataPath("LEV.ARK"), 0);
    const containers = level.objects.filter((object) => properties[object.itemId]?.isContainer);
    expect(containers.length).toBeGreaterThan(0);
    const populated = containers.find((object) => containerContents(level, object).length > 0);
    expect(populated).toBeDefined();
    for (const item of containerContents(level, populated!)) {
      expect(level.objectTable[item.listIndex]).toBe(item);
      expect(item.tileX).toBe(-1);
      expect(item.tileY).toBe(-1);
    }
  });
});
