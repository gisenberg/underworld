import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CutsceneAnimation } from "./cutscene";
import { parseCutsceneCommands } from "./cutscene-control";
import { parsePalette } from "./formats";
import {
  expandSmallCutsceneFrame,
  SMALL_CUTSCENE_OFFSET_X,
  SMALL_CUTSCENE_OFFSET_Y,
  sourceCutsceneAnimationFiles,
} from "./presentation";

describe("UW1 small cutscene presentation", () => {
  it("uses the source UI placement for cutscenes numbered 256 and above", () => {
    expect(SMALL_CUTSCENE_OFFSET_X).toBe(-96);
    expect(SMALL_CUTSCENE_OFFSET_Y).toBe(-67);
  });

  it("renders palette index zero as transparent in the exact repair animation", () => {
    const animation = new CutsceneAnimation(
      new Uint8Array(readFileSync("original/UW/CUTS/CS404.N01")),
    );
    const frame = animation.frame(0);
    const palette = parsePalette(
      new Uint8Array(readFileSync("original/UW/DATA/PALS.DAT")),
      0,
    );
    const rgba = expandSmallCutsceneFrame(frame.pixels, palette, 1);
    let transparent = 0;
    let opaque = 0;
    for (let index = 0; index < frame.pixels.length; index += 1) {
      const alpha = rgba[index * 4 + 3];
      if (frame.pixels[index] === 0) {
        expect(alpha).toBe(0);
        transparent += 1;
      } else {
        expect(alpha).toBe(255);
        opaque += 1;
      }
    }
    expect(transparent).toBe(50_270);
    expect(opaque).toBe(13_730);
  });

  it("follows dream control-file redirects without inventing a missing same-number animation", () => {
    const commands = parseCutsceneCommands(
      new Uint8Array(readFileSync("original/UW/CUTS/CS032.N00")),
    );
    const segments: Array<typeof commands> = [];
    let start = 0;
    commands.forEach((command, index) => {
      if (command.functionNumber !== 5 && command.functionNumber !== 6) return;
      segments.push(commands.slice(start, index + 1));
      start = index + 1;
    });
    const files = sourceCutsceneAnimationFiles(0x1a, segments);
    expect(files.has("26:1")).toBe(false);
    expect(files.has("0:2")).toBe(true);
    expect(files.has("0:3")).toBe(true);
  });
});
