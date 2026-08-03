import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePaletteLighting, vanillaSquareRoot } from "./lighting";

describe("UW1 palette lighting", () => {
  it("decodes the exact source mappings and eight distance profiles", () => {
    const lighting = parsePaletteLighting(
      new Uint8Array(readFileSync("original/UW/DATA/LIGHT.DAT")),
      new Uint8Array(readFileSync("original/UW/DATA/SHADES.DAT")),
      new Uint8Array(readFileSync("original/UW/DATA/MONO.DAT")),
    );
    expect(lighting.mappings.slice(0, 256)).toEqual(Uint8Array.from({ length: 256 }, (_, index) => index));
    expect(lighting.profiles).toHaveLength(8);
    expect(lighting.monochromeMappings).toHaveLength(4096);
    expect(lighting.profiles[0]).toMatchObject({
      shading: 56,
      startingLevel: 5,
      startDistance: -3,
      viewingDistance: 3,
      textureDistance: 16,
    });
    expect([...lighting.profiles[0]!.levels]).toEqual([5, 11, 14, 14, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]);
    expect([...lighting.profiles[6]!.levels]).toEqual([0, 3, 6, 9, 12, 14, 14, 14, 15, 15, 15, 15, 15, 15, 15, 15]);
  });

  it("matches the original five-iteration integer square-root edge case", () => {
    expect(vanillaSquareRoot(8)).toBe(3);
    expect(vanillaSquareRoot(128)).toBe(11);
  });
});
