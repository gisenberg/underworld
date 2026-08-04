import * as THREE from "three";
import { MAP_SIZE, type Level, type LevelObject } from "./formats";
import {
  injectSourceModelVisibility,
  SOURCE_MODEL_VISIBILITY_KEY,
} from "./model-shader";
import { sourceRandomModulo } from "./rng";
import { SOURCE_TERRAIN_RENDER_SCALE } from "./rendering";
import { sourceTileVisibilityWithProjectionOverlap } from "./visibility";

export { SOURCE_TERRAIN_RENDER_SCALE } from "./rendering";

export interface ShadeProfile {
  shading: number;
  startingLevel: number;
  startDistance: number;
  viewingDistance: number;
  flatFillCutoff: number;
  reducedTextureCutoff: number;
  levels: Uint8Array;
}

export interface PaletteLightingData {
  mappings: Uint8Array;
  monochromeMappings: Uint8Array;
  transferMappings: Uint8Array;
  profiles: ShadeProfile[];
}

const XFER_TABLE_COUNT = 6;

const SOURCE_TERRAIN_SHADE_GLSL = `
  vec3 sourceTerrainCameraPosition(vec3 viewPosition) {
    return floor(viewPosition * vec3(
      ${SOURCE_TERRAIN_RENDER_SCALE.x},
      ${-SOURCE_TERRAIN_RENDER_SCALE.y},
      ${-SOURCE_TERRAIN_RENDER_SCALE.z}
    ));
  }
  float sourceTerrainRendererSquareRoot(float value) {
    float operand = mod(max(0.0, floor(value)), 65536.0);
    float estimate = 64.0;
    estimate = floor((estimate + floor(operand / estimate)) / 2.0);
    estimate = floor((estimate + floor(operand / estimate)) / 2.0);
    estimate = floor((estimate + floor(operand / estimate)) / 2.0);
    estimate = floor((estimate + floor(operand / estimate)) / 2.0);
    return estimate;
  }
  float sourceTerrainCameraShade(vec3 cameraPosition) {
    vec3 shifted = floor(cameraPosition / 32.0);
    float distance = sourceTerrainRendererSquareRoot(dot(shifted, shifted));
    float falloff = max(0.0,
      floor(distance * sourceTerrainShadeProfile.x / 64.0) +
      sourceTerrainShadeProfile.z
    );
    return min(15.0, falloff + sourceTerrainShadeProfile.y);
  }
  float sourceTerrainVertexShade(vec3 viewPosition) {
    return sourceTerrainCameraShade(sourceTerrainCameraPosition(viewPosition));
  }
`;

const SOURCE_TERRAIN_VISIBILITY_GLSL = `
  float sourceFlagSet(float flags, float mask) {
    return mod(floor(flags / mask), 2.0);
  }

  float sourceTerrainFaceVisible(float flags, float face, float cardinal) {
    float submitted = sourceFlagSet(flags, 128.0);
    if (face < 0.5) return submitted;
    if (face > 4.5) {
      return submitted * sourceFlagSet(flags, 64.0) * sourceFlagSet(flags, 4.0);
    }
    vec2 direction = face < 1.5 ? vec2(-1.0, 0.0)
      : face < 2.5 ? vec2(1.0, 0.0)
      : face < 3.5 ? vec2(0.0, 1.0)
      : vec2(0.0, -1.0);
    vec2 lateral = cardinal < 0.5 ? vec2(1.0, 0.0)
      : cardinal < 1.5 ? vec2(0.0, -1.0)
      : cardinal < 2.5 ? vec2(-1.0, 0.0)
      : vec2(0.0, 1.0);
    vec2 forward = cardinal < 0.5 ? vec2(0.0, 1.0)
      : cardinal < 1.5 ? vec2(1.0, 0.0)
      : cardinal < 2.5 ? vec2(0.0, -1.0)
      : vec2(-1.0, 0.0);
    float mask = distance(direction, lateral) < 0.1 ? 32.0
      : distance(direction, forward) < 0.1 ? 16.0
      : distance(direction, -lateral) < 0.1 ? 8.0
      : 0.0;
    return mask > 0.0 ? submitted * sourceFlagSet(flags, mask) : 0.0;
  }
`;

interface SourceTerrainTextureShader {
  vertexShader: string;
  fragmentShader: string;
}

