export interface SoundEffectRecord {
  patch: number;
  note: number;
  velocity: number;
  duration: number;
}

export interface TvfxParameter {
  initialValue: number;
  keyOnOffset: number;
  releaseOffset: number;
}

export interface TvfxPatch {
  patch: number;
  bank: number;
  size: number;
  transpose: number;
  type: number;
  duration: number;
  parameters: TvfxParameter[];
  hasAdsrBlock: boolean;
  keyOnAdCarrier: number;
  keyOnSrCarrier: number;
  keyOnAdModulator: number;
  keyOnSrModulator: number;
  releaseAdCarrier: number;
  releaseSrCarrier: number;
  releaseAdModulator: number;
  releaseSrModulator: number;
  raw: Uint8Array;
}

export const enum TvfxType {
  BankInstrument = 0,
  TvInstrument = 1,
  TvEffect = 2,
  Opl3Instrument = 3,
}

export const enum TvfxPhase {
  Idle = 0,
  KeyOn = 1,
  Release = 2,
}

export interface OplRegisterSink {
  writeRegister(address: number, value: number): void;
}

function uint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | bytes[offset + 1]! << 8 | bytes[offset + 2]! << 16 | bytes[offset + 3]! << 24) >>> 0;
}

export function parseSoundEffects(bytes: Uint8Array): SoundEffectRecord[] {
  if (bytes.byteLength === 0) throw new Error("SOUNDS.DAT is empty");
  const count = bytes[0]!;
  if (bytes.byteLength < 1 + count * 5) throw new Error("SOUNDS.DAT is truncated");
  return Array.from({ length: count }, (_, index) => {
    const offset = 1 + index * 5;
    return {
      patch: bytes[offset]!,
      note: bytes[offset + 1]!,
      velocity: bytes[offset + 2]!,
      duration: uint16(bytes, offset + 3),
    };
  });
}

export function parseTvfxPatchBank(bytes: Uint8Array): Map<string, TvfxPatch> {
  const patches = new Map<string, TvfxPatch>();
  for (let offset = 0; offset + 6 <= bytes.byteLength; offset += 6) {
    const patch = bytes[offset]!;
    const bank = bytes[offset + 1]!;
    if (patch === 0xff && bank === 0xff) break;
    const patchOffset = uint32(bytes, offset + 2);
    if (patchOffset + 54 > bytes.byteLength) continue;
    const size = uint16(bytes, patchOffset);
    if (size === 14 || size === 248 || size < 54 || patchOffset + size > bytes.byteLength) continue;
    const raw = bytes.slice(patchOffset, patchOffset + size);
    const parameters = Array.from({ length: 8 }, (_, index): TvfxParameter => {
      const parameterOffset = 6 + index * 6;
      return {
        initialValue: uint16(raw, parameterOffset),
        keyOnOffset: uint16(raw, parameterOffset + 2),
        releaseOffset: uint16(raw, parameterOffset + 4),
      };
    });
    const hasAdsrBlock = parameters[0]!.keyOnOffset !== 0x34;
    if (hasAdsrBlock && raw.byteLength < 0x3e) continue;
    patches.set(`${bank}:${patch}`, {
      patch,
      bank,
      size,
      transpose: raw[2]!,
      type: raw[3]!,
      duration: uint16(raw, 4),
      parameters,
      hasAdsrBlock,
      keyOnSrCarrier: hasAdsrBlock ? raw[0x36]! : 0x0f,
      keyOnAdCarrier: hasAdsrBlock ? raw[0x37]! : 0xff,
      keyOnSrModulator: hasAdsrBlock ? raw[0x38]! : 0x0f,
      keyOnAdModulator: hasAdsrBlock ? raw[0x39]! : 0xff,
      releaseSrCarrier: hasAdsrBlock ? raw[0x3a]! : 0x0f,
      releaseAdCarrier: hasAdsrBlock ? raw[0x3b]! : 0xff,
      releaseSrModulator: hasAdsrBlock ? raw[0x3c]! : 0x0f,
      releaseAdModulator: hasAdsrBlock ? raw[0x3d]! : 0xff,
      raw,
    });
  }
  return patches;
}

