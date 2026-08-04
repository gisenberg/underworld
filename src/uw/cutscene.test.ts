import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CutsceneAnimation, decodeCutsceneDelta } from "./cutscene";

describe("cutscene decoder", () => {
  it("decodes short dumps, runs, skips, and termination", () => {
    const pixels = new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]);
    decodeCutsceneDelta(new Uint8Array([
      2, 1, 2,
      0, 2, 3,
      0x82,
      2, 4, 5,
      0x80, 0, 0,
    ]), pixels);
    expect([...pixels]).toEqual([1, 2, 3, 3, 9, 9, 4, 5]);
  });

  it("decodes every frame of the original animated title", () => {
    const bytes = new Uint8Array(readFileSync("original/UW/CUTS/CS011.N01"));
    const animation = new CutsceneAnimation(bytes);
    expect([animation.width, animation.height]).toEqual([320, 200]);
    expect(animation.frameCount).toBe(10);
    const first = animation.frame(0);
    const second = animation.frame(1);
    expect(first.pixels.some((pixel) => pixel !== 0)).toBe(true);
    expect(second.pixels.some((pixel, index) => pixel !== first.pixels[index])).toBe(true);
    expect(animation.frame(0).pixels).toEqual(first.pixels);
  });
});
