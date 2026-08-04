import * as THREE from "three";
import { sourceRandomModulo } from "./rng";

export interface ShadeProfile {
  shading: number;
  startingLevel: number;
  startDistance: number;
  viewingDistance: number;
  textureDistance: number;
  unknown: number;
  levels: Uint8Array;
}

export interface PaletteLightingData {
  mappings: Uint8Array;
  monochromeMappings: Uint8Array;
  transferMappings: Uint8Array;
  profiles: ShadeProfile[];
}

const XFER_TABLE_COUNT = 6;

export function parseTransferMappings(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength !== XFER_TABLE_COUNT * 256) {
    throw new Error(`XFER.DAT has ${bytes.byteLength} bytes instead of 1536`);
  }
  return bytes.slice();
}

export function sourceTransferColourIndex(
  mappings: Uint8Array,
  overlayIndex: number,
  underlyingIndex: number,
): number {
  const table = (overlayIndex & 0xff) - 0xfb;
  if (table < 0 || table >= 5) return overlayIndex & 0xff;
  return mappings[table * 256 + (underlyingIndex & 0xff)] ?? (underlyingIndex & 0xff);
}

function signed16(bytes: Uint8Array, offset: number): number {
  const value = bytes[offset]! | bytes[offset + 1]! << 8;
  return value & 0x8000 ? value - 0x10000 : value;
}

function unsigned16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

export function vanillaSquareRoot(value: number): number {
  if (value <= 0) return 0;
  let estimate = value < 0x100 ? 4 : value < 0x1_0000 ? 0x40 : 0x400;
  for (let iteration = 0; iteration < 5; iteration += 1) {
    estimate = Math.floor((estimate + Math.floor(value / estimate)) / 2);
  }
  return estimate;
}

export function sourceTileDistanceBand(
  cameraWorldX: number,
  cameraWorldZ: number,
  sampleWorldX: number,
  sampleWorldZ: number,
): number {
  const deltaX = Math.floor(sampleWorldX) - Math.floor(cameraWorldX);
  const deltaZ = Math.floor(sampleWorldZ) - Math.floor(cameraWorldZ);
  return Math.min(15, vanillaSquareRoot(deltaX * deltaX + deltaZ * deltaZ));
}

export function shadeLevels(profile: Omit<ShadeProfile, "levels">): Uint8Array {
  const levels = new Uint8Array(16);
  for (let distance = 0; distance < levels.length; distance += 1) {
    if (distance > profile.viewingDistance) {
      levels[distance] = 15;
      continue;
    }
    const root = vanillaSquareRoot((distance * 8) ** 2 * 2);
    const falloff = Math.max(0, Math.trunc(root * profile.shading / 64) + profile.startDistance);
    levels[distance] = Math.min(14, falloff + profile.startingLevel);
  }
  return levels;
}

export function parsePaletteLighting(
  lightBytes: Uint8Array,
  shadesBytes: Uint8Array,
  monochromeBytes: Uint8Array = lightBytes,
  transferBytes: Uint8Array = new Uint8Array(XFER_TABLE_COUNT * 256),
): PaletteLightingData {
  if (lightBytes.byteLength !== 16 * 256) {
    throw new Error(`LIGHT.DAT has ${lightBytes.byteLength} bytes instead of 4096`);
  }
  if (shadesBytes.byteLength !== 8 * 12) {
    throw new Error(`SHADES.DAT has ${shadesBytes.byteLength} bytes instead of 96`);
  }
  if (monochromeBytes.byteLength !== 16 * 256) {
    throw new Error(`MONO.DAT has ${monochromeBytes.byteLength} bytes instead of 4096`);
  }
  const profiles: ShadeProfile[] = [];
  for (let index = 0; index < 8; index += 1) {
    const offset = index * 12;
    const base = {
      shading: signed16(shadesBytes, offset),
      startingLevel: unsigned16(shadesBytes, offset + 2) & 0x0f,
      startDistance: signed16(shadesBytes, offset + 4),
      viewingDistance: unsigned16(shadesBytes, offset + 6) & 0x0f,
      textureDistance: unsigned16(shadesBytes, offset + 8),
      unknown: unsigned16(shadesBytes, offset + 10),
    };
    profiles.push({ ...base, levels: shadeLevels(base) });
  }
  return {
    mappings: lightBytes.slice(),
    monochromeMappings: monochromeBytes.slice(),
    transferMappings: parseTransferMappings(transferBytes),
    profiles,
  };
}