const MODULATOR_OFFSETS = [0x00, 0x01, 0x02, 0x08, 0x09, 0x0a, 0x10, 0x11, 0x12] as const;
const CARRIER_OFFSETS = [0x03, 0x04, 0x05, 0x0b, 0x0c, 0x0d, 0x13, 0x14, 0x15] as const;

function signed16(value: number): number {
  return value & 0x8000 ? value - 0x10000 : value;
}

function signed8(value: number): number {
  return value & 0x80 ? value - 0x100 : value;
}

export function tvfxVelocityScale(baseVelocity: number, velocityOffset = 0): number {
  const velocityGraph = [
    82, 85, 88, 91, 94, 97, 100, 103,
    106, 109, 112, 115, 118, 121, 124, 127,
  ] as const;
  const effective = Math.max(0, Math.min(0x7f, baseVelocity + signed8(velocityOffset & 0xff)));
  return velocityGraph[effective >> 3]!;
}

export interface SoundFalloff {
  volume: number;
  culled: boolean;
}

export function positionalSoundFalloff(
  sourceX: number,
  sourceY: number,
  listenerX: number,
  listenerY: number,
  baseVelocity: number,
  volumeDelta = 0,
): SoundFalloff {
  const dx = Math.trunc(sourceX) - Math.trunc(listenerX);
  const dy = Math.trunc(sourceY) - Math.trunc(listenerY);
  const distance = Math.floor(Math.sqrt(dx * dx + dy * dy));
  if (distance > 0x30) return { volume: 0, culled: true };
  const rawVolume = baseVelocity + signed8(volumeDelta & 0xff);
  const attenuated = distance < 8
    ? rawVolume
    : Math.trunc(rawVolume * (0x30 - distance) / 0x28);
  return { volume: Math.max(0, Math.min(0x7f, attenuated)), culled: false };
}

export function soundLifetimeTicks(duration: number): number {
  if (duration === 0xffff || (duration & 0x8000) !== 0) return -1;
  return Math.floor(duration * 15 / 64);
}

/**
 * The eight-stream TVFX bytecode interpreter used by the original Miles
 * AdLib driver.
 *
 * One service call is one 60 Hz driver tick.
 */
export class TvfxVoice {
  readonly accumulators = new Uint16Array(8);
  readonly counters = new Uint16Array(8);
  readonly increments = new Int16Array(8);
  readonly cursors = new Int32Array(8);
  phase = TvfxPhase.Idle;
  patch: TvfxPatch | undefined;

  private b0Base = 0;
  private kslModulator = 0;
  private kslCarrier = 0;
  private feedbackBase = 0;
  private avekmModulatorBase = 0;
  private avekmCarrierBase = 0;
  private adModulator = 0;
  private srModulator = 0;
  private adCarrier = 0;
  private srCarrier = 0;
  private updateMask = 0;
  private adsrDirty = false;
  private phaseTicks = 0;
  private lifetimeTicks = -1;
  private volumeScale = 127;
  private keyOffPending = false;

  constructor(readonly channel: number) {
    if (!Number.isInteger(channel) || channel < 0 || channel >= 9) {
      throw new RangeError(`Invalid OPL2 channel ${channel}`);
    }
  }

  startKeyOn(patch: TvfxPatch, lifetimeTicks: number, volumeScale = 127): void {
    this.patch = patch;
    this.phase = TvfxPhase.KeyOn;
    this.phaseTicks = 0;
    this.lifetimeTicks = lifetimeTicks;
    this.volumeScale = Math.max(0, Math.min(127, volumeScale));
    this.keyOffPending = false;
    for (let index = 0; index < 8; index += 1) {
      const parameter = patch.parameters[index]!;
      this.accumulators[index] = parameter.initialValue;
      this.counters[index] = 1;
      this.increments[index] = 0;
      this.cursors[index] = Math.floor(parameter.keyOnOffset / 2) + 1;
    }
    this.resetRegisterBases();
    this.adModulator = patch.keyOnAdModulator;
    this.srModulator = patch.keyOnSrModulator;
    this.adCarrier = patch.keyOnAdCarrier;
    this.srCarrier = patch.keyOnSrCarrier;
    this.adsrDirty = true;
    this.updateMask = 0xff;
  }

