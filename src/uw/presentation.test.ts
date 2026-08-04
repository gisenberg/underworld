import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CutsceneAnimation } from "./cutscene";
import { cutsceneFileName, parseCutsceneCommands } from "./cutscene-control";
import { parsePalette } from "./formats";
import {
  advanceSourceCutsceneRepeat,
  expandSmallCutsceneFrame,
  SMALL_CUTSCENE_OFFSET_X,
  SMALL_CUTSCENE_OFFSET_Y,
  sourceCutsceneCommandEffect,
  sourceCutsceneAnimationFiles,
} from "./presentation";

describe("UW1 small cutscene presentation", () => {
  it("maps the shipped UW1 control opcodes to their exact visible effects", () => {
    expect(sourceCutsceneCommandEffect({ offset: 0, frame: 24, functionNumber: 1, parameters: [] }))
      .toEqual({ clearSubtitle: true });
    expect(sourceCutsceneCommandEffect({ offset: 0, frame: 5, functionNumber: 7, parameters: [10] }))
      .toEqual({ repeatCount: 10 });
    expect(sourceCutsceneCommandEffect({ offset: 0, frame: 0, functionNumber: 12, parameters: [0] }))
      .toEqual({ cancelable: false });
    expect(sourceCutsceneCommandEffect({ offset: 0, frame: 12, functionNumber: 14, parameters: [4, 2] }))
      .toEqual({ pauseSeconds: 2, waitForVoice: true });
    expect(sourceCutsceneCommandEffect(
      { offset: 0, frame: 12, functionNumber: 14, parameters: [4, 2] },
      false,
    )).toEqual({ pauseSeconds: 4, waitForVoice: false });
    expect(sourceCutsceneCommandEffect({ offset: 0, frame: 4, functionNumber: 15, parameters: [] }))
      .toEqual({ soundEffect: { soundId: 17, velocityOffset: 0x40 } });
  });

  it("finds all four source klang cues in the repair cutscene", () => {
    const commands = parseCutsceneCommands(
      new Uint8Array(readFileSync("original/UW/CUTS/CS404.N00")),
    );
    expect(commands.filter((command) => command.functionNumber === 15).map((command) => command.frame))
      .toEqual([4, 13, 22, 31]);
  });

  it("replays frames zero through the repeat opcode frame without re-firing commands", () => {
    let state = { endFrame: 2, frame: 0, remaining: 2 };
    const frames: number[] = [];
    for (;;) {
      const step = advanceSourceCutsceneRepeat(state);
      frames.push(step.frame);
      if (!step.next) break;
      state = step.next;
    }
    expect(frames).toEqual([0, 1, 2, 0, 1, 2]);
  });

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

  it("preloads the initial and second animation pages for the source death sequence", () => {
    const commands = parseCutsceneCommands(
      new Uint8Array(readFileSync("original/UW/CUTS/CS403.N00")),
    );
    const segments: Array<typeof commands> = [];
    let start = 0;
    commands.forEach((command, index) => {
      if (command.functionNumber !== 5 && command.functionNumber !== 6) return;
      segments.push(commands.slice(start, index + 1));
      start = index + 1;
    });
    expect([...sourceCutsceneAnimationFiles(0x103, segments)].sort()).toEqual(["259:1", "259:2"]);
  });

  it("resolves every animation page requested by all 25 shipped control streams", () => {
    const directory = "original/UW/CUTS";
    const controls = readdirSync(directory).filter((name) => name.endsWith(".N00")).sort();
    expect(controls).toHaveLength(25);
    for (const control of controls) {
      const commands = parseCutsceneCommands(
        new Uint8Array(readFileSync(`${directory}/${control}`)),
      );
      const segments: Array<typeof commands> = [];
      let start = 0;
      commands.forEach((command, index) => {
        if (command.functionNumber !== 5 && command.functionNumber !== 6) return;
        segments.push(commands.slice(start, index + 1));
        start = index + 1;
      });
      const cutsceneNumber = Number.parseInt(control.slice(2, 5), 8);
      for (const key of sourceCutsceneAnimationFiles(cutsceneNumber, segments)) {
        const [fileNumber, extension] = key.split(":").map(Number) as [number, number];
        expect(existsSync(`${directory}/${cutsceneFileName(fileNumber, extension)}`), key).toBe(true);
      }
    }
  });
});
