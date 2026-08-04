import loadOplModule from "@malvineous/opl/lib/opl.js";
import oplWasmUrl from "@malvineous/opl/lib/opl.wasm?url";
import {
  parseSoundEffects,
  parseTvfxPatchBank,
  positionalSoundFalloff,
  soundLifetimeTicks,
  TvfxVoiceAllocator,
  tvfxVelocityScale,
  type OplRegisterSink,
  type SoundEffectRecord,
  type TvfxPatch,
} from "./sfx";

interface RawOplChip {
  generate(sampleCount: number): void;
  getBuffer(): Int16Array;
  write(address: number, value: number): void;
}

type RawOplConstructor = new (
  sampleRate: number,
  channels: number,
  bufferBytes: number,
) => RawOplChip;

interface PendingSound {
  sound: SoundEffectRecord;
  patch: TvfxPatch;
  velocityOffset: number;
}

const MAX_OPL_BLOCK = 512;

function loadOplConstructor(): Promise<RawOplConstructor> {
  return new Promise((resolve) => {
    loadOplModule({
      locateFile: (path) => path.endsWith(".wasm") ? oplWasmUrl : path,
    }).then((module) => resolve(module.OPL));
  });
}

/**
 * A live nine-voice OPL2 sound-effect engine.
 *
 * The original driver services TVFX at 60 Hz and writes all voices to one
 * AdLib chip. A ScriptProcessor callback is used here because it lets the
 * emulator produce samples synchronously with the browser audio clock while
 * retaining that shared-chip behavior.
 */
export class SourceSoundEffects {
  private readonly allocator = new TvfxVoiceAllocator();
  private readonly pending: PendingSound[] = [];
  private readonly sink: OplRegisterSink;
  private processor: ScriptProcessorNode | undefined;
  private gain: GainNode | undefined;
  private enabled = true;
  private samplesUntilService = 0;
  private carriedLeft: number | undefined;
  private carriedRight = 0;

  private constructor(
    private readonly context: AudioContext,
    private readonly chip: RawOplChip,
    private readonly sounds: readonly SoundEffectRecord[],
    private readonly patches: ReadonlyMap<string, TvfxPatch>,
  ) {
    this.sink = {
      writeRegister: (address, value) => this.chip.write(address, value),
    };
    this.chip.write(0x01, 0x20);
    this.connect();
  }

  static async create(soundBytes: Uint8Array, bankBytes: Uint8Array): Promise<SourceSoundEffects> {
    const AudioContextConstructor = window.AudioContext;
    const context = new AudioContextConstructor();
    const OplChip = await loadOplConstructor();
    const chip = new OplChip(context.sampleRate, 2, MAX_OPL_BLOCK * 4);
    return new SourceSoundEffects(
      context,
      chip,
      parseSoundEffects(soundBytes),
      parseTvfxPatchBank(bankBytes),
    );
  }

  /**
   * Resumes the effects context from a user gesture. Browsers keep a context
   * created before any interaction suspended, and the opportunistic resume in
   * `play` runs outside a gesture, where the browser may deny it.
   */
  async resume(): Promise<void> {
    if (this.context.state === "suspended") await this.context.resume();
  }

  get contextState(): AudioContextState {
    return this.context.state;
  }

  play(soundId: number, velocityOffset = 0): boolean {
    if (!this.enabled || !Number.isInteger(soundId)) return false;
    const sound = this.sounds[soundId];
    if (!sound) return false;
    const patch = this.patches.get(`1:${sound.patch}`);
    if (!patch) return false;
    this.pending.push({ sound, patch, velocityOffset });
    void this.context.resume();
    return true;
  }

  playAt(
    soundId: number,
    sourceX: number,
    sourceY: number,
    listenerX: number,
    listenerY: number,
    volumeDelta = 0,
  ): boolean {
    const sound = this.sounds[soundId];
    if (!sound) return false;
    const falloff = positionalSoundFalloff(
      sourceX,
      sourceY,
      listenerX,
      listenerY,
      sound.velocity,
      volumeDelta,
    );
    if (falloff.culled) return false;
    return this.play(soundId, (falloff.volume - sound.velocity) & 0xff);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.pending.length = 0;
    if (this.gain) this.gain.gain.value = enabled ? 1 : 0;
  }

  dispose(): void {
    this.processor?.disconnect();
    this.gain?.disconnect();
    this.processor = undefined;
    this.gain = undefined;
    void this.context.close();
  }

  private connect(): void {
    const processor = this.context.createScriptProcessor(1024, 0, 2);
    const gain = this.context.createGain();
    processor.onaudioprocess = (event) => this.render(event.outputBuffer);
    processor.connect(gain);
    gain.connect(this.context.destination);
    this.processor = processor;
    this.gain = gain;
  }

  private render(output: AudioBuffer): void {
    const left = output.getChannelData(0);
    const right = output.getChannelData(1);
    let outputOffset = 0;
    if (this.carriedLeft !== undefined && output.length > 0) {
      left[0] = this.carriedLeft;
      right[0] = this.carriedRight;
      this.carriedLeft = undefined;
      outputOffset = 1;
    }
    while (outputOffset < output.length) {
      if (this.samplesUntilService <= 0) {
        this.startPendingSounds();
        this.allocator.serviceAll(this.sink);
        this.samplesUntilService += this.context.sampleRate / 60;
      }
      const frameCount = Math.min(
        MAX_OPL_BLOCK,
        output.length - outputOffset,
        Math.max(2, Math.floor(this.samplesUntilService)),
      );
      const generatedCount = Math.max(2, frameCount);
      this.chip.generate(generatedCount);
      const samples = this.chip.getBuffer();
      for (let index = 0; index < frameCount; index += 1) {
        left[outputOffset + index] = samples[index * 2]! / 32768;
        right[outputOffset + index] = samples[index * 2 + 1]! / 32768;
      }
      if (generatedCount > frameCount) {
        this.carriedLeft = samples[frameCount * 2]! / 32768;
        this.carriedRight = samples[frameCount * 2 + 1]! / 32768;
      }
      outputOffset += frameCount;
      this.samplesUntilService -= generatedCount;
    }
  }

  private startPendingSounds(): void {
    while (this.pending.length > 0) {
      const command = this.pending.shift()!;
      const voice = this.allocator.allocate();
      if (!voice) continue;
      voice.startKeyOn(
        command.patch,
        soundLifetimeTicks(command.sound.duration),
        tvfxVelocityScale(command.sound.velocity, command.velocityOffset),
      );
    }
  }
}
