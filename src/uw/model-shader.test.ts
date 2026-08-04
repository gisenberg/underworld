import { describe, expect, it } from "vitest";
import { injectSourceModelVisibility } from "./model-shader";

describe("built-in model face-plane shader", () => {
  it("tests the authored model-space plane in view space before drawing a face", () => {
    const shader = {
      vertexShader: "void main() { #include <project_vertex> }",
      fragmentShader: "void main() { #include <clipping_planes_fragment> }",
    };
    injectSourceModelVisibility(shader);
    expect(shader.vertexShader).toContain("attribute vec3 sourceModelPlaneNormal");
    expect(shader.vertexShader).toContain("normalMatrix * sourceModelPlaneNormal");
    expect(shader.vertexShader).toContain("sourceModelPlaneSide * dot");
    expect(shader.fragmentShader).toContain("sourceModelPlaneFacing < 0.0");
  });
});