export function injectSourceTerrainTextureInterpolation(shader: SourceTerrainTextureShader): void {
  shader.vertexShader = `
    attribute vec4 sourceWallEndpoints;
    attribute vec4 sourceWallHeights;
    attribute float sourceRasterPolygon;
    varying vec2 sourceAffineUvTimesClipW;
    varying float sourceAffineClipW;
    varying vec2 sourceRasterTile;
    varying float sourceRasterFace;
    varying vec4 sourceRasterWallEndpoints;
    varying vec4 sourceRasterWallHeights;
    varying float sourceRasterPolygonValid;
  ` + shader.vertexShader.replace(
    "#include <project_vertex>",
    `#include <project_vertex>
    sourceAffineUvTimesClipW = vMapUv * gl_Position.w;
    sourceAffineClipW = gl_Position.w;
    sourceRasterTile = sourceTile;
    sourceRasterFace = sourceFace;
    sourceRasterWallEndpoints = sourceWallEndpoints;
    sourceRasterWallHeights = sourceWallHeights;
    sourceRasterPolygonValid = sourceRasterPolygon;`,
  );
  shader.fragmentShader = `
    uniform sampler2D sourceTerrainRasterModes;
    uniform sampler2D sourceTerrainTileShades;
    uniform sampler2D sourceTerrainReducedIndexMap;
    uniform float sourceTerrainReducedIndexValid;
    uniform float sourceTerrainReducedTextureCutoff;
    uniform mat4 sourceTerrainView;
    uniform vec3 sourceTerrainShadeProfile;
    varying vec2 sourceAffineUvTimesClipW;
    varying float sourceAffineClipW;
    varying vec2 sourceRasterTile;
    varying float sourceRasterFace;
    varying vec4 sourceRasterWallEndpoints;
    varying vec4 sourceRasterWallHeights;
    varying float sourceRasterPolygonValid;
    float sourceTerrainWallShade = -1.0;
    float sourceRasterTrunc(float value) {
      return value < 0.0 ? ceil(value) : floor(value);
    }
    float sourceRasterFixedStep(float first, float second, float divisor, float units) {
      float deltaFixed = sourceRasterTrunc((second - first) * units * 65536.0);
      return sourceRasterTrunc(deltaFixed / divisor) / (units * 65536.0);
    }
    vec2 sourceRasterFixedStepUv(vec2 first, vec2 second, float divisor, vec2 units) {
      return vec2(
        sourceRasterFixedStep(first.x, second.x, divisor, units.x),
        sourceRasterFixedStep(first.y, second.y, divisor, units.y)
      );
    }
    // Commands 0x34 and 0x36 give each polygon corner a texture coordinate of
    // either zero or the texture size minus one fixed-point unit. U is 8.8
    // fixed point, so its unit is 1/256 of a texel. V is pre-scaled by the
    // texture width so the span loop can mask it straight into a row offset,
    // so its unit is 1/size of a texel.
    vec2 sourceTerrainFixedPointUnits(float size) {
      return vec2(size * 256.0 - 1.0, size * size - 1.0);
    }
    ${SOURCE_TERRAIN_SHADE_GLSL}
    vec4 sourceWallViewVertex(float worldX, float mapY, float height) {
      vec3 viewPosition = (sourceTerrainView * vec4(worldX, height, -mapY, 1.0)).xyz;
      vec3 cameraPosition = sourceTerrainCameraPosition(viewPosition);
      return vec4(cameraPosition, sourceTerrainCameraShade(cameraPosition));
    }
    vec2 sourceWallRasterPoint(vec3 viewPosition) {
      float divisor = max(1.0 / 65536.0, viewPosition.z);
      vec2 pixel = vec2(
        86.0 + viewPosition.x * 86.0 / divisor,
        56.0 + viewPosition.y * 56.0 / divisor
      );
      // seg004_0849_4E10 clamps projected Y but retains full 16.16 X/Y.
      return vec2(
        sourceRasterTrunc(pixel.x * 65536.0) / 65536.0,
        max(0.0, sourceRasterTrunc(pixel.y * 65536.0) / 65536.0)
      );
    }
    float sourceWallClipDistance(vec3 position, float plane) {
      float depth = position.z;
      return plane < 0.5 ? depth + position.x
        : plane < 1.5 ? depth - position.x
        : plane < 2.5 ? depth + position.y
        : depth - position.y;
    }
    float sourceWallClipValue(float first, float second, float amount, float units) {
      float deltaFixed = sourceRasterTrunc((second - first) * units * 65536.0);
      float interpolatedFixed = sourceRasterTrunc(deltaFixed * amount);
      return first + interpolatedFixed / (units * 65536.0);
    }
    void sourceWallClipPlane(
      vec4 inputVertices[8],
      vec2 inputUvs[8],
      int inputCount,
      float plane,
      vec2 textureUnits,
      out vec4 outputVertices[8],
      out vec2 outputUvs[8],
      out int outputCount
    ) {
      outputCount = 0;
      if (inputCount <= 0) return;
      vec4 previous = inputVertices[inputCount - 1];
      vec2 previousUv = inputUvs[inputCount - 1];
      float previousDistance = sourceWallClipDistance(previous.xyz, plane);
      bool previousInside = previousDistance > 0.0;
      for (int index = 0; index < 8; index++) {
        if (index >= inputCount) break;
        vec4 current = inputVertices[index];
        vec2 currentUv = inputUvs[index];
        float currentDistance = sourceWallClipDistance(current.xyz, plane);
        bool currentInside = currentDistance > 0.0;
        if (currentInside != previousInside) {
          float amount = sourceRasterTrunc(
            previousDistance / (previousDistance - currentDistance) * 65536.0
          ) / 65536.0;
          vec4 intersection = vec4(
            sourceWallClipValue(previous.x, current.x, amount, 1.0),
            sourceWallClipValue(previous.y, current.y, amount, 1.0),
            sourceWallClipValue(previous.z, current.z, amount, 1.0),
            sourceWallClipValue(previous.w, current.w, amount, 1.0)
          );
          vec2 intersectionUv = vec2(
            sourceWallClipValue(previousUv.x, currentUv.x, amount, textureUnits.x),
            sourceWallClipValue(previousUv.y, currentUv.y, amount, textureUnits.y)
          );
          outputVertices[outputCount] = intersection;
          outputUvs[outputCount] = intersectionUv;
          outputCount++;
        }
        if (currentInside) {
          outputVertices[outputCount] = current;
          outputUvs[outputCount] = currentUv;
          outputCount++;
        }
        previous = current;
        previousUv = currentUv;
        previousDistance = currentDistance;
        previousInside = currentInside;
      }
    }
    void sourceWallRasterIntersection(
      vec2 firstPoint,
      vec2 secondPoint,
      vec2 firstUv,
      vec2 secondUv,
      float firstShade,
      float secondShade,
      float scanY,
      vec2 textureUnits,
      inout vec4 left,
      inout vec4 right
    ) {
      // The edge setup routines add 0x41 and truncate the endpoint rows before
      // dividing every interpolant by their integer row difference. The full
      // fixed-point endpoint values remain the interpolation endpoints.
      float firstRow = floor(firstPoint.y + 65.0 / 65536.0);
      float secondRow = floor(secondPoint.y + 65.0 / 65536.0);
      if (abs(secondRow - firstRow) < 0.5) return;
      if (scanY < min(firstRow, secondRow) || scanY > max(firstRow, secondRow)) return;
      float rowCount = secondRow - firstRow;
      float rowOffset = scanY - firstRow;
      vec2 uvStep = sourceRasterFixedStepUv(firstUv, secondUv, rowCount, textureUnits);
      vec4 intersection = vec4(
        firstPoint.x + sourceRasterFixedStep(firstPoint.x, secondPoint.x, rowCount, 1.0) * rowOffset,
        firstUv.x + uvStep.x * rowOffset,
        firstUv.y + uvStep.y * rowOffset,
        firstShade + sourceRasterFixedStep(firstShade, secondShade, rowCount, 1.0) * rowOffset
      );
      if (intersection.x < left.x) left = intersection;
      if (intersection.x > right.x) right = intersection;
    }
    vec2 sourceWallRasterUv(vec2 fallbackUv) {
      bool horizontal = sourceRasterFace < 0.5;
      vec4 verticesA[8];
      vec4 verticesB[8];
      vec2 uvsA[8];
      vec2 uvsB[8];
      verticesA[0] = sourceWallViewVertex(
        sourceRasterWallEndpoints.x,
        sourceRasterWallEndpoints.y,
        sourceRasterWallHeights.x
      );
      verticesA[1] = sourceWallViewVertex(
        sourceRasterWallEndpoints.z,
        horizontal ? sourceRasterWallEndpoints.y : sourceRasterWallEndpoints.w,
        sourceRasterWallHeights.y
      );
      verticesA[2] = sourceWallViewVertex(
        sourceRasterWallEndpoints.z,
        sourceRasterWallEndpoints.w,
        sourceRasterWallHeights.z
      );
      verticesA[3] = sourceWallViewVertex(
        sourceRasterWallEndpoints.x,
        horizontal ? sourceRasterWallEndpoints.w : sourceRasterWallEndpoints.y,
        sourceRasterWallHeights.w
      );
      // Commands A0/A2 assign one complete texture to every submitted wall
      // polygon. The wall's world height does not scale or repeat the V axis.
      // The source vertex order is top-left, top-right, bottom-right,
      // bottom-left, while this reconstruction stores the inverse winding.
      uvsA[0] = vec2(0.0, 1.0);
      uvsA[1] = vec2(1.0, 1.0);
      uvsA[2] = vec2(1.0, 0.0);
      uvsA[3] = vec2(0.0, 0.0);
      int countA = 4;
      float polygonMode = floor(sourceRasterPolygonValid + 0.5);
      if (polygonMode > 1.5) {
        vec4 corner2 = verticesA[2];
        vec4 corner3 = verticesA[3];
        vec2 cornerUv2 = uvsA[2];
        vec2 cornerUv3 = uvsA[3];
        if (polygonMode < 2.5) {
          // South-west, south-east, north-east.
        } else if (polygonMode < 3.5) {
          // South-west, south-east, north-west.
          verticesA[2] = corner3;
          uvsA[2] = cornerUv3;
        } else if (polygonMode < 4.5) {
          // South-west, north-east, north-west.
          verticesA[1] = corner2;
          uvsA[1] = cornerUv2;
          verticesA[2] = corner3;
          uvsA[2] = cornerUv3;
        } else {
          // North-west, south-east, north-east.
          verticesA[0] = corner3;
          uvsA[0] = cornerUv3;
        }
        countA = 3;
      }
      int countB = 0;
      vec2 textureUnits = sourceTerrainFixedPointUnits(sourceRasterFace < 0.5 ? 32.0 : 64.0);
      sourceWallClipPlane(verticesA, uvsA, countA, 0.0, textureUnits, verticesB, uvsB, countB);
      sourceWallClipPlane(verticesB, uvsB, countB, 1.0, textureUnits, verticesA, uvsA, countA);
      sourceWallClipPlane(verticesA, uvsA, countA, 2.0, textureUnits, verticesB, uvsB, countB);
      sourceWallClipPlane(verticesB, uvsB, countB, 3.0, textureUnits, verticesA, uvsA, countA);
      if (countA <= 0) return fallbackUv;
      vec2 sourcePixel = floor(vec2(gl_FragCoord.x, 112.0 - gl_FragCoord.y));
      vec4 left = vec4(1000000.0, 0.0, 0.0, 0.0);
      vec4 right = vec4(-1000000.0, 0.0, 0.0, 0.0);
      for (int index = 0; index < 8; index++) {
        if (index >= countA) break;
        int nextIndex = index + 1;
        if (nextIndex >= countA) nextIndex = 0;
        vec3 firstVertex = verticesA[index].xyz;
        vec3 secondVertex = verticesA[nextIndex].xyz;
        sourceWallRasterIntersection(
          sourceWallRasterPoint(firstVertex),
          sourceWallRasterPoint(secondVertex),
          uvsA[index],
          uvsA[nextIndex],
          verticesA[index].w,
          verticesA[nextIndex].w,
          sourcePixel.y,
          textureUnits,
          left,
          right
        );
      }
      if (left.x > right.x) return fallbackUv;
      float leftPixel = floor(left.x + 65.0 / 65536.0);
      float rightPixel = floor(right.x + 65.0 / 65536.0);
      if (rightPixel <= leftPixel) {
        // The source inner loops still emit their separately sampled right
        // endpoint when the integer span length is zero.
        sourceTerrainWallShade = right.w;
        return right.yz;
      }
      float span = rightPixel - leftPixel;
      float spanOffset = clamp(sourcePixel.x - leftPixel, 0.0, span);
      sourceTerrainWallShade = left.w +
        sourceRasterFixedStep(left.w, right.w, span, 1.0) * spanOffset;
      vec2 spanStep = sourceRasterFixedStepUv(left.yz, right.yz, span, textureUnits);
      return left.yz + spanStep * spanOffset;
    }
    float sourceTerrainFullTextureSize() {
      return sourceRasterFace < 0.5 ? 32.0 : 64.0;
    }
    vec2 sourceTerrainUnitUv(vec2 perspectiveUv) {
      float rasterRow = sourceRasterTile.y + floor(sourceRasterFace + 0.5) * 64.0;
      float perspective = texture2D(sourceTerrainRasterModes, vec2(
        (sourceRasterTile.x + 0.5) / 64.0,
        (rasterRow + 0.5) / 384.0
      )).r;
      vec2 mappedUv = perspective > 0.5 ? perspectiveUv : sourceAffineUvTimesClipW / sourceAffineClipW;
      if (sourceRasterPolygonValid > 0.5 && sourceRasterFace > 0.5 && perspective < 0.5) {
        mappedUv = sourceWallRasterUv(mappedUv);
      }
      return mappedUv;
    }
    // The polygon corner coordinates run from zero to one fixed-point unit
    // below the texture size, and seg003_1DA addresses a texel by taking the
    // high byte of U and masking V into a row offset. Truncating that ramp
    // gives every texel an equal share of the polygon, unlike a zero to
    // size-minus-one ramp sampled at texel centres, which lands a texel late
    // across the middle of the surface.
    vec2 sourceTerrainSampleUv(vec2 unitUv, float size) {
      vec2 range = sourceTerrainFixedPointUnits(size) / vec2(256.0, size);
      // Wall geometry carries a V coordinate of (128 - floorHeight) / 32, which
      // reaches 4.0 on a full-height wall and repeats the texture that many
      // times. Wrapping rather than clamping keeps every repeat intact while
      // still addressing each one through the source ramp.
      vec2 texel = mod(floor(unitUv * range), size);
      // The software rasterizer treats archive row zero as texture coordinate
      // zero. Three.js uploads these palette textures with flipY enabled, so
      // address the mirrored row to preserve the source row direction.
      return vec2(texel.x + 0.5, size - 1.0 - texel.y + 0.5) / size;
    }
    float sourceTerrainTileShadeLevel() {
      return floor(texture2D(
        sourceTerrainTileShades,
        (sourceRasterTile + 0.5) / 64.0
      ).r * 255.0 + 0.5);
    }
  ` + shader.fragmentShader;
}

/**
 * Number of source fixed-point units spanning a full texture axis. Command
 * 0x34 and 0x36 corners carry either zero or this value, one unit below the
 * texture size: U is 8.8 fixed point with a 1/256 texel unit, and V is
 * pre-scaled by the texture width so the span loop can mask it directly into a
 * row offset, giving it a 1/size texel unit.
 */
export function sourceTerrainFixedPointUnits(size = 64): { u: number; v: number } {
  const dimension = Math.max(1, Math.trunc(size));
  return { u: dimension * 256 - 1, v: dimension * dimension - 1 };
}

/**
 * Texel addressed by a unit polygon coordinate. `seg003_1DA` takes the high
 * byte of the 8.8 U accumulator and masks the width-scaled V accumulator, so
 * the addressed texel is the truncation of a ramp that stops one fixed-point
 * unit short of the texture size. Every texel therefore covers an equal share
 * of the polygon.
 */
export function sourceTerrainTexelAddress(
  value: number,
  size = 64,
  axis: "u" | "v" = "u",
): number {
  const dimension = Math.max(1, Math.trunc(size));
  const units = sourceTerrainFixedPointUnits(dimension);
  const range = axis === "u" ? units.u / 256 : units.v / dimension;
  // Wall geometry repeats its texture vertically, so the address wraps rather
  // than clamping. Clamping collapsed every repeat past the first into the
  // final texel row.
  return ((Math.floor(value * range) % dimension) + dimension) % dimension;
}

/**
 * Normalized coordinate that a nearest sampler resolves to the source texel.
 * The palette-index textures are uploaded with flipY enabled, so the row is
 * mirrored to preserve the source archive row direction.
 */
export function sourceTerrainSampleUv(
  u: number,
  v: number,
  size = 64,
): { u: number; v: number } {
  const dimension = Math.max(1, Math.trunc(size));
  const column = sourceTerrainTexelAddress(u, dimension, "u");
  const row = sourceTerrainTexelAddress(v, dimension, "v");
  return {
    u: (column + 0.5) / dimension,
    v: (dimension - 1 - row + 0.5) / dimension,
  };
}