  serviceTick(): void {
    if (this.phase === TvfxPhase.Idle || !this.patch) return;
    for (let index = 0; index < 8; index += 1) {
      let changed = false;
      const increment = this.increments[index]!;
      if (increment !== 0) {
        const previous = this.accumulators[index]!;
        let next = (previous + increment) & 0xffff;
        if (this.phase === TvfxPhase.Release && (index === 1 || index === 2)) {
          const signFlipped = (previous ^ next) & 0x8000;
          const sameSideAsIncrement = (next ^ (increment & 0xffff)) & 0x8000;
          if (signFlipped !== 0 && sameSideAsIncrement === 0) next = 0;
        }
        this.accumulators[index] = next;
        changed = true;
      }
      if (this.counters[index]! > 0) this.counters[index] = this.counters[index]! - 1;
      if (this.counters[index] === 0) {
        this.advanceSegment(index);
        changed = true;
      }
      if (changed) this.updateMask |= 1 << index;
    }

    this.phaseTicks += 1;
    const releaseTick = this.patch.type === TvfxType.TvInstrument
      ? 0x10000
      : this.patch.duration + 1;
    if (this.phase === TvfxPhase.KeyOn && this.phaseTicks >= releaseTick) this.enterRelease();
    if (
      this.phase === TvfxPhase.Release
      && this.phaseTicks > 0
      && this.accumulators[1]! < 0x400
      && this.accumulators[2]! < 0x400
    ) {
      this.stop();
    }
    if (this.lifetimeTicks > 0) {
      this.lifetimeTicks -= 1;
      if (this.lifetimeTicks === 0) this.stop();
    }
  }

  emitRegisters(sink: OplRegisterSink): void {
    const modulator = MODULATOR_OFFSETS[this.channel]!;
    const carrier = CARRIER_OFFSETS[this.channel]!;
    if (this.adsrDirty) {
      sink.writeRegister(0x60 + modulator, this.adModulator);
      sink.writeRegister(0x60 + carrier, this.adCarrier);
      sink.writeRegister(0x80 + modulator, this.srModulator);
      sink.writeRegister(0x80 + carrier, this.srCarrier);
      this.adsrDirty = false;
    }
    if ((this.updateMask & (1 << 5)) !== 0) {
      sink.writeRegister(0x20 + modulator, (this.accumulators[5]! >> 12 | this.avekmModulatorBase) & 0xff);
    }
    if ((this.updateMask & (1 << 6)) !== 0) {
      sink.writeRegister(0x20 + carrier, (this.accumulators[6]! >> 12 | this.avekmCarrierBase) & 0xff);
    }
    if ((this.updateMask & (1 << 1)) !== 0) {
      sink.writeRegister(0x40 + modulator, (~(this.accumulators[1]! >> 10) & 0x3f) | this.kslModulator);
    }
    if ((this.updateMask & (1 << 2)) !== 0) {
      const inputVolume = this.accumulators[2]! >> 10 & 0x3f;
      const scaledVolume = Math.floor(inputVolume * this.volumeScale / 127);
      sink.writeRegister(0x40 + carrier, (~scaledVolume & 0x3f) | this.kslCarrier);
    }
    if ((this.updateMask & (1 << 4)) !== 0) {
      sink.writeRegister(
        0xc0 + this.channel,
        0x30 | (this.accumulators[4]! >> 12 & 0x0e) | (this.feedbackBase & 1),
      );
    }
    if ((this.updateMask & (1 << 7)) !== 0) {
      sink.writeRegister(0xe0 + modulator, this.accumulators[7]! >> 8 & 0x07);
      sink.writeRegister(0xe0 + carrier, this.accumulators[7]! & 0x07);
    }
    if ((this.updateMask & 1) !== 0 || this.keyOffPending) {
      const frequency = this.accumulators[0]! >> 6;
      sink.writeRegister(0xa0 + this.channel, frequency & 0xff);
      const b0 = (frequency >> 8 | this.b0Base) & (this.keyOffPending ? ~0x20 : 0xff);
      sink.writeRegister(0xb0 + this.channel, b0 & 0xff);
      this.keyOffPending = false;
    }
    this.updateMask = 0;
  }

