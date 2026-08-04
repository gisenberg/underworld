import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { parsePalette } from "./formats";
import {
  SOURCE_TERRAIN_RENDER_SCALE,
  attachSourceReducedPaletteIndices,
  attachSourcePaletteIndices,
  injectSourceTerrainTextureInterpolation,
  parsePaletteLighting,
  sourceObjectShadeLevel,
  sourceRendererSquareRoot,
  sourceStaticObjectCoordinates,
  sourceTerrainIndexAndShade,
  sourceTerrainSurfaceShade,
  sourceTerrainUsesReducedTexture,
  sourceTerrainFixedPointUnits,
  sourceTerrainSampleUv,
  sourceTerrainTexelAddress,
  sourceIndexProgramInputs,
  sourceTerrainVertexShadeLevel,
  sourcePaletteIndexTexture,
  sourceReducedPaletteIndexTexture,
  sourceTileDistanceBand,
  sourceTileWithinView,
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
      flatFillCutoff: 16,
      reducedTextureCutoff: 16,
    });
    expect(lighting.profiles[3]).toMatchObject({ flatFillCutoff: 16, reducedTextureCutoff: 15 });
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

  it("matches the terrain renderer's four unsigned Newton steps", () => {
    expect(sourceRendererSquareRoot(0)).toBe(4);
    expect(sourceRendererSquareRoot(36)).toBe(6);
    expect(sourceRendererSquareRoot(72)).toBe(8);
    expect(sourceRendererSquareRoot(238)).toBe(15);
    expect(sourceRendererSquareRoot(0x1_0000)).toBe(4);
  });

  it("assigns one source distance band to every sample in a dungeon tile", () => {
    expect(sourceTileDistanceBand(10.1, -21.9, 10.9, -21.1)).toBe(0);
    expect(sourceTileDistanceBand(10.1, -21.9, 11.1, -21.1)).toBe(1);
    expect(sourceTileDistanceBand(10.1, -21.9, 12.1, -19.9)).toBe(3);
    expect(sourceTileDistanceBand(0.5, -0.5, 40.5, -40.5)).toBe(15);
  });

  it("stops submitting terrain beyond the source profile's view cutoff", () => {
    expect(sourceTileWithinView({ viewingDistance: 3 }, 3)).toBe(true);
    expect(sourceTileWithinView({ viewingDistance: 3 }, 4)).toBe(false);
    expect(sourceTileWithinView({ viewingDistance: 7 }, 7)).toBe(true);
    expect(sourceTileWithinView({ viewingDistance: 7 }, 8)).toBe(false);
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

  it("interpolates terrain UVs perspective-correct and samples the source ramp", () => {
    const shader = {
      vertexShader: "void main() {\n#include <project_vertex>\n}",
      fragmentShader: "void main() {}",
    };
    injectSourceTerrainTextureInterpolation(shader);
    expect(shader.vertexShader).toContain("sourceRasterTile = sourceTile");
    expect(shader.vertexShader).toContain("sourceRasterFace = sourceFace");
    // The software polygon reconstruction and the screen-affine path are gone:
    // every terrain surface interpolates its UVs perspective-correct and only
    // the texel addressing reproduces the source fixed-point ramp.
    expect(shader.fragmentShader).not.toContain("sourceWallRasterUv");
    expect(shader.fragmentShader).not.toContain("sourceAffineUvTimesClipW");
    expect(shader.fragmentShader).not.toContain("sourceTerrainRasterModes");
    expect(shader.fragmentShader).not.toContain("sourceTerrainView");
    expect(shader.fragmentShader).not.toContain("mappedUv.y = 1.0 - mappedUv.y");
    expect(shader.fragmentShader).not.toContain("(mappedUv * (textureSize - 1.0) + 0.5)");
    expect(shader.fragmentShader).toContain(
      "return vec2(size * 256.0 - 1.0, size * size - 1.0);",
    );
    expect(shader.fragmentShader).toContain(
      "vec2 range = sourceTerrainFixedPointUnits(size) / vec2(256.0, size);",
    );
    expect(shader.fragmentShader).toContain("vec2 texel = mod(floor(unitUv * range), size);");
    expect(shader.fragmentShader).toContain("sourceRasterFace < 0.5 ? 32.0 : 64.0");
  });

  it("distinguishes every program input the source index material can change", () => {
    // Object materials swap their map, alpha map and palette-index binding
    // between frames. Each of those changes the program Three.js must compile,
    // and missing one leaves the material drawing through a program whose
    // samplers no longer match, which strict drivers reject with 1282.
    const material = new THREE.MeshBasicMaterial();
    const texture = new THREE.Texture();
    const base = sourceIndexProgramInputs(material, null);

    expect(sourceIndexProgramInputs(material, null)).toBe(base);
    expect(sourceIndexProgramInputs(material, texture)).not.toBe(base);

    material.map = texture;
    const withMap = sourceIndexProgramInputs(material, null);
    expect(withMap).not.toBe(base);

    material.alphaMap = texture;
    expect(sourceIndexProgramInputs(material, null)).not.toBe(withMap);

    material.alphaMap = null;
    material.alphaTest = 0.5;
    expect(sourceIndexProgramInputs(material, null)).not.toBe(withMap);
  });

  it("carries the source fixed-point ranges for each texture axis", () => {
    // U is 8.8 fixed point and V is pre-scaled by the texture width, so the
    // corner values are one unit below the texture size on both axes.
    expect(sourceTerrainFixedPointUnits(32)).toEqual({ u: 32 * 256 - 1, v: 32 * 32 - 1 });
    expect(sourceTerrainFixedPointUnits(64)).toEqual({ u: 64 * 256 - 1, v: 64 * 64 - 1 });
    expect(sourceTerrainFixedPointUnits(64).u / 256).toBe(64 - 1 / 256);
    expect(sourceTerrainFixedPointUnits(64).v / 64).toBe(64 - 1 / 64);
  });

  it("truncates the source polygon coordinate ramp to address a texel", () => {
    expect(sourceTerrainTexelAddress(0, 64, "u")).toBe(0);
    expect(sourceTerrainTexelAddress(1, 64, "u")).toBe(63);
    expect(sourceTerrainTexelAddress(1, 64, "v")).toBe(63);
    // A texel-centred ramp over 63 units would report 32 here. The source
    // ramp stops one fixed-point unit short of 64, so the truncation is 31.
    expect(sourceTerrainTexelAddress(0.5, 64, "u")).toBe(31);
    expect(sourceTerrainTexelAddress(0.5, 32, "u")).toBe(15);
    expect(sourceTerrainTexelAddress(0.5, 32, "v")).toBe(15);
  });

  it("gives every texel an equal share of the polygon", () => {
    for (const size of [16, 32, 64]) {
      const counts = new Array<number>(size).fill(0);
      const samples = size * 64;
      for (let step = 0; step < samples; step += 1) {
        const texel = sourceTerrainTexelAddress((step + 0.5) / samples, size, "u");
        counts[texel] = (counts[texel] ?? 0) + 1;
      }
      expect(new Set(counts).size).toBe(1);
    }
  });

  it("mirrors the sampled row for the flipY palette-index upload", () => {
    expect(sourceTerrainSampleUv(0, 0, 64)).toEqual({ u: 0.5 / 64, v: 63.5 / 64 });
    expect(sourceTerrainSampleUv(1, 1, 64)).toEqual({ u: 63.5 / 64, v: 0.5 / 64 });
    expect(sourceTerrainSampleUv(0.5, 0.5, 32)).toEqual({ u: 15.5 / 32, v: 16.5 / 32 });
  });

  it("computes the source fixed-point shade at terrain vertices", () => {
    const profile = { shading: 56, startingLevel: 5, startDistance: -3 };
    expect(SOURCE_TERRAIN_RENDER_SCALE).toEqual({
      x: 201.890625,
      y: 127.98828125,
      z: 195.28125,
    });
    expect(sourceTerrainVertexShadeLevel(profile, 0, 0, 0, 0, 0, 0)).toBe(5);
    expect(sourceTerrainVertexShadeLevel(profile, 0, 0, 0, 1, 0, 0)).toBe(7);
    expect(sourceTerrainVertexShadeLevel(profile, 0, 0, 0, 1, 1, 0)).toBe(9);
    expect(sourceTerrainVertexShadeLevel(profile, 32.5, 2.5, 3.640625, 33, 4, 3)).toBe(9);
    expect(sourceTerrainVertexShadeLevel(profile, 0, 0, 0, 40, 40, 4)).toBe(15);
  });

  it("uses raw high-detail terrain until the source flat-fill cutoff", () => {
    expect(sourceTerrainIndexAndShade(150, 77, 14, 16)).toEqual({ index: 150, shade: 0 });
    expect(sourceTerrainIndexAndShade(150, 77, 14, 14)).toEqual({ index: 77, shade: 10 });
    expect(sourceTerrainIndexAndShade(150, 77, 3, 3)).toEqual({ index: 77, shade: 0 });
    // Floors now take the per-fragment camera shade like walls, a chosen
    // smoothing departure from the source's per-tile LOS floor shade.
    expect(sourceTerrainSurfaceShade(11, 6, 16, 0)).toBe(6);
    expect(sourceTerrainSurfaceShade(11, 6, 16, 2)).toBe(6);
    expect(sourceTerrainSurfaceShade(11, 6, 16, 0, true)).toBe(6);
    expect(sourceTerrainSurfaceShade(15, 10, 14, 0)).toBe(11);
  });

  it("selects the executable's reduced terrain archives at the second SHADES cutoff", () => {
    expect(sourceTerrainUsesReducedTexture(14, 15)).toBe(false);
    expect(sourceTerrainUsesReducedTexture(15, 15)).toBe(true);
    const full = new THREE.Texture();
    const reduced = new THREE.Texture();
    attachSourcePaletteIndices(full, new Uint8Array(32 * 32), 32, 32);
    const reducedIndices = attachSourcePaletteIndices(reduced, new Uint8Array(16 * 16).fill(7), 16, 16);
    attachSourceReducedPaletteIndices(full, reduced);
    expect(sourceReducedPaletteIndexTexture(full)).toBe(reducedIndices);
  });

});
