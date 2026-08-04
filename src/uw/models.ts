export interface ModelVertex {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
  variableCeiling?: boolean;
  shadeDark?: number;
}

export interface ModelTriangle {
  vertices: [ModelVertex, ModelVertex, ModelVertex];
  colorIndex: number;
  faceKind: "palette" | "texture" | "tmap";
  textureNumber?: number;
}

export interface BuiltInModel {
  index: number;
  extents: [number, number, number];
  origin: [number, number, number];
  triangles: ModelTriangle[];
}

const UW1_MODEL_LOCATIONS = [
  { table: 0x4e910, signature: 0x40064ab6, base: 0x4e99e },
  { table: 0x4ccd0, signature: 0x40064ab6, base: 0x4cd5e },
  { table: 0x4e370, signature: 0x40064ab6, base: 0x4e3fe },
];

const MODEL_PALETTE_INDICES: number[][] = [
  [0xec], [0xeb], [0xec], [0xe4], [0xb6, 0xb0], [0x64, 0x6c], [0x64, 0x6c], [0x64, 0x6c],
  [0xe8, 0xb8], [0xe4], [0xe4], [0xa3, 0xa4, 0xa6], [0x68], [0x68], [0xec], [0xec],
  [0xb0], [0xb0], [0xb0], [0x6a], [0xb0], [0xb0], [0xb0], [0x00, 0x02, 0x04],
  [0xe4, 0x68], [0xe6, 0x68], [0xe4], [0xe4, 0x6a], [0xe6, 0x6a, 0x71], [0xe2, 0x62, 0xc4], [0xec], [0xec],
];

class ModelReader {
  position: number;

  constructor(private readonly bytes: Uint8Array, position: number) {
    this.position = position;
  }

  seek(position: number): void {
    if (position < 0 || position > this.bytes.byteLength) throw new RangeError(`Model seek ${position} is outside UW.EXE`);
    this.position = position;
  }

  byte(): number {
    if (this.position >= this.bytes.byteLength) throw new RangeError("Model byte read exceeds UW.EXE");
    return this.bytes[this.position++]!;
  }

  word(): number {
    const low = this.byte();
    return low | (this.byte() << 8);
  }

  dword(): number {
    const low = this.word();
    return (low | (this.word() << 16)) >>> 0;
  }

  fixed(): number {
    const value = this.word();
    return (value & 0x8000 ? value - 0x10000 : value) / 256;
  }

  vertexNumber(): number {
    return this.word() >> 3;
  }

  textureCoordinate(): number {
    return this.word() / 0xffff;
  }
}

function paletteIndex(modelIndex: number, colorOffset: number): number {
  const index = (colorOffset - 0x2920) >> 1;
  const colors = MODEL_PALETTE_INDICES[modelIndex]!;
  return index >= 0 && index < colors.length ? colors[index]! : 0;
}

function cloneVertex(position: ModelVertex, u = 0, v = 0): ModelVertex {
  return {
    x: position.x,
    y: position.y,
    z: position.z,
    u,
    v,
    ...(position.variableCeiling ? { variableCeiling: true } : {}),
    ...(position.shadeDark === undefined ? {} : { shadeDark: position.shadeDark }),
  };
}

function cloneFaceVertex(
  position: ModelVertex,
  gouraudShading: boolean,
  flatShade: number,
  u = 0,
  v = 0,
): ModelVertex {
  const vertex = cloneVertex(position, u, v);
  vertex.shadeDark = gouraudShading ? position.shadeDark ?? 0 : flatShade;
  return vertex;
}

function addPolygon(
  triangles: ModelTriangle[],
  vertices: ModelVertex[],
  colorIndex: number,
  faceKind: ModelTriangle["faceKind"],
  textureNumber?: number,
): void {
  if (vertices.length < 3) return;
  for (let index = 1; index < vertices.length - 1; index += 1) {
    triangles.unshift({
      vertices: [vertices[0]!, vertices[index]!, vertices[index + 1]!],
      colorIndex,
      faceKind,
      ...(textureNumber === undefined ? {} : { textureNumber }),
    });
  }
}

function requireVertex(vertices: ModelVertex[], index: number): ModelVertex {
  const vertex = vertices[index];
  if (!vertex) throw new Error(`Built-in model references undefined vertex ${index}`);
  return vertex;
}

function storeVertex(vertices: ModelVertex[], index: number, vertex: ModelVertex): void {
  vertices[index] = vertex;
}