function srgbToLinear(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function dataTexture(data: Uint8Array, width: number, height: number, format: THREE.PixelFormat): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, width, height, format, THREE.UnsignedByteType);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

function createColourIndexLookup(palette: Uint8Array): THREE.DataTexture {
  const size = 64;
  const width = 512;
  const pixels = new Uint8Array(size * size * size);
  const colours = Array.from({ length: 255 }, (_, offset) => {
    const index = offset + 1;
    return {
      index,
      red: srgbToLinear(palette[index * 4]!),
      green: srgbToLinear(palette[index * 4 + 1]!),
      blue: srgbToLinear(palette[index * 4 + 2]!),
    };
  });
  for (let blue = 0; blue < size; blue += 1) {
    for (let green = 0; green < size; green += 1) {
      for (let red = 0; red < size; red += 1) {
        const sampleRed = red / (size - 1);
        const sampleGreen = green / (size - 1);
        const sampleBlue = blue / (size - 1);
        let nearest = 1;
        let nearestDistance = Number.POSITIVE_INFINITY;
        for (const colour of colours) {
          const distance = (sampleRed - colour.red) ** 2 +
            (sampleGreen - colour.green) ** 2 +
            (sampleBlue - colour.blue) ** 2;
          if (distance < nearestDistance) {
            nearestDistance = distance;
            nearest = colour.index;
          }
        }
        pixels[blue * size * size + green * size + red] = nearest;
      }
    }
  }
  return dataTexture(pixels, width, pixels.length / width, THREE.RedFormat);
}

