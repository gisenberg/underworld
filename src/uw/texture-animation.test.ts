import { describe, expect, it } from "vitest";
import { rotatePaletteRange } from "./texture-animation";

function indexedPalette(): Uint8Array {
  const palette = new Uint8Array(256 * 4);
  for (let index = 0; index < 256; index += 1) palette[index * 4] = index;
  return palette;
}

describe("Ultima Underworld texture animation", () => {
  it("rotates water colours forward and lava colours backward", () => {
    const water = rotatePaletteRange(indexedPalette(), 48, 4, true);
    expect([48, 49, 50, 51].map((index) => water[index * 4])).toEqual([49, 50, 51, 48]);

    const lava = rotatePaletteRange(indexedPalette(), 16, 8, false);
    expect([16, 17, 18, 19, 20, 21, 22, 23].map((index) => lava[index * 4]))
      .toEqual([23, 16, 17, 18, 19, 20, 21, 22]);
  });
});
