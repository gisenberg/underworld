import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseVoc } from "./audio";

describe("Creative Voice decoder", () => {
  it("decodes every original UW1 narration file as unsigned PCM", () => {
    const names = readdirSync("original/UW/SOUND").filter((name) => name.endsWith(".VOC"));
    expect(names.length).toBeGreaterThan(40);
    for (const name of names) {
      const audio = parseVoc(new Uint8Array(readFileSync(`original/UW/SOUND/${name}`)));
      expect(audio.channels, name).toBe(1);
      expect(audio.sampleRate, name).toBeGreaterThan(8_000);
      expect(audio.samples.length, name).toBeGreaterThan(1_000);
    }
  });

  it("uses the source time constant and excludes the block header", () => {
    const bytes = new Uint8Array(readFileSync("original/UW/SOUND/26.VOC"));
    const audio = parseVoc(bytes);
    expect(audio.sampleRate).toBe(12_048);
    expect(audio.samples.length).toBe(bytes.length - 33);
    expect([...audio.samples.slice(0, 4)]).toEqual([128, 128, 128, 128]);
  });
});
