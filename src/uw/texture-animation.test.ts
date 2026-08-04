import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { attachSourcePaletteIndices, sourcePaletteIndexTexture } from "./lighting";
import { rotatePaletteIndices, rotatePaletteRange, TextureAnimation } from "./texture-animation";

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

    expect([...rotatePaletteIndices(Uint8Array.of(47, 48, 49, 50, 51, 52), 48, 4, true)])
      .toEqual([47, 49, 50, 51, 48, 52]);
    expect([...rotatePaletteIndices(Uint8Array.of(15, 16, 17, 22, 23, 24), 16, 8, false)])
      .toEqual([15, 23, 16, 21, 22, 24]);
  });

  it("advances the exact source-index texture with its visible palette animation", () => {
    const indices = Uint8Array.of(48, 51);
    const texture = new THREE.DataTexture(new Uint8Array(8), 2, 1, THREE.RGBAFormat);
    attachSourcePaletteIndices(texture, indices, 2, 1);
    const animation = new TextureAnimation(2);
    animation.add(texture, indices, indexedPalette(), 48, 4, true);
    animation.update(0.6);
    expect([...(sourcePaletteIndexTexture(texture)!.image.data as Uint8Array)]).toEqual([49, 48]);
  });
});
