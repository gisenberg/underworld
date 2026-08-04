export interface VocAudio {
  sampleRate: number;
  channels: number;
  samples: Uint8Array;
}

function uint16(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.byteLength) throw new RangeError("VOC data is truncated");
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

function uint24(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 3 > bytes.byteLength) throw new RangeError("VOC data is truncated");
  return bytes[offset]! | bytes[offset + 1]! << 8 | bytes[offset + 2]! << 16;
}

export function parseVoc(bytes: Uint8Array): VocAudio {
  const signature = new TextDecoder("ascii").decode(bytes.subarray(0, 20));
  if (signature !== "Creative Voice File\u001a") throw new Error("Unsupported Creative Voice file signature");
  const dataOffset = uint16(bytes, 20);
  if (dataOffset < 26 || dataOffset > bytes.byteLength) throw new Error("VOC data offset is invalid");
  let offset = dataOffset;
  let sampleRate = 0;
  let channels = 1;
  const blocks: Uint8Array[] = [];
  while (offset < bytes.byteLength) {
    const type = bytes[offset++]!;
    if (type === 0) break;
    const size = uint24(bytes, offset);
    offset += 3;
    if (offset + size > bytes.byteLength) throw new Error(`VOC block ${type} is truncated`);
    const block = bytes.subarray(offset, offset + size);
    offset += size;
    if (type === 1) {
      if (block.length < 2) throw new Error("VOC sound block has no format header");
      const timeConstant = block[0]!;
      const codec = block[1]!;
      if (codec !== 0) throw new Error(`VOC codec ${codec} is unsupported`);
      sampleRate = Math.floor(1_000_000 / (256 - timeConstant));
      channels = 1;
      blocks.push(block.slice(2));
    } else if (type === 2) {
      if (sampleRate === 0) throw new Error("VOC continuation block precedes its sound format");
      blocks.push(block.slice());
    } else if (type === 3) {
      if (block.length < 3) throw new Error("VOC silence block is truncated");
      const silenceSamples = uint16(block, 0) + 1;
      if (sampleRate === 0) sampleRate = Math.floor(1_000_000 / (256 - block[2]!));
      blocks.push(new Uint8Array(silenceSamples).fill(128));
    } else if (![4, 5, 6, 7].includes(type)) {
      throw new Error(`VOC block type ${type} is unsupported`);
    }
  }
  if (sampleRate === 0 || blocks.length === 0) throw new Error("VOC file contains no PCM sound data");
  const samples = new Uint8Array(blocks.reduce((length, block) => length + block.length, 0));
  let destination = 0;
  for (const block of blocks) {
    samples.set(block, destination);
    destination += block.length;
  }
  return { sampleRate, channels, samples };
}

export class SourceAudio {
  private context: AudioContext | undefined;
  private voice: AudioBufferSourceNode | undefined;

  get voicePlaying(): boolean {
    return this.voice !== undefined;
  }

  enable(): void {
    this.context ??= new AudioContext();
    void this.context.resume();
  }

  playVoc(bytes: Uint8Array): void {
    this.enable();
    const context = this.context!;
    const voc = parseVoc(bytes);
    const frameCount = Math.floor(voc.samples.length / voc.channels);
    const buffer = context.createBuffer(voc.channels, frameCount, voc.sampleRate);
    for (let channel = 0; channel < voc.channels; channel += 1) {
      const output = buffer.getChannelData(channel);
      for (let frame = 0; frame < frameCount; frame += 1) {
        output[frame] = (voc.samples[frame * voc.channels + channel]! - 128) / 128;
      }
    }
    this.stopVoice();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.addEventListener("ended", () => {
      if (this.voice === source) this.voice = undefined;
    });
    this.voice = source;
    source.start();
  }

  stopVoice(): void {
    if (!this.voice) return;
    try {
      this.voice.stop();
    } catch {
      // A source that has already ended requires no further action.
    }
    this.voice.disconnect();
    this.voice = undefined;
  }
}