  private stop(): void {
    if (this.phase === TvfxPhase.Idle) return;
    this.phase = TvfxPhase.Idle;
    this.keyOffPending = true;
  }

  private enterRelease(): void {
    const patch = this.patch!;
    this.phase = TvfxPhase.Release;
    this.phaseTicks = 0;
    for (let index = 0; index < 8; index += 1) {
      this.cursors[index] = Math.floor(patch.parameters[index]!.releaseOffset / 2) + 1;
      this.counters[index] = 1;
      this.increments[index] = 0;
    }
    this.resetRegisterBases();
    this.adModulator = patch.releaseAdModulator;
    this.srModulator = patch.releaseSrModulator;
    this.adCarrier = patch.releaseAdCarrier;
    this.srCarrier = patch.releaseSrCarrier;
    this.adsrDirty = true;
    this.updateMask = 0xff;
  }

  private resetRegisterBases(): void {
    this.b0Base = this.patch!.type === TvfxType.TvInstrument ? 0x20 : 0x28;
    this.kslModulator = 0;
    this.kslCarrier = 0;
    this.feedbackBase = 0;
    this.avekmModulatorBase = 0x20;
    this.avekmCarrierBase = 0x20;
  }

  private advanceSegment(parameterIndex: number): void {
    const raw = this.patch!.raw;
    for (let iteration = 0; iteration < 10; iteration += 1) {
      const byteOffset = this.cursors[parameterIndex]! * 2;
      if (byteOffset < 0 || byteOffset + 4 > raw.byteLength) {
        this.haltParameter(parameterIndex);
        return;
      }
      const command = uint16(raw, byteOffset);
      const operand = uint16(raw, byteOffset + 2);
      if (command === 0) {
        this.cursors[parameterIndex] = this.cursors[parameterIndex]! + Math.trunc(signed16(operand) / 2);
        continue;
      }
      this.cursors[parameterIndex] = this.cursors[parameterIndex]! + 2;
      if (command === 0xffff) {
        this.accumulators[parameterIndex] = operand;
        continue;
      }
      if (command === 0xfffe) {
        this.applySetBase(parameterIndex, operand);
        continue;
      }
      this.counters[parameterIndex] = command;
      this.increments[parameterIndex] = signed16(operand);
      return;
    }
    this.haltParameter(parameterIndex);
  }

  private haltParameter(parameterIndex: number): void {
    this.counters[parameterIndex] = 0xffff;
    this.increments[parameterIndex] = 0;
  }

  private applySetBase(parameterIndex: number, operand: number): void {
    switch (parameterIndex) {
      case 0:
        this.b0Base = operand >> 8 & 0xff;
        if (this.patch!.type === TvfxType.TvInstrument) this.b0Base &= 0xe0;
        break;
      case 1:
        this.kslModulator = operand & 0xff;
        break;
      case 2:
        this.kslCarrier = operand & 0xff;
        break;
      case 4:
        this.feedbackBase = operand >> 8 & 0xff;
        break;
      case 5:
        this.avekmModulatorBase = operand & 0xff;
        break;
      case 6:
        this.avekmCarrierBase = operand & 0xff;
        break;
      default:
        break;
    }
  }
}

export class TvfxVoiceAllocator {
  readonly voices = Array.from({ length: 9 }, (_, channel) => new TvfxVoice(channel));

  allocate(): TvfxVoice | undefined {
    return this.voices.find((voice) => voice.phase === TvfxPhase.Idle);
  }

  serviceAll(sink: OplRegisterSink): void {
    for (const voice of this.voices) {
      if (voice.phase === TvfxPhase.Idle) continue;
      voice.serviceTick();
      voice.emitRegisters(sink);
    }
  }

  get activeCount(): number {
    return this.voices.filter((voice) => voice.phase !== TvfxPhase.Idle).length;
  }
}
