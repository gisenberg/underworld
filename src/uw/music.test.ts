import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  adlibTimbreInstrument,
  musicThemeFilename,
  parseAdlibMusicTimbres,
  SourceMusic,
  type MusicSynth,
} from "./music";
import type { Instrument } from "libadlmidi-js/structs";

const bankBytes = new Uint8Array(readFileSync("original/UW/SOUND/UW.AD"));

class MockMusicSynth implements MusicSynth {
  readonly audioContext = null;
  readonly instruments: Array<{ percussive: boolean; patch: number; instrument: Instrument }> = [];
  readonly loadedThemes: number[] = [];
  readonly reservations: Array<[number, number]> = [];
  readonly programs: Array<[number, number]> = [];
  readonly notes: Array<["on" | "off", number, number, number?]> = [];
  playing = false;
  loopEnabled = false;
  loopCount = 0;
  configured = false;
  playbackEnded: (() => void) | undefined;

  async init(): Promise<void> {}
  async configure(): Promise<void> { this.configured = true; }
  async reserveBanks(): Promise<void> {}
  async reserveChipChannels(chipId: number, mask: number): Promise<void> {
    this.reservations.push([chipId, mask]);
  }
  async setInstrument(
    bank: { percussive: boolean },
    patch: number,
    instrument: Instrument,
  ): Promise<void> {
    this.instruments.push({ percussive: bank.percussive, patch, instrument });
  }
  async loadMidi(bytes: ArrayBuffer): Promise<{ duration: number }> {
    this.loadedThemes.push(new Uint8Array(bytes)[0]!);
    return { duration: 1 };
  }
  play(): void { this.playing = true; }
  stop(): void { this.playing = false; }
  setLoopEnabled(enabled: boolean): void { this.loopEnabled = enabled; }
  setLoopCount(count: number): void { this.loopCount = count; }
  onPlaybackEnded(handler: () => void): () => void {
    this.playbackEnded = handler;
    return () => { this.playbackEnded = undefined; };
  }
  close(): void {}
  programChange(channel: number, program: number): void { this.programs.push([channel, program]); }
  noteOn(channel: number, note: number, velocity: number): void {
    this.notes.push(["on", channel, note, velocity]);
  }
  noteOff(channel: number, note: number): void { this.notes.push(["off", channel, note]); }
}

describe("UW1 AdLib music", () => {
  it("decodes every melodic and percussion timbre from UW.AD", () => {
    const timbres = parseAdlibMusicTimbres(bankBytes);
    const melodic = timbres.filter((timbre) => timbre.bank === 0);
    const percussion = timbres.filter((timbre) => timbre.bank === 127);
    expect(melodic).toHaveLength(128);
    expect(melodic.map((timbre) => timbre.patch)).toEqual(Array.from({ length: 128 }, (_, index) => index));
    expect(percussion).toHaveLength(24);
    expect(percussion.map((timbre) => timbre.patch)).toEqual([
      35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46,
      47, 48, 49, 50, 51, 54, 60, 61, 62, 69, 70, 75,
    ]);
  });

  it("preserves both source operators and the feedback connection byte", () => {
    const timbre = parseAdlibMusicTimbres(bankBytes)[3]!;
    const instrument = adlibTimbreInstrument(timbre);
    expect(instrument.feedback1).toBe(timbre.feedbackConnection >> 1 & 7);
    expect(instrument.connection1).toBe(timbre.feedbackConnection & 1);
    expect(instrument.operators[0].freqMult).toBe(timbre.carrier[0]! & 15);
    expect(instrument.operators[1].freqMult).toBe(timbre.modulator[0]! & 15);
  });

  it("uses the executable's octal theme filename encoding", () => {
    expect(musicThemeFilename(1)).toBe("UW01.XMI");
    expect(musicThemeFilename(8)).toBe("UW10.XMI");
    expect(musicThemeFilename(11)).toBe("UW13.XMI");
    expect(musicThemeFilename(13)).toBe("UW15.XMI");
  });

  it("has an original XMI file for every gameplay theme", () => {
    for (const theme of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13]) {
      const bytes = readFileSync(`original/UW/SOUND/${musicThemeFilename(theme)}`);
      expect(bytes.subarray(0, 4).toString()).toBe("FORM");
      expect(bytes.includes(Buffer.from("XMID"))).toBe(true);
      expect(bytes.includes(Buffer.from("EVNT"))).toBe(true);
    }
  });

  it("configures an authentic nine-voice bank and changes source themes", async () => {
    const synth = new MockMusicSynth();
    const music = await SourceMusic.create(
      bankBytes,
      async (theme) => Uint8Array.of(theme),
      synth,
    );
    expect(synth.configured).toBe(true);
    expect(synth.reservations).toEqual([[0, 0x7ffe00]]);
    expect(synth.instruments).toHaveLength(152);
    expect(synth.instruments.filter((entry) => !entry.percussive)).toHaveLength(128);
    expect(synth.instruments.filter((entry) => entry.percussive)).toHaveLength(24);

    await music.requestTheme(2);
    expect(music.currentTheme).toBe(2);
    expect(synth.loadedThemes).toEqual([2]);
    expect(synth.playing).toBe(true);
    expect(synth.loopEnabled).toBe(false);
    expect(synth.loopCount).toBe(0);

    synth.playbackEnded?.();
    await music.requestTheme(2);
    expect(synth.loadedThemes).toEqual([2, 2]);

    music.setEnabled(false);
    expect(synth.playing).toBe(false);
    music.setEnabled(true);
    await music.requestTheme(8);
    expect(music.currentTheme).toBe(8);
    expect(synth.loadedThemes).toEqual([2, 2, 8]);
  });

  it("plays source mandolin and flute notes on MIDI channel eight", async () => {
    vi.useFakeTimers();
    const synth = new MockMusicSynth();
    const music = await SourceMusic.create(bankBytes, async (theme) => Uint8Array.of(theme), synth);
    music.playInstrumentNote(0x123, 3);
    music.playInstrumentNote(0x124, 5);
    expect(synth.programs).toEqual([[8, 24], [8, 73]]);
    expect(synth.notes).toEqual([["on", 8, 63, 0x70], ["on", 8, 65, 0x70]]);
    vi.advanceTimersByTime(200);
    expect(synth.notes.slice(2)).toEqual([["off", 8, 63], ["off", 8, 65]]);
    vi.useRealTimers();
  });
});
