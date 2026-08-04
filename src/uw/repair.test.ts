import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseObjectProperties } from "./game-data";
import type { LevelObject } from "./formats";
import {
  repairDifficultyIndex,
  repairDurationSeconds,
  repairObjectSkillCheck,
  sourceObjectDurability,
} from "./repair";

const properties = parseObjectProperties(
  new Uint8Array(readFileSync("original/UW/DATA/OBJECTS.DAT")),
);

function object(itemId: number): LevelObject {
  return {
    listIndex: 1,
    itemId,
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
    specialLink: 0,
    quality: 20,
    hidden: false,
    quantityFlag: false,
  };
}

describe("UW1 repair", () => {
  it("takes repairability and durability from the source weapon and armour tables", () => {
    expect(sourceObjectDurability(object(0), properties)).toBe(properties.meleeWeapons[0]!.durability);
    expect(sourceObjectDurability(object(0x20), properties)).toBe(properties.armour[0]!.durability);
    expect(sourceObjectDurability(object(0x18), properties)).toBe(-1);
    expect(sourceObjectDurability(object(0x90), properties)).toBe(-1);
  });

  it("selects the five source difficulty strings and repair duration", () => {
    expect(repairDifficultyIndex(5, 30)).toBe(0);
    expect(repairDifficultyIndex(10, 20)).toBe(1);
    expect(repairDifficultyIndex(15, 10)).toBe(3);
    expect(repairDifficultyIndex(30, 0)).toBe(4);
    expect(repairDurationSeconds(10, 8, 20)).toBe(720);
    expect(repairDurationSeconds(4, 30, 40)).toBe(2280);
  });

  it("matches no-effect, partial, full, damaged, and destroyed outcomes", () => {
    expect(repairObjectSkillCheck(20, 20, 30, () => 0.5)).toEqual({
      result: 1, quality: 20, destroyed: false,
    });
    expect(repairObjectSkillCheck(10, 20, 10, () => 0.55)).toEqual({
      result: 2, quality: 25, destroyed: false,
    });
    expect(repairObjectSkillCheck(10, 20, 10, () => 0.999)).toEqual({
      result: 3, quality: 63, destroyed: false,
    });
    const partialRandom = [0, 0.999, 0][Symbol.iterator]();
    expect(repairObjectSkillCheck(0, 20, 30, () => partialRandom.next().value ?? 0)).toEqual({
      result: -1, quality: 16, destroyed: false,
    });
    expect(repairObjectSkillCheck(0, 20, 30, () => 0)).toEqual({
      result: -2, quality: 0, destroyed: true,
    });
  });
});
