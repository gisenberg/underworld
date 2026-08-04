import { describe, expect, it } from "vitest";
import {
  preparedSpell,
  sourceRunicSpellDuration,
  sourceSpellDurationFromMinor,
  spellCastResult,
  sourceBackfireCurseDice,
  UW1_SPELLS,
} from "./spells";

describe("UW1 runic magic", () => {
  it("resolves the original ordered rune combinations and circles", () => {
    expect(preparedSpell([8, 11])?.name).toBe("Light");
    expect(preparedSpell([15, 5])?.name).toBe("Fireball");
    expect(preparedSpell([21, 15, 23])?.name).toBe("Tremor");
    expect(preparedSpell([21, 10, 2])?.name).toBe("Armageddon");
    expect(preparedSpell([11, 8])).toBeUndefined();
  });

  it("converts a backfire into the source half-circle curse dice", () => {
    expect(sourceBackfireCurseDice(UW1_SPELLS[0]!)).toBe(0);
    expect(sourceBackfireCurseDice(UW1_SPELLS.find((spell) => spell.circle === 5)!)).toBe(2);
    expect(sourceBackfireCurseDice(UW1_SPELLS.find((spell) => spell.circle === 8)!)).toBe(4);
  });

  it("enforces level, triple-circle mana cost, failure and backfire", () => {
    const fireball = preparedSpell([15, 5]);
    expect(spellCastResult(fireball, 8, 30, 30, 30)).toBe("level");
    expect(spellCastResult(fireball, 9, 14, 30, 30)).toBe("mana");
    expect(spellCastResult(fireball, 9, 15, 0, 7)).toBe("backfire");
    expect(spellCastResult(fireball, 9, 15, 0, 8)).toBe("failure");
    expect(spellCastResult(fireball, 9, 15, 0, 20)).toBe("failure");
    expect(spellCastResult(fireball, 9, 15, 0, 21)).toBe("success");
    expect(spellCastResult(fireball, 9, 15, 15, 5)).toBe("failure");
    expect(spellCastResult(fireball, 9, 15, 15, 6)).toBe("success");
    expect(spellCastResult(fireball, 9, 15, 15, 30)).toBe("success");
  });

  it("uses the recovered source stability dice for runic effect durations", () => {
    const light = preparedSpell([8, 11])!;
    const resistBlows = preparedSpell([1, 8, 18])!;
    expect(sourceRunicSpellDuration(light, () => 0)).toBe(567);
    expect(sourceRunicSpellDuration(light, () => 0.999)).toBe(1764);
    expect(sourceRunicSpellDuration(resistBlows, () => 0)).toBe(42);
    expect(sourceRunicSpellDuration(resistBlows, () => 0.999)).toBe(126);
    expect(sourceSpellDurationFromMinor(0x46, () => 0)).toBe(168);
    expect(sourceSpellDurationFromMinor(0x46, () => 0.999)).toBe(462);
    for (const definition of UW1_SPELLS.filter((candidate) => candidate.target === "duration")) {
      expect(sourceRunicSpellDuration(definition, () => 0), definition.name).toBeGreaterThan(0);
    }
  });
});
