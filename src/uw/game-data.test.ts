import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  containerContents,
  formatObjectName,
  isSourceUndead,
  lookAtObjectText,
  parseCommonObjectProperties,
  parseConversationArchive,
  parseGameStrings,
  parseObjectProperties,
  simpleObjectName,
  sourceObjectDescription,
  sourceBonesIdentityText,
  sourcePunctuatedLookText,
  sourceScaledDamage,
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

  it("builds the source quality, quantity, and appraisal magic description", () => {
    const strings = parseGameStrings(dataPath("STRINGS.PAK"));
    const properties = parseCommonObjectProperties(dataPath("COMOBJ.DAT"));
    const object: LevelObject = {
      listIndex: 300,
      itemId: 0,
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
      specialLink: 1,
      quality: 63,
      hidden: false,
      quantityFlag: false,
    };
    expect(sourceObjectDescription(strings, properties, object)).toBe("an excellent hand axe");
    expect(sourceObjectDescription(strings, properties, object, { magical: true })).toBe(
      "an excellent magical hand axe",
    );
    expect(sourceObjectDescription(strings, properties, object, { suffix: " of Accuracy" })).toBe(
      "an excellent hand axe of Accuracy",
    );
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
    expect(properties[0x10]!.stackable).toBe(0);
    expect(properties[7]!.stackable).toBe(1);
    expect(properties[10]!.cullingPriority).toBe(15);
    expect(properties[258]!.cullingPriority).toBe(12);
    expect(properties[0x14]!.projectileCullingPriority).toBe(9);
    expect(properties[0x164]).toMatchObject({ isCollisionSurface: true, noCollision: false });
    expect(properties[0x170]).toMatchObject({ isCollisionSurface: false, noCollision: true });
  });

  it("decodes the packed mobile loot-spawned flag", () => {
    const level = parseLevel(dataPath("LEV.ARK"), 1);
    expect(level.objectTable[254]!.mobile).toMatchObject({ lootSpawned: true, whoAmI: 2 });
    expect(level.objects.filter((object) => object.mobile?.lootSpawned)).toHaveLength(2);
    expect(level.objectTable[235]!.mobile).toMatchObject({
      targetZHeight: 5,
      targetX: 40,
      targetY: 5,
      swingChargeIndex: 0,
    });
  });

  it("decodes the exact projectile damage used by UW1 offensive spells", () => {
    const objectProperties = parseObjectProperties(dataPath("OBJECTS.DAT"));
    const projectiles = objectProperties.rangedProjectiles;
    expect(projectiles[7]!.damage).toBe(8);
    expect(projectiles[5]!.damage).toBe(16);
    expect(projectiles[4]!.damage).toBe(28);
    expect(projectiles[6]!.damage).toBe(8);
    expect(objectProperties.critters[0x45 - 0x40]).toMatchObject({
      spells: [49, 49, -1],
      spellPower: 24,
      caster: true,
    });
    expect(objectProperties.critters[0x60 - 0x40]).toMatchObject({
      spells: [-1, -1, 8],
      spellPower: 4,
      caster: false,
    });
    expect(objectProperties.critters[0x74 - 0x40]!.poisonDamage).toBe(10);
  });

  it("decodes the source ANIMO.GR frame ranges from OBJECTS.DAT", () => {
    const animations = parseObjectProperties(dataPath("OBJECTS.DAT")).animations;
    expect(animations).toHaveLength(16);
    expect(animations[0]).toEqual({ type: 0x21, startFrame: 0, frameCount: 5 });
    expect(animations[2]).toEqual({ type: 0x21, startFrame: 21, frameCount: 5 });
    expect(animations[11]).toEqual({ type: 0x21, startFrame: 45, frameCount: 5 });
    expect(animations[13]).toEqual({ type: 0, startFrame: 0, frameCount: 0 });
  });

  it("applies the source UW1 magic and elemental resistance mask", () => {
    expect(sourceScaledDamage(20, 0, 3, () => 0)).toBe(20);
    expect(sourceScaledDamage(20, 1, 3, () => 0)).toBe(0);
    expect(sourceScaledDamage(20, 1, 3, () => 0.999)).toBe(20);
    expect(sourceScaledDamage(20, 2, 3, () => 0.4)).toBe(0);
    expect(sourceScaledDamage(20, 2, 3, () => 0.999)).toBe(20);
    expect(sourceScaledDamage(20, 0x10, 0x13, () => 0.999)).toBe(0);
    expect(sourceScaledDamage(20, 3, 3, () => 0.999)).toBe(0);
  });

  it("uses the COMOBJ.DAT anti-undead damage bit for exact UW1 classification", () => {
    const properties = parseCommonObjectProperties(dataPath("COMOBJ.DAT"));
    const undead = Array.from({ length: 64 }, (_, index) => index + 0x40)
      .filter((itemId) => isSourceUndead(properties, itemId));
    expect(undead).toEqual([0x4a, 0x61, 0x63, 0x64, 0x65, 0x69, 0x6e, 0x71]);
    expect(isSourceUndead(properties, 0x40)).toBe(false);
    expect(isSourceUndead(properties, 0x7f)).toBe(false);
  });

  it("identifies the owner-tagged Garamon bones and empty grave records", () => {
    const graveLevel = parseLevel(dataPath("LEV.ARK"), 4);
    const bonesLevel = parseLevel(dataPath("LEV.ARK"), 7);
    const bones = bonesLevel.objects.filter((object) =>
      object.itemId >= 0xc2 && object.itemId <= 0xc6 && object.owner === 62);
    expect(bones).toHaveLength(1);
    expect(bones[0]).toMatchObject({ itemId: 0xc6, quantityFlag: true, specialLink: 1 });
    const grave = graveLevel.objects.find((object) =>
      object.itemId === 0x165 && object.specialLink === 0x221);
    expect(grave).toMatchObject({ tileX: 54, tileY: 54 });
    expect(sourceBonesIdentityText(parseGameStrings(dataPath("STRINGS.PAK")), bones[0]!)).toBeUndefined();
  });

  it("adds the native owner identity after ordinary bone descriptions", () => {
    const strings = parseGameStrings(dataPath("STRINGS.PAK"));
    expect(sourceBonesIdentityText(strings, { itemId: 0xc4, owner: 63, specialLink: 1 })).toBe(
      "It looks to be that of an adventurer.",
    );
    expect(sourceBonesIdentityText(strings, { itemId: 0xc6, owner: 1, specialLink: 1 })).toContain(
      "They look to be those of",
    );
    expect(sourceBonesIdentityText(strings, { itemId: 0xc4, owner: 0, specialLink: 1 })).toBeUndefined();
    expect(sourcePunctuatedLookText("You see a key\nThe handle is worn.")).toBe(
      "You see a key.\nThe handle is worn.",
    );
  });

  it("retains the exact UW1 pole identities and use-result strings", () => {
    const strings = parseGameStrings(dataPath("STRINGS.PAK"));
    expect(strings.get(4, 0xd8)).toBe("a_pole");
    expect(strings.get(4, 0xe7)).toBe("the_Key of Infinity");
    expect(strings.get(1, 157)).toBe("Using the pole you trigger the switch.\n");
    expect(strings.get(1, 158)).toBe("The pole cannot be used on that.\n");
    const counts = Array.from({ length: 9 }, (_, index) =>
      parseLevel(dataPath("LEV.ARK"), index).objects.filter((object) => object.itemId === 0xd8).length);
    expect(counts).toEqual([3, 0, 0, 0, 0, 1, 0, 0, 0]);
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
