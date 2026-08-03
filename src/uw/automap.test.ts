import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLevel, parseTerrainTypes } from "./formats";
import { renderAutomapIndices, revealAutomap } from "./automap";

describe("UW1 automap", () => {
  it("reveals the source five-by-five visibility footprint and renders three-pixel tiles", () => {
    const level = parseLevel(
      new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")),
      0,
      parseTerrainTypes(new Uint8Array(readFileSync("original/UW/DATA/TERRAIN.DAT"))),
    );
    expect(level.automap.every((value) => value === 0xff)).toBe(true);
    expect(revealAutomap(level, 32, 2)).toBeGreaterThan(0);
    expect(level.automap[2 * 64 + 32]! & 0x0f).toBe(level.tiles[2 * 64 + 32]!.type);
    const blank = new Uint8Array(readFileSync("original/UW/DATA/BLNKMAP.BYT"));
    const rendered = renderAutomapIndices(level, blank);
    expect(rendered).toHaveLength(64_000);
    expect(rendered).not.toEqual(blank);
    for (const y of [0, 1, 5, 6, 7, 8]) {
      expect(rendered[(5 + y) * 320 + 303]).toBe(blank[(18 + y) * 320 + 303]);
    }
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 5; x += 1) {
        expect(rendered[(7 + y) * 320 + 301 + x]).toBe(blank[(19 + y) * 320 + 301 + x]);
      }
    }
  });
});
