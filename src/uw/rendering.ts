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
    y: focalY * SOURCE_TERRAIN_RENDER_SCALE.y / SOURCE_TERRAIN_RENDER_SCALE.z,
  };
}
