import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBuiltInModels, UW1_MODEL_BY_ITEM } from "./models";

describe("original UW.EXE built-in models", () => {
  it("decodes all 32 model command streams", () => {
    const models = parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE")));
    expect(models).toHaveLength(32);
    expect(models[0x03]!.triangles.length).toBeGreaterThan(0);
    expect(models[0x13]!.triangles.length).toBeGreaterThan(0);
    expect(models[0x1c]!.triangles.length).toBeGreaterThan(0);
    for (const modelIndex of UW1_MODEL_BY_ITEM.values()) {
      if (modelIndex === 0x04) expect(models[modelIndex]!.triangles).toHaveLength(0);
      else expect(models[modelIndex]!.triangles.length).toBeGreaterThan(0);
    }

    const gravestone = models[0x13]!;
    expect(gravestone.triangles.filter((triangle) => triangle.faceKind === "palette")).toHaveLength(8);
    const mapped = gravestone.triangles.filter((triangle) => triangle.faceKind === "texture");
    expect(mapped).toHaveLength(4);
    expect(mapped.every((triangle) => triangle.textureNumber === 6)).toBe(true);
    expect(mapped.some((triangle) => triangle.vertices.some((vertex) => vertex.v === 0x4000 / 0xffff))).toBe(true);
  });
});
