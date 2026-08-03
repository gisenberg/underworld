import * as THREE from "three";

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
  profiles: ShadeProfile[];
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
  return { mappings: lightBytes.slice(), monochromeMappings: monochromeBytes.slice(), profiles };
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
  private readonly postScene = new THREE.Scene();
  private readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly material: THREE.ShaderMaterial;
  private lightProfile = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    width: number,
    height: number,
    palette: Uint8Array,
    lighting: PaletteLightingData,
  ) {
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

    const paletteTexture = dataTexture(palette, 256, 1, THREE.RGBAFormat);
    paletteTexture.colorSpace = THREE.SRGBColorSpace;
    const profilePixels = new Uint8Array(8 * 16);
    for (let profile = 0; profile < 8; profile += 1) {
      profilePixels.set(lighting.profiles[profile]!.levels, profile * 16);
    }

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        sourceTexture: { value: this.target.texture },
        sourceDepth: { value: depthTexture },
        colourIndices: { value: createColourIndexLookup(palette) },
        palette: { value: paletteTexture },
        lightMappings: { value: dataTexture(lighting.mappings, 256, 16, THREE.RedFormat) },
        monochromeMappings: { value: dataTexture(lighting.monochromeMappings, 256, 16, THREE.RedFormat) },
        shadeProfiles: { value: dataTexture(profilePixels, 16, 8, THREE.RedFormat) },
        lightProfile: { value: this.lightProfile },
        monochrome: { value: false },
        projectionInverse: { value: new THREE.Matrix4() },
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
        uniform sampler2D sourceDepth;
        uniform sampler2D colourIndices;
        uniform sampler2D palette;
        uniform sampler2D lightMappings;
        uniform sampler2D monochromeMappings;
        uniform sampler2D shadeProfiles;
        uniform float lightProfile;
        uniform bool monochrome;
        uniform mat4 projectionInverse;

        void main() {
          vec3 source = texture2D(sourceTexture, screenUv).rgb;
          vec3 quantized = floor(source * 63.0 + 0.5);
          float flatIndex = quantized.r + quantized.g * 64.0 + quantized.b * 4096.0;
          vec2 lookupUv = (vec2(mod(flatIndex, 512.0), floor(flatIndex / 512.0)) + 0.5) / 512.0;
          float sourceIndex = floor(texture2D(colourIndices, lookupUv).r * 255.0 + 0.5);

          float depth = texture2D(sourceDepth, screenUv).r;
          float distanceBand = 15.0;
          if (depth < 1.0) {
            vec4 viewPosition = projectionInverse * vec4(screenUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
            viewPosition /= viewPosition.w;
            distanceBand = min(15.0, floor(length(viewPosition.xyz) + 0.5));
          }
          float shadeLevel = floor(texture2D(
            shadeProfiles,
            vec2((distanceBand + 0.5) / 16.0, (lightProfile + 0.5) / 8.0)
          ).r * 255.0 + 0.5);
          vec2 mappingUv = vec2((sourceIndex + 0.5) / 256.0, (shadeLevel + 0.5) / 16.0);
          float mappedIndex = floor((monochrome
            ? texture2D(monochromeMappings, mappingUv)
            : texture2D(lightMappings, mappingUv)).r * 255.0 + 0.5);
          gl_FragColor = texture2D(palette, vec2((mappedIndex + 0.5) / 256.0, 0.5));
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

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    this.material.uniforms.projectionInverse!.value.copy(camera.projectionMatrixInverse);
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCamera);
  }
}