export class PaletteLightingRenderer {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly underTarget: THREE.WebGLRenderTarget;
  private readonly postScene = new THREE.Scene();
  private readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: THREE.ShaderMaterial;
  private readonly transferColours: ReadonlyArray<readonly [number, number, number]>;
  private readonly transferMaskedTextures = new WeakMap<THREE.Texture, THREE.Texture | null>();
  private lightProfile = 0;
  private hallucinating = false;
  private nextHallucinationPalette = 0;
  private flashUntil = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    width: number,
    height: number,
    palettes: readonly Uint8Array[],
    lighting: PaletteLightingData,
    private readonly random: () => number = Math.random,
  ) {
    if (palettes.length === 0 || palettes.some((palette) => palette.byteLength !== 256 * 4)) {
      throw new Error("Palette lighting requires at least one complete 256-colour palette");
    }
    const palette = palettes[0]!;
    // seg003_1D83 subtracts 0xFB and selects that 256-byte XFER.DAT row.
    // The sixth file row is loaded by the executable but cannot be selected by
    // an 8-bit source pixel, so only the five reserved indices are masked here.
    this.transferColours = [0xfb, 0xfc, 0xfd, 0xfe, 0xff].map((index) => [
      palette[index * 4]!,
      palette[index * 4 + 1]!,
      palette[index * 4 + 2]!,
    ] as const);
    const depthTexture = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
    depthTexture.format = THREE.DepthFormat;
    this.target = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthTexture,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.target.texture.colorSpace = THREE.SRGBColorSpace;
    this.underTarget = new THREE.WebGLRenderTarget(width, height, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.underTarget.texture.colorSpace = THREE.SRGBColorSpace;

    const palettePixels = new Uint8Array(palettes.length * 256 * 4);
    for (let index = 0; index < palettes.length; index += 1) {
      palettePixels.set(palettes[index]!, index * 256 * 4);
    }
    const paletteTexture = dataTexture(palettePixels, 256, palettes.length, THREE.RGBAFormat);
    paletteTexture.colorSpace = THREE.SRGBColorSpace;
    const profilePixels = new Uint8Array(8 * 16);
    for (let profile = 0; profile < 8; profile += 1) {
      profilePixels.set(lighting.profiles[profile]!.levels, profile * 16);
    }

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        sourceTexture: { value: this.target.texture },
        underTexture: { value: this.underTarget.texture },
        sourceDepth: { value: depthTexture },
        colourIndices: { value: createColourIndexLookup(palette) },
        palette: { value: paletteTexture },
        paletteIndex: { value: 0 },
        paletteCount: { value: palettes.length },
        lightMappings: { value: dataTexture(lighting.mappings, 256, 16, THREE.RedFormat) },
        monochromeMappings: { value: dataTexture(lighting.monochromeMappings, 256, 16, THREE.RedFormat) },
        transferMappings: { value: dataTexture(lighting.transferMappings, 256, XFER_TABLE_COUNT, THREE.RedFormat) },
        shadeProfiles: { value: dataTexture(profilePixels, 16, 8, THREE.RedFormat) },
        lightProfile: { value: this.lightProfile },
        monochrome: { value: false },
        flashColourIndex: { value: -1 },
        projectionInverse: { value: new THREE.Matrix4() },
        viewInverse: { value: new THREE.Matrix4() },
      },
      vertexShader: `
        varying vec2 screenUv;
        void main() {
          screenUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        varying vec2 screenUv;
        uniform sampler2D sourceTexture;
        uniform sampler2D underTexture;
        uniform sampler2D sourceDepth;
        uniform sampler2D colourIndices;
        uniform sampler2D palette;
        uniform float paletteIndex;
        uniform float paletteCount;
        uniform sampler2D lightMappings;
        uniform sampler2D monochromeMappings;
        uniform sampler2D transferMappings;
        uniform sampler2D shadeProfiles;
        uniform float lightProfile;
        uniform bool monochrome;
        uniform float flashColourIndex;
        uniform mat4 projectionInverse;
        uniform mat4 viewInverse;

        float sourceSquareRoot(float value) {
          if (value <= 0.0) return 0.0;
          float estimate = value < 256.0 ? 4.0 : value < 65536.0 ? 64.0 : 1024.0;
          for (int iteration = 0; iteration < 5; iteration++) {
            estimate = floor((estimate + floor(value / estimate)) / 2.0);
          }
          return estimate;
        }

        float sourcePaletteIndex(vec3 source) {
          vec3 quantized = floor(source * 63.0 + 0.5);
          float flatIndex = quantized.r + quantized.g * 64.0 + quantized.b * 4096.0;
          vec2 lookupUv = (vec2(mod(flatIndex, 512.0), floor(flatIndex / 512.0)) + 0.5) / 512.0;
          return floor(texture2D(colourIndices, lookupUv).r * 255.0 + 0.5);
        }

        void main() {
          if (flashColourIndex >= 0.0) {
            gl_FragColor = texture2D(palette, vec2(
              (flashColourIndex + 0.5) / 256.0,
              0.5 / paletteCount
            ));
            #include <colorspace_fragment>
            return;
          }
          vec3 source = texture2D(sourceTexture, screenUv).rgb;
          float sourceIndex = sourcePaletteIndex(source);
          if (sourceIndex >= 251.0) {
            float underlyingIndex = sourcePaletteIndex(texture2D(underTexture, screenUv).rgb);
            float table = sourceIndex - 251.0;
            sourceIndex = floor(texture2D(transferMappings, vec2(
              (underlyingIndex + 0.5) / 256.0,
              (table + 0.5) / 6.0
            )).r * 255.0 + 0.5);
          }

          float depth = texture2D(sourceDepth, screenUv).r;
          float distanceBand = 15.0;
          if (depth < 1.0) {
            vec4 viewPosition = projectionInverse * vec4(screenUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
            viewPosition /= viewPosition.w;
            vec4 worldPosition = viewInverse * viewPosition;
            vec2 cameraPosition = viewInverse[3].xz;
            vec2 surfacePosition = worldPosition.xz;
            vec3 surfaceNormal = normalize(cross(dFdx(worldPosition.xyz), dFdy(worldPosition.xyz)));
            float wallSurface = step(0.5, length(surfaceNormal.xz));
            float towardCamera = sign(dot(surfaceNormal, viewInverse[3].xyz - worldPosition.xyz));
            surfacePosition += surfaceNormal.xz * towardCamera * 0.02 * wallSurface;
            vec2 tileDelta = floor(surfacePosition) - floor(cameraPosition);
            distanceBand = min(15.0, sourceSquareRoot(dot(tileDelta, tileDelta)));
          }
          float shadeLevel = floor(texture2D(
            shadeProfiles,
            vec2((distanceBand + 0.5) / 16.0, (lightProfile + 0.5) / 8.0)
          ).r * 255.0 + 0.5);
          vec2 mappingUv = vec2((sourceIndex + 0.5) / 256.0, (shadeLevel + 0.5) / 16.0);
          float mappedIndex = floor((monochrome
            ? texture2D(monochromeMappings, mappingUv)
            : texture2D(lightMappings, mappingUv)).r * 255.0 + 0.5);
          gl_FragColor = texture2D(palette, vec2(
            (mappedIndex + 0.5) / 256.0,
            (paletteIndex + 0.5) / paletteCount
          ));
          #include <colorspace_fragment>
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material));
  }

  setLightProfile(profile: number): void {
    this.lightProfile = Math.max(0, Math.min(7, Math.trunc(profile)));
    this.material.uniforms.lightProfile!.value = this.lightProfile;
  }

  setMonochrome(active: boolean): void {
    this.material.uniforms.monochrome!.value = active;
  }

  setHallucination(active: boolean): void {
    this.hallucinating = active;
    this.nextHallucinationPalette = 0;
    if (!active) this.material.uniforms.paletteIndex!.value = 0;
  }

  flashColour(colourIndex: number, durationSeconds: number): void {
    this.material.uniforms.flashColourIndex!.value = Math.max(0, Math.min(255, Math.trunc(colourIndex)));
    this.flashUntil = performance.now() + Math.max(0, durationSeconds) * 1000;
  }

  private transferMaskedTexture(texture: THREE.Texture): THREE.Texture | undefined {
    const cached = this.transferMaskedTextures.get(texture);
    if (cached !== undefined) return cached ?? undefined;
    const image = texture.image as {
      data?: Uint8Array | Uint8ClampedArray;
      width?: number;
      height?: number;
      [key: string]: unknown;
    };
    const source = image?.data;
    if (!source || source.byteLength % 4 !== 0) {
      this.transferMaskedTextures.set(texture, null);
      return undefined;
    }
    let masked: Uint8Array | undefined;
    for (let offset = 0; offset < source.byteLength; offset += 4) {
      if (!this.transferColours.some((colour) =>
        source[offset] === colour[0] &&
        source[offset + 1] === colour[1] &&
        source[offset + 2] === colour[2]
      )) continue;
      masked ??= Uint8Array.from(source);
      masked[offset + 3] = 0;
    }
    if (!masked) {
      this.transferMaskedTextures.set(texture, null);
      return undefined;
    }
    const result = texture.clone();
    result.image = { ...image, data: masked };
    result.needsUpdate = true;
    this.transferMaskedTextures.set(texture, result);
    return result;
  }

  private maskTransferPixels(scene: THREE.Scene): Array<{
    material: THREE.Material & { map: THREE.Texture | null };
    map: THREE.Texture;
  }> {
    const swaps: Array<{
      material: THREE.Material & { map: THREE.Texture | null };
      map: THREE.Texture;
    }> = [];
    const visited = new Set<THREE.Material>();
    scene.traverse((node) => {
      if (!(node instanceof THREE.Mesh || node instanceof THREE.Sprite)) return;
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const sourceMaterial of materials) {
        if (visited.has(sourceMaterial) || !("map" in sourceMaterial)) continue;
        visited.add(sourceMaterial);
        const material = sourceMaterial as THREE.Material & { map: THREE.Texture | null };
        const map = material.map;
        if (!map) continue;
        const masked = this.transferMaskedTexture(map);
        if (!masked) continue;
        swaps.push({ material, map });
        material.map = masked;
      }
    });
    return swaps;
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    if (this.flashUntil > 0 && performance.now() >= this.flashUntil) {
      this.flashUntil = 0;
      this.material.uniforms.flashColourIndex!.value = -1;
    }
    if (this.hallucinating && performance.now() >= this.nextHallucinationPalette) {
      const count = this.material.uniforms.paletteCount!.value as number;
      this.material.uniforms.paletteIndex!.value = sourceRandomModulo(this.random, count);
      this.nextHallucinationPalette = performance.now() + 1000;
    }
    this.material.uniforms.projectionInverse!.value.copy(camera.projectionMatrixInverse);
    this.material.uniforms.viewInverse!.value.copy(camera.matrixWorld);
    const swaps = this.maskTransferPixels(scene);
    this.renderer.setRenderTarget(this.underTarget);
    this.renderer.render(scene, camera);
    for (const swap of swaps) swap.material.map = swap.map;
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCamera);
  }
}
