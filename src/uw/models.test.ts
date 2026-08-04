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

    for (const modelIndex of [0x0e, 0x0f]) {
      const door = models[modelIndex]!;
      expect(door.origin).toEqual([0.25, 0.015625, 0.40625]);
      expect(door.extents).toEqual([0.75, 0.8125, 0.03125]);
      expect(door.triangles.filter((triangle) => triangle.faceKind === "palette")).toHaveLength(8);
      expect(door.triangles.filter((triangle) => triangle.faceKind !== "palette")).toHaveLength(4);
    }
    expect(models[0x0e]!.triangles.filter((triangle) => triangle.faceKind === "texture")).toHaveLength(4);
    expect(models[0x0f]!.triangles.filter((triangle) => triangle.faceKind === "tmap")).toHaveLength(4);
    expect(models[0x01]!.triangles.some((triangle) => (
      triangle.vertices.some((vertex) => vertex.variableCeiling)
    ))).toBe(true);
    expect(models[0x02]).toMatchObject({
      extents: [1, 0.0625, 1],
      origin: [0.0625, 0.0625, 0.03125],
    });
    expect(models[0x02]!.triangles.filter((triangle) => triangle.faceKind === "palette")).toHaveLength(4);
    expect(models[0x02]!.triangles.filter((triangle) => triangle.faceKind === "tmap")).toHaveLength(4);
    expect(models[0x0c]).toMatchObject({
      extents: [0.5, 0.8125, 0.015625],
      origin: [0.0625, 0.015625, 0.40625],
    });
    expect(models[0x0c]!.triangles).toHaveLength(28);
    expect(models[0x0c]!.triangles.every((triangle) => (
      triangle.faceKind === "palette" && triangle.colorIndex === 0x68
    ))).toBe(true);
    expect(models[0x0c]!.triangles.some((triangle) => (
      triangle.vertices.some((vertex) => vertex.variableCeiling)
    ))).toBe(true);
    for (const model of models) {
      const guarded = model.triangles.filter((triangle) => triangle.visibilityPlanes?.length);
      const unguardedModel = model.index === 0x0c || model.index === 0x0d || model.index === 0x17;
      expect(guarded).toHaveLength(unguardedModel ? 0 : model.triangles.length);
      expect(Math.max(
        0,
        ...model.triangles.map((triangle) => triangle.visibilityPlanes?.length ?? 0),
      )).toBeLessThanOrEqual(1);
    }
    const coincidentTriangleCount = (modelIndex: number): number => {
      const groups = new Map<string, number>();
      for (const triangle of models[modelIndex]!.triangles) {
        const key = triangle.vertices
          .map((vertex) => `${vertex.x},${vertex.y},${vertex.z}`)
          .sort()
          .join("|");
        groups.set(key, (groups.get(key) ?? 0) + 1);
      }
      return [...groups.values()].reduce((count, size) => count + Math.max(0, size - 1), 0);
    };
    expect(coincidentTriangleCount(0x08)).toBe(4);
    expect(coincidentTriangleCount(0x0c)).toBe(0);
    expect(coincidentTriangleCount(0x19)).toBe(2);
    expect(coincidentTriangleCount(0x1a)).toBe(2);
    expect(new Set(models[0x0c]!.triangles.flatMap((triangle) => (
      triangle.vertices.map((vertex) => vertex.shadeDark)
    )))).toEqual(new Set([0, 7]));
    expect(models[0x0a]!.triangles.filter((triangle) => triangle.faceKind === "texture")).toHaveLength(8);
    for (const modelIndex of [0x10, 0x11, 0x12, 0x14]) {
      expect(models[modelIndex]!.triangles.filter((triangle) => triangle.faceKind === "texture")).toHaveLength(2);
    }
    expect(models[0x16]!.triangles.filter((triangle) => triangle.faceKind === "tmap")).toHaveLength(2);
  });
});
