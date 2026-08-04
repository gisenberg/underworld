import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cutsceneFileName, parseCutsceneCommands } from "./cutscene-control";

describe("original cutscene command stream", () => {
  it("formats the octal filenames used by the engine", () => {
    expect(cutsceneFileName(0, 10)).toBe("CS000.N12");
    expect(cutsceneFileName(9, 1)).toBe("CS011.N01");
    expect(cutsceneFileName(256, 8)).toBe("CS400.N10");
  });

  it("parses the title program", () => {
    const commands = parseCutsceneCommands(new Uint8Array(readFileSync("original/UW/CUTS/CS011.N00")));
    expect(commands).toEqual([
      { offset: 0, frame: 0, functionNumber: 12, parameters: [0] },
      { offset: 6, frame: 1, functionNumber: 10, parameters: [3] },
      { offset: 12, frame: 8, functionNumber: 7, parameters: [7] },
      { offset: 18, frame: 9, functionNumber: 6, parameters: [] },
    ]);
  });

  it("parses the complete UW1 introduction program", () => {
    const commands = parseCutsceneCommands(new Uint8Array(readFileSync("original/UW/CUTS/CS000.N00")));
    expect(commands.length).toBeGreaterThan(150);
    expect(commands[0]).toMatchObject({ frame: 1, functionNumber: 13, parameters: [240, 0, 26] });
    expect(commands.at(-1)).toMatchObject({ functionNumber: 6 });
    expect([...new Set(commands.map((command) => command.functionNumber))].sort((left, right) => left - right)).toEqual(
      [1, 3, 4, 5, 6, 8, 9, 10, 11, 13, 14],
    );
  });
});