export function sourceRasterFixedStep(
  first: number,
  second: number,
  divisor: number,
  units = 1,
): number {
  if (!Number.isFinite(divisor) || divisor === 0 || !Number.isFinite(units) || units === 0) return 0;
  const deltaFixed = Math.trunc((second - first) * units * 0x1_0000);
  return Math.trunc(deltaFixed / divisor) / (units * 0x1_0000);
}

export interface SourceTerrainClipVertex {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
  shade: number;
}

function sourceClipPlaneDistance(vertex: SourceTerrainClipVertex, plane: number): number {
  const depth = -vertex.z;
  if (plane === 0) return depth + vertex.x;
  if (plane === 1) return depth - vertex.x;
  if (plane === 2) return depth - vertex.y;
  return depth + vertex.y;
}

function sourceClipFixedValue(
  first: number,
  second: number,
  amount: number,
  units: number,
): number {
  const deltaFixed = Math.trunc((second - first) * units * 0x1_0000);
  return first + Math.trunc(deltaFixed * amount) / (units * 0x1_0000);
}

export function sourceClipTerrainPolygon(
  vertices: readonly SourceTerrainClipVertex[],
  size = 64,
): SourceTerrainClipVertex[] {
  const units = sourceTerrainFixedPointUnits(size);
  let input = vertices.map((vertex) => ({ ...vertex }));
  for (let plane = 0; plane < 4 && input.length > 0; plane += 1) {
    const output: SourceTerrainClipVertex[] = [];
    let previous = input.at(-1)!;
    let previousDistance = sourceClipPlaneDistance(previous, plane);
    let previousInside = previousDistance > 0;
    for (const current of input) {
      const currentDistance = sourceClipPlaneDistance(current, plane);
      const currentInside = currentDistance > 0;
      if (currentInside !== previousInside) {
        const amount = Math.trunc(
          previousDistance / (previousDistance - currentDistance) * 0x1_0000,
        ) / 0x1_0000;
        output.push({
          x: sourceClipFixedValue(previous.x, current.x, amount, 1),
          y: sourceClipFixedValue(previous.y, current.y, amount, 1),
          z: sourceClipFixedValue(previous.z, current.z, amount, 1),
          u: sourceClipFixedValue(previous.u, current.u, amount, units.u),
          v: sourceClipFixedValue(previous.v, current.v, amount, units.v),
          shade: sourceClipFixedValue(previous.shade, current.shade, amount, 1),
        });
      }
      if (currentInside) output.push({ ...current });
      previous = current;
      previousDistance = currentDistance;
      previousInside = currentInside;
    }
    input = output;
  }
  return input;
}

export function sourceTerrainIndexAndShade(
  sourceIndex: number,
  representativeIndex: number,
  shadeLevel: number,
  flatFillCutoff: number,
): { index: number; shade: number } {
  const index = Math.max(0, Math.min(0xff, Math.trunc(sourceIndex)));
  const representative = Math.max(0, Math.min(0xff, Math.trunc(representativeIndex)));
  const shade = Math.max(0, Math.min(0x0f, Math.trunc(shadeLevel)));
  const threshold = Math.max(0, Math.trunc(flatFillCutoff));
  if (shade < threshold) return { index, shade: 0 };
  return { index: representative, shade: Math.max(0, shade - 4) };
}

export function sourceTerrainUsesReducedTexture(shadeLevel: number, reducedTextureCutoff: number): boolean {
  const shade = Math.max(0, Math.min(15, Math.trunc(shadeLevel)));
  return shade >= Math.max(0, Math.trunc(reducedTextureCutoff));
}

export function sourceTerrainSurfaceShade(
  tileShade: number,
  vertexShade: number,
  flatFillCutoff: number,
  sourceFace: number,
  sourceCeiling = false,
): number {
  const tile = Math.max(0, Math.min(15, Math.trunc(tileShade)));
  const vertex = Math.max(0, Math.min(15, Math.trunc(vertexShade)));
  if (tile >= Math.max(0, Math.trunc(flatFillCutoff))) return Math.max(0, tile - 4);
  return Math.trunc(sourceFace) === 0 && !sourceCeiling ? tile : vertex;
}

export function sourceTerrainUsesPerspective(
  cameraDepths: readonly number[],
  cameraHeights: readonly number[],
): boolean {
  if (cameraDepths.length === 0 || cameraDepths.length !== cameraHeights.length) return true;
  if (cameraHeights.every((height) => height === cameraHeights[0])) return true;
  let minimum = cameraDepths[0]!;
  let maximum = minimum;
  for (let index = 1; index < cameraDepths.length; index += 1) {
    minimum = Math.min(minimum, cameraDepths[index]!);
    maximum = Math.max(maximum, cameraDepths[index]!);
  }
  return minimum < 0 || maximum > (minimum + 1) * 2;
}

export function parseTransferMappings(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength !== XFER_TABLE_COUNT * 256) {
    throw new Error(`XFER.DAT has ${bytes.byteLength} bytes instead of 1536`);
  }
  return bytes.slice();
}

export function sourceTransferColourIndex(
  mappings: Uint8Array,
  overlayIndex: number,
  underlyingIndex: number,
): number {
  const table = (overlayIndex & 0xff) - 0xfb;
  if (table < 0 || table >= 5) return overlayIndex & 0xff;
  return mappings[table * 256 + (underlyingIndex & 0xff)] ?? (underlyingIndex & 0xff);
}

function signed16(bytes: Uint8Array, offset: number): number {
  const value = bytes[offset]! | bytes[offset + 1]! << 8;
  return value & 0x8000 ? value - 0x10000 : value;
}

function unsigned16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

export function vanillaSquareRoot(value: number): number {
  if (value <= 0) return 0;
  let estimate = value < 0x100 ? 4 : value < 0x1_0000 ? 0x40 : 0x400;
  for (let iteration = 0; iteration < 5; iteration += 1) {
    estimate = Math.floor((estimate + Math.floor(value / estimate)) / 2);
  }
  return estimate;
}

export function sourceRendererSquareRoot(value: number): number {
  const operand = Math.max(0, Math.floor(value)) & 0xffff;
  let estimate = 0x40;
  for (let iteration = 0; iteration < 4; iteration += 1) {
    estimate = Math.floor((estimate + Math.floor(operand / estimate)) / 2);
  }
  return estimate;
}

export function sourceTileDistanceBand(
  cameraWorldX: number,
  cameraWorldZ: number,
  sampleWorldX: number,
  sampleWorldZ: number,
): number {
  const deltaX = Math.floor(sampleWorldX) - Math.floor(cameraWorldX);
  const deltaZ = Math.floor(sampleWorldZ) - Math.floor(cameraWorldZ);
  return Math.min(15, vanillaSquareRoot(deltaX * deltaX + deltaZ * deltaZ));
}

export function sourceTileWithinView(
  profile: Pick<ShadeProfile, "viewingDistance">,
  distanceBand: number,
): boolean {
  return Math.max(0, Math.min(15, Math.trunc(distanceBand))) <= profile.viewingDistance;
}

export function sourceObjectShadeLevel(
  profile: Pick<ShadeProfile, "shading" | "startingLevel" | "startDistance">,
  cameraWorldX: number,
  cameraMapY: number,
  cameraHeight: number,
  objectWorldX: number,
  objectMapY: number,
  objectHeight: number,
): number {
  const rawDelta = (object: number, camera: number): number => (
    Math.floor((Math.round(object * 256) - Math.round(camera * 256)) / 32)
  );
  const deltaX = rawDelta(objectWorldX, cameraWorldX);
  const deltaY = rawDelta(objectMapY, cameraMapY);
  const deltaZ = rawDelta(objectHeight, cameraHeight);
  const distance = vanillaSquareRoot(deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ);
  const falloff = Math.max(0, Math.floor(distance * profile.shading / 64) + profile.startDistance);
  return Math.min(14, falloff + profile.startingLevel);
}

export function sourceTerrainVertexShadeLevel(
  profile: Pick<ShadeProfile, "shading" | "startingLevel" | "startDistance">,
  cameraWorldX: number,
  cameraMapY: number,
  cameraHeight: number,
  vertexWorldX: number,
  vertexMapY: number,
  vertexHeight: number,
): number {
  const transformed = (delta: number, scale: number): number => Math.floor(delta * scale);
  const deltaX = transformed(vertexWorldX - cameraWorldX, SOURCE_TERRAIN_RENDER_SCALE.x) >> 5;
  const deltaY = transformed(cameraHeight - vertexHeight, SOURCE_TERRAIN_RENDER_SCALE.y) >> 5;
  const deltaZ = transformed(vertexMapY - cameraMapY, SOURCE_TERRAIN_RENDER_SCALE.z) >> 5;
  const squaredDistance = (deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ) & 0xffff;
  const distance = sourceRendererSquareRoot(squaredDistance);
  const falloff = Math.max(0, Math.floor(distance * profile.shading / 64) + profile.startDistance);
  return Math.min(15, falloff + profile.startingLevel);
}

export function sourceStaticObjectCoordinates(
  object: Pick<LevelObject, "tileX" | "tileY" | "x" | "y" | "z">,
): { worldX: number; mapY: number; height: number } {
  return {
    worldX: object.tileX + (object.x + 0.5) / 8,
    mapY: object.tileY + (object.y + 0.5) / 8,
    height: object.z / 32,
  };
}

export function shadeLevels(profile: Omit<ShadeProfile, "levels">): Uint8Array {
  const levels = new Uint8Array(16);
  for (let distance = 0; distance < levels.length; distance += 1) {
    if (distance > profile.viewingDistance) {
      levels[distance] = 15;
      continue;
    }
    const root = vanillaSquareRoot((distance * 8) ** 2 * 2);
    const falloff = Math.max(0, Math.trunc(root * profile.shading / 64) + profile.startDistance);
    levels[distance] = Math.min(14, falloff + profile.startingLevel);
  }
  return levels;
}

export function parsePaletteLighting(
  lightBytes: Uint8Array,
  shadesBytes: Uint8Array,
  monochromeBytes: Uint8Array = lightBytes,
  transferBytes: Uint8Array = new Uint8Array(XFER_TABLE_COUNT * 256),
): PaletteLightingData {
  if (lightBytes.byteLength !== 16 * 256) {
    throw new Error(`LIGHT.DAT has ${lightBytes.byteLength} bytes instead of 4096`);
  }
  if (shadesBytes.byteLength !== 8 * 12) {
    throw new Error(`SHADES.DAT has ${shadesBytes.byteLength} bytes instead of 96`);
  }
  if (monochromeBytes.byteLength !== 16 * 256) {
    throw new Error(`MONO.DAT has ${monochromeBytes.byteLength} bytes instead of 4096`);
  }
  const profiles: ShadeProfile[] = [];
  for (let index = 0; index < 8; index += 1) {
    const offset = index * 12;
    const base = {
      shading: signed16(shadesBytes, offset),
      startingLevel: unsigned16(shadesBytes, offset + 2) & 0x0f,
      startDistance: signed16(shadesBytes, offset + 4),
      viewingDistance: unsigned16(shadesBytes, offset + 6) & 0x0f,
      flatFillCutoff: unsigned16(shadesBytes, offset + 8),
      reducedTextureCutoff: unsigned16(shadesBytes, offset + 10),
    };
    profiles.push({ ...base, levels: shadeLevels(base) });
  }
  return {
    mappings: lightBytes.slice(),
    monochromeMappings: monochromeBytes.slice(),
    transferMappings: parseTransferMappings(transferBytes),
    profiles,
  };
}

