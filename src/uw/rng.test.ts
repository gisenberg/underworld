import { describe, expect, it } from "vitest";
import { SourceRng, sourceRandomMask, sourceRandomModulo } from "./rng";

describe("UW1 source random generator", () => {
  it("reproduces the executable's 32-bit state and high-word result sequence", () => {
    const random = new SourceRng(1);
    expect(Array.from({ length: 6 }, () => random.nextInteger())).toEqual([
      346,
      130,
      10_982,
      1_090,
      11_656,
      7_117,
    ]);
    expect(random.snapshot()).toBe(0x9bcd84bb);
  });

  it("uses the native 16-bit seeding and integer remainder behavior", () => {
    const random = new SourceRng(0x12345);
    const seededState = random.snapshot();
    expect(seededState).toBe(0x2345);
    const first = random.nextInteger();
    random.seed(0x12345);
    expect(random.nextModulo(13)).toBe(first % 13);
    random.restoreState(0xfedcba98);
    expect(random.snapshot()).toBe(0xfedcba98);
    expect(sourceRandomModulo(() => 0.5, 13)).toBe(6);
    const callback = Object.assign(() => 0, { nextInteger: () => 32_767 });
    expect(sourceRandomModulo(callback, 13)).toBe(7);
    expect(sourceRandomMask(() => 4.1 / 0x7fff, 7)).toBe(4);
    expect(sourceRandomMask(callback, 7)).toBe(7);
  });
});
