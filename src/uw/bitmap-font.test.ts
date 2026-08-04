import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appendBitmapMessageLines, bitmapTextWidth, parseBitmapFont } from "./bitmap-font";

describe("original Ultima Underworld bitmap fonts", () => {
  it("decodes every variable-width FONT5X6P glyph", () => {
    const font = parseBitmapFont(new Uint8Array(readFileSync("original/UW/DATA/FONT5X6P.SYS")));
    expect(font.height).toBe(6);
    expect(font.glyphs).toHaveLength(127);
    expect(font.maximumWidth).toBe(5);
    expect(font.glyphs[32]!.width).toBe(4);
    expect(font.glyphs[65]!.width).toBe(5);
    expect(Array.from(font.glyphs[65]!.pixels)).toContain(1);
  });

  it("reads each glyph bitmap before its advance width", () => {
    // Reading an 11-byte header with the width byte first shifted every bitmap
    // one byte early and took each width from the neighbouring glyph, which
    // clipped lowercase letters to the wrong shape.
    const font = parseBitmapFont(new Uint8Array(readFileSync("original/UW/DATA/FONT5X6P.SYS")));
    const render = (character: string): string[] => {
      const glyph = font.glyphs[character.charCodeAt(0)]!;
      return Array.from({ length: font.height }, (_, y) =>
        Array.from({ length: glyph.width }, (_, x) =>
          glyph.pixels[y * glyph.width + x] ? "#" : ".").join(""));
    };

    expect(font.glyphs[97]!.width).toBe(5);
    expect(render("a")).toEqual([
      ".....",
      ".###.",
      "#..#.",
      "#.##.",
      ".#.#.",
      ".....",
    ]);
    // Proportional widths must survive: "i" is narrow and "m" is wide.
    expect(font.glyphs[105]!.width).toBe(2);
    expect(font.glyphs[109]!.width).toBe(6);
  });

  it("advances by the stored width without an extra spacing column", () => {
    const font = parseBitmapFont(new Uint8Array(readFileSync("original/UW/DATA/FONT5X6P.SYS")));
    // The glyph bitmaps already carry their trailing gap column.
    expect(bitmapTextWidth(font, "im")).toBe(2 + 6);
    expect(bitmapTextWidth(font, "a")).toBe(5);
    expect(bitmapTextWidth(font, "im\na")).toBe(8);
  });

  it("decodes every source font layout without losing proportional widths", () => {
    const expected = new Map<string, { height: number; glyphs: number }>([
      ["FONT4X5P.SYS", { height: 4, glyphs: 97 }],
      ["FONT5X6I.SYS", { height: 7, glyphs: 127 }],
      ["FONT5X6P.SYS", { height: 6, glyphs: 127 }],
      ["FONTBIG.SYS", { height: 15, glyphs: 127 }],
      ["FONTBUTN.SYS", { height: 6, glyphs: 94 }],
      ["FONTCHAR.SYS", { height: 10, glyphs: 127 }],
    ]);
    for (const [name, layout] of expected) {
      const font = parseBitmapFont(new Uint8Array(readFileSync(`original/UW/DATA/${name}`)));
      expect(font.height, name).toBe(layout.height);
      expect(font.glyphs, name).toHaveLength(layout.glyphs);
    }
  });

  it("retains the last four wrapped source message-scroll lines", () => {
    let history = appendBitmapMessageLines([], "first");
    history = appendBitmapMessageLines(history, "second\nthird");
    history = appendBitmapMessageLines(history, "fourth");
    history = appendBitmapMessageLines(history, "fifth");
    expect(history).toEqual(["second", "third", "fourth", "fifth"]);
    expect(appendBitmapMessageLines([], "one two three", 4, 7)).toEqual(["one two", "three"]);
  });
});