function parseNode(
  reader: ModelReader,
  modelIndex: number,
  vertices: ModelVertex[],
  triangles: ModelTriangle[],
  modelState: { origin: [number, number, number] },
  initialColor: number,
  recursionDepth = 0,
): void {
  if (recursionDepth > 64) throw new Error(`Built-in model ${modelIndex} exceeds the node recursion limit`);
  let color = initialColor;
  let flatShade = 0;
  let gouraudShading = false;
  let commandCount = 0;

  while (true) {
    if (++commandCount > 20_000) throw new Error(`Built-in model ${modelIndex} does not terminate`);
    const command = reader.word();
    if (command === 0x0000) return;

    if (command === 0x0078) {
      const origin = requireVertex(vertices, reader.vertexNumber());
      modelState.origin = [origin.x, origin.y, origin.z];
      reader.fixed(); reader.fixed(); reader.fixed(); reader.word();
    } else if (command === 0x004a) {
      reader.fixed(); reader.fixed(); reader.fixed();
    } else if (command === 0x00ba) {
      color = paletteIndex(modelIndex, reader.word());
      const relative = reader.word();
      const returnPosition = reader.position;
      reader.seek(returnPosition - ((-relative) & 0xffff));
      parseNode(reader, modelIndex, vertices, triangles, modelState, color, recursionDepth + 1);
      reader.seek(returnPosition);
    } else if (command === 0x007a) {
      const vertex = { x: reader.fixed(), y: reader.fixed(), z: reader.fixed(), u: 0, v: 0 };
      storeVertex(vertices, reader.vertexNumber(), vertex);
    } else if (command === 0x0082) {
      const count = reader.word();
      const first = reader.word();
      for (let index = 0; index < count; index += 1) {
        storeVertex(vertices, first + index, { x: reader.fixed(), y: reader.fixed(), z: reader.fixed(), u: 0, v: 0 });
      }
    } else if (command === 0x0086 || command === 0x0088 || command === 0x008a) {
      const source = cloneVertex(requireVertex(vertices, reader.vertexNumber()));
      const offset = reader.fixed();
      const destination = reader.vertexNumber();
      if (command === 0x0086) source.x += offset;
      else if (command === 0x0088) source.z += offset;
      else source.y += offset;
      storeVertex(vertices, destination, source);
    } else if (command === 0x0090 || command === 0x0092 || command === 0x0094) {
      const first = reader.fixed();
      const second = reader.fixed();
      const source = cloneVertex(requireVertex(vertices, reader.vertexNumber()));
      const destination = reader.vertexNumber();
      if (command === 0x0090) { source.x += first; source.z += second; }
      else if (command === 0x0092) { source.x += first; source.y += second; }
      else { source.y += first; source.z += second; }
      storeVertex(vertices, destination, source);
    } else if (command === 0x008c) {
      const source = cloneVertex(requireVertex(vertices, reader.vertexNumber()));
      reader.word();
      const destination = reader.vertexNumber();
      source.z = 32;
      source.variableCeiling = true;
      storeVertex(vertices, destination, source);
    } else if (command === 0x0058) {
      reader.word();
      for (let index = 0; index < 6; index += 1) reader.fixed();
    } else if (command === 0x0064 || command === 0x0066 || command === 0x0068) {
      reader.word(); reader.fixed(); reader.fixed();
    } else if (command === 0x005e || command === 0x0060 || command === 0x0062) {
      reader.word();
      for (let index = 0; index < 4; index += 1) reader.fixed();
    } else if (command === 0x007e) {
      const count = reader.word();
      const polygon: ModelVertex[] = [];
      for (let index = 0; index < count; index += 1) {
        polygon.push(cloneFaceVertex(requireVertex(vertices, reader.vertexNumber()), gouraudShading, flatShade));
      }
      addPolygon(triangles, polygon, color, "palette");
    } else if (command === 0x00a8 || command === 0x00b4 || command === 0x00ce) {
      const textureNumber = command === 0x00a8 ? reader.word() : undefined;
      const count = reader.word();
      const polygon: ModelVertex[] = [];
      for (let index = 0; index < count; index += 1) {
        polygon.push(cloneFaceVertex(
          requireVertex(vertices, reader.vertexNumber()),
          gouraudShading,
          flatShade,
          reader.textureCoordinate(),
          reader.textureCoordinate(),
        ));
      }
      addPolygon(triangles, polygon, color, command === 0x00a8 ? "texture" : "tmap", textureNumber);
    } else if (command === 0x00a0) {
      const textureNumber = reader.word();
      const coordinates = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
      const polygon = coordinates.map(([u, v]) => cloneFaceVertex(
        requireVertex(vertices, reader.byte()),
        gouraudShading,
        flatShade,
        u,
        v,
      ));
      addPolygon(triangles, polygon, color, "texture", textureNumber);
    } else if (command === 0x0006 || command === 0x000c || command === 0x000e || command === 0x0010) {
      if (command === 0x0006) { reader.fixed(); reader.fixed(); }
      for (let index = 0; index < 4; index += 1) reader.fixed();
      const left = reader.word() + reader.position;
      const right = reader.word() + reader.position;
      const returnPosition = reader.position;
      reader.seek(left);
      parseNode(reader, modelIndex, vertices, triangles, modelState, color, recursionDepth + 1);
      reader.seek(right);
      parseNode(reader, modelIndex, vertices, triangles, modelState, color, recursionDepth + 1);
      reader.seek(returnPosition);
    } else if (command === 0x0014) {
      reader.vertexNumber();
      color = paletteIndex(modelIndex, reader.word());
      reader.vertexNumber();
    } else if (command === 0x00bc) {
      color = paletteIndex(modelIndex, reader.word());
      flatShade = reader.word();
      gouraudShading = false;
    } else if (command === 0x00be) {
      color = paletteIndex(modelIndex, reader.word());
      color = paletteIndex(modelIndex, reader.word());
    } else if (command === 0x00d4) {
      const count = reader.word();
      color = paletteIndex(modelIndex, reader.word());
      for (let index = 0; index < count; index += 1) {
        requireVertex(vertices, reader.vertexNumber()).shadeDark = reader.byte();
      }
      if ((count & 1) !== 0) reader.byte();
    } else if (command === 0x00d6) {
      gouraudShading = true;
    } else if (command === 0x0040) {
      gouraudShading = false;
    } else if (command === 0x0048) {
      // Portcullis face-shading control with one vertex reference.
      reader.vertexNumber();
    } else if (command === 0x0016) {
      reader.vertexNumber();
      color = paletteIndex(modelIndex, reader.word());
      reader.word();
    } else if (command === 0x0012) {
      const relative = reader.word();
      const returnPosition = reader.position;
      reader.seek(returnPosition + relative);
      parseNode(reader, modelIndex, vertices, triangles, modelState, color, recursionDepth + 1);
      reader.seek(returnPosition);
    } else {
      throw new Error(`Unsupported UW1 model command 0x${command.toString(16).padStart(4, "0")} in model ${modelIndex}`);
    }
  }
}

