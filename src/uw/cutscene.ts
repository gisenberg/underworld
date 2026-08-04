export interface CutsceneFrame {
  pixels: Uint8Array;
  palette: Uint8Array;
  width: number;
  height: number;
}

interface LargePageDescriptor {
  base: number;
  records: number;
}

function uint16(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.byteLength) throw new RangeError("Cutscene data is truncated");
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

function uint32(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.byteLength) throw new RangeError("Cutscene data is truncated");
  return (
    bytes[offset]! |
    bytes[offset + 1]! << 8 |
    bytes[offset + 2]! << 16 |
    bytes[offset + 3]! << 24
  ) >>> 0;
}

function signed8(value: number): number {
  return value < 0x80 ? value : value - 0x100;
}

function signed16(value: number): number {
  return value < 0x8000 ? value : value - 0x10000;
}

export function decodeCutsceneDelta(source: Uint8Array, destination: Uint8Array): void {
  let sourceOffset = 0;
  let destinationOffset = 0;
  while (destinationOffset < destination.byteLength) {
    if (sourceOffset >= source.byteLength) throw new RangeError("Cutscene delta ended without a terminator");
    const count = signed8(source[sourceOffset++]!);
    if (count > 0) {
      if (sourceOffset + count > source.byteLength) throw new RangeError("Cutscene short dump is truncated");
      destination.set(source.subarray(sourceOffset, sourceOffset + count), destinationOffset);
      sourceOffset += count;
      destinationOffset += count;
      continue;
    }
    if (count === 0) {
      if (sourceOffset + 2 > source.byteLength) throw new RangeError("Cutscene short run is truncated");
      const runLength = source[sourceOffset++]!;
      destination.fill(source[sourceOffset++]!, destinationOffset, Math.min(destinationOffset + runLength, destination.length));
      destinationOffset += runLength;
      continue;
    }
    if ((count & 0x7f) !== 0) {
      destinationOffset += count & 0x7f;
      continue;
    }
    const encodedLength = uint16(source, sourceOffset);
    sourceOffset += 2;
    if (encodedLength === 0) return;
    if (signed16(encodedLength) > 0) {
      destinationOffset += encodedLength;
      continue;
    }
    let length = encodedLength & 0x7fff;
    if (length >= 0x4000) {
      length -= 0x4000;
      if (sourceOffset >= source.byteLength) throw new RangeError("Cutscene long run is truncated");
      destination.fill(source[sourceOffset++]!, destinationOffset, Math.min(destinationOffset + length, destination.length));
      destinationOffset += length;
    } else {
      if (sourceOffset + length > source.byteLength) throw new RangeError("Cutscene long dump is truncated");
      destination.set(source.subarray(sourceOffset, sourceOffset + length), destinationOffset);
      sourceOffset += length;
      destinationOffset += length;
    }
  }
}

export class CutsceneAnimation {
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
  readonly framesPerSecond: number;
  readonly palette: Uint8Array;
  private readonly descriptors: LargePageDescriptor[];
  private readonly pages: Uint8Array;
  private readonly pixels: Uint8Array;
  private decodedFrame = -1;

  constructor(bytes: Uint8Array) {
    if (bytes.byteLength < 0xb00 || String.fromCharCode(...bytes.subarray(0, 4)) !== "LPF ") {
      throw new Error("Unsupported cutscene animation format");
    }
    const pageCount = uint16(bytes, 6);
    this.frameCount = uint32(bytes, 8);
    this.framesPerSecond = uint16(bytes, 0x44) || 10;
    if (String.fromCharCode(...bytes.subarray(0x10, 0x14)) !== "ANIM") {
      throw new Error("Cutscene animation is missing its ANIM header");
    }
    this.width = uint16(bytes, 0x14);
    this.height = uint16(bytes, 0x16);
    if (this.width === 0 || this.height === 0 || this.frameCount === 0) {
      throw new Error("Cutscene animation has invalid dimensions or frame count");
    }
    this.palette = new Uint8Array(256 * 4);
    for (let index = 0; index < 256; index += 1) {
      const offset = 0x100 + index * 4;
      this.palette[index * 4] = bytes[offset + 2]!;
      this.palette[index * 4 + 1] = bytes[offset + 1]!;
      this.palette[index * 4 + 2] = bytes[offset]!;
      this.palette[index * 4 + 3] = 255;
    }
    this.descriptors = Array.from({ length: pageCount }, (_, index) => {
      const offset = 0x500 + index * 6;
      return { base: uint16(bytes, offset), records: uint16(bytes, offset + 2) };
    });
    const pageDataOffset = 0xb00;
    const available = bytes.subarray(pageDataOffset);
    this.pages = new Uint8Array(Math.max(pageCount * 0x10000, available.byteLength));
    this.pages.set(available);
    this.pixels = new Uint8Array(this.width * this.height);
  }

  seed(pixels: Uint8Array): void {
    if (pixels.byteLength !== this.pixels.byteLength) {
      throw new RangeError(`Cutscene seed has ${pixels.byteLength} pixels instead of ${this.pixels.byteLength}`);
    }
    this.pixels.set(pixels);
    this.decodedFrame = -1;
  }

  frame(frameNumber: number): CutsceneFrame {
    if (!Number.isInteger(frameNumber) || frameNumber < 0 || frameNumber >= this.frameCount) {
      throw new RangeError(`Cutscene frame ${frameNumber} is outside 0 through ${this.frameCount - 1}`);
    }
    if (frameNumber < this.decodedFrame) {
      this.pixels.fill(0);
      this.decodedFrame = -1;
    }
    while (this.decodedFrame < frameNumber) {
      this.decodedFrame += 1;
      this.decodeFrame(this.decodedFrame);
    }
    return {
      pixels: this.pixels.slice(),
      palette: this.palette,
      width: this.width,
      height: this.height,
    };
  }

  private decodeFrame(frameNumber: number): void {
    const pageIndex = this.descriptors.findIndex(
      (descriptor) => frameNumber >= descriptor.base && frameNumber < descriptor.base + descriptor.records,
    );
    if (pageIndex < 0) throw new Error(`Cutscene frame ${frameNumber} has no large page`);
    const descriptor = this.descriptors[pageIndex]!;
    const pageOffset = pageIndex * 0x10000;
    const destinationRecord = frameNumber - descriptor.base;
    let recordOffset = 0;
    for (let record = 0; record < destinationRecord; record += 1) {
      recordOffset += uint16(this.pages, pageOffset + 8 + record * 2);
    }
    let sourceOffset = pageOffset + 8 + descriptor.records * 2 + recordOffset;
    if (this.pages[sourceOffset + 1] !== 0) {
      const extra = uint16(this.pages, sourceOffset + 2);
      sourceOffset += extra + (extra & 1);
    }
    decodeCutsceneDelta(this.pages.subarray(sourceOffset + 4), this.pixels);
  }
}
