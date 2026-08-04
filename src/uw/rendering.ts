export const SOURCE_RENDERER_MATRIX_SCALE = Object.freeze({
  x: 25842 / 0x8000,
  y: 32765 / 0x8000,
  z: 24996 / 0x8000,
});

export const SOURCE_TERRAIN_RENDER_SCALE = Object.freeze({
  x: SOURCE_RENDERER_MATRIX_SCALE.x * 256,
  y: SOURCE_RENDERER_MATRIX_SCALE.y * 128,
  z: SOURCE_RENDERER_MATRIX_SCALE.z * 256,
});

export function sourceRendererProjectionFocal(
  focalX: number,
  focalY: number,
): { x: number; y: number } {
  return {
    x: focalX * SOURCE_TERRAIN_RENDER_SCALE.x / SOURCE_TERRAIN_RENDER_SCALE.z,
    // The renderer loads the viewport's vertical focal directly. Terrain
    // height has already been converted into renderer coordinates before the
    // projection stage, so applying the matrix ratio here scales it twice.
    y: focalY,
  };
}