export function parseBuiltInModels(executable: Uint8Array): BuiltInModel[] {
  let tableOffset = -1;
  let baseOffset = -1;
  for (const location of UW1_MODEL_LOCATIONS) {
    if (location.table + 4 > executable.byteLength) continue;
    const reader = new ModelReader(executable, location.table);
    if (reader.dword() === location.signature) {
      tableOffset = location.table;
      baseOffset = location.base;
      break;
    }
  }
  if (tableOffset < 0) throw new Error("UW.EXE does not contain a recognized UW1 built-in model table");

  const tableReader = new ModelReader(executable, tableOffset);
  const offsets = Array.from({ length: 32 }, () => tableReader.word());
  return offsets.map((relativeOffset, modelIndex) => {
    const reader = new ModelReader(executable, baseOffset + relativeOffset);
    reader.dword();
    const extents: [number, number, number] = [reader.fixed(), reader.fixed(), reader.fixed()];
    const triangles: ModelTriangle[] = [];
    const modelState = { origin: [0, 0, 0] as [number, number, number] };
    parseNode(reader, modelIndex, [], triangles, modelState, 0);
    return { index: modelIndex, extents, origin: modelState.origin, triangles };
  });
}

export const UW1_MODEL_BY_ITEM = new Map<number, number>([
  [0x150, 0x03], [0x151, 0x08], [0x153, 0x07], [0x154, 0x07], [0x155, 0x06],
  [0x156, 0x05], [0x157, 0x0b], [0x158, 0x18], [0x159, 0x09], [0x15a, 0x17],
  [0x15b, 0x1b], [0x15c, 0x1c], [0x15d, 0x19], [0x15e, 0x1a], [0x15f, 0x04],
  [0x160, 0x0a], [0x165, 0x13],
]);
