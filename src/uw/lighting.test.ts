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
  sourceRasterFixedStep,
  sourceRendererSquareRoot,
  sourceClipTerrainPolygon,
  sourceStaticObjectCoordinates,
  sourceTerrainIndexAndShade,
  sourceTerrainSurfaceShade,
  sourceTerrainUsesReducedTexture,
  sourceTerrainTexelCentredUv,
  sourceTerrainVertexShadeLevel,
  sourceTerrainUsesPerspective,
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

  it("uses the complete software-polygon raster for detailed terrain", () => {
    const shader = {
      vertexShader: "void main() {\n#include <project_vertex>\n}",
      fragmentShader: "void main() {}",
    };
    injectSourceTerrainTextureInterpolation(shader);
    expect(shader.vertexShader).toContain("sourceAffineUvTimesClipW = vMapUv * gl_Position.w");
    expect(shader.vertexShader).toContain("attribute float sourceRasterPolygon");
    expect(shader.fragmentShader).toContain("floor(sourceRasterFace + 0.5) * 64.0");
    expect(shader.fragmentShader).toContain("sourceAffineUvTimesClipW / sourceAffineClipW");
    expect(shader.fragmentShader).toContain("sourceTerrainRasterModes");
    expect(shader.fragmentShader).toContain("perspective > 0.5 ? perspectiveUv");
    expect(shader.fragmentShader).toContain("sourceWallRasterUv(mappedUv)");
    expect(shader.fragmentShader).toContain("sourceTerrainView");
    expect(shader.fragmentShader).toContain("112.0 - gl_FragCoord.y");
    expect(shader.fragmentShader).not.toContain("centreDelta");
    expect(shader.fragmentShader).not.toContain("mappedUv.x = 1.0 - mappedUv.x");
    expect(shader.fragmentShader).not.toContain("sourceTerrainFloorUv");
    expect(shader.fragmentShader).toContain("mappedUv.y = 1.0 - mappedUv.y");
    expect(shader.fragmentShader).toContain("float textureUnits = sourceRasterFace < 0.5 ? 31.0 : 63.0");
    expect(shader.fragmentShader).toContain("float textureSize = sourceRasterFace < 0.5 ? 32.0 : 64.0");
    expect(shader.fragmentShader).toContain("return (mappedUv * (textureSize - 1.0) + 0.5) / textureSize");
    expect(shader.fragmentShader).toContain("uvsA[0] = vec2(0.0, 1.0)");
    expect(shader.fragmentShader).toContain("sourceWallClipPlane");
    expect(shader.fragmentShader).toContain("sourceTerrainCameraShade(cameraPosition)");
    expect(shader.fragmentShader).toContain("sourceWallClipValue(previous.w, current.w, amount, 1.0)");
    expect(shader.fragmentShader).toContain("verticesA[index].w");
    expect(shader.fragmentShader).toContain("uniform mat4 sourceTerrainView");
    expect(shader.fragmentShader).toContain("sourceRasterPolygonValid > 0.5");
    expect(shader.fragmentShader).toContain("mappedUv = sourceWallRasterUv(mappedUv)");
    expect(shader.fragmentShader).not.toContain("if (sourceRasterFace > 0.5) mappedUv");
    expect(shader.fragmentShader).not.toContain("sourceRasterFace > 0.5 && perspective < 0.5");
    expect(shader.fragmentShader).toContain("float polygonMode = floor(sourceRasterPolygonValid + 0.5)");
    expect(shader.fragmentShader).toContain("countA = 3");
    expect(shader.fragmentShader).toContain("float firstRow = floor(firstPoint.y + 65.0 / 65536.0)");
    expect(shader.fragmentShader).toContain("float leftPixel = floor(left.x + 65.0 / 65536.0)");
    expect(shader.fragmentShader).toContain("sourceRasterFixedStep(firstPoint.x, secondPoint.x, rowCount, 1.0)");
    expect(shader.fragmentShader).toContain("sourceRasterFixedStep(left.y, right.y, span, textureUnits)");
    expect(shader.fragmentShader).toContain("sourceTerrainWallShade = right.w");
    expect(shader.fragmentShader).toContain("201.890625");
    expect(shader.fragmentShader).toContain("-127.98828125");
    expect(shader.fragmentShader).toContain("-195.28125");
    expect(shader.fragmentShader).toContain("sourceTerrainRendererSquareRoot");
  });

  it("clips terrain UVs at the source frustum before raster interpolation", () => {
    const clipped = sourceClipTerrainPolygon([
      { x: 0.5, y: -0.5, z: -1.5, u: 0, v: 1, shade: 6 },
      { x: 1.5, y: -0.5, z: -0.5, u: 1, v: 1, shade: 10 },
      { x: 1.5, y: 0.5, z: -0.5, u: 1, v: 0, shade: 10 },
      { x: 0.5, y: 0.5, z: -1.5, u: 0, v: 0, shade: 6 },
    ]);

    expect(clipped).toHaveLength(4);
    expect(clipped[1]).toMatchObject({ x: 1, z: -1, u: 0.5, v: 1, shade: 8 });
    expect(clipped[2]).toMatchObject({ x: 1, z: -1, u: 0.5, v: 0, shade: 8 });
  });

  it("truncates signed 16.16 raster increments before repeated addition", () => {
    expect(sourceRasterFixedStep(0, 1, 10, 63)).toBe(412876 / (63 * 65536));
    expect(sourceRasterFixedStep(1, 0, 10, 63)).toBe(-412876 / (63 * 65536));
    expect(sourceRasterFixedStep(12.25, 40.75, 7)).toBe(266825 / 65536);
    expect(sourceRasterFixedStep(1, 2, 0)).toBe(0);
  });

  it("centres source terrain coordinates on the 64 by 64 texel grid", () => {
    expect(sourceTerrainTexelCentredUv(0)).toBe(0.5 / 64);
    expect(sourceTerrainTexelCentredUv(1)).toBe(63.5 / 64);
    expect(sourceTerrainTexelCentredUv(0.5)).toBe(32 / 64);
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
    expect(sourceTerrainSurfaceShade(11, 6, 16, 0)).toBe(11);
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

  it("matches the software rasterizer's adaptive perspective branch", () => {
    expect(sourceTerrainUsesPerspective([384, 640, 384, 640], [-100, 100, 100, -100])).toBe(false);
    expect(sourceTerrainUsesPerspective([128, 384, 128, 384], [-100, 100, 100, -100])).toBe(true);
    expect(sourceTerrainUsesPerspective([-1, 255, -1, 255], [-100, 100, 100, -100])).toBe(true);
    expect(sourceTerrainUsesPerspective([128, 384, 128, 384], [42, 42, 42, 42])).toBe(true);
  });
});
