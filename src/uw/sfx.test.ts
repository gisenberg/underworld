import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  parseSoundEffects,
  parseTvfxPatchBank,
  positionalSoundFalloff,
  soundLifetimeTicks,
  TvfxPhase,
  TvfxVoice,
  TvfxVoiceAllocator,
  tvfxVelocityScale,
  type OplRegisterSink,
} from "./sfx";

class RegisterLog implements OplRegisterSink {
  readonly writes: Array<[number, number]> = [];

  writeRegister(address: number, value: number): void {
    this.writes.push([address, value]);
  }
}

function sourceData() {
  const sounds = parseSoundEffects(new Uint8Array(readFileSync("original/UW/SOUND/SOUNDS.DAT")));
  const patches = parseTvfxPatchBank(new Uint8Array(readFileSync("original/UW/SOUND/UW.AD")));
  return { sounds, patches };
}

describe("UW1 synthesized sound data", () => {
  it("decodes all 24 SOUNDS.DAT records", () => {
    const sounds = parseSoundEffects(new Uint8Array(readFileSync("original/UW/SOUND/SOUNDS.DAT")));
    expect(sounds).toHaveLength(24);
    expect(sounds.every((sound) => sound.velocity <= 127 && sound.duration > 0)).toBe(true);
  });

  it("indexes the TVFX effects in UW.AD and validates their streams", () => {
    const { patches } = sourceData();
    expect(patches.size).toBeGreaterThan(0);
    for (const patch of patches.values()) {
      expect(patch.parameters).toHaveLength(8);
      for (const parameter of patch.parameters) {
        expect(parameter.keyOnOffset).toBeLessThan(patch.size);
        expect(parameter.releaseOffset).toBeLessThan(patch.size);
      }
    }
  });

  it("matches the Miles velocity graph and signed duration conversion", () => {
    expect(tvfxVelocityScale(0)).toBe(82);
    expect(tvfxVelocityScale(64)).toBe(106);
    expect(tvfxVelocityScale(127)).toBe(127);
    expect(tvfxVelocityScale(64, 0xc0)).toBe(82);
    expect(soundLifetimeTicks(25)).toBe(5);
    expect(soundLifetimeTicks(0x4000)).toBe(3840);
    expect(soundLifetimeTicks(0x8000)).toBe(-1);
    expect(soundLifetimeTicks(0xffff)).toBe(-1);
  });

  it("applies the original packed-coordinate distance thresholds", () => {
    expect(positionalSoundFalloff(0, 0, 0, 0, 100)).toEqual({ volume: 100, culled: false });
    expect(positionalSoundFalloff(7, 0, 0, 0, 100)).toEqual({ volume: 100, culled: false });
    expect(positionalSoundFalloff(8, 0, 0, 0, 100)).toEqual({ volume: 100, culled: false });
    expect(positionalSoundFalloff(28, 0, 0, 0, 100)).toEqual({ volume: 50, culled: false });
    expect(positionalSoundFalloff(48, 0, 0, 0, 100)).toEqual({ volume: 0, culled: false });
    expect(positionalSoundFalloff(49, 0, 0, 0, 100)).toEqual({ volume: 0, culled: true });
  });

  it("services every source effect through release and emits a final key-off", () => {
    const { sounds, patches } = sourceData();
    for (const sound of sounds) {
      const patch = patches.get(`1:${sound.patch}`);
      expect(patch, `missing patch ${sound.patch}`).toBeDefined();
      const voice = new TvfxVoice(0);
      const log = new RegisterLog();
      voice.startKeyOn(
        patch!,
        soundLifetimeTicks(sound.duration),
        tvfxVelocityScale(sound.velocity),
      );
      let ticks = 0;
      while (voice.phase !== TvfxPhase.Idle && ticks < 5000) {
        voice.serviceTick();
        voice.emitRegisters(log);
        ticks += 1;
      }
      expect(voice.phase, `patch ${sound.patch} did not stop`).toBe(TvfxPhase.Idle);
      expect(log.writes.length).toBeGreaterThan(8);
      const finalB0 = [...log.writes].reverse().find(([address]) => address === 0xb0);
      expect((finalB0?.[1] ?? 0xff) & 0x20).toBe(0);
    }
  });

  it("allocates all nine authentic OPL2 voices and drops the tenth", () => {
    const { sounds, patches } = sourceData();
    const sound = sounds[3]!;
    const patch = patches.get(`1:${sound.patch}`)!;
    const allocator = new TvfxVoiceAllocator();
    for (let index = 0; index < 9; index += 1) {
      allocator.allocate()!.startKeyOn(patch, -1);
    }
    expect(allocator.activeCount).toBe(9);
    expect(allocator.allocate()).toBeUndefined();
  });
});
