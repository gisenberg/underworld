import { describe, expect, it } from "vitest";
import { preparedSpell, spellCastResult } from "./spells";

describe("UW1 runic magic", () => {
  it("resolves the original ordered rune combinations and circles", () => {
    expect(preparedSpell([8, 11])?.name).toBe("Light");
    expect(preparedSpell([15, 5])?.name).toBe("Fireball");
    expect(preparedSpell([21, 15, 23])?.name).toBe("Tremor");
    expect(preparedSpell([11, 8])).toBeUndefined();
  });

  it("enforces level, triple-circle mana cost, failure and backfire", () => {
    const fireball = preparedSpell([15, 5]);
    expect(spellCastResult(fireball, 8, 30, 30, 30)).toBe("level");
    expect(spellCastResult(fireball, 9, 14, 30, 30)).toBe("mana");
    expect(spellCastResult(fireball, 9, 15, 0, 3)).toBe("backfire");
    expect(spellCastResult(fireball, 9, 15, 0, 8)).toBe("failure");
    expect(spellCastResult(fireball, 9, 15, 15, 1)).toBe("success");
  });
});
