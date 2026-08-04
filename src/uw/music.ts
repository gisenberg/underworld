import { AdlMidi } from "libadlmidi-js/dosbox/slim";
import {
  decodeOperator,
  defaultOperator,
  type Instrument,
} from "libadlmidi-js/structs";
import processorUrl from "libadlmidi-js/dist/libadlmidi.dosbox.slim.processor.js?url";
import wasmUrl from "libadlmidi-js/dist/libadlmidi.dosbox.slim.core.wasm?url";

export interface AdlibMusicTimbre {
  patch: number;
  bank: number;
  percussionKey: number;
  feedbackConnection: number;
  modulator: Uint8Array;
  carrier: Uint8Array;
}

export interface MusicSynth {
  init(processor: string, wasm: string): Promise<void>;
  configure(settings: {
    numChips: number;
    numFourOpChannels: number;
    softPan: boolean;
    deepVibrato: boolean;
    deepTremolo: boolean;
  }): Promise<void>;
  reserveBanks(count: number): Promise<void>;
  reserveChipChannels(chipId: number, channelMask: number): Promise<void>;
  setInstrument(
    bank: { percussive: boolean; msb: number; lsb: number },
    patch: number,
    instrument: Instrument,
  ): Promise<void>;
  loadMidi(bytes: ArrayBuffer): Promise<{ duration: number }>;
  play(): void;
  stop(): void;
  setLoopEnabled(enabled: boolean): void;
  setLoopCount(count: number): void;
  onPlaybackEnded(handler: () => void): () => void;
  programChange?(channel: number, program: number): void;
  noteOn?(channel: number, note: number, velocity: number): void;
  noteOff?(channel: number, note: number): void;
  close(): void;
  readonly audioContext: AudioContext | null;
}

function uint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | bytes[offset + 1]! << 8 | bytes[offset + 2]! << 16 | bytes[offset + 3]! << 24) >>> 0;
}

/** Decode the 14-byte Miles AIL AdLib timbres embedded in UW.AD. */
export function parseAdlibMusicTimbres(bytes: Uint8Array): AdlibMusicTimbre[] {
  if (bytes.byteLength < 6) throw new Error("UW.AD is empty or truncated");
  const timbres: AdlibMusicTimbre[] = [];
  const keys = new Set<string>();
  let terminated = false;
  for (let offset = 0; offset + 6 <= bytes.byteLength; offset += 6) {
    const patch = bytes[offset]!;
    const bank = bytes[offset + 1]!;
    if (patch === 0xff && bank === 0xff) {
      terminated = true;
      break;
    }
    const dataOffset = uint32(bytes, offset + 2);
    if (dataOffset + 2 > bytes.byteLength) throw new Error(`UW.AD timbre ${bank}:${patch} has an invalid offset`);
    const size = uint16(bytes, dataOffset);
    if (size !== 14) continue;
    if (dataOffset + size > bytes.byteLength) throw new Error(`UW.AD timbre ${bank}:${patch} is truncated`);
    const key = `${bank}:${patch}`;
    if (keys.has(key)) throw new Error(`UW.AD contains duplicate timbre ${key}`);
    keys.add(key);
    timbres.push({
      patch,
      bank,
      percussionKey: bytes[dataOffset + 2]!,
      modulator: bytes.slice(dataOffset + 3, dataOffset + 8),
      feedbackConnection: bytes[dataOffset + 8]!,
      carrier: bytes.slice(dataOffset + 9, dataOffset + 14),
    });
  }
  if (!terminated) throw new Error("UW.AD index has no terminator");
  return timbres;
}

export function adlibTimbreInstrument(timbre: AdlibMusicTimbre): Instrument {
  return {
    version: 0,
    noteOffset1: 0,
    noteOffset2: 0,
    velocityOffset: 0,
    secondVoiceDetune: 0,
    percussionKey: timbre.bank === 127 ? timbre.percussionKey : 0,
    is4op: false,
    isPseudo4op: false,
    isBlank: false,
    rhythmMode: 0,
    feedback1: timbre.feedbackConnection >> 1 & 7,
    connection1: timbre.feedbackConnection & 1,
    feedback2: 0,
    connection2: 0,
    operators: [
      decodeOperator(timbre.carrier),
      decodeOperator(timbre.modulator),
      defaultOperator(),
      defaultOperator(),
    ],
    delayOnMs: 0,
    delayOffMs: 0,
  };
}