function srgbToLinear(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function dataTexture(data: Uint8Array, width: number, height: number, format: THREE.PixelFormat): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, width, height, format, THREE.UnsignedByteType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

const sourcePaletteIndexTextures = new WeakMap<THREE.Texture, THREE.DataTexture>();
const sourceReducedPaletteIndexTextures = new WeakMap<THREE.Texture, THREE.DataTexture>();

export function attachSourcePaletteIndices(
  texture: THREE.Texture,
  indices: Uint8Array,
  width: number,
  height: number,
): THREE.DataTexture {
  if (indices.byteLength !== width * height) {
    throw new RangeError(`Palette-index texture has ${indices.byteLength} pixels instead of ${width * height}`);
  }
  const indexTexture = dataTexture(indices.slice(), width, height, THREE.RedFormat);
  indexTexture.wrapS = texture.wrapS;
  indexTexture.wrapT = texture.wrapT;
  indexTexture.flipY = texture.flipY;
  indexTexture.needsUpdate = true;
  sourcePaletteIndexTextures.set(texture, indexTexture);
  return indexTexture;
}

export function sourcePaletteIndexTexture(texture: THREE.Texture): THREE.DataTexture | undefined {
  return sourcePaletteIndexTextures.get(texture);
}

export function attachSourceReducedPaletteIndices(
  texture: THREE.Texture,
  reducedTexture: THREE.Texture,
): void {
  const reducedIndices = sourcePaletteIndexTexture(reducedTexture);
  if (!reducedIndices) throw new Error("Reduced source texture has no palette-index attachment");
  sourceReducedPaletteIndexTextures.set(texture, reducedIndices);
}

export function sourceReducedPaletteIndexTexture(texture: THREE.Texture): THREE.DataTexture | undefined {
  return sourceReducedPaletteIndexTextures.get(texture);
}

function createColourIndexLookup(palette: Uint8Array): THREE.DataTexture {
  const size = 64;
  const width = 512;
  const pixels = new Uint8Array(size * size * size);
  const colours = Array.from({ length: 255 }, (_, offset) => {
    const index = offset + 1;
    return {
      index,
      red: srgbToLinear(palette[index * 4]!),
      green: srgbToLinear(palette[index * 4 + 1]!),
      blue: srgbToLinear(palette[index * 4 + 2]!),
    };
  });
  for (let blue = 0; blue < size; blue += 1) {
    for (let green = 0; green < size; green += 1) {
      for (let red = 0; red < size; red += 1) {
        const sampleRed = red / (size - 1);
        const sampleGreen = green / (size - 1);
        const sampleBlue = blue / (size - 1);
        let nearest = 1;
        let nearestDistance = Number.POSITIVE_INFINITY;
        for (const colour of colours) {
          const distance = (sampleRed - colour.red) ** 2 +
            (sampleGreen - colour.green) ** 2 +
            (sampleBlue - colour.blue) ** 2;
          if (distance < nearestDistance) {
            nearestDistance = distance;
            nearest = colour.index;
          }
        }
        pixels[blue * size * size + green * size + red] = nearest;
      }
    }
  }
  return dataTexture(pixels, width, pixels.length / width, THREE.RedFormat);
}

/**
 * The material properties that change which program Three.js compiles, plus
 * whether a palette-index map is bound. Any change here has to bump the
 * material version or the material keeps drawing with a stale program.
 */
export function sourceIndexProgramInputs(
  material: THREE.Material & { map?: THREE.Texture | null; alphaMap?: THREE.Texture | null },
  indexMap: THREE.Texture | null,
): string {
  return [
    material.map ? "map" : "no-map",
    material.alphaMap ? "alpha-map" : "no-alpha-map",
    material.alphaTest > 0 ? "alpha-test" : "no-alpha-test",
    indexMap ? "index-map" : "no-index-map",
  ].join(":");
}

/**
 * Raw per-pixel renderer state for one drawn frame, read back at the source
 * viewport resolution with row zero at the bottom.
 */
export interface SourceFrameBuffers {
  width: number;
  height: number;
  /**
   * Palette-index pass. Red is the source palette index, green is the shade
   * level, blue is the validity flag, and alpha is the flat-fill
   * representative index.
   */
  indices: Uint8Array;
  /**
   * Geometry ownership pass. Red and green are the source tile coordinates
   * scaled by 64, blue encodes the source face identifier as
   * `193 + face + ceiling * 6`, and alpha is the line-of-sight tile shade.
   */
  tiles: Uint8Array;
}

export class PaletteLightingRenderer {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly underTarget: THREE.WebGLRenderTarget;
  private readonly sourceIndexTarget: THREE.WebGLRenderTarget;
  private readonly underSourceIndexTarget: THREE.WebGLRenderTarget;
  private readonly sourceTileTarget: THREE.WebGLRenderTarget;
  private readonly sourceTileMaterial: THREE.ShaderMaterial;
  private readonly visibleTileTexture: THREE.DataTexture;
  private readonly visibleTilePixels = new Uint8Array(MAP_SIZE * MAP_SIZE);
  private readonly visibleTileShadeTexture: THREE.DataTexture;
  private readonly visibleTileShadePixels = new Uint8Array(MAP_SIZE * MAP_SIZE);
  private readonly terrainRasterModeTexture: THREE.DataTexture;
  private readonly terrainRasterModePixels = new Uint8Array(MAP_SIZE * MAP_SIZE * 6);
  private readonly terrainRasterModeUniform: { value: THREE.Texture };
  private readonly terrainViewUniform = { value: new THREE.Matrix4() };
  private readonly terrainShadeProfileUniform = { value: new THREE.Vector3() };
  private readonly terrainReducedTextureCutoffUniform = { value: 16 };
  private readonly profiles: readonly ShadeProfile[];
  private readonly postScene = new THREE.Scene();
  private readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: THREE.ShaderMaterial;
  private readonly transferColours: ReadonlyArray<readonly [number, number, number]>;
  private readonly transferMaskedTextures = new WeakMap<THREE.Texture, THREE.Texture | null>();
  private readonly sourceTileObjectMaterials = new WeakMap<THREE.Object3D, {
    colour: THREE.Vector3;
    source: THREE.Material[];
    ownership: THREE.Material[];
  }>();
  private readonly sourceIndexObjectMaterials = new WeakMap<THREE.Object3D, {
    source: THREE.Material[];
    bindings: Array<{
      material: THREE.Material;
      indexMap: { value: THREE.Texture | null };
      reducedIndexMap: { value: THREE.Texture | null };
      paletteIndex: { value: number };
      terrainRepresentative: { value: number };
      valid: { value: number };
      maskTransfer: { value: boolean };
    }>;
  }>();
  private readonly sourceIndexBackground = new THREE.Color(0, 0, 1);
  private readonly sourceObjectPosition = new THREE.Vector3();
  private readonly cameraDirection = new THREE.Vector3();
  private readonly rasterWorldPosition = new THREE.Vector3();
  private readonly rasterViewPosition = new THREE.Vector3();
  private readonly terrainVisibilityMaterials = new WeakSet<THREE.Material>();
  private readonly terrainVisibilityTextureUniform: { value: THREE.Texture };
  private readonly terrainCardinalUniform = { value: 0 };
  private readonly terrainCardinalOverlapUniform = { value: 0 };
  private level: Level;
  private lightProfile = 0;
  private hallucinating = false;
  private nextHallucinationPalette = 0;
  private flashUntil = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    width: number,
    height: number,
    palettes: readonly Uint8Array[],
    lighting: PaletteLightingData,
    level: Level,
    private readonly random: () => number = Math.random,
  ) {
    if (palettes.length === 0 || palettes.some((palette) => palette.byteLength !== 256 * 4)) {
      throw new Error("Palette lighting requires at least one complete 256-colour palette");
    }
    const palette = palettes[0]!;
    this.level = level;
    this.profiles = lighting.profiles;
    this.visibleTileTexture = dataTexture(
      this.visibleTilePixels,
      MAP_SIZE,
      MAP_SIZE,
      THREE.RedFormat,
    );
    this.visibleTileShadePixels.fill(0x0f);
    this.visibleTileShadeTexture = dataTexture(
      this.visibleTileShadePixels,
      MAP_SIZE,
      MAP_SIZE,
      THREE.RedFormat,
    );
    this.terrainRasterModePixels.fill(0xff);
    this.terrainRasterModeTexture = dataTexture(
      this.terrainRasterModePixels,
      MAP_SIZE,
      MAP_SIZE * 6,
      THREE.RedFormat,
    );
    this.terrainRasterModeUniform = { value: this.terrainRasterModeTexture };
    this.terrainVisibilityTextureUniform = { value: this.visibleTileTexture };
    this.updateTerrainShadeProfile(0);
    // seg003_1D83 subtracts 0xFB and selects that 256-byte XFER.DAT row.
    // The sixth file row is loaded by the executable but cannot be selected by
    // an 8-bit source pixel, so only the five reserved indices are masked here.
    this.transferColours = [0xfb, 0xfc, 0xfd, 0xfe, 0xff].map((index) => [
      palette[index * 4]!,
      palette[index * 4 + 1]!,
      palette[index * 4 + 2]!,
    ] as const);
    const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    depthTexture.format = THREE.DepthFormat;
    this.target = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthTexture,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.target.texture.colorSpace = THREE.SRGBColorSpace;
    this.underTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.underTarget.texture.colorSpace = THREE.SRGBColorSpace;
    this.sourceIndexTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.underSourceIndexTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    const sourceTileDepth = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    sourceTileDepth.format = THREE.DepthFormat;
    this.sourceTileTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthTexture: sourceTileDepth,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.sourceTileMaterial = new THREE.ShaderMaterial({
      vertexShader: `
        attribute vec2 sourceTile;
        attribute float sourceFace;
        attribute float sourceCeiling;
        varying vec2 tileCoordinate;
        varying float tileFace;
        varying float tileCeiling;
        void main() {
          tileCoordinate = sourceTile;
          tileFace = sourceFace;
          tileCeiling = sourceCeiling;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 tileCoordinate;
        varying float tileFace;
        varying float tileCeiling;
        uniform sampler2D sourceVisibility;
        uniform sampler2D sourceTileShades;
        uniform float sourceCardinal;
        uniform float sourceCardinalOverlap;
        ${SOURCE_TERRAIN_VISIBILITY_GLSL}
        void main() {
          float flags = floor(texture2D(
            sourceVisibility,
            (tileCoordinate + 0.5) / 64.0
          ).r * 255.0 + 0.5);
          float sourceFaceVisible = sourceTerrainFaceVisible(flags, tileFace, sourceCardinal);
          if (sourceCardinalOverlap > 0.5 && flags > 127.5) sourceFaceVisible = 1.0;
          if (sourceFaceVisible < 0.5) discard;
          float shade = floor(texture2D(
            sourceTileShades,
            (tileCoordinate + 0.5) / 64.0
          ).r * 255.0 + 0.5);
          gl_FragColor = vec4(
            (tileCoordinate + 0.5) / 64.0,
            (193.0 + tileFace + tileCeiling * 6.0) / 255.0,
            shade / 255.0
          );
        }
      `,
      uniforms: {
        sourceVisibility: this.terrainVisibilityTextureUniform,
        sourceTileShades: { value: this.visibleTileShadeTexture },
        sourceCardinal: this.terrainCardinalUniform,
        sourceCardinalOverlap: this.terrainCardinalOverlapUniform,
      },
      side: THREE.DoubleSide,
    });

    const palettePixels = new Uint8Array(palettes.length * 256 * 4);
    for (let index = 0; index < palettes.length; index += 1) {
      palettePixels.set(palettes[index]!, index * 256 * 4);
    }
    const paletteTexture = dataTexture(palettePixels, 256, palettes.length, THREE.RGBAFormat);
    paletteTexture.colorSpace = THREE.SRGBColorSpace;
    const profilePixels = new Uint8Array(8 * 16);
    const flatFillCutoffPixels = new Uint8Array(8);
    for (let profile = 0; profile < 8; profile += 1) {
      profilePixels.set(lighting.profiles[profile]!.levels, profile * 16);
      flatFillCutoffPixels[profile] = Math.min(0xff, lighting.profiles[profile]!.flatFillCutoff);
    }

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        sourceTexture: { value: this.target.texture },
        underTexture: { value: this.underTarget.texture },
        sourceIndices: { value: this.sourceIndexTarget.texture },
        underSourceIndices: { value: this.underSourceIndexTarget.texture },
        sourceDepth: { value: depthTexture },
        sourceTiles: { value: this.sourceTileTarget.texture },
        sourceTileDepth: { value: sourceTileDepth },
        colourIndices: { value: createColourIndexLookup(palette) },
        palette: { value: paletteTexture },
        paletteIndex: { value: 0 },
        paletteCount: { value: palettes.length },
        lightMappings: { value: dataTexture(lighting.mappings, 256, 16, THREE.RedFormat) },
        monochromeMappings: { value: dataTexture(lighting.monochromeMappings, 256, 16, THREE.RedFormat) },
        transferMappings: { value: dataTexture(lighting.transferMappings, 256, XFER_TABLE_COUNT, THREE.RedFormat) },
        shadeProfiles: { value: dataTexture(profilePixels, 16, 8, THREE.RedFormat) },
        terrainFlatFillCutoffs: { value: dataTexture(flatFillCutoffPixels, 8, 1, THREE.RedFormat) },
        lightProfile: { value: this.lightProfile },
        visibleTiles: { value: this.visibleTileTexture },
        monochrome: { value: false },
        flashColourIndex: { value: -1 },
        projectionInverse: { value: new THREE.Matrix4() },
        viewInverse: { value: new THREE.Matrix4() },
      },
      vertexShader: `
        varying vec2 screenUv;
        void main() {
          screenUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 screenUv;
        uniform sampler2D sourceTexture;
        uniform sampler2D underTexture;
        uniform sampler2D sourceIndices;
        uniform sampler2D underSourceIndices;
        uniform sampler2D sourceDepth;
        uniform sampler2D sourceTiles;
        uniform sampler2D sourceTileDepth;
        uniform sampler2D colourIndices;
        uniform sampler2D palette;
        uniform float paletteIndex;
        uniform float paletteCount;
        uniform sampler2D lightMappings;
        uniform sampler2D monochromeMappings;
        uniform sampler2D transferMappings;
        uniform sampler2D shadeProfiles;
        uniform sampler2D terrainFlatFillCutoffs;
        uniform float lightProfile;
        uniform sampler2D visibleTiles;
        uniform bool monochrome;
        uniform float flashColourIndex;
        uniform mat4 projectionInverse;
        uniform mat4 viewInverse;

        float sourceSquareRoot(float value) {
          if (value <= 0.0) return 0.0;
          float estimate = value < 256.0 ? 4.0 : value < 65536.0 ? 64.0 : 1024.0;
          for (int iteration = 0; iteration < 5; iteration++) {
            estimate = floor((estimate + floor(value / estimate)) / 2.0);
          }
          return estimate;
        }

        float sourcePaletteIndex(vec3 source) {
          vec3 quantized = floor(source * 63.0 + 0.5);
          float flatIndex = quantized.r + quantized.g * 64.0 + quantized.b * 4096.0;
          vec2 lookupUv = (vec2(mod(flatIndex, 512.0), floor(flatIndex / 512.0)) + 0.5) / 512.0;
          return floor(texture2D(colourIndices, lookupUv).r * 255.0 + 0.5);
        }

        void main() {
          if (flashColourIndex >= 0.0) {
            gl_FragColor = texture2D(palette, vec2(
              (flashColourIndex + 0.5) / 256.0,
              0.5 / paletteCount
            ));
            #include <colorspace_fragment>
            return;
          }
          vec3 source = texture2D(sourceTexture, screenUv).rgb;
          vec4 encodedSourceIndex = texture2D(sourceIndices, screenUv);
          float sourceIndex = encodedSourceIndex.b > 0.5
            ? floor(encodedSourceIndex.r * 255.0 + 0.5)
            : sourcePaletteIndex(source);
          if (sourceIndex >= 251.0) {
            vec4 encodedUnderlyingIndex = texture2D(underSourceIndices, screenUv);
            float underlyingIndex = encodedUnderlyingIndex.b > 0.5
              ? floor(encodedUnderlyingIndex.r * 255.0 + 0.5)
              : sourcePaletteIndex(texture2D(underTexture, screenUv).rgb);
            float table = sourceIndex - 251.0;
            sourceIndex = floor(texture2D(transferMappings, vec2(
              (underlyingIndex + 0.5) / 256.0,
              (table + 0.5) / 6.0
            )).r * 255.0 + 0.5);
          }

          float depth = texture2D(sourceDepth, screenUv).r;
          float distanceBand = 15.0;
          float directShadeLevel = -1.0;
          vec4 encodedSourceTile = vec4(0.0);
          float ownedSurface = 0.0;
          if (depth < 1.0) {
            vec4 viewPosition = projectionInverse * vec4(screenUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
            viewPosition /= viewPosition.w;
            vec4 worldPosition = viewInverse * viewPosition;
            vec2 cameraPosition = vec2(viewInverse[3].x, -viewInverse[3].z);
            vec2 surfacePosition = vec2(worldPosition.x, -worldPosition.z);
            encodedSourceTile = texture2D(sourceTiles, screenUv);
            float ownedDepth = texture2D(sourceTileDepth, screenUv).r;
            ownedSurface = step(abs(ownedDepth - depth), 0.000001);
            float directObjectShade = step(0.25, encodedSourceTile.b) *
              (1.0 - step(0.75, encodedSourceTile.b)) * ownedSurface;
            if (directObjectShade > 0.5) {
              directShadeLevel = floor(encodedSourceTile.r * 16.0);
            } else {
              vec2 sampleTile;
              if (encodedSourceTile.b > 0.75 && ownedSurface > 0.5) {
                sampleTile = floor(encodedSourceTile.rg * 64.0);
              } else {
                vec2 towardCamera = cameraPosition - surfacePosition;
                float cameraDistance = length(towardCamera);
                if (cameraDistance > 0.0) surfacePosition += towardCamera / cameraDistance * 0.002;
                sampleTile = floor(surfacePosition);
              }
              vec2 tileDelta = sampleTile - floor(cameraPosition);
              distanceBand = min(15.0, sourceSquareRoot(dot(tileDelta, tileDelta)));
            }
          }
          float shadeLevel = directShadeLevel >= 0.0
            ? directShadeLevel
            : floor(texture2D(
              shadeProfiles,
              vec2((distanceBand + 0.5) / 16.0, (lightProfile + 0.5) / 8.0)
            ).r * 255.0 + 0.5);
          bool terrainSurface = encodedSourceTile.b > 0.75 && ownedSurface > 0.5;
          if (terrainSurface) {
            shadeLevel = floor(encodedSourceTile.a * 255.0 + 0.5);
            float terrainFace = floor(encodedSourceTile.b * 255.0 + 0.5) - 193.0;
            float flatFillCutoff = floor(texture2D(
              terrainFlatFillCutoffs,
              vec2((lightProfile + 0.5) / 8.0, 0.5)
            ).r * 255.0 + 0.5);
            if (shadeLevel < flatFillCutoff) {
              // Wall and ceiling commands carry transformed-vertex shades.
              // Floor F32 commands retain the LOS workspace's tile shade.
              if (terrainFace > 0.5) {
                shadeLevel = floor(encodedSourceIndex.g * 255.0 + 0.5);
              }
            } else {
              // The source fallback fills with TR64[texture], remapped at shade - 4.
              sourceIndex = floor(encodedSourceIndex.a * 255.0 + 0.5);
              shadeLevel = max(0.0, shadeLevel - 4.0);
            }
          }
          bool hiddenSourceObject = encodedSourceTile.b > 0.125 &&
            encodedSourceTile.b < 0.375 && ownedSurface > 0.5;
          if (hiddenSourceObject) {
            sourceIndex = 0.0;
            shadeLevel = 0.0;
          }
          float sourceTileVisible = texture2D(
            visibleTiles,
            (floor(encodedSourceTile.rg * 64.0) + 0.5) / 64.0
          ).r;
          if (terrainSurface && sourceTileVisible < 0.5) {
            sourceIndex = 0.0;
            shadeLevel = 0.0;
          }
          float modelDark = floor(encodedSourceIndex.g * 255.0 + 0.5);
          if (terrainSurface) modelDark = 0.0;
          if (hiddenSourceObject) modelDark = 0.0;
          shadeLevel = min(15.0, shadeLevel + modelDark);
          vec2 mappingUv = vec2((sourceIndex + 0.5) / 256.0, (shadeLevel + 0.5) / 16.0);
          float mappedIndex = floor((monochrome
            ? texture2D(monochromeMappings, mappingUv)
            : texture2D(lightMappings, mappingUv)).r * 255.0 + 0.5);
          gl_FragColor = texture2D(palette, vec2(
            (mappedIndex + 0.5) / 256.0,
            (paletteIndex + 0.5) / paletteCount
          ));
          #include <colorspace_fragment>
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material));
  }

  setLightProfile(profile: number): void {
    this.lightProfile = Math.max(0, Math.min(7, Math.trunc(profile)));
    this.material.uniforms.lightProfile!.value = this.lightProfile;
    this.updateTerrainShadeProfile(this.lightProfile);
  }

  private updateTerrainShadeProfile(profile: number): void {
    const shade = this.profiles[profile]!;
    this.terrainShadeProfileUniform.value.set(shade.shading, shade.startingLevel, shade.startDistance);
    this.terrainReducedTextureCutoffUniform.value = shade.reducedTextureCutoff;
  }

  setLevel(level: Level): void {
    this.level = level;
  }

  private injectTerrainVisibility(material: THREE.Material): void {
    if (this.terrainVisibilityMaterials.has(material)) return;
    this.terrainVisibilityMaterials.add(material);
    const previousCompile = material.onBeforeCompile;
    const previousCacheKey = material.customProgramCacheKey.bind(material);
    material.onBeforeCompile = (shader, renderer) => {
      previousCompile(shader, renderer);
      shader.uniforms.sourceVisibility = this.terrainVisibilityTextureUniform;
      shader.uniforms.sourceCardinal = this.terrainCardinalUniform;
      shader.uniforms.sourceCardinalOverlap = this.terrainCardinalOverlapUniform;
      shader.vertexShader = `
        attribute vec2 sourceTile;
        attribute float sourceFace;
        varying vec2 sourceVisibilityTile;
        varying float sourceVisibilityFace;
      ` + shader.vertexShader.replace(
        "void main() {",
        `void main() {
          sourceVisibilityTile = sourceTile;
          sourceVisibilityFace = sourceFace;`,
      );
      const cardinalDeclaration = shader.fragmentShader.includes("uniform float sourceCardinal;")
        ? ""
        : "uniform float sourceCardinal;";
      shader.fragmentShader = `
        uniform sampler2D sourceVisibility;
        uniform float sourceCardinalOverlap;
        ${cardinalDeclaration}
        varying vec2 sourceVisibilityTile;
        varying float sourceVisibilityFace;
        ${SOURCE_TERRAIN_VISIBILITY_GLSL}
      ` + shader.fragmentShader.replace(
        "void main() {",
        `void main() {
          float sourceVisibilityFlags = floor(texture2D(
            sourceVisibility,
            (sourceVisibilityTile + 0.5) / 64.0
          ).r * 255.0 + 0.5);
          float sourceFaceVisible = sourceTerrainFaceVisible(
            sourceVisibilityFlags,
            sourceVisibilityFace,
            sourceCardinal
          );
          if (sourceCardinalOverlap > 0.5 && sourceVisibilityFlags > 127.5) {
            sourceFaceVisible = 1.0;
          }
          if (sourceFaceVisible < 0.5) discard;`,
      );
    };
    material.customProgramCacheKey = () => `${previousCacheKey()}|source-terrain-visibility-v1`;
    material.needsUpdate = true;
  }

  private prepareTerrainVisibility(scene: THREE.Scene): void {
    scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.geometry.getAttribute("sourceFace")) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of materials) this.injectTerrainVisibility(material);
    });
  }

  private updateSourceVisibility(camera: THREE.PerspectiveCamera): void {
    camera.getWorldDirection(this.cameraDirection);
    const yaw = Math.atan2(-this.cameraDirection.x, -this.cameraDirection.z);
    const result = sourceTileVisibilityWithProjectionOverlap(
      this.level,
      this.profiles[this.lightProfile]!,
      camera.position.x,
      -camera.position.z,
      yaw,
    );
    this.visibleTilePixels.set(result.tileFlags);
    this.visibleTileShadePixels.set(result.tileShades);
    this.terrainCardinalUniform.value = result.cardinal;
    this.terrainCardinalOverlapUniform.value = result.projectionOverlap ? 1 : 0;
    this.visibleTileTexture.needsUpdate = true;
    this.visibleTileShadeTexture.needsUpdate = true;
  }

  private updateTerrainRasterModes(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    interface FaceRange {
      depths: number[];
      heights: number[];
    }
    const ranges = new Map<number, FaceRange>();
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    this.terrainRasterModePixels.fill(0xff);
    scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const positions = node.geometry.getAttribute("position");
      const sourceTiles = node.geometry.getAttribute("sourceTile");
      const sourceFaces = node.geometry.getAttribute("sourceFace");
      if (!positions || !sourceTiles || !sourceFaces) return;
      for (let vertex = 0; vertex < positions.count; vertex += 1) {
        const face = Math.trunc(sourceFaces.getX(vertex));
        if (face <= 0 || face >= 6) continue;
        const tileX = Math.trunc(sourceTiles.getX(vertex));
        const tileY = Math.trunc(sourceTiles.getY(vertex));
        if (tileX < 0 || tileY < 0 || tileX >= MAP_SIZE || tileY >= MAP_SIZE) continue;
        const key = face * MAP_SIZE * MAP_SIZE + tileY * MAP_SIZE + tileX;
        let range = ranges.get(key);
        if (!range) {
          range = { depths: [], heights: [] };
          ranges.set(key, range);
        }
        this.rasterWorldPosition.fromBufferAttribute(positions, vertex).applyMatrix4(node.matrixWorld);
        this.rasterViewPosition.copy(this.rasterWorldPosition).applyMatrix4(camera.matrixWorldInverse);
        range.depths.push(Math.round(-this.rasterViewPosition.z * 256));
        range.heights.push(Math.round(this.rasterViewPosition.y * 256));
      }
    });
    for (const [key, range] of ranges) {
      this.terrainRasterModePixels[key] = sourceTerrainUsesPerspective(
        range.depths,
        range.heights,
      ) ? 0xff : 0;
    }
    this.terrainRasterModeTexture.needsUpdate = true;
  }

  private sourceTileIsVisible(tileX: number, tileY: number): boolean {
    const x = Math.floor(tileX);
    const y = Math.floor(tileY);
    return x >= 0 && y >= 0 && x < MAP_SIZE && y < MAP_SIZE &&
      (this.visibleTilePixels[y * MAP_SIZE + x]! & 0x80) !== 0;
  }

  private hideUnsubmittedSourceObjects(scene: THREE.Scene): Array<{
    node: THREE.Object3D;
    visible: boolean;
  }> {
    const hidden: Array<{ node: THREE.Object3D; visible: boolean }> = [];
    scene.traverse((node) => {
      if (!(
        node instanceof THREE.Mesh ||
        node instanceof THREE.Sprite ||
        node instanceof THREE.Points ||
        node instanceof THREE.Line
      )) return;
      const sourceObject = this.sourceObjectForNode(node);
      const position = sourceObject
        ? { worldX: sourceObject.object.tileX, mapY: sourceObject.object.tileY }
        : this.sourceShadePositionForNode(node);
      if (!position || this.sourceTileIsVisible(position.worldX, position.mapY)) return;
      hidden.push({ node, visible: node.visible });
      node.visible = false;
    });
    return hidden;
  }

  setMonochrome(active: boolean): void {
    this.material.uniforms.monochrome!.value = active;
  }

  setHallucination(active: boolean): void {
    this.hallucinating = active;
    this.nextHallucinationPalette = 0;
    if (!active) this.material.uniforms.paletteIndex!.value = 0;
  }

  flashColour(colourIndex: number, durationSeconds: number): void {
    this.material.uniforms.flashColourIndex!.value = Math.max(0, Math.min(255, Math.trunc(colourIndex)));
    this.flashUntil = performance.now() + Math.max(0, durationSeconds) * 1000;
  }

  private transferMaskedTexture(texture: THREE.Texture): THREE.Texture | undefined {
    const cached = this.transferMaskedTextures.get(texture);
    if (cached !== undefined) return cached ?? undefined;
    const image = texture.image as {
      data?: Uint8Array | Uint8ClampedArray;
      width?: number;
      height?: number;
      [key: string]: unknown;
    };
    const source = image?.data;
    if (!source || source.byteLength % 4 !== 0) {
      this.transferMaskedTextures.set(texture, null);
      return undefined;
    }
    const indexSource = sourcePaletteIndexTexture(texture)?.image.data as Uint8Array | undefined;
    const hasExactIndices = indexSource?.byteLength === source.byteLength / 4;
    let masked: Uint8Array | undefined;
    for (let offset = 0; offset < source.byteLength; offset += 4) {
      const transferPixel = hasExactIndices
        ? indexSource![offset / 4]! >= 0xfb
        : this.transferColours.some((colour) =>
          source[offset] === colour[0] &&
          source[offset + 1] === colour[1] &&
          source[offset + 2] === colour[2]
        );
      if (!transferPixel) continue;
      masked ??= Uint8Array.from(source);
      masked[offset + 3] = 0;
    }
    if (!masked) {
      this.transferMaskedTextures.set(texture, null);
      return undefined;
    }
    const result = texture.clone();
    result.image = { ...image, data: masked };
    result.needsUpdate = true;
    this.transferMaskedTextures.set(texture, result);
    return result;
  }

  private maskTransferPixels(scene: THREE.Scene): Array<{
    material: THREE.Material & { map: THREE.Texture | null };
    map: THREE.Texture;
  }> {
    const swaps: Array<{
      material: THREE.Material & { map: THREE.Texture | null };
      map: THREE.Texture;
    }> = [];
    const visited = new Set<THREE.Material>();
    scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh || node instanceof THREE.Sprite)) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const sourceMaterial of materials) {
        if (visited.has(sourceMaterial) || !("map" in sourceMaterial)) continue;
        visited.add(sourceMaterial);
        const material = sourceMaterial as THREE.Material & { map: THREE.Texture | null };
        const map = material.map;
        if (!map) continue;
        const masked = this.transferMaskedTexture(map);
        if (!masked) continue;
        swaps.push({ material, map });
        material.map = masked;
      }
    });
    return swaps;
  }

  private sourceObjectForNode(node: THREE.Object3D): {
    object: LevelObject;
    root: THREE.Object3D;
  } | undefined {
    for (let current: THREE.Object3D | null = node; current; current = current.parent) {
      const object = current.userData.object as Partial<LevelObject> | undefined;
      if (
        typeof object?.listIndex === "number" &&
        typeof object?.tileX === "number" &&
        typeof object.tileY === "number" &&
        typeof object.x === "number" &&
        typeof object.y === "number" &&
        typeof object.z === "number"
      ) {
        return { object: object as LevelObject, root: current };
      }
    }
    return undefined;
  }

  private sourceShadePositionForNode(node: THREE.Object3D): {
    worldX: number;
    mapY: number;
    height: number;
  } | undefined {
    for (let current: THREE.Object3D | null = node; current; current = current.parent) {
      const position = current.userData.sourceShadePosition as {
        worldX?: unknown;
        mapY?: unknown;
        height?: unknown;
      } | undefined;
      if (
        typeof position?.worldX === "number" &&
        typeof position.mapY === "number" &&
        typeof position.height === "number"
      ) {
        return position as { worldX: number; mapY: number; height: number };
      }
    }
    return undefined;
  }

  private createObjectOwnershipMaterial(source: THREE.Material, colour: THREE.Vector3): THREE.Material {
    const modelPlaneVisibility = source.userData[SOURCE_MODEL_VISIBILITY_KEY] === true;
    const ownership = source.clone();
    ownership.name = `${source.name || source.type} source-tile ownership`;
    ownership.blending = THREE.NoBlending;
    ownership.transparent = false;
    ownership.depthWrite = true;
    ownership.toneMapped = false;
    const fogMaterial = ownership as THREE.Material & { fog?: boolean };
    if ("fog" in fogMaterial) fogMaterial.fog = false;
    ownership.onBeforeCompile = (shader) => {
      shader.uniforms.sourceTileColour = { value: colour };
      shader.fragmentShader = `uniform vec3 sourceTileColour;\n${shader.fragmentShader}`;
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        "gl_FragColor = vec4(sourceTileColour, 1.0);",
      );
      if (modelPlaneVisibility) injectSourceModelVisibility(shader);
    };
    ownership.customProgramCacheKey = () => (
      `source-tile-ownership-v2:${modelPlaneVisibility ? "model-plane" : "ordinary"}`
    );
    ownership.needsUpdate = true;
    return ownership;
  }

  private objectOwnershipMaterials(
    node: THREE.Object3D & { material: THREE.Material | THREE.Material[] },
    encodedX: number,
    encodedY: number,
    encodedMode: number,
  ): THREE.Material | THREE.Material[] {
    const source = Array.isArray(node.material) ? node.material : [node.material];
    let cached = this.sourceTileObjectMaterials.get(node);
    if (!cached || cached.source.length !== source.length || cached.source.some((material, index) => material !== source[index])) {
      const colour = new THREE.Vector3();
      cached = {
        colour,
        source: [...source],
        ownership: source.map((material) => this.createObjectOwnershipMaterial(material, colour)),
      };
      this.sourceTileObjectMaterials.set(node, cached);
    }
    cached.colour.set(encodedX, encodedY, encodedMode);
    for (let index = 0; index < source.length; index += 1) {
      const sourceMaterial = source[index] as THREE.Material & {
        alphaMap?: THREE.Texture | null;
        map?: THREE.Texture | null;
      };
      const ownershipMaterial = cached.ownership[index] as THREE.Material & {
        alphaMap?: THREE.Texture | null;
        map?: THREE.Texture | null;
      };
      if ("map" in sourceMaterial) ownershipMaterial.map = sourceMaterial.map;
      if ("alphaMap" in sourceMaterial) ownershipMaterial.alphaMap = sourceMaterial.alphaMap;
      ownershipMaterial.alphaTest = sourceMaterial.alphaTest;
      ownershipMaterial.side = sourceMaterial.side;
    }
    return Array.isArray(node.material) ? cached.ownership : cached.ownership[0]!;
  }

  private createSourceIndexMaterial(source: THREE.Material, terrain: boolean): {
    material: THREE.Material;
    indexMap: { value: THREE.Texture | null };
    reducedIndexMap: { value: THREE.Texture | null };
    paletteIndex: { value: number };
    terrainRepresentative: { value: number };
    valid: { value: number };
    maskTransfer: { value: boolean };
  } {
    const sourceWithMap = source as THREE.Material & { map?: THREE.Texture | null };
    const vertexShaded = source.userData.sourcePaletteVertexShade === true;
    const modelPlaneVisibility = source.userData[SOURCE_MODEL_VISIBILITY_KEY] === true;
    const initiallyMapped = sourceWithMap.map !== undefined && sourceWithMap.map !== null;
    const indexMap = {
      value: initiallyMapped ? sourcePaletteIndexTexture(sourceWithMap.map!) ?? null : null,
    };
    const reducedIndexMap = {
      value: initiallyMapped
        ? sourceReducedPaletteIndexTexture(sourceWithMap.map!) ?? indexMap.value
        : null,
    };
    const paletteIndex = { value: Number(source.userData.sourcePaletteIndex ?? 0) };
    const terrainRepresentative = {
      value: terrain && indexMap.value
        ? Number((indexMap.value.image.data as Uint8Array)[0] ?? 0)
        : 0,
    };
    const valid = {
      value: initiallyMapped
        ? (indexMap.value ? 1 : 0)
        : (Number.isInteger(source.userData.sourcePaletteIndex) ? 1 : 0),
    };
    const maskTransfer = { value: false };
    const material = source.clone();
    const mappedMaterial = material as THREE.Material & { map?: THREE.Texture | null };
    // `sourceIndexMaterials` re-points both the material's map and the index
    // binding every frame as object textures animate, so whether this material
    // samples a palette-index map is not fixed at construction. Deciding it
    // once left the material drawing through a program compiled for the other
    // path, which strict drivers reject with GL_INVALID_OPERATION when
    // validating. The mapped path also reads `vMapUv`, which Three.js only
    // declares when the material itself carries a map, so both must hold.
    const isMapped = (): boolean => indexMap.value !== null && mappedMaterial.map != null;
    material.name = `${source.name || source.type} source-palette-index`;
    material.blending = THREE.NoBlending;
    material.transparent = false;
    material.depthWrite = true;
    material.toneMapped = false;
    const fogMaterial = material as THREE.Material & { fog?: boolean };
    if ("fog" in fogMaterial) fogMaterial.fog = false;
    material.onBeforeCompile = (shader) => {
      const mapped = isMapped();
      shader.uniforms.sourcePaletteIndexMap = indexMap;
      shader.uniforms.sourcePaletteIndex = paletteIndex;
      shader.uniforms.sourceTerrainRepresentative = terrainRepresentative;
      shader.uniforms.sourcePaletteIndexValid = valid;
      shader.uniforms.sourceTransferMask = maskTransfer;
      if (terrain && mapped) shader.uniforms.sourceTerrainRasterModes = this.terrainRasterModeUniform;
      if (terrain && mapped) shader.uniforms.sourceTerrainView = this.terrainViewUniform;
      if (terrain && mapped) shader.uniforms.sourceTerrainShadeProfile = this.terrainShadeProfileUniform;
      if (terrain && mapped) shader.uniforms.sourceTerrainTileShades = { value: this.visibleTileShadeTexture };
      if (terrain && mapped) shader.uniforms.sourceTerrainReducedIndexMap = reducedIndexMap;
      if (terrain && mapped) shader.uniforms.sourceTerrainReducedIndexValid = {
        value: reducedIndexMap.value === indexMap.value ? 0 : 1,
      };
      if (terrain && mapped) {
        shader.uniforms.sourceTerrainReducedTextureCutoff = this.terrainReducedTextureCutoffUniform;
      }
      if (terrain && mapped) {
        shader.vertexShader = `
          uniform vec3 sourceTerrainShadeProfile;
          varying float sourceTerrainShadeTimesClipW;
          varying float sourceTerrainShadeClipW;
          ${SOURCE_TERRAIN_SHADE_GLSL}
          ${shader.vertexShader}
        `;
        shader.vertexShader = shader.vertexShader.replace(
          "#include <project_vertex>",
          `#include <project_vertex>
          float sourceTerrainShade = sourceTerrainVertexShade(mvPosition.xyz);
          sourceTerrainShadeTimesClipW = sourceTerrainShade * gl_Position.w;
          sourceTerrainShadeClipW = gl_Position.w;`,
        );
      }
      if (vertexShaded) {
        shader.vertexShader = `
          attribute float sourcePaletteShade;
          varying float sourcePaletteShadeTimesClipW;
          varying float sourcePaletteShadeClipW;
          ${shader.vertexShader}
        `;
        shader.vertexShader = shader.vertexShader.replace(
          "#include <project_vertex>",
          `#include <project_vertex>
          sourcePaletteShadeTimesClipW = sourcePaletteShade * gl_Position.w;
          sourcePaletteShadeClipW = gl_Position.w;`,
        );
      }
      shader.fragmentShader = `
        uniform sampler2D sourcePaletteIndexMap;
        uniform float sourcePaletteIndex;
        uniform float sourceTerrainRepresentative;
        uniform float sourcePaletteIndexValid;
        uniform bool sourceTransferMask;
        ${vertexShaded ? `
          varying float sourcePaletteShadeTimesClipW;
          varying float sourcePaletteShadeClipW;
        ` : ""}
        ${terrain && mapped ? `
          varying float sourceTerrainShadeTimesClipW;
          varying float sourceTerrainShadeClipW;
        ` : ""}
        ${shader.fragmentShader}
      `;
      const indexExpression = mapped
        ? `floor(texture2D(sourcePaletteIndexMap, vMapUv).r * 255.0 + 0.5)`
        : "sourcePaletteIndex";
      const terrainIndexExpression = `
        vec2 exactSourceTerrainUv = sourceTerrainUnitUv(vMapUv);
        float fullSourcePaletteIndex = floor(texture2D(
          sourcePaletteIndexMap,
          sourceTerrainSampleUv(exactSourceTerrainUv, sourceTerrainFullTextureSize())
        ).r * 255.0 + 0.5);
        float reducedSourcePaletteIndex = floor(texture2D(
          sourceTerrainReducedIndexMap,
          sourceTerrainSampleUv(exactSourceTerrainUv, 16.0)
        ).r * 255.0 + 0.5);
        float reducedTexture = sourceTerrainReducedIndexValid * step(
          sourceTerrainReducedTextureCutoff,
          sourceTerrainTileShadeLevel()
        );
        float exactSourcePaletteIndex = mix(
          fullSourcePaletteIndex,
          reducedSourcePaletteIndex,
          reducedTexture
        );`;
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        `
          ${terrain && mapped
            ? terrainIndexExpression
            : `float exactSourcePaletteIndex = ${indexExpression};`}
          if (sourcePaletteIndexValid < 0.5) {
            gl_FragColor = vec4(0.0);
          } else {
            if (sourceTransferMask && exactSourcePaletteIndex >= 251.0) discard;
            gl_FragColor = vec4(
              exactSourcePaletteIndex / 255.0,
              ${vertexShaded
                ? "floor(clamp(sourcePaletteShadeTimesClipW / sourcePaletteShadeClipW, 0.0, 15.0)) / 255.0"
                : terrain && mapped
                  ? `floor(clamp(
                      sourceTerrainWallShade >= 0.0
                        ? sourceTerrainWallShade
                        : sourceTerrainShadeTimesClipW / sourceTerrainShadeClipW,
                      0.0,
                      15.0
                    )) / 255.0`
                  : "0.0"},
              1.0,
              ${terrain ? "sourceTerrainRepresentative / 255.0" : "1.0"}
            );
          }
        `,
      );
      if (terrain && mapped) injectSourceTerrainTextureInterpolation(shader);
      if (modelPlaneVisibility) injectSourceModelVisibility(shader);
    };
    material.customProgramCacheKey = () => (
      `source-palette-index-v7:${isMapped() ? "mapped" : "flat"}:${vertexShaded ? "vertex-shaded" : "uniform"}:` +
      `${modelPlaneVisibility ? "model-plane" : "ordinary"}:${terrain ? "terrain-raster" : "ordinary-raster"}`
    );
    material.needsUpdate = true;
    return { material, indexMap, reducedIndexMap, paletteIndex, terrainRepresentative, valid, maskTransfer };
  }

  private sourceIndexMaterials(
    node: THREE.Mesh | THREE.Sprite,
    maskTransfer: boolean,
  ): THREE.Material | THREE.Material[] {
    const source = Array.isArray(node.material) ? node.material : [node.material];
    const terrain = node instanceof THREE.Mesh && Boolean(node.geometry.getAttribute("sourceFace"));
    let cached = this.sourceIndexObjectMaterials.get(node);
    if (!cached || cached.source.length !== source.length || cached.source.some((material, index) => material !== source[index])) {
      cached = {
        source: [...source],
        bindings: source.map((material) => this.createSourceIndexMaterial(material, terrain)),
      };
      this.sourceIndexObjectMaterials.set(node, cached);
    }
    for (let index = 0; index < source.length; index += 1) {
      const sourceMaterial = source[index] as THREE.Material & {
        alphaMap?: THREE.Texture | null;
        map?: THREE.Texture | null;
      };
      const binding = cached.bindings[index]!;
      const indexMaterial = binding.material as THREE.Material & {
        alphaMap?: THREE.Texture | null;
        map?: THREE.Texture | null;
      };
      // Three.js only rebuilds a program when the material's version changes,
      // so mutating map, alphaMap, alphaTest or the palette-index binding below
      // would otherwise leave the material drawing through a program compiled
      // for a different set of samplers.
      const programInputs = sourceIndexProgramInputs(indexMaterial, binding.indexMap.value);
      if ("map" in sourceMaterial) {
        indexMaterial.map = sourceMaterial.map;
        binding.indexMap.value = sourceMaterial.map
          ? sourcePaletteIndexTexture(sourceMaterial.map) ?? null
          : null;
        binding.reducedIndexMap.value = sourceMaterial.map
          ? sourceReducedPaletteIndexTexture(sourceMaterial.map) ?? binding.indexMap.value
          : null;
        binding.terrainRepresentative.value = terrain && binding.indexMap.value
          ? Number((binding.indexMap.value.image.data as Uint8Array)[0] ?? 0)
          : 0;
        binding.valid.value = binding.indexMap.value ? 1 : 0;
      } else {
        binding.paletteIndex.value = Number(sourceMaterial.userData.sourcePaletteIndex ?? 0);
        binding.valid.value = Number.isInteger(sourceMaterial.userData.sourcePaletteIndex) ? 1 : 0;
      }
      if ("alphaMap" in sourceMaterial) indexMaterial.alphaMap = sourceMaterial.alphaMap;
      indexMaterial.alphaTest = sourceMaterial.alphaTest;
      indexMaterial.side = sourceMaterial.side;
      if (sourceIndexProgramInputs(indexMaterial, binding.indexMap.value) !== programInputs) {
        indexMaterial.needsUpdate = true;
      }
      binding.maskTransfer.value = maskTransfer;
      if (node instanceof THREE.Mesh && node.geometry.getAttribute("sourceFace")) {
        this.injectTerrainVisibility(binding.material);
      }
    }
    const materials = cached.bindings.map((binding) => binding.material);
    return Array.isArray(node.material) ? materials : materials[0]!;
  }

  private renderSourcePaletteIndices(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    target: THREE.WebGLRenderTarget,
    maskTransfer: boolean,
  ): void {
    const swapped: Array<{
      node: THREE.Mesh | THREE.Sprite;
      material: THREE.Material | THREE.Material[];
    }> = [];
    scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh || node instanceof THREE.Sprite)) return;
      swapped.push({ node, material: node.material });
      node.material = this.sourceIndexMaterials(node, maskTransfer);
    });
    const background = scene.background;
    try {
      // The DOS destination framebuffer is cleared to palette index 0.
      // Blue is the validity channel in this auxiliary target, not a display colour.
      scene.background = this.sourceIndexBackground;
      this.renderer.setRenderTarget(target);
      this.renderer.render(scene, camera);
    } finally {
      scene.background = background;
      for (const entry of swapped) entry.node.material = entry.material;
    }
  }

  private renderSourceTileOwnership(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const hidden: Array<{ node: THREE.Object3D; visible: boolean }> = [];
    const swapped: Array<{
      node: THREE.Mesh | THREE.Sprite | THREE.Points | THREE.Line;
      material: THREE.Material | THREE.Material[];
    }> = [];
    const objectShades = new Map<THREE.Object3D, number>();
    scene.traverse((node) => {
      if (!(
        node instanceof THREE.Mesh ||
        node instanceof THREE.Sprite ||
        node instanceof THREE.Points ||
        node instanceof THREE.Line
      )) return;
      const sourceTile = node instanceof THREE.Mesh
        ? node.geometry.getAttribute("sourceTile")
        : undefined;
      if (sourceTile) {
        swapped.push({ node, material: node.material });
        node.material = this.sourceTileMaterial;
        return;
      }
      const sourceObject = this.sourceObjectForNode(node);
      if (sourceObject) {
        const { object, root } = sourceObject;
        if (root.userData.sourceTileShade === true) {
          swapped.push({ node, material: node.material });
          node.material = this.objectOwnershipMaterials(
            node,
            (object.tileX + 0.5) / 64,
            (object.tileY + 0.5) / 64,
            1,
          );
          return;
        }
        if (!this.sourceTileIsVisible(object.tileX, object.tileY)) {
          swapped.push({ node, material: node.material });
          node.material = this.objectOwnershipMaterials(node, 0, 0, 0.25);
          return;
        }
        let shadeLevel = objectShades.get(root);
        if (shadeLevel === undefined) {
          // RenderObjectList derives X/Y from the packed position for every
          // record. Only a non-NPC mobile record substitutes its full runtime Z.
          const position = sourceStaticObjectCoordinates(object);
          let objectHeight = position.height;
          const majorClass = object.itemId >> 6 & 0x07;
          if (object.listIndex < 0x100 && majorClass !== 1) {
            root.getWorldPosition(this.sourceObjectPosition);
            objectHeight = this.sourceObjectPosition.y;
          }
          shadeLevel = sourceObjectShadeLevel(
            this.profiles[this.lightProfile]!,
            camera.position.x,
            -camera.position.z,
            camera.position.y,
            position.worldX,
            position.mapY,
            objectHeight,
          );
          objectShades.set(root, shadeLevel);
        }
        swapped.push({ node, material: node.material });
        node.material = this.objectOwnershipMaterials(node, (shadeLevel + 0.5) / 16, 0, 0.5);
        return;
      }
      const sourceShadePosition = this.sourceShadePositionForNode(node);
      if (sourceShadePosition) {
        if (!this.sourceTileIsVisible(sourceShadePosition.worldX, sourceShadePosition.mapY)) {
          swapped.push({ node, material: node.material });
          node.material = this.objectOwnershipMaterials(node, 0, 0, 0.25);
          return;
        }
        const shadeLevel = sourceObjectShadeLevel(
          this.profiles[this.lightProfile]!,
          camera.position.x,
          -camera.position.z,
          camera.position.y,
          sourceShadePosition.worldX,
          sourceShadePosition.mapY,
          sourceShadePosition.height,
        );
        swapped.push({ node, material: node.material });
        node.material = this.objectOwnershipMaterials(node, (shadeLevel + 0.5) / 16, 0, 0.5);
        return;
      }
      hidden.push({ node, visible: node.visible });
      node.visible = false;
    });
    try {
      this.renderer.setRenderTarget(this.sourceTileTarget);
      this.renderer.render(scene, camera);
    } finally {
      for (const entry of swapped) entry.node.material = entry.material;
      for (const entry of hidden) entry.node.visible = entry.visible;
    }
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    if (this.flashUntil > 0 && performance.now() >= this.flashUntil) {
      this.flashUntil = 0;
      this.material.uniforms.flashColourIndex!.value = -1;
    }
    if (this.hallucinating && performance.now() >= this.nextHallucinationPalette) {
      const count = this.material.uniforms.paletteCount!.value as number;
      this.material.uniforms.paletteIndex!.value = sourceRandomModulo(this.random, count);
      this.nextHallucinationPalette = performance.now() + 1000;
    }
    camera.updateMatrixWorld(true);
    this.material.uniforms.projectionInverse!.value.copy(camera.projectionMatrixInverse);
    this.material.uniforms.viewInverse!.value.copy(camera.matrixWorld);
    this.terrainViewUniform.value.copy(camera.matrixWorldInverse);
    this.updateSourceVisibility(camera);
    this.updateTerrainRasterModes(scene, camera);
    this.prepareTerrainVisibility(scene);
    const hiddenObjects = this.hideUnsubmittedSourceObjects(scene);
    let transferSwaps: Array<{
      material: THREE.Material & { map: THREE.Texture | null };
      map: THREE.Texture;
    }> = [];
    try {
      this.renderSourceTileOwnership(scene, camera);
      this.renderSourcePaletteIndices(scene, camera, this.underSourceIndexTarget, true);
      this.renderSourcePaletteIndices(scene, camera, this.sourceIndexTarget, false);
      transferSwaps = this.maskTransferPixels(scene);
      this.renderer.setRenderTarget(this.underTarget);
      this.renderer.render(scene, camera);
      for (const swap of transferSwaps) swap.material.map = swap.map;
      transferSwaps = [];
      this.renderer.setRenderTarget(this.target);
      this.renderer.render(scene, camera);
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.postScene, this.postCamera);
    } finally {
      for (const swap of transferSwaps) swap.material.map = swap.map;
      for (const entry of hiddenObjects) entry.node.visible = entry.visible;
    }
  }

  /**
   * Reads back the auxiliary buffers the renderer already produces for the
   * frame that `render` last drew. A texture defect and a lighting defect look
   * identical in the final colour image, so a comparison harness needs the
   * palette index, the shade level, and the geometry ownership separately.
   */
  readSourceFrameBuffers(): SourceFrameBuffers {
    const width = this.sourceIndexTarget.width;
    const height = this.sourceIndexTarget.height;
    const indices = new Uint8Array(width * height * 4);
    const tiles = new Uint8Array(width * height * 4);
    this.renderer.readRenderTargetPixels(this.sourceIndexTarget, 0, 0, width, height, indices);
    this.renderer.readRenderTargetPixels(this.sourceTileTarget, 0, 0, width, height, tiles);
    return { width, height, indices, tiles };
  }
}
