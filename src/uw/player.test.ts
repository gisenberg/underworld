import { describe, expect, it } from "vitest";
import {
  levelForExperience,
  maximumManaForSkill,
  maximumVitalityForLevel,
  terrainMovementMultiplier,
} from "./player";

describe("UW1 character progression", () => {
  it("uses the sixteen 600-point experience bands and the 9600 cap", () => {
    expect(levelForExperience(50)).toBe(1);
    expect(levelForExperience(600)).toBe(1);
    expect(levelForExperience(601)).toBe(2);
    expect(levelForExperience(9000)).toBe(15);
    expect(levelForExperience(9600)).toBe(16);
    expect(levelForExperience(99_999)).toBe(16);
  });

  it("derives vitality and mana maxima from level and attributes", () => {
    expect(maximumVitalityForLevel(20, 1)).toBe(34);
    expect(maximumVitalityForLevel(20, 2)).toBe(38);
    expect(maximumManaForSkill(12, 0)).toBe(0);
    expect(maximumManaForSkill(16, 8)).toBe(16);
  });

  it("applies swimming skill and lava movement rates", () => {
    expect(terrainMovementMultiplier(false, false, 0)).toBe(1);
    expect(terrainMovementMultiplier(true, false, 0)).toBe(0.3);
    expect(terrainMovementMultiplier(true, false, 15)).toBe(0.5);
    expect(terrainMovementMultiplier(true, false, 30)).toBe(1);
    expect(terrainMovementMultiplier(false, true, 30)).toBe(0.5);
  });
});