/** Theme numbers use two octal digits in the original UW1 executable. */
export function musicThemeFilename(theme: number): string {
  if (!Number.isInteger(theme) || theme < 0 || theme > 0xff) {
    throw new RangeError(`Invalid music theme ${theme}`);
  }
  return `UW${theme >> 3}${theme & 7}.XMI`;
}

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export class SourceMusic {
  private enabled = true;
  private desiredTheme: number | undefined;
  private playingTheme: number | undefined;
  private transition = Promise.resolve();
  private readonly trackCache = new Map<number, Promise<Uint8Array>>();
  private readonly unsubscribePlaybackEnded: () => void;

  private constructor(
    private readonly synth: MusicSynth,
    private readonly loadTrack: (theme: number) => Promise<Uint8Array>,
    private readonly onThemeEnded: (theme: number) => number | undefined,
  ) {
    this.unsubscribePlaybackEnded = synth.onPlaybackEnded(() => {
      const endedTheme = this.playingTheme;
      if (!this.enabled || endedTheme === undefined) return;
      this.playingTheme = undefined;
      const nextTheme = this.onThemeEnded(endedTheme);
      if (nextTheme !== undefined) this.requestTheme(nextTheme);
    });
  }

  static async create(
    bankBytes: Uint8Array,
    loadTrack: (theme: number) => Promise<Uint8Array>,
    synth: MusicSynth = new AdlMidi(),
    onThemeEnded: (theme: number) => number | undefined = (theme) => theme,
  ): Promise<SourceMusic> {
    await synth.init(processorUrl, wasmUrl);
    await synth.configure({
      numChips: 1,
      numFourOpChannels: 0,
      softPan: false,
      deepVibrato: true,
      deepTremolo: true,
    });
    // The original ADLIB.ADV target is a nine-voice OPL2. The DOSBox core is
    // OPL3-capable, so reserve its second bank and rhythm-only channel slots.
    await synth.reserveChipChannels(0, 0x7ffe00);
    await synth.reserveBanks(2);
    const timbres = parseAdlibMusicTimbres(bankBytes);
    for (const timbre of timbres) {
      await synth.setInstrument(
        { percussive: timbre.bank === 127, msb: 0, lsb: 0 },
        timbre.patch,
        adlibTimbreInstrument(timbre),
      );
    }
    return new SourceMusic(synth, loadTrack, onThemeEnded);
  }

  get currentTheme(): number | undefined {
    return this.playingTheme;
  }

  get contextState(): AudioContextState | "unavailable" {
    return this.synth.audioContext?.state ?? "unavailable";
  }

  requestTheme(theme: number): Promise<void> {
    musicThemeFilename(theme);
    this.desiredTheme = theme;
    return this.queueTransition();
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.synth.stop();
      this.playingTheme = undefined;
      return;
    }
    this.queueTransition();
  }

  async resume(): Promise<void> {
    const context = this.synth.audioContext;
    if (context?.state === "suspended") await context.resume();
  }

  playInstrumentNote(itemId: number, digit: number): void {
    if (!this.enabled || digit < 0 || digit > 9) return;
    const channel = 8;
    const note = 60 + digit;
    this.synth.programChange?.(channel, itemId === 0x123 ? 24 : 73);
    this.synth.noteOn?.(channel, note, 0x70);
    globalThis.setTimeout(() => this.synth.noteOff?.(channel, note), 200);
  }

  dispose(): void {
    this.unsubscribePlaybackEnded();
    this.synth.stop();
    this.synth.close();
    this.playingTheme = undefined;
  }

  private queueTransition(): Promise<void> {
    this.transition = this.transition.then(() => this.applyDesiredTheme()).catch((error: unknown) => {
      console.warn("Original XMI theme could not be played", error);
    });
    return this.transition;
  }

  private async applyDesiredTheme(): Promise<void> {
    const theme = this.desiredTheme;
    if (!this.enabled || theme === undefined || theme === this.playingTheme) return;
    let track = this.trackCache.get(theme);
    if (!track) {
      track = this.loadTrack(theme);
      this.trackCache.set(theme, track);
    }
    const bytes = await track;
    if (!this.enabled || this.desiredTheme !== theme) return;
    this.synth.stop();
    await this.synth.loadMidi(exactArrayBuffer(bytes));
    if (!this.enabled || this.desiredTheme !== theme) return;
    this.synth.setLoopEnabled(false);
    this.synth.setLoopCount(0);
    this.synth.play();
    this.playingTheme = theme;
  }
}
