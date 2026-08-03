import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLevel, parseTerrainTypes } from "./formats";
import { restoreLevel, snapshotLevel } from "./save-game";

describe("browser save state", () => {
  it("round-trips mutable level, object, automap, and note state", () => {
    const terrain = parseTerrainTypes(new Uint8Array(readFileSync("original/UW/DATA/TERRAIN.DAT")));
    const level = parseLevel(new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")), 0, terrain);
    level.tiles[0]!.floorHeight = 88;
    level.objects[0]!.quality = 7;
    level.automap[42] = 3;
    level.mapNotes.push({ text: "saved", x: 10, y: 20 });
    const snapshot = snapshotLevel(level, [level.objects[0]!.listIndex]);
    const restored = parseLevel(new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")), 0, terrain);
    restoreLevel(restored, snapshot);
    expect(restored.tiles[0]!.floorHeight).toBe(88);
    expect(restored.objects[0]!.quality).toBe(7);
    expect(restored.objectTable[restored.objects[0]!.listIndex]).toBe(restored.objects[0]);
    expect(restored.automap[42]).toBe(3);
    expect(restored.mapNotes[0]?.text).toBe("saved");
  });
});
