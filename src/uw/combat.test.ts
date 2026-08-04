import { describe, expect, it } from "vitest";
import {
  SkillRollResult,
  chargeDamage,
  criticalDamage,
  damageRoll,
  flankingBonus,
  skillRoll,
  sourcePlayerMeleeDamage,
  sourcePlayerMeleeAttackScore,
  sourcePlayerMeleeMaximumDamage,
  sourcePlayerMeleeStrikeVertical,
} from "./combat";

describe("source combat calculations", () => {
  it("uses the four native skill-roll thresholds", () => {
    expect(skillRoll(0, 0, () => 0)).toBe(SkillRollResult.CriticalFailure);
    expect(skillRoll(10, 0, () => 0)).toBe(SkillRollResult.Failure);
    expect(skillRoll(16, 0, () => 0)).toBe(SkillRollResult.Success);
    expect(skillRoll(29, 0, () => 0)).toBe(SkillRollResult.CriticalSuccess);
  });

  it("rolls one d6 per six damage and one die for the remainder", () => {
    expect(damageRoll(14, () => 0)).toBe(3);
    expect(damageRoll(14, () => 0.999)).toBe(14);
  });

  it("applies source charge scaling and critical multiplication", () => {
    expect(chargeDamage(10, 0, 64, 128)).toBe(5);
    expect(chargeDamage(10, 100, 64, 128)).toBe(10);
    expect(chargeDamage(1, 0, 64, 128)).toBe(0);
    expect(criticalDamage(7, SkillRollResult.CriticalSuccess, () => 0)).toBe(7);
    expect(criticalDamage(7, SkillRollResult.CriticalSuccess, () => 0.999)).toBe(14);
    expect(sourcePlayerMeleeDamage(14, 0, 64, 128, 3, false, () => 0)).toBe(4);
    expect(sourcePlayerMeleeDamage(14, 100, 64, 128, 0, true, () => 0.999)).toBe(28);
  });

  it("uses circular eight-heading flanking bonuses", () => {
    expect(flankingBonus(0, 0)).toBe(0);
    expect(flankingBonus(0, 2)).toBe(2);
    expect(flankingBonus(0, 4)).toBe(4);
    expect(flankingBonus(0, 7)).toBe(1);
  });

  it("uses source armed, unarmed, normal, and easy player attack bases", () => {
    expect(sourcePlayerMeleeMaximumDamage(27, 30, 14, 3, true)).toBe(20);
    expect(sourcePlayerMeleeMaximumDamage(27, 30, 99, 99, false)).toBe(20);
    expect(sourcePlayerMeleeAttackScore(20, 18, 21, 3, 2, false)).toBe(36);
    expect(sourcePlayerMeleeAttackScore(20, 18, 21, 3, 2, true)).toBe(43);
    expect(sourcePlayerMeleeStrikeVertical(8, 24, 2, 0)).toEqual({ bottom: 8, top: 28 });
    expect(sourcePlayerMeleeStrikeVertical(8, 24, 2, 2)).toEqual({ bottom: 24, top: 44 });
    expect(sourcePlayerMeleeStrikeVertical(8, 24, 2, 3)).toEqual({ bottom: 32, top: 52 });
  });
});
