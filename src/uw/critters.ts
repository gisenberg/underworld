import { decodeRleWords } from "./formats";

export interface CritterAssociation {
  animationId: number;
  auxiliaryPalette: number;
}

export interface CritterFrame {
  width: number;
  height: number;
  hotspotX: number;
  hotspotY: number;
  pixels: Uint8Array;
}

export interface DecodedCritter {
  frames: CritterFrame[];
  animations: Array<number[] | undefined>;
}

function ensureRange(bytes: Uint8Array, offset: number, length: number, label: string): void {
  if (offset < 0 || length < 0 || offset + length > bytes.byteLength) {
    throw new RangeError(`${label} exceeds its source buffer`);
  }
}

function uint16(bytes: Uint8Array, offset: number): number {
  ensureRange(bytes, offset, 2, "16-bit critter read");
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

export function parseCritterAssociations(bytes: Uint8Array): CritterAssociation[] {
  const namesLength = 32 * 8;
  const associationCount = 64;
  ensureRange(bytes, 0, namesLength + associationCount * 2, "ASSOC.ANM");
  return Array.from({ length: associationCount }, (_, index) => ({
    animationId: bytes[namesLength + index * 2]!,
    auxiliaryPalette: bytes[namesLength + index * 2 + 1]!,
  }));
}

export function critterPageBase(animationId: number): string {
  if (!Number.isInteger(animationId) || animationId < 0 || animationId >= 32) {
    throw new RangeError(`UW1 critter animation ${animationId} is outside 0 through 31`);
  }
  return `CR${animationId.toString(8).padStart(2, "0")}PAGE`;
}

export function parseCritterPages(pages: Uint8Array[], auxiliaryPaletteIndex: number): DecodedCritter {
  if (pages.length === 0) throw new RangeError("A critter must have at least one page");
  const frames: CritterFrame[] = [];
  const animations: Array<number[] | undefined> = [];
  let frameBase = 0;

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const page = pages[pageIndex]!;
    let offset = 0;
    ensureRange(page, offset, 2, `critter page ${pageIndex} slot header`);
    const slotBase = page[offset++]!;
    const slotCount = page[offset++]!;
    ensureRange(page, offset, slotCount, `critter page ${pageIndex} slots`);
    const slots = page.slice(offset, offset + slotCount);
    offset += slotCount;

    ensureRange(page, offset, 1, `critter page ${pageIndex} segment count`);
    const segmentCount = page[offset++]!;
    ensureRange(page, offset, segmentCount * 8, `critter page ${pageIndex} segments`);
    const segments = Array.from({ length: segmentCount }, (_, segmentIndex) => (
      Array.from(page.slice(offset + segmentIndex * 8, offset + segmentIndex * 8 + 8))
    ));
    offset += segmentCount * 8;

    ensureRange(page, offset, 1, `critter page ${pageIndex} palette count`);
    const paletteCount = page[offset++]!;
    if (paletteCount === 0) throw new Error(`Critter page ${pageIndex} contains no auxiliary palette`);
    ensureRange(page, offset, paletteCount * 32, `critter page ${pageIndex} palettes`);
    const selectedPalette = auxiliaryPaletteIndex < paletteCount ? auxiliaryPaletteIndex : 0;
    const auxiliaryPalette = page.slice(offset + selectedPalette * 32, offset + selectedPalette * 32 + 32);
    offset += paletteCount * 32;

    ensureRange(page, offset, 2, `critter page ${pageIndex} frame count`);
    const frameCount = page[offset++]!;
    offset += 1;
    ensureRange(page, offset, frameCount * 2, `critter page ${pageIndex} frame offsets`);
    const frameOffsets = Array.from({ length: frameCount }, (_, index) => uint16(page, offset + index * 2));

    for (let slotOffset = 0; slotOffset < slots.length; slotOffset += 1) {
      const segmentIndex = slots[slotOffset]!;
      if (segmentIndex === 0xff) continue;
      const segment = segments[segmentIndex];
      if (!segment) throw new Error(`Critter page ${pageIndex} slot references segment ${segmentIndex}`);
      animations[slotBase + slotOffset] = segment.map((frame) => frame === 0xff ? 0xff : frame + frameBase);
    }

    for (let frameIndex = 0; frameIndex < frameOffsets.length; frameIndex += 1) {
      const frameOffset = frameOffsets[frameIndex]!;
      ensureRange(page, frameOffset, 7, `critter page ${pageIndex} frame ${frameIndex}`);
      const width = page[frameOffset]!;
      const height = page[frameOffset + 1]!;
      const hotspotX = Math.min(page[frameOffset + 2]!, width);
      const hotspotY = Math.min(page[frameOffset + 3]!, height);
      const type = page[frameOffset + 4]!;
      const wordSize = type === 6 ? 5 : 4;
      const wordCount = uint16(page, frameOffset + 5);
      const byteLength = Math.ceil(wordCount * wordSize / 8);
      ensureRange(page, frameOffset + 7, byteLength, `critter page ${pageIndex} frame ${frameIndex} RLE data`);
      frames.push({
        width,
        height,
        hotspotX,
        hotspotY,
        pixels: decodeRleWords(
          page.slice(frameOffset + 7, frameOffset + 7 + byteLength),
          wordCount,
          width * height,
          auxiliaryPalette,
          wordSize,
        ),
      });
    }
    frameBase += frameCount;
  }

  return { frames, animations };
}
