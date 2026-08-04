export interface SourceModelShader {
  vertexShader: string;
  fragmentShader: string;
}

export const SOURCE_MODEL_VISIBILITY_KEY = "sourceModelPlaneVisibility";

export function injectSourceModelVisibility(shader: SourceModelShader): void {
  shader.vertexShader = `
    attribute vec3 sourceModelPlaneNormal;
    attribute vec3 sourceModelPlanePoint;
    attribute float sourceModelPlaneEnabled;
    attribute float sourceModelPlaneSide;
    varying float sourceModelPlaneFacing;
    varying float sourceModelPlaneActive;
    ${shader.vertexShader}
  `;
  shader.vertexShader = shader.vertexShader.replace(
    "#include <project_vertex>",
    `#include <project_vertex>
    vec3 sourceModelViewNormal = normalMatrix * sourceModelPlaneNormal;
    vec3 sourceModelViewPoint = (modelViewMatrix * vec4(sourceModelPlanePoint, 1.0)).xyz;
    sourceModelPlaneFacing = sourceModelPlaneSide * dot(
      sourceModelViewNormal,
      -sourceModelViewPoint
    );
    sourceModelPlaneActive = sourceModelPlaneEnabled;`,
  );
  shader.fragmentShader = `
    varying float sourceModelPlaneFacing;
    varying float sourceModelPlaneActive;
    ${shader.fragmentShader}
  `;
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <clipping_planes_fragment>",
    `#include <clipping_planes_fragment>
    if (sourceModelPlaneActive > 0.5 && sourceModelPlaneFacing < 0.0) discard;`,
  );
}
