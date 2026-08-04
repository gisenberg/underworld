import * as THREE from "three";
import { expandIndexedPixels } from "./formats";
import { sourcePaletteIndexTexture } from "./lighting";

interface AnimatedTexture {
  texture: THREE.DataTexture;
  frames: Uint8Array[];
  indexTexture?: THREE.DataTexture;
  indexFrames?: Uint8Array[];
}

export function rotatePaletteRange(
  palette: Uint8Array,
  start: number,
  length: number,
  forward: boolean,
): Uint8Array {
  if (palette.byteLength !== 256 * 4) throw new RangeError("Palette must contain 256 RGBA colours");
  if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 2 || start + length > 256) {
    throw new RangeError("Palette rotation range is invalid");
  }
  const rotated = palette.slice();
  if (forward) {
    const first = palette.slice(start * 4, start * 4 + 4);
    rotated.copyWithin(start * 4, (start + 1) * 4, (start + length) * 4);
    rotated.set(first, (start + length - 1) * 4);
  } else {
    const last = palette.slice((start + length - 1) * 4, (start + length) * 4);
    rotated.copyWithin((start + 1) * 4, start * 4, (start + length - 1) * 4);
    rotated.set(last, start * 4);
  }
  return rotated;
}

export function rotatePaletteIndices(
  indices: Uint8Array,
  start: number,
  length: number,
  forward: boolean,
): Uint8Array {
  if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length < 2 || start + length > 256) {
    throw new RangeError("Palette rotation range is invalid");
  }
  return indices.map((index) => {
    if (index < start || index >= start + length) return index;
    const offset = index - start;
    return start + (forward
      ? (offset + 1) % length
      : (offset + length - 1) % length);
  });
}

export class TextureAnimation {
  private readonly textures: AnimatedTexture[] = [];
  private elapsed = 0;
  private frame = 0;

  constructor(private readonly framesPerSecond = 1.5) {}

  add(
    texture: THREE.DataTexture,
    indices: Uint8Array,
    palette: Uint8Array,
    paletteStart: number,
    frameCount: number,
    forward: boolean,
  ): void {
    const frames: Uint8Array[] = [];
    const indexFrames: Uint8Array[] = [];
    let animatedPalette: Uint8Array = palette.slice();
    let animatedIndices: Uint8Array = indices.slice();
    for (let frame = 0; frame < frameCount; frame += 1) {
      frames.push(expandIndexedPixels(indices, animatedPalette));
      indexFrames.push(animatedIndices);
      animatedPalette = rotatePaletteRange(animatedPalette, paletteStart, frameCount, forward);
      animatedIndices = rotatePaletteIndices(animatedIndices, paletteStart, frameCount, forward);
    }
    const indexTexture = sourcePaletteIndexTexture(texture);
    this.textures.push({
      texture,
      frames,
      ...(indexTexture ? { indexTexture, indexFrames } : {}),
    });
  }

  update(deltaSeconds: number): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0 || this.textures.length === 0) return;
    this.elapsed += deltaSeconds;
    const frameDuration = 1 / this.framesPerSecond;
    let advanced = false;
    while (this.elapsed > frameDuration) {
      this.elapsed -= frameDuration;
      this.frame += 1;
      advanced = true;
    }
    if (!advanced) return;
    for (const animated of this.textures) {
      animated.texture.image.data = animated.frames[this.frame % animated.frames.length]!;
      animated.texture.needsUpdate = true;
      if (animated.indexTexture && animated.indexFrames) {
        animated.indexTexture.image.data = animated.indexFrames[this.frame % animated.indexFrames.length]!;
        animated.indexTexture.needsUpdate = true;
      }
    }
  }
}
