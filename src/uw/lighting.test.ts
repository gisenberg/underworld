import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { parsePalette } from "./formats";
import {
  attachSourcePaletteIndices,
  parsePaletteLighting,
  sourceObjectShadeLevel,
  sourceStaticObjectCoordinates,
  sourcePaletteIndexTexture,
  sourceTileDistanceBand,
  sourceTransferColourIndex,
  vanillaSquareRoot,
} from "./lighting";

describe("UW1 palette lighting", () => {
  it("decodes the exact source mappings and eight distance profiles", () => {
    const lighting = parsePaletteLighting(
      new Uint8Array(readFileSync("original/UW/DATA/LIGHT.DAT")),
      new Uint8Array(readFileSync("original/UW/DATA/SHADES.DAT")),
      new Uint8Array(readFileSync("original/UW/DATA/MONO.DAT")),
      new Uint8Array(readFileSync("original/UW/DATA/XFER.DAT")),
    );
    expect(lighting.mappings.slice(0, 256)).toEqual(Uint8Array.from({ length: 256 }, (_, index) => index));
    expect(lighting.profiles).toHaveLength(8);
    expect(lighting.monochromeMappings).toHaveLength(4096);
    expect(lighting.transferMappings).toHaveLength(1536);
    expect(sourceTransferColourIndex(lighting.transferMappings, 0xfb, 0)).toBe(0xf1);
    expect(sourceTransferColourIndex(lighting.transferMappings, 0xfc, 0)).toBe(0x9e);
    expect(sourceTransferColourIndex(lighting.transferMappings, 0xfd, 0)).toBe(0xbe);
    expect(sourceTransferColourIndex(lighting.transferMappings, 0xfe, 0)).toBe(0xdd);
    expect(sourceTransferColourIndex(lighting.transferMappings, 0xff, 0)).toBe(0xcf);
    expect(sourceTransferColourIndex(lighting.transferMappings, 0x80, 0)).toBe(0x80);
    expect(lighting.profiles[0]).toMatchObject({
      shading: 56,
      startingLevel: 5,
      startDistance: -3,
      viewingDistance: 3,
      textureDistance: 16,
    });
    expect([...lighting.profiles[0]!.levels]).toEqual([5, 11, 14, 14, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15]);
    expect([...lighting.profiles[6]!.levels]).toEqual([0, 3, 6, 9, 12, 14, 14, 14, 15, 15, 15, 15, 15, 15, 15, 15]);
    expect(sourceObjectShadeLevel(lighting.profiles[0]!, 0, 0, 0, 0, 0, 0)).toBe(5);
    expect(sourceObjectShadeLevel(lighting.profiles[0]!, 0, 0, 0, 1, 0, 0)).toBe(9);
    expect(sourceObjectShadeLevel(lighting.profiles[0]!, 0, 0, 0, 1, 1, 0)).toBe(11);
    expect(sourceObjectShadeLevel(lighting.profiles[0]!, 0, 0, 0, 40, 40, 4)).toBe(14);
  });

  it("matches the original five-iteration integer square-root edge case", () => {
    expect(vanillaSquareRoot(8)).toBe(3);
    expect(vanillaSquareRoot(128)).toBe(11);
  });

  it("assigns one source distance band to every sample in a dungeon tile", () => {
    expect(sourceTileDistanceBand(10.1, -21.9, 10.9, -21.1)).toBe(0);
    expect(sourceTileDistanceBand(10.1, -21.9, 11.1, -21.1)).toBe(1);
    expect(sourceTileDistanceBand(10.1, -21.9, 12.1, -19.9)).toBe(3);
    expect(sourceTileDistanceBand(0.5, -0.5, 40.5, -40.5)).toBe(15);
  });

  it("reconstructs a static object's centered fixed-point source origin", () => {
    expect(sourceStaticObjectCoordinates({ tileX: 10, tileY: 20, x: 3, y: 6, z: 80 })).toEqual({
      worldX: 10.4375,
      mapY: 20.8125,
      height: 2.5,
    });
  });

  it("preserves exact source indices when equal palette colours light differently", () => {
    const palette = parsePalette(new Uint8Array(readFileSync("original/UW/DATA/PALS.DAT")));
    expect([...palette.slice(1 * 4, 1 * 4 + 3)]).toEqual([...palette.slice(3 * 4, 3 * 4 + 3)]);
    const mappings = new Uint8Array(readFileSync("original/UW/DATA/LIGHT.DAT"));
    expect(mappings[1 + 14 * 256]).toBe(1);
    expect(mappings[3 + 14 * 256]).toBe(3);

    const texture = new THREE.DataTexture();
    texture.flipY = true;
    const indices = Uint8Array.of(1, 3, 0xfe);
    const attached = attachSourcePaletteIndices(texture, indices, 3, 1);
    expect(sourcePaletteIndexTexture(texture)).toBe(attached);
    expect([...(attached.image.data as Uint8Array)]).toEqual([1, 3, 0xfe]);
    expect(attached.flipY).toBe(true);
  });
});
