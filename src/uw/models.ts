import { ShapeUtils, Vector2 } from "three";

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
  visibilityPlanes?: ModelVisibilityPlane[];
}

export interface ModelVisibilityPlane {
  normal: [number, number, number];
  // The executable adds this vector to the camera position before the
  // plane dot product, so the corresponding point on the plane is -offset.
  offset: [number, number, number];
  visibleSide: -1 | 1;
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

function modelVertexKey(vertex: ModelVertex): string {
  return `${vertex.x},${vertex.y},${vertex.z},${vertex.u},${vertex.v},${vertex.shadeDark ?? -1}`;
}

function polygonProjection(vertices: ModelVertex[]): Vector2[] {
  // Project onto the dominant component of Newell's polygon normal so the
  // executable's non-axis-aligned and concave faces tessellate stably.
  let normalX = 0;
  let normalY = 0;
  let normalZ = 0;
  for (let index = 0; index < vertices.length; index += 1) {
    const current = vertices[index]!;
    const next = vertices[(index + 1) % vertices.length]!;
    normalX += (current.y - next.y) * (current.z + next.z);
    normalY += (current.z - next.z) * (current.x + next.x);
    normalZ += (current.x - next.x) * (current.y + next.y);
  }
  const dominantAxis = Math.abs(normalX) >= Math.abs(normalY) && Math.abs(normalX) >= Math.abs(normalZ)
    ? 0
    : Math.abs(normalY) >= Math.abs(normalZ)
      ? 1
      : 2;
  return vertices.map((vertex) => (
    dominantAxis === 0
      ? new Vector2(vertex.y, vertex.z)
      : dominantAxis === 1
        ? new Vector2(vertex.x, vertex.z)
        : new Vector2(vertex.x, vertex.y)
  ));
}

function triangulatePolygon(vertices: ModelVertex[]): Array<[number, number, number]> {
  const projected = polygonProjection(vertices);
  const polygonArea = ShapeUtils.area(projected);
  if (Math.abs(polygonArea) < 1e-12) {
    return Array.from({ length: vertices.length - 2 }, (_, index) => [0, index + 1, index + 2]);
  }
  const winding = Math.sign(polygonArea);
  const convex = projected.every((current, index) => {
    const previous = projected[(index + projected.length - 1) % projected.length]!;
    const next = projected[(index + 1) % projected.length]!;
    const corner = (current.x - previous.x) * (next.y - current.y) -
      (current.y - previous.y) * (next.x - current.x);
    return Math.abs(corner) < 1e-12 || Math.sign(corner) === winding;
  });
  if (convex) {
    let first = 0;
    for (let index = 1; index < vertices.length; index += 1) {
      if (modelVertexKey(vertices[index]!) < modelVertexKey(vertices[first]!)) first = index;
    }
    return Array.from({ length: vertices.length - 2 }, (_, index) => [
      first,
      (first + index + 1) % vertices.length,
      (first + index + 2) % vertices.length,
    ]);
  }
  return ShapeUtils.triangulateShape(projected, []).map((face) => {
    const first = face[0]!;
    const second = face[1]!;
    const third = face[2]!;
    const a = projected[first]!;
    const b = projected[second]!;
    const c = projected[third]!;
    const triangleArea = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    return triangleArea * polygonArea < 0 ? [first, third, second] : [first, second, third];
  });
}

function addPolygon(
  triangles: ModelTriangle[],
  vertices: ModelVertex[],
  colorIndex: number,
  faceKind: ModelTriangle["faceKind"],
  textureNumber?: number,
  visibilityPlanes?: ModelVisibilityPlane[],
): void {
  if (vertices.length < 3) return;
  for (const [first, second, third] of triangulatePolygon(vertices)) {
    triangles.push({
      vertices: [vertices[first]!, vertices[second]!, vertices[third]!],
      colorIndex,
      faceKind,
      ...(textureNumber === undefined ? {} : { textureNumber }),
      ...(visibilityPlanes?.length ? { visibilityPlanes: [...visibilityPlanes] } : {}),
    });
  }
}

function requireVertex(vertices: ModelVertex[], index: number): ModelVertex {
  const vertex = vertices[index];
  if (!vertex) throw new Error(`Built-in model references undefined vertex ${index}`);
  return vertex;
}

function normalizedTriangleOrder(vertices: readonly ModelVertex[]): string {
  const keys = vertices.map(modelVertexKey);
  const rotations = [
    `${keys[0]}|${keys[1]}|${keys[2]}`,
    `${keys[1]}|${keys[2]}|${keys[0]}`,
    `${keys[2]}|${keys[0]}|${keys[1]}`,
  ];
  rotations.sort();
  return rotations[0]!;
}

function equivalentFacePlaneBranches(
  visibleTriangles: ModelTriangle[],
  alternativeTriangles: ModelTriangle[],
): boolean {
  // Some face-plane skip targets contain the same polygon list with reversed
  // winding. A two-sided surface is exactly equivalent and avoids z-fighting.
  if (visibleTriangles.length !== alternativeTriangles.length) return false;
  const faceKinds = (triangles: ModelTriangle[]): string[] => triangles.map((triangle) => (
    `${triangle.faceKind}:${triangle.colorIndex}:${triangle.textureNumber ?? -1}`
  )).sort();
  if (faceKinds(visibleTriangles).join("|") !== faceKinds(alternativeTriangles).join("|")) return false;
  const vertexKeys = (triangles: ModelTriangle[]): string[] => [...new Set(
    triangles.flatMap((triangle) => triangle.vertices.map(modelVertexKey)),
  )].sort();
  return vertexKeys(visibleTriangles).join("|") === vertexKeys(alternativeTriangles).join("|");
}

function collapseEquivalentFacePlaneBranches(triangles: ModelTriangle[]): ModelTriangle[] {
  const groups = new Map<string, ModelTriangle[]>();
  for (const triangle of triangles) {
    const key = [
      triangle.faceKind,
      triangle.colorIndex,
      triangle.textureNumber ?? -1,
      ...triangle.vertices.map(modelVertexKey).sort(),
    ].join("|");
    const group = groups.get(key) ?? [];
    group.push(triangle);
    groups.set(key, group);
  }
  const removed = new Set<ModelTriangle>();
  for (const group of groups.values()) {
    if (group.length !== 2) continue;
    const [first, second] = group as [ModelTriangle, ModelTriangle];
    const firstPlane = first.visibilityPlanes?.length === 1 ? first.visibilityPlanes[0] : undefined;
    const secondPlane = second.visibilityPlanes?.length === 1 ? second.visibilityPlanes[0] : undefined;
    if (!firstPlane || !secondPlane || firstPlane.visibleSide === secondPlane.visibleSide) continue;
    if (firstPlane.normal.some((value, axis) => value !== secondPlane.normal[axis])) continue;
    if (firstPlane.offset.some((value, axis) => value !== secondPlane.offset[axis])) continue;
    const reversedSecond = [second.vertices[0], second.vertices[2], second.vertices[1]];
    if (normalizedTriangleOrder(first.vertices) !== normalizedTriangleOrder(reversedSecond)) continue;
    const keep = firstPlane.visibleSide === 1 ? first : second;
    const discard = keep === first ? second : first;
    delete keep.visibilityPlanes;
    removed.add(discard);
  }
  return triangles.filter((triangle) => !removed.has(triangle));
}

function storeVertex(vertices: ModelVertex[], index: number, vertex: ModelVertex): void {
  vertices[index] = vertex;
}

function parseNode(
  reader: ModelReader,
  modelIndex: number,
  vertices: ModelVertex[],
  triangles: ModelTriangle[],
  modelState: { origin: [number, number, number] | undefined },
  initialColor: number,
  recursionDepth = 0,
  inheritedVisibilityPlanes: ModelVisibilityPlane[] = [],
  initialFlatShade = 0,
  initialGouraudShading = false,
): void {
  if (recursionDepth > 64) throw new Error(`Built-in model ${modelIndex} exceeds the node recursion limit`);
  let color = initialColor;
  let flatShade = initialFlatShade;
  let gouraudShading = initialGouraudShading;
  let commandCount = 0;
  const visibilityPlanes: Array<{ end: number; plane: ModelVisibilityPlane }> = [];
  const activeVisibilityPlanes = (): ModelVisibilityPlane[] => [
    ...inheritedVisibilityPlanes,
    ...visibilityPlanes.map(({ plane }) => plane),
  ];

  while (true) {
    if (++commandCount > 20_000) throw new Error(`Built-in model ${modelIndex} does not terminate`);
    for (let index = visibilityPlanes.length - 1; index >= 0; index -= 1) {
      if (reader.position >= visibilityPlanes[index]!.end) visibilityPlanes.splice(index, 1);
    }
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
      parseNode(
        reader,
        modelIndex,
        vertices,
        triangles,
        modelState,
        color,
        recursionDepth + 1,
        activeVisibilityPlanes(),
        flatShade,
        gouraudShading,
      );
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
      const skipLength = reader.word();
      const normal: [number, number, number] = [0, 0, 0];
      const offset: [number, number, number] = [0, 0, 0];
      // The arbitrary-plane record stores its pairs in source X, Z, Y order.
      for (const axis of [0, 2, 1]) {
        normal[axis] = reader.fixed();
        offset[axis] = reader.fixed();
      }
      visibilityPlanes.push({ end: reader.position + skipLength, plane: { normal, offset, visibleSide: 1 } });
    } else if (command === 0x0064 || command === 0x0066 || command === 0x0068) {
      const skipLength = reader.word();
      const normalValue = reader.fixed();
      const pointValue = reader.fixed();
      const axis = command === 0x0064 ? 0 : command === 0x0068 ? 1 : 2;
      const normal: [number, number, number] = [0, 0, 0];
      const offset: [number, number, number] = [0, 0, 0];
      normal[axis] = normalValue;
      offset[axis] = pointValue;
      visibilityPlanes.push({ end: reader.position + skipLength, plane: { normal, offset, visibleSide: 1 } });
    } else if (command === 0x005e || command === 0x0060 || command === 0x0062) {
      const skipLength = reader.word();
      const firstNormal = reader.fixed();
      const firstPoint = reader.fixed();
      const secondNormal = reader.fixed();
      const secondPoint = reader.fixed();
      const axes = command === 0x005e ? [2, 1] : command === 0x0060 ? [0, 1] : [0, 2];
      const normal: [number, number, number] = [0, 0, 0];
      const offset: [number, number, number] = [0, 0, 0];
      normal[axes[0]!] = firstNormal;
      offset[axes[0]!] = firstPoint;
      normal[axes[1]!] = secondNormal;
      offset[axes[1]!] = secondPoint;
      visibilityPlanes.push({ end: reader.position + skipLength, plane: { normal, offset, visibleSide: 1 } });
    } else if (command === 0x007e) {
      const count = reader.word();
      const polygon: ModelVertex[] = [];
      for (let index = 0; index < count; index += 1) {
        polygon.push(cloneFaceVertex(requireVertex(vertices, reader.vertexNumber()), gouraudShading, flatShade));
      }
      addPolygon(
        triangles,
        polygon,
        color,
        "palette",
        undefined,
        activeVisibilityPlanes(),
      );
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
      addPolygon(
        triangles,
        polygon,
        color,
        command === 0x00a8 ? "texture" : "tmap",
        textureNumber,
        activeVisibilityPlanes(),
      );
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
      addPolygon(
        triangles,
        polygon,
        color,
        "texture",
        textureNumber,
        activeVisibilityPlanes(),
      );
    } else if (command === 0x0006 || command === 0x000c || command === 0x000e || command === 0x0010) {
      if (command === 0x0006) { reader.fixed(); reader.fixed(); }
      for (let index = 0; index < 4; index += 1) reader.fixed();
      const left = reader.word() + reader.position;
      const right = reader.word() + reader.position;
      const returnPosition = reader.position;
      reader.seek(left);
      parseNode(
        reader,
        modelIndex,
        vertices,
        triangles,
        modelState,
        color,
        recursionDepth + 1,
        activeVisibilityPlanes(),
        flatShade,
        gouraudShading,
      );
      reader.seek(right);
      parseNode(
        reader,
        modelIndex,
        vertices,
        triangles,
        modelState,
        color,
        recursionDepth + 1,
        activeVisibilityPlanes(),
        flatShade,
        gouraudShading,
      );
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
      // The visible face-plane path reaches this signed jump and skips the
      // alternate list. The hidden path skips directly to the current reader
      // position, so decode that fall-through list with the plane side flipped.
      const relative = reader.word();
      const branchStart = reader.position;
      const branchTarget = branchStart + (relative & 0x8000 ? relative - 0x10000 : relative);
      const facePlaneBranch = visibilityPlanes.find(({ end }) => end === branchStart);
      if (facePlaneBranch && branchTarget > branchStart) {
        const visibleTriangles = triangles.filter((triangle) => (
          triangle.visibilityPlanes?.includes(facePlaneBranch.plane)
        ));
        const alternativeTriangles: ModelTriangle[] = [];
        const alternativePlanes = [
          ...inheritedVisibilityPlanes,
          ...visibilityPlanes
            .filter((entry) => entry !== facePlaneBranch)
            .map(({ plane }) => plane),
          { ...facePlaneBranch.plane, visibleSide: -facePlaneBranch.plane.visibleSide as -1 | 1 },
        ];
        reader.seek(branchStart);
        parseNode(
          reader,
          modelIndex,
          vertices,
          alternativeTriangles,
          modelState,
          color,
          recursionDepth + 1,
          alternativePlanes,
          flatShade,
          gouraudShading,
        );
        if (equivalentFacePlaneBranches(visibleTriangles, alternativeTriangles)) {
          for (const triangle of visibleTriangles) {
            triangle.visibilityPlanes = triangle.visibilityPlanes?.filter((plane) => plane !== facePlaneBranch.plane);
            if (triangle.visibilityPlanes?.length === 0) delete triangle.visibilityPlanes;
          }
        } else {
          triangles.push(...alternativeTriangles);
        }
      }
      reader.seek(branchTarget);
    } else if (command === 0x0016) {
      reader.vertexNumber();
      color = paletteIndex(modelIndex, reader.word());
      reader.word();
    } else if (command === 0x0012) {
      const relative = reader.word();
      const returnPosition = reader.position;
      reader.seek(returnPosition + relative);
      parseNode(
        reader,
        modelIndex,
        vertices,
        triangles,
        modelState,
        color,
        recursionDepth + 1,
        activeVisibilityPlanes(),
        flatShade,
        gouraudShading,
      );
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
    const modelState = { origin: undefined as [number, number, number] | undefined };
    parseNode(reader, modelIndex, [], triangles, modelState, 0);
    const collapsed = collapseEquivalentFacePlaneBranches(triangles);
    return {
      index: modelIndex,
      extents,
      // An origin node (command 0x0078) is optional. Every model that carries
      // one places it at the horizontal midpoint of the geometry with the
      // vertical component half an extent above the base, so a model without
      // one gets the same anchor synthesized from its vertices. The flat quad
      // models (levers, switches, writing, decals, tmap panels) have no origin
      // node, and treating their anchor as zero raised a tmap panel by half a
      // tile and pushed it off centre into the wall plane.
      origin: modelState.origin ?? synthesizedOrigin(collapsed, extents),
      triangles: collapsed,
    };
  });
}

function synthesizedOrigin(
  triangles: readonly ModelTriangle[],
  extents: readonly [number, number, number],
): [number, number, number] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let baseZ = Infinity;
  for (const triangle of triangles) {
    for (const vertex of triangle.vertices) {
      minX = Math.min(minX, vertex.x);
      maxX = Math.max(maxX, vertex.x);
      minY = Math.min(minY, vertex.y);
      maxY = Math.max(maxY, vertex.y);
      if (!vertex.variableCeiling) baseZ = Math.min(baseZ, vertex.z);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(baseZ)) return [0, 0, 0];
  return [(minX + maxX) / 2, (minY + maxY) / 2, baseZ + extents[1] / 2];
}

export const UW1_MODEL_BY_ITEM = new Map<number, number>([
  [0x150, 0x03], [0x151, 0x08], [0x153, 0x07], [0x154, 0x07], [0x155, 0x06],
  [0x156, 0x05], [0x157, 0x0b], [0x158, 0x18], [0x159, 0x09], [0x15a, 0x17],
  [0x15b, 0x1b], [0x15c, 0x1c], [0x15d, 0x19], [0x15e, 0x1a], [0x15f, 0x04],
  [0x160, 0x0a], [0x165, 0x13],
]);
