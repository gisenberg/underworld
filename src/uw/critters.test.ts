import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  critterPageBase,
  parseCritterAssociations,
  parseCritterPages,
} from "./critters";

const critterFile = (name: string): Uint8Array => (
  new Uint8Array(readFileSync(`original/UW/CRIT/${name}`))
);

describe("original Ultima Underworld critter resources", () => {
  it("maps all 64 critter item types through ASSOC.ANM", () => {
    const associations = parseCritterAssociations(critterFile("ASSOC.ANM"));
    expect(associations).toHaveLength(64);
    expect(associations[0]).toEqual({ animationId: 0o26, auxiliaryPalette: 0 });
    expect(associations[63]).toEqual({ animationId: 0o32, auxiliaryPalette: 0 });
    expect(new Set(associations.map((entry) => entry.animationId)).size).toBe(32);
  });

  it("decodes every frame and animation segment from all 32 page pairs", () => {
    const expectedFrameCounts = [
      83, 65, 66, 34, 69, 49, 45, 63,
      61, 38, 48, 70, 36, 38, 80, 47,
      64, 63, 49, 53, 49, 63, 41, 8,
      14, 81, 63, 68, 30, 69, 6, 8,
    ];

    for (let animationId = 0; animationId < 32; animationId += 1) {
      const base = critterPageBase(animationId);
      const critter = parseCritterPages([
        critterFile(`${base}.N00`),
        critterFile(`${base}.N01`),
      ], 0);
      expect(critter.frames).toHaveLength(expectedFrameCounts[animationId]!);
      expect(critter.animations.filter(Boolean).length).toBeGreaterThan(0);
      for (const frame of critter.frames) {
        expect(frame.pixels).toHaveLength(frame.width * frame.height);
        expect(frame.hotspotX).toBeLessThanOrEqual(frame.width);
        expect(frame.hotspotY).toBeLessThanOrEqual(frame.height);
      }
    }
  });
});
