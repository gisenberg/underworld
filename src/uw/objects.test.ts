import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { critterPageBase, parseCritterAssociations, parseCritterPages } from "./critters";
import { HEIGHT_SCALE, TileType, floorHeightAt, parseLevel, type LevelObject } from "./formats";
import { parseCommonObjectProperties, parseObjectProperties } from "./game-data";
import { parseBuiltInModels } from "./models";
import {
  WorldObjects,
  critterAttackKind,
  critterFootstepSound,
  hasTileLineOfSight,
  sourceCollisionTangentYaw,
  sourceHorizontalCollisionVolumesOverlap,
  sourceObjectHorizontalCollisionBounds,
  sourceObjectUsesTileShade,
  sourceBuiltInModelTextureIndex,
  sourcePaletteColour,
  sourceFluidObjectSurvives,
  sourceProjectileObjectSurvivesLanding,
  sourceProjectileWithinVerticalBounds,
  sourceObjectUsesQuantity,
  sourceCritterSpellChoice,
  sourceCritterLightDuration,
  sourceCritterPlayerUtilitySpell,
  sourceCritterProjectileAttack,
  sourceCritterRangedProjectileItemId,
  sourceCritterMagicAllowed,
  sourceCritterDetectsTarget,
  sourceCritterChecksAwareness,
  sourceCritterRetaliates,
  sourceCritterSeesTarget,
  sourceCritterTargetAwareness,
  sourceCritterUnlocksDoor,
  sourceMeleeImpactSound,
  sourceMeleeHitAnimos,
  sourcePlayerWeaponStrikesDoor,
  sourceCritterMeleeHit,
  sourceCritterMeleeDecision,
  sourceCritterChoosesMeleeRange,
  sourceCritterTalkDecision,
  sourceFineHeadingVector,
  sourceHeadingRawOffset,
  sourceSpellPlacement,
  sourceSpellFineHeading,
  sourceVectorHeading,
  sourceDetectionHeading,
  sourceDetectMonsterWithinRange,
  sourceDirectionalSpellTiles,
  sourceClass6SpellTileSelections,
  sourceTremorTileSelections,
  sourceClosestNpcMeleeStrike,
  sourceSweptProjectileCollision,
  sourceCritterAttackTiming,
  sourceCritterCanEnterFluidTile,
  sourceSleepResetTilePosition,
  sourceCritterToughness,
  sourceBodyPartHit,
  sourceCritterWithdraws,
  sourceMissileDamage,
  sourceNpcMeleeStrikeVolume,
  sourceMobileTickSeconds,
  sourceInitialMobileDelay,
  sourcePlayerMissileMaximumDamage,
  sourceCritterGoal6Speed,
  sourceCritterOutsideTravelRange,
  sourceCritterLootDrops,
  sourceRandomLootQuality,
  sourceSummonedCritterItemId,
  sourceProjectileTileDamage,
  sourceProjectileSpeedTilesPerSecond,
  sourceFindTilePath,
  sourceCardinalTileTraversal,
  sourceTextureHitIsOpaque,
  type WorldObjectAssets,
} from "./objects";

function repeatedTextures(length: number): THREE.Texture[] {
  const texture = new THREE.Texture();
  return Array.from({ length }, () => texture);
}

describe("category-specific world objects", () => {
  it("round-trips source model palette bytes through the renderer's linear colour space", () => {
    const palette = new Uint8Array(256 * 4);
    palette.set([157, 91, 43, 255], 42 * 4);
    expect(sourcePaletteColour(palette, 42).getHex(THREE.SRGBColorSpace)).toBe(0x9d5b2b);
  });

  it("selects and renders the gravestone's source mapped face texture", () => {
    expect(sourceBuiltInModelTextureIndex(0x13, 0)).toBe(28);
    expect(sourceBuiltInModelTextureIndex(0x13, 1)).toBe(29);
    expect(sourceBuiltInModelTextureIndex(0x13, 7)).toBe(29);
    expect(sourceBuiltInModelTextureIndex(0x03, 0)).toBeUndefined();

    const level = parseLevel(archive, 0);
    const gravestone = level.objects.find((object) => object.itemId === 0x165)!;
    const modelTextures = repeatedTextures(38);
    modelTextures[28] = new THREE.Texture();
    modelTextures[29] = new THREE.Texture();
    const world = new WorldObjects(level, {
      ...assets,
      modelTextures,
      builtInModels: parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE"))),
    });
    const root = world.group.children.find((child) => child.userData.object === gravestone) as THREE.Group;
    const materials = root.children.map((child) => (child as THREE.Mesh).material as THREE.MeshBasicMaterial);
    expect(materials).toHaveLength(2);
    expect(materials.filter((material) => material.map === null)).toHaveLength(1);
    expect(materials.filter((material) => material.map === modelTextures[28 + (gravestone.flags % 2)])).toHaveLength(1);
    for (const child of root.children as THREE.Mesh[]) {
      const material = Array.isArray(child.material) ? child.material[0]! : child.material;
      expect(material.userData.sourceModelPlaneVisibility).toBe(true);
      expect(child.geometry.getAttribute("sourceModelPlaneEnabled")?.count).toBe(
        child.geometry.getAttribute("position")?.count,
      );
    }
  });

  it("uses the executable's per-object shade for every object render category", () => {
    for (const itemId of [0x40, 0x140, 0x150, 0x160, 0x161, 0x164, 0x165, 0x166, 0x16d, 0x16e, 0x16f, 0x170, 0x17f]) {
      expect(sourceObjectUsesTileShade(itemId)).toBe(false);
    }
  });

  it("keeps binary source sprites in the same opaque cutout queue as lighting passes", () => {
    const world = new WorldObjects(parseLevel(archive, 0), assets);
    const materials: THREE.SpriteMaterial[] = [];
    world.group.traverse((node) => {
      if (node instanceof THREE.Sprite) materials.push(node.material);
    });
    expect(materials.length).toBeGreaterThan(0);
    for (const material of materials) {
      expect(material.transparent).toBe(false);
      expect(material.alphaTest).toBe(0.1);
      expect(material.depthWrite).toBe(true);
    }
  });

  it("renders shipped force fields through their source heading-aligned tmap path", () => {
    const level = parseLevel(archive, 8);
    const world = new WorldObjects(level, assets);
    const forceFields = world.group.children.filter((child) => (
      (child.userData.object as LevelObject | undefined)?.itemId === 0x16d
    ));
    expect(forceFields.length).toBeGreaterThan(0);
    expect(forceFields.every((root) => root instanceof THREE.Mesh)).toBe(true);
    expect(forceFields.every((root) => root.userData.sourceTileShade === false)).toBe(true);
  });

  it("renders shipped pillars, controls, writing, and tmaps from their executable models", () => {
    const expectedTriangles = new Map([
      [0x160, 8],
      [0x161, 2],
      [0x166, 2],
      [0x16d, 2],
      [0x16e, 2],
      [0x16f, 2],
      [0x170, 2],
    ]);
    const remaining = new Set(expectedTriangles.keys());
    const builtInModels = parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE")));
    for (let levelIndex = 0; levelIndex < 9 && remaining.size > 0; levelIndex += 1) {
      const level = parseLevel(archive, levelIndex);
      const world = new WorldObjects(level, { ...assets, builtInModels });
      for (const itemId of [...remaining]) {
        const object = level.objects.find((candidate) => candidate.itemId === itemId);
        if (!object) continue;
        const root = world.group.children.find((child) => child.userData.object === object)!;
        let triangleCount = 0;
        root.traverse((node) => {
          if (node instanceof THREE.Mesh) {
            triangleCount += (node.geometry.getAttribute("position")?.count ?? 0) / 3;
          }
        });
        expect(triangleCount).toBe(expectedTriangles.get(itemId));
        expect(root.userData.sourceTileShade).toBe(false);
        remaining.delete(itemId);
      }
    }
    expect(remaining).toEqual(new Set());
  });

  it("renders portcullis bars with model 0x0c's exact palette index", () => {
    let tested = false;
    const builtInModels = parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE")));
    for (let levelIndex = 0; levelIndex < 9 && !tested; levelIndex += 1) {
      const level = parseLevel(archive, levelIndex);
      const portcullis = level.objects.find((object) => (
        object.itemId >= 0x140 && object.itemId <= 0x14f && (object.itemId & 7) === 6
      ));
      if (!portcullis) continue;
      const world = new WorldObjects(level, { ...assets, builtInModels });
      const indices: number[] = [];
      const shades = new Set<number>();
      let triangleCount = 0;
      let singleSidedTriangleCount = 0;
      let planeVisibilityTriangleCount = 0;
      for (const root of world.group.children.filter((child) => child.userData.object === portcullis)) {
        root.traverse((node) => {
          if (!(node instanceof THREE.Mesh)) return;
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          for (const material of materials) {
            if (Number.isInteger(material.userData.sourcePaletteIndex)) {
              indices.push(material.userData.sourcePaletteIndex as number);
              if (material.userData.sourcePaletteIndex === 0x68) {
                const nodeTriangleCount = (node.geometry.getAttribute("position")?.count ?? 0) / 3;
                triangleCount += nodeTriangleCount;
                if (material.side === THREE.FrontSide) singleSidedTriangleCount += nodeTriangleCount;
                const planeEnabled = node.geometry.getAttribute("sourceModelPlaneEnabled");
                if (material.userData.sourceModelPlaneVisibility === true && planeEnabled) {
                  for (let index = 0; index < planeEnabled.count; index += 3) {
                    if (planeEnabled.getX(index) === 1) planeVisibilityTriangleCount += 1;
                  }
                }
                const shadeAttribute = node.geometry.getAttribute("sourcePaletteShade");
                for (let index = 0; index < (shadeAttribute?.count ?? 0); index += 1) {
                  shades.add(shadeAttribute!.getX(index));
                }
              }
            }
          }
        });
      }
      expect(indices).toContain(0x68);
      expect(triangleCount).toBe(28);
      expect(singleSidedTriangleCount).toBe(0);
      expect(planeVisibilityTriangleCount).toBe(0);
      expect(shades).toEqual(new Set([0, 7]));
      tested = true;
    }
    expect(tested).toBe(true);
  });

  it("raises an authored open portcullis by four source 0x30 fixed-point steps", () => {
    const level = parseLevel(archive, 4);
    const portcullis = level.objects.find((object) => object.itemId === 0x14e)!;
    expect(portcullis.flags).toBe(4);
    const world = new WorldObjects(level, {
      ...assets,
      builtInModels: parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE"))),
    });
    let leaf: THREE.Object3D | undefined;
    world.group.traverse((node) => {
      const door = node.userData.door as { object?: LevelObject; leaf?: THREE.Object3D } | undefined;
      if (door?.object === portcullis) leaf = door.leaf;
    });
    expect(leaf?.position.y).toBe(0.75);
  });

  it("overlaps closed door leaves with their floor by one model-space raster unit", () => {
    const level = parseLevel(archive, 0);
    const door = level.objects.find((object) => (
      object.itemId >= 0x140 && object.itemId < 0x148 && (object.itemId & 7) !== 6
    ))!;
    const world = new WorldObjects(level, {
      ...assets,
      builtInModels: parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE"))),
    });
    let leaf: THREE.Object3D | undefined;
    world.group.traverse((node) => {
      const runtime = node.userData.door as { object?: LevelObject; leaf?: THREE.Object3D } | undefined;
      if (runtime?.object === door) leaf = runtime.leaf;
    });
    world.group.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(leaf!);
    const floor = level.tiles[door.tileY * 64 + door.tileX]!.floorHeight * HEIGHT_SCALE;
    expect(bounds.min.y).toBeCloseTo(floor - 1 / 256);
  });

  it("uses authored door Z when the solid doorway tile has a different floor", () => {
    const level = parseLevel(archive, 1);
    const door = level.objects.find((object) => (
      object.itemId === 0x140 && object.tileX === 30 && object.tileY === 57
    ))!;
    const tileFloor = level.tiles[door.tileY * 64 + door.tileX]!.floorHeight * HEIGHT_SCALE;
    expect(door.z * HEIGHT_SCALE).not.toBe(tileFloor);
    const world = new WorldObjects(level, {
      ...assets,
      builtInModels: parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE"))),
    });
    let leaf: THREE.Object3D | undefined;
    world.group.traverse((node) => {
      const runtime = node.userData.door as { object?: LevelObject; leaf?: THREE.Object3D } | undefined;
      if (runtime?.object === door) leaf = runtime.leaf;
    });
    world.group.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(leaf!);
    expect(bounds.min.y).toBeCloseTo(door.z * HEIGHT_SCALE - 1 / 256);
  });

  it("swings an authored open hinged door through five source 0x1000 angle steps", () => {
    const level = parseLevel(archive, 6);
    const openDoor = level.objects.find((object) => object.itemId === 0x148)!;
    expect(openDoor.flags).toBe(5);
    const world = new WorldObjects(level, {
      ...assets,
      builtInModels: parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE"))),
    });
    let runtime: {
      object?: LevelObject;
      pivot?: THREE.Object3D;
      closedAngle?: number;
      openingSign?: number;
    } | undefined;
    world.group.traverse((node) => {
      const candidate = node.userData.door as typeof runtime;
      if (candidate?.object === openDoor) runtime = candidate;
    });
    expect(runtime?.pivot?.rotation.y).toBeCloseTo(
      runtime!.closedAngle! + runtime!.openingSign! * 5 * Math.PI / 8,
    );
  });

  it("advances moving doors only on the source PIT-shifted animation cadence", () => {
    const level = parseLevel(archive, 0);
    const door = level.objects.find((object) => (
      object.itemId >= 0x140 && object.itemId < 0x148 && (object.itemId & 7) !== 6
    ))!;
    const world = new WorldObjects(level, assets);
    let runtime: {
      object?: LevelObject;
      pivot?: THREE.Object3D;
      closedAngle?: number;
      openingSign?: number;
      openness?: number;
    } | undefined;
    world.group.traverse((node) => {
      const candidate = node.userData.door as typeof runtime;
      if (candidate?.object === door) runtime = candidate;
    });
    expect(world.setDoorOpen(door, true)).toBe(true);
    const frameSeconds = 64 / 255.9927;
    world.update(frameSeconds - 0.001);
    expect(runtime?.openness).toBe(0);
    expect(door.flags).toBe(0);
    world.update(0.002);
    expect(runtime?.openness).toBe(0.2);
    expect(door.flags).toBe(1);
    expect(runtime?.pivot?.rotation.y).toBeCloseTo(
      runtime!.closedAngle! + runtime!.openingSign! * Math.PI / 8,
    );
    world.update(frameSeconds * 4);
    expect(runtime?.openness).toBe(1);
    expect(door.flags).toBe(5);
    expect(world.doorMotionState(door)).toBe("settled");
  });

  it("resumes an imported native moving-door record and restores its static open record", () => {
    const level = parseLevel(archive, 0);
    const door = level.objects.find((object) => (
      object.itemId >= 0x140 && object.itemId < 0x148 && (object.itemId & 7) !== 6
    ))!;
    const style = door.itemId & 7;
    door.itemId = 0x1cf;
    door.owner = style;
    door.flags = 2;
    door.enchanted = false;
    door.z = (door.z + 0x18) & 0x7f;
    const movingZ = door.z;
    const world = new WorldObjects(level, assets);
    let runtime: {
      object?: LevelObject;
      pivot?: THREE.Object3D;
      closedAngle?: number;
      openingSign?: number;
      openness?: number;
    } | undefined;
    world.group.traverse((node) => {
      const candidate = node.userData.door as typeof runtime;
      if (candidate?.object === door) runtime = candidate;
    });
    expect(runtime?.openness).toBe(2 / 5);
    expect(runtime?.pivot?.rotation.y).toBeCloseTo(
      runtime!.closedAngle! + runtime!.openingSign! * 2 * Math.PI / 8,
    );
    world.update(3 * 64 / 255.9927);
    expect(world.doorMotionState(door)).toBe("settled");
    expect(door.itemId).toBe(0x148 + style);
    expect(door.owner).toBe(0);
    expect(door.flags).toBe(5);
    expect(door.enchanted).toBe(true);
    expect(door.z).toBe(movingZ);
  });

  it("keeps an imported closing door elevated until it restores the static closed record", () => {
    const level = parseLevel(archive, 0);
    const door = level.objects.find((object) => (
      object.itemId >= 0x140 && object.itemId < 0x148 && (object.itemId & 7) !== 6
    ))!;
    const style = door.itemId & 7;
    const closedZ = door.z;
    door.itemId = 0x1cf;
    door.owner = style + 8;
    door.flags = 3;
    door.enchanted = true;
    door.z = (closedZ + 0x18) & 0x7f;
    const world = new WorldObjects(level, assets);
    expect(world.doorMotionState(door)).toBe("closing");
    expect(door.z).toBe((closedZ + 0x18) & 0x7f);
    world.update(3 * 64 / 255.9927);
    expect(world.doorMotionState(door)).toBe("settled");
    expect(door.itemId).toBe(0x140 + style);
    expect(door.owner).toBe(0);
    expect(door.flags).toBe(0);
    expect(door.enchanted).toBe(false);
    expect(door.z).toBe(closedZ);
  });

  it("renders normal and secret doors from the executable's solid leaf models", () => {
    const builtInModels = parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE")));
    const testedStyles = new Set<number>();
    for (let levelIndex = 0; levelIndex < 9 && testedStyles.size < 2; levelIndex += 1) {
      const level = parseLevel(archive, levelIndex);
      for (const door of level.objects.filter((object) => (
        object.itemId >= 0x140 && object.itemId <= 0x14f &&
        ((object.itemId & 7) < 6 || (object.itemId & 7) === 7)
      ))) {
        const style = door.itemId & 7;
        const category = style === 7 ? 7 : 0;
        if (testedStyles.has(category)) continue;
        const world = new WorldObjects(level, { ...assets, builtInModels });
        const meshes: THREE.Mesh[] = [];
        world.group.traverse((node) => {
          if (node instanceof THREE.Mesh && node.userData.door?.object === door) meshes.push(node);
        });
        expect(meshes).toHaveLength(2);
        expect(meshes.reduce((count, mesh) => (
          count + (mesh.geometry.getAttribute("position")?.count ?? 0) / 3
        ), 0)).toBe(12);
        const paletteMaterial = meshes
          .map((mesh) => mesh.material as THREE.MeshBasicMaterial)
          .find((material) => material.map === null);
        const mappedMaterial = meshes
          .map((mesh) => mesh.material as THREE.MeshBasicMaterial)
          .find((material) => material.map !== null);
        expect(paletteMaterial?.userData.sourcePaletteIndex).toBe(0xec);
        expect(mappedMaterial).toBeDefined();
        testedStyles.add(category);
      }
    }
    expect(testedStyles).toEqual(new Set([0, 7]));
  });

  it("renders bridges from executable model 0x02 with object shade ownership", () => {
    const level = parseLevel(archive, 0);
    const bridge = level.objects.find((object) => object.itemId === 0x164)!;
    const world = new WorldObjects(level, {
      ...assets,
      builtInModels: parseBuiltInModels(new Uint8Array(readFileSync("original/UW/UW.EXE"))),
    });
    const root = world.group.children.find((child) => child.userData.object === bridge)!;
    expect(root.userData.sourceTileShade).toBe(false);
    const meshes: THREE.Mesh[] = [];
    root.traverse((node) => {
      if (node instanceof THREE.Mesh) meshes.push(node);
    });
    expect(meshes).toHaveLength(2);
    expect(meshes.reduce((count, mesh) => (
      count + (mesh.geometry.getAttribute("position")?.count ?? 0) / 3
    ), 0)).toBe(8);
    const paletteMaterial = meshes
      .map((mesh) => mesh.material as THREE.MeshBasicMaterial)
      .find((material) => material.map === null);
    expect(paletteMaterial?.userData.sourcePaletteIndex).toBe(0xec);
  });

  it("uses the executable's fixed safe point for each sleep-reset tile shape", () => {
    expect(sourceSleepResetTilePosition(TileType.Solid)).toBeUndefined();
    expect(sourceSleepResetTilePosition(TileType.Open)).toEqual({ rawX: 4, rawY: 4 });
    expect(sourceSleepResetTilePosition(TileType.DiagonalSE)).toEqual({ rawX: 6, rawY: 1 });
    expect(sourceSleepResetTilePosition(TileType.DiagonalSW)).toEqual({ rawX: 1, rawY: 1 });
    expect(sourceSleepResetTilePosition(TileType.DiagonalNE)).toEqual({ rawX: 6, rawY: 6 });
    expect(sourceSleepResetTilePosition(TileType.DiagonalNW)).toEqual({ rawX: 6, rawY: 1 });
    expect(sourceSleepResetTilePosition(TileType.SlopeN)).toEqual({ rawX: 4, rawY: 4 });
  });

  it("chooses the source collision tangent closest to the incoming motion", () => {
    expect(sourceCollisionTangentYaw(1, 0, 1, 1)).toBe(-Math.PI / 2);
    expect(sourceCollisionTangentYaw(1, 0, -1, 1)).toBe(Math.PI / 2);
    expect(sourceCollisionTangentYaw(1, 1, 1, 0)).toBe(-Math.PI / 4);
    expect(sourceCollisionTangentYaw(0, 0, 1, 0)).toBeUndefined();
  });

  it("uses the executable's raw square COMOBJ collision bounds", () => {
    const object = { tileX: 10, tileY: 20, x: 3, y: 6 };
    expect(sourceObjectHorizontalCollisionBounds(object, 2)).toEqual({
      minimumX: 81,
      maximumX: 85,
      minimumY: 164,
      maximumY: 168,
    });
    const fullTile = sourceObjectHorizontalCollisionBounds(object, 4);
    expect(fullTile).toEqual({
      minimumX: 80,
      maximumX: 87,
      minimumY: 160,
      maximumY: 167,
    });
    expect(sourceHorizontalCollisionVolumesOverlap(9.75, 20.5, 2, fullTile)).toBe(true);
    expect(sourceHorizontalCollisionVolumesOverlap(9.74, 20.5, 2, fullTile)).toBe(false);
    expect(sourceHorizontalCollisionVolumesOverlap(11.125, 20.5, 2, fullTile)).toBe(true);
    expect(sourceHorizontalCollisionVolumesOverlap(11.126, 20.5, 2, fullTile)).toBe(false);
  });

  const archive = new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK"));
  const assets: WorldObjectAssets = {
    objectTextures: repeatedTextures(464),
    doorTextures: repeatedTextures(13),
    decalTextures: repeatedTextures(16),
    modelTextures: repeatedTextures(38),
    wallTextures: repeatedTextures(210),
    floorTextures: repeatedTextures(52),
    critterTextures: new Map(),
    builtInModels: [],
    palette: new Uint8Array(256 * 4),
    animoTextures: repeatedTextures(64),
    animoFrames: Array.from({ length: 64 }, () => ({
      width: 16,
      height: 16,
      pixels: new Uint8Array(16 * 16),
    })),
    objectProperties: parseCommonObjectProperties(
      new Uint8Array(readFileSync("original/UW/DATA/COMOBJ.DAT")),
    ),
    specificObjectProperties: parseObjectProperties(
      new Uint8Array(readFileSync("original/UW/DATA/OBJECTS.DAT")),
    ),
  };

  it("rejects transparent source sprite pixels during pointer selection", () => {
    const pixels = new Uint8Array([
      0, 0, 0, 0,
      0, 0, 0, 255,
      0, 0, 0, 255,
      0, 0, 0, 0,
    ]);
    const texture = new THREE.DataTexture(pixels, 2, 2, THREE.RGBAFormat);
    texture.flipY = true;
    expect(sourceTextureHitIsOpaque(texture, new THREE.Vector2(0.25, 0.75))).toBe(false);
    expect(sourceTextureHitIsOpaque(texture, new THREE.Vector2(0.75, 0.75))).toBe(true);
    expect(sourceTextureHitIsOpaque(texture, new THREE.Vector2(0.25, 0.25))).toBe(true);
    expect(sourceTextureHitIsOpaque(texture, new THREE.Vector2(0.75, 0.25))).toBe(false);
  });

  it("selects source ranged and spell-capable critter attacks", () => {
    expect(critterAttackKind(0x4d, [0, 0, 0], 0)).toBe("ranged");
    expect(critterAttackKind(0x4e, [0, 0, 0], 0)).toBe("ranged");
    expect(critterAttackKind(0x46, [0, 0, 0], 0)).toBe("melee");
    expect(critterAttackKind(0x45, [49, 49, -1], 24)).toBe("magic");
    expect(critterAttackKind(0x60, [-1, -1, 8], 4)).toBe("magic");
    expect(critterAttackKind(0x51, [0, 0, 0], 0)).toBe("melee");
    expect(critterAttackKind(0x6e, [0, 0, 0], 0)).toBe("melee");
    expect(critterAttackKind(0x40, [0, 0, 0])).toBe("melee");
  });

  it("uses the source pathfinder direction order, envelope, and 32-layer cutoff", () => {
    const openLevel = parseLevel(archive, 0);
    for (const tile of openLevel.tiles) {
      tile.type = TileType.Open;
      tile.floorHeight = 0;
      tile.isWater = false;
      tile.isLava = false;
    }
    expect(sourceFindTilePath(openLevel, 10, 10, 11, 11, false, false)).toEqual([
      { x: 10.5, y: 11.5 },
      { x: 11.5, y: 11.5 },
    ]);
    expect(sourceFindTilePath(openLevel, 0, 0, 32, 0, false, false)).toHaveLength(32);
    expect(sourceFindTilePath(openLevel, 0, 0, 33, 0, false, false)).toEqual([]);
  });

  it("uses the source directional edge masks for diagonal path traversal", () => {
    const openTile = parseLevel(archive, 0).tiles[0]!;
    openTile.type = TileType.Open;
    const diagonal = { ...openTile, type: TileType.DiagonalSE };
    expect(sourceCardinalTileTraversal(openTile, diagonal, 1, 0)).toBe(false);
    expect(sourceCardinalTileTraversal(openTile, diagonal, 0, 1)).toBe(true);
    expect(sourceCardinalTileTraversal(diagonal, openTile, -1, 0)).toBe(false);
    expect(sourceCardinalTileTraversal(diagonal, openTile, 0, -1)).toBe(true);
  });

  it("derives native critter missiles from first weapon loot and projectile records", () => {
    const properties = assets.specificObjectProperties!;
    const archer = properties.critters[0x4d - 0x40]!;
    const mountainman = properties.critters[0x4e - 0x40]!;
    expect(sourceCritterRangedProjectileItemId(archer)).toBe(0x10);
    expect(sourceCritterRangedProjectileItemId(mountainman)).toBe(0x10);
    expect(sourceCritterProjectileAttack(0x10, properties.rangedProjectiles)).toEqual({
      itemId: 0x10,
      damage: 5,
      motionType: 15,
      damageType: 0x40,
    });
    expect(sourceCritterProjectileAttack(0x14, properties.rangedProjectiles)).toEqual({
      itemId: 0x14,
      damage: 28,
      motionType: 24,
      damageType: 0x0b,
    });
    expect(sourceCritterProjectileAttack(0x154, properties.rangedProjectiles)).toEqual({
      itemId: 0x154,
      damage: 28,
      motionType: 24,
      damageType: 0x0b,
    });
  });

  it("converts projectile motion bytes through the native fixed-point motion step", () => {
    expect(sourceProjectileSpeedTilesPerSecond(0)).toBe(0);
    expect(sourceProjectileSpeedTilesPerSecond(15)).toBe(705 / 256);
    expect(sourceProjectileSpeedTilesPerSecond(24)).toBe(1_128 / 256);
    expect(sourceProjectileSpeedTilesPerSecond(0x8f)).toBe(705 / 256);
  });

  it("uses the source stable Light duration for the remaining critter spell", () => {
    expect(sourceCritterLightDuration(() => 0)).toBe(63);
    expect(sourceCritterLightDuration(() => 0.999)).toBe(1_512);
    expect(sourceCritterPlayerUtilitySpell(0, () => 0)).toEqual({ effect: "light", duration: 63 });
    expect(sourceCritterPlayerUtilitySpell(50)).toEqual({ effect: "dispel-hunger" });
    expect(sourceCritterPlayerUtilitySpell(49)).toBeUndefined();
  });

  it("enforces the source no-magic and intact-Tybal-orb caster restrictions", () => {
    expect(sourceCritterMagicAllowed(0, 0x13, false, false)).toBe(true);
    expect(sourceCritterMagicAllowed(6, 0x12, false, false)).toBe(true);
    expect(sourceCritterMagicAllowed(6, 0x13, false, false)).toBe(false);
    expect(sourceCritterMagicAllowed(6, 0x13, true, false)).toBe(true);
    expect(sourceCritterMagicAllowed(8, 0x13, true, false)).toBe(false);
    expect(sourceCritterMagicAllowed(0, 0x13, true, true)).toBe(false);
  });

  it("uses packed source critter flags and the exact summon retry budget", () => {
    const critters = assets.specificObjectProperties!.critters;
    expect(critters[0x46 - 0x40]!.category).toBe(1);
    expect(critters[0x46 - 0x40]).toMatchObject({
      travelRange: 5,
      morale: 7,
      stealthQuietness: 10,
      stealthVisibility: 8,
      noiseDetectionRange: 9,
      sightDetectionRange: 9,
      animationChangeProbability: 9,
      awarenessCheckProbability: 8,
      doorOpenSkill: 1,
      defenderImpactSoundClass: 1,
      attackerImpactSoundClass: 1,
      baseHitChance: 5,
      toughness: [3, 2, 2, 2],
    });
    expect(critters[0x40 - 0x40]).toMatchObject({
      alternateMovementSpeed: 2,
      defense: 0,
      fluidItemId: 0xd9,
      corpseItemId: undefined,
      deathSound: 0,
      bleedType: 1,
    });
    expect(critters[0x46 - 0x40]).toMatchObject({ fluidItemId: 0xdd, corpseItemId: 0xc6 });
    expect(critters[0x46 - 0x40]).toMatchObject({
      weaponLootItemIds: [7, 44],
      otherLoot: [{ itemId: 16, probability: 7 }, { itemId: 24, probability: 7 }],
      foodLoot: { itemId: 0xb0, probability: 5 },
      valuableLootProbability: 8,
      valuableLootMultiple: 5,
    });
    expect(critters[0x42 - 0x40]).toMatchObject({ flier: true, swimmer: false, summonExcluded: false });
    expect(critters[0x57 - 0x40]).toMatchObject({ flier: false, swimmer: true });
    expect(critters[0x7b - 0x40]).toMatchObject({ category: 1, flier: true, swimmer: false });
    expect(critters[0x7a - 0x40]).toMatchObject({ passive: true, summonExcluded: true });
    expect(sourceSummonedCritterItemId(critters, 80, () => (0x52 - 0x40) / 80)).toBe(0x52);
    expect(sourceSummonedCritterItemId(critters, 80, () => (0x4f - 0x40) / 80)).toBeUndefined();
  });

  it("generates source critter valuables, food, weapons, ammunition, and other loot", () => {
    const common = parseCommonObjectProperties(
      new Uint8Array(readFileSync("original/UW/DATA/COMOBJ.DAT")),
    );
    const archer = assets.specificObjectProperties!.critters[0x4d - 0x40]!;
    expect(sourceCritterLootDrops(archer, common, 0, () => 0)).toEqual([
      { itemId: 0xa0, quality: 0x28, quantity: 1 },
      { itemId: 0xb0, quality: 0x28, quantity: 1 },
      { itemId: 0x10, quality: 1, quantity: 4 },
      { itemId: 7, quality: 1, quantity: 1 },
      { itemId: 0x20, quality: 1, quantity: 1 },
      { itemId: 0x18, quality: 1, quantity: 1 },
    ]);
    expect(sourceRandomLootQuality(0, () => 0)).toBe(1);
    expect(sourceRandomLootQuality(0, () => 0.999)).toBe(7);
    expect(sourceRandomLootQuality(8, () => 0.999)).toBe(7);
    expect(sourceObjectUsesQuantity(common[0xa0]!.stackable, 1)).toBe(true);
    expect(sourceObjectUsesQuantity(common[7]!.stackable, 1)).toBe(false);
  });

  it("selects the three source critter spell slots through their native power rolls", () => {
    expect(sourceCritterSpellChoice([2, 15, 19], 8, true, () => 0)).toBe(19);
    const firstRolls = [0.999, 0, 0];
    expect(sourceCritterSpellChoice([2, 15, 19], 8, true, () => firstRolls.shift()!)).toBe(2);
    const secondRolls = [0.999, 0, 0.999];
    expect(sourceCritterSpellChoice([2, 15, 19], 8, true, () => secondRolls.shift()!)).toBe(15);
    const failedRolls = [0.999, 0.999];
    expect(sourceCritterSpellChoice([2, 15, 19], 8, true, () => failedRolls.shift()!)).toBeUndefined();
    const nonCasterRolls = [0.999, 0];
    expect(sourceCritterSpellChoice([2, 15, 19], 8, false, () => nonCasterRolls.shift()!)).toBeUndefined();
    expect(nonCasterRolls).toEqual([0]);
    expect(sourceCritterSpellChoice([-1, -1, 19], 8, false, () => 0)).toBe(19);
  });

  it("maps odd walking frames to the source critter category sounds", () => {
    expect(critterFootstepSound(1, 1)).toBe(1);
    expect(critterFootstepSound(1, 3)).toBe(2);
    expect(critterFootstepSound(2, 1)).toBe(23);
    expect(critterFootstepSound(3, 1)).toBe(5);
    expect(critterFootstepSound(4, 1)).toBe(14);
    expect(critterFootstepSound(5, 1)).toBe(13);
    expect(critterFootstepSound(1, 2)).toBeUndefined();
  });

  it("selects native land, swimmer, and flier fluid traversal by packed motion flags", () => {
    expect(sourceCritterCanEnterFluidTile(false, false, false, false)).toBe(true);
    expect(sourceCritterCanEnterFluidTile(false, false, true, false)).toBe(false);
    expect(sourceCritterCanEnterFluidTile(false, false, false, true)).toBe(false);
    expect(sourceCritterCanEnterFluidTile(true, false, true, false)).toBe(true);
    expect(sourceCritterCanEnterFluidTile(true, false, false, false)).toBe(false);
    expect(sourceCritterCanEnterFluidTile(true, false, false, true)).toBe(false);
    expect(sourceCritterCanEnterFluidTile(false, true, true, false)).toBe(true);
    expect(sourceCritterCanEnterFluidTile(false, true, false, true)).toBe(true);
  });

  it("uses encoded sight range, player visibility, and the source forward cone", () => {
    expect(sourceCritterSeesTarget(9, 15, 0, 7, 0, true)).toBe(true);
    expect(sourceCritterSeesTarget(9, 15, 0, 8, 0, true)).toBe(false);
    expect(sourceCritterSeesTarget(9, 15, 7, 0, 2, true)).toBe(true);
    expect(sourceCritterSeesTarget(9, 15, 0, -7, 0, true)).toBe(false);
    expect(sourceCritterSeesTarget(9, 10, 0, 6, 0, true)).toBe(false);
    expect(sourceCritterSeesTarget(9, 15, 0, 1, 0, false)).toBe(false);
    expect(sourceCritterDetectsTarget(9, 9, 15, 0, 0, 3, 0, false)).toBe(true);
    expect(sourceCritterDetectsTarget(9, 9, 5, 0, 0, 3, 0, false)).toBe(false);
    expect(sourceCritterTargetAwareness(9, 9, 15, 0, 0, 3, 0, false)).toBe("aware");
    expect(sourceCritterTargetAwareness(9, 9, 5, 0, 0, 3, 0, false)).toBe("uncertain");
    expect(sourceCritterTargetAwareness(9, 9, 5, 0, 0, 10, 0, false)).toBe("lost");
    expect(sourceCritterChecksAwareness(8, () => 0.49)).toBe(true);
    expect(sourceCritterChecksAwareness(8, () => 0.5)).toBe(false);
  });

  it("uses the shared packed passiveness bit for combat retaliation", () => {
    expect(sourceCritterRetaliates(false, 8)).toBe(true);
    expect(sourceCritterRetaliates(true, 8)).toBe(false);
    expect(sourceCritterRetaliates(false, 15)).toBe(false);
  });

  it("uses source NPC door skill checks and preserves impossible locks", () => {
    expect(sourceCritterUnlocksDoor(1, 10, () => 0)).toBe(false);
    expect(sourceCritterUnlocksDoor(30, 1, () => 0.5)).toBe(true);
    expect(sourceCritterUnlocksDoor(30, 0x0e, () => 0.999)).toBe(false);
    expect(sourceCritterUnlocksDoor(40, 0x0e, () => 0.999)).toBe(true);
    expect(sourceCritterUnlocksDoor(100, 0x0f, () => 0.999)).toBe(false);
  });

  it("maps packed attacker and defender classes to source melee impact sounds", () => {
    expect(sourceMeleeImpactSound(0, 0)).toBe(8);
    expect(sourceMeleeImpactSound(1, 0)).toBe(8);
    expect(sourceMeleeImpactSound(1, 1)).toBe(7);
    expect(sourceMeleeImpactSound(2, 0)).toBe(8);
    expect(sourceMeleeImpactSound(2, 1)).toBe(8);
    expect(sourceMeleeImpactSound(3, 1)).toBe(8);
  });

  it("maps melee damage and body parts to the source normal and critical hit overlays", () => {
    expect(sourceMeleeHitAnimos(0, 20, 0, true, true, () => 1)).toEqual([]);
    expect(sourceMeleeHitAnimos(1, 0, 0, true, true, () => 1)).toEqual([]);
    expect(sourceMeleeHitAnimos(1, 3, 2, false, true, () => 1)).toEqual([
      { animationClass: 0, frameOffset: 0, heightMultiplier: 1 },
    ]);
    expect(sourceMeleeHitAnimos(1, 99, 3, true, true, () => 0)).toEqual([
      { animationClass: 0, frameOffset: 3, heightMultiplier: 7 },
      { animationClass: 11, frameOffset: 3, heightMultiplier: 5 },
    ]);
    expect(sourceMeleeHitAnimos(2, 16, 0, true, false, () => 1)).toEqual([
      { animationClass: 0, frameOffset: 3, heightMultiplier: 5 },
    ]);
  });

  it("uses the source scaled door-strike roll before damaging the dominant weapon", () => {
    expect(sourcePlayerWeaponStrikesDoor(0, () => 0)).toBe(false);
    expect(sourcePlayerWeaponStrikesDoor(3, () => 0.49)).toBe(true);
    expect(sourcePlayerWeaponStrikesDoor(3, () => 0.5)).toBe(false);
    const callback = Object.assign(() => 0, { nextInteger: () => 0x7fff });
    expect(sourcePlayerWeaponStrikesDoor(7, callback)).toBe(true);
  });

  it("uses source NPC swing charges, decomposed damage dice, and critical armour damage", () => {
    expect(sourceMobileTickSeconds(4)).toBe(0.25);
    expect(sourceMobileTickSeconds(6)).toBe(0.375);
    expect(sourceMobileTickSeconds(1)).toBe(0.0625);
    expect(sourceInitialMobileDelay(0)).toBe(0.0625);
    expect(sourceInitialMobileDelay(14)).toBe(0.9375);
    expect(sourceCritterAttackTiming(8)).toEqual({
      impactSeconds: 1.25,
      animationSeconds: 2,
      nextDecisionSeconds: 2.25,
    });
    expect(sourceCritterAttackTiming(3, 0.375)).toEqual({
      impactSeconds: 1.125,
      animationSeconds: 1.125,
      nextDecisionSeconds: 1.5,
    });
    expect(sourceCritterAttackTiming(3)).toEqual({
      impactSeconds: 0.75,
      animationSeconds: 0.75,
      nextDecisionSeconds: 1,
    });
    expect(sourceCritterMeleeHit(8, 0, 0, false, () => 0)).toEqual({
      damage: 0,
      equipmentDamage: 0,
    });
    expect(sourceCritterMeleeHit(8, 15, 2, false, () => 0)).toEqual({
      damage: 5,
      equipmentDamage: 0,
    });
    expect(sourceCritterMeleeHit(8, 15, 0, true, () => 0)).toEqual({
      damage: 3,
      equipmentDamage: 2,
    });
    expect(sourceCritterMeleeDecision(4, () => 0)).toEqual({ attack: true, swingChargeIndex: 4 });
    expect(sourceCritterMeleeDecision(4, () => 0.25)).toEqual({ attack: false, swingChargeIndex: 5 });
    expect(sourceCritterMeleeDecision(15, () => 0.999)).toEqual({ attack: false, swingChargeIndex: 15 });
    expect(sourceCritterToughness([3, -1, 2, 8], 1, false)).toBe(3);
    expect(sourceCritterToughness([3, -1, 2, 8], 2, false)).toBe(2);
    expect(sourceCritterToughness([3, -1, 2, 8], 3, true)).toBe(13);
    expect(sourceCritterToughness([3, -1, 2, 8], 5, false)).toBe(3);
    expect(sourceBodyPartHit(0, 32, -40, -20, () => 0)).toBe(2);
    expect(sourceBodyPartHit(0, 32, 40, 60, () => 0)).toBe(3);
    expect(sourceBodyPartHit(0, 32, 0, 32, () => 0)).toBe(3);
    expect(sourceBodyPartHit(0, 32, 0, 32, () => 0.999)).toBe(0);
    expect(sourceCritterWithdraws(40, 31, 15, 40, () => 0)).toBe(false);
    expect(sourceCritterWithdraws(40, 30, 15, 21, () => 0)).toBe(true);
    expect(sourceCritterWithdraws(40, 20, 15, 0, () => 0)).toBe(false);
    expect(sourceCritterWithdraws(40, 20, 0, 0, () => 0)).toBe(true);
    expect(sourceCritterWithdraws(40, 4, 0, 40, () => 0)).toBe(false);
    expect(sourceCritterChoosesMeleeRange(5, 0x63, false, 3, false)).toBe(true);
    expect(sourceCritterChoosesMeleeRange(5, 0x64, false, 3, false)).toBe(false);
    expect(sourceCritterChoosesMeleeRange(5, 0x63, false, 4, false)).toBe(false);
    expect(sourceCritterChoosesMeleeRange(5, 0x63, false, 4, true)).toBe(true);
    expect(sourceCritterChoosesMeleeRange(9, 0x8f, false, 20, false)).toBe(true);
    expect(sourceCritterChoosesMeleeRange(9, 0x90, false, 0, false)).toBe(false);
    expect(sourceCritterChoosesMeleeRange(5, 0x100, true, 0, false)).toBe(true);
    expect(sourceCritterTalkDecision(0x18f, 4, 0, true)).toBe("turn");
    expect(sourceCritterTalkDecision(0x190, 4, 0, true)).toBe("wait");
    expect(sourceCritterTalkDecision(0x8f, 4, 0, true)).toBe("talk");
    expect(sourceCritterTalkDecision(0x8f, 2, 0, true)).toBe("turn");
    expect(sourceCritterTalkDecision(0x8f, 4, 0, false)).toBe("wait");
    expect(sourceFineHeadingVector(0)).toEqual({ x: 0, mapY: 1 });
    expect(sourceFineHeadingVector(64).x).toBe(1);
    expect(sourceFineHeadingVector(64).mapY).toBeCloseTo(0);
    expect(sourceHeadingRawOffset(0, 5)).toEqual({ x: 0, mapY: 5 });
    expect(sourceHeadingRawOffset(32, 5)).toEqual({ x: 4, mapY: 4 });
    expect(sourceHeadingRawOffset(64, 5)).toEqual({ x: 5, mapY: 0 });
    expect(sourceHeadingRawOffset(160, 5)).toEqual({ x: -4, mapY: -4 });
    expect(sourceDetectMonsterWithinRange(9, -9, 10)).toBe(true);
    expect(sourceDetectMonsterWithinRange(10, 0, 10)).toBe(false);
    expect(sourceDetectMonsterWithinRange(8, 0, 8)).toBe(false);
    const directionalTiles = sourceDirectionalSpellTiles(10, 20, 0);
    expect(directionalTiles).toHaveLength(36);
    expect(directionalTiles[0]).toEqual({ tileX: 8, tileY: 22 });
    expect(directionalTiles[6]).toEqual({ tileX: 9, tileY: 22 });
    expect(directionalTiles[35]).toEqual({ tileX: 13, tileY: 27 });
    expect(sourceClass6SpellTileSelections(10, 20, 0, 3, () => true, () => 0)).toEqual([
      { tileX: 8, tileY: 22 },
      { tileX: 8, tileY: 23 },
      { tileX: 8, tileY: 24 },
    ]);
    expect(sourceClass6SpellTileSelections(0, 0, 0, 1, () => true, () => 0)).toEqual([
      { tileX: 0, tileY: 2 },
    ]);
    const tremorTiles = sourceTremorTileSelections(32, 32, 0, 24, () => true, () => 0);
    expect(tremorTiles).toHaveLength(24);
    expect(tremorTiles[0]).toEqual({ tileX: 29, tileY: 34 });
    expect(tremorTiles.at(-1)).toEqual({ tileX: 31, tileY: 41 });
    expect(sourceVectorHeading(0, 1)).toBe(0);
    expect(sourceVectorHeading(1, 1)).toBe(1);
    expect(sourceVectorHeading(1, 0)).toBe(2);
    expect(sourceVectorHeading(1, -1)).toBe(3);
    expect(sourceVectorHeading(0, -1)).toBe(4);
    expect(sourceVectorHeading(-1, -1)).toBe(5);
    expect(sourceVectorHeading(-1, 0)).toBe(6);
    expect(sourceVectorHeading(-1, 1)).toBe(7);
    expect(sourceVectorHeading(1, 2)).toBe(1);
    expect(sourceVectorHeading(1, 2.01)).toBe(0);
    expect(sourceDetectionHeading(0, 4)).toBe(1);
    expect(sourceDetectionHeading(4, 0)).toBe(2);
    expect(sourceDetectionHeading(0, -4)).toBe(3);
    expect(sourceDetectionHeading(-4, 0)).toBe(6);
    expect(sourceDetectionHeading(-1, 4)).toBe(7);
    expect(sourceNpcMeleeStrikeVolume(0, 0, 0, 32, 0, 0, 0, 1, 0, 23, 2).hit).toBe(true);
    expect(sourceNpcMeleeStrikeVolume(0, 0, 0, 32, 0, 0, 0, -0.5, 0, 23, 2).hit).toBe(false);
    expect(sourceNpcMeleeStrikeVolume(0, 0, 0, 32, 0, 0, 0, 1, 20, 23, 2).hit).toBe(false);
    expect(sourceNpcMeleeStrikeVolume(0, 0, 0, 32, 64, 0, 1, 0, 0, 23, 2).hit).toBe(true);
    expect(sourceNpcMeleeStrikeVolume(0, 0, 0, 32, 0, 0, 0, 1.7, 0, 23, 2, 4).hit).toBe(true);
    expect(sourceClosestNpcMeleeStrike(0, 0, 0, 32, 0, 0, [
      { value: "far", x: 0, y: 0.7, zRaw: 0, heightRaw: 23, radiusRaw: 3 },
      { value: "near", x: 0, y: 0.4, zRaw: 0, heightRaw: 23, radiusRaw: 3 },
      { value: "trap", x: 0, y: 0.2, zRaw: 20, heightRaw: 1, radiusRaw: 3 },
    ])?.value).toBe("near");
    expect(sourceMissileDamage(5, () => 0)).toBe(1);
    expect(sourceMissileDamage(8, () => 0)).toBe(2);
    expect(sourceMissileDamage(16, () => 0.999)).toBe(16);
    expect(sourcePlayerMissileMaximumDamage(8, 10, () => 0)).toBe(4);
    expect(sourcePlayerMissileMaximumDamage(8, 10, () => 0.5)).toBe(8);
    expect(sourcePlayerMissileMaximumDamage(8, 30, () => 0.999)).toBe(19);
    expect(sourceCritterGoal6Speed(12, 5, 3)).toBe(3);
    expect(sourceCritterGoal6Speed(12, 5, 4)).toBe(12);
    expect(sourceCritterGoal6Speed(12, 5, 0x40)).toBe(5);
  });

  it("uses source COMOBJ priority, quantity, flags, and container graphs for fluid culling", () => {
    const properties = assets.objectProperties!;
    const makeObject = (itemId: number, overrides: Partial<LevelObject> = {}): LevelObject => ({
      listIndex: 1,
      itemId,
      flags: 0,
      enchanted: false,
      doorDirection: false,
      tileX: 10,
      tileY: 10,
      x: 3,
      y: 3,
      z: 0,
      heading: 0,
      next: 0,
      owner: 0,
      specialLink: 0,
      quality: 40,
      hidden: false,
      quantityFlag: false,
      ...overrides,
    });
    const table: Array<LevelObject | undefined> = new Array(1024);
    const ordinary = makeObject(0xb0);
    const cullingRandom = vi.fn(() => 0);
    expect(sourceFluidObjectSurvives(ordinary, properties, table, cullingRandom)).toBe(false);
    expect(cullingRandom).toHaveBeenCalledTimes(2);
    expect(sourceFluidObjectSurvives(makeObject(10), properties, table, () => 0.999)).toBe(true);
    expect(sourceFluidObjectSurvives(makeObject(258), properties, table, () => 0)).toBe(true);
    expect(sourceFluidObjectSurvives(makeObject(258), properties, table, () => 0.999)).toBe(false);
    expect(sourceFluidObjectSurvives(
      makeObject(0xb0, { quantityFlag: true, specialLink: 31 }),
      properties,
      table,
      () => 0.999,
    )).toBe(true);
    expect(sourceFluidObjectSurvives(
      makeObject(0xb0, { doorDirection: true }),
      properties,
      table,
      () => 0.999,
    )).toBe(true);
    const protectedChild = makeObject(10, { listIndex: 2 });
    table[2] = protectedChild;
    expect(sourceFluidObjectSurvives(
      makeObject(0x80, { specialLink: 2 }),
      properties,
      table,
      () => 0.999,
    )).toBe(true);
    expect(sourceProjectileObjectSurvivesLanding(ordinary, properties, table, false, () => 0)).toBe(true);
    expect(sourceProjectileObjectSurvivesLanding(makeObject(16), properties, table, false, () => 0)).toBe(false);
    expect(sourceProjectileObjectSurvivesLanding(
      makeObject(16),
      properties,
      table,
      false,
      () => 4.1 / 0x7fff,
    )).toBe(true);
    expect(sourceProjectileObjectSurvivesLanding(ordinary, properties, table, true, () => 0)).toBe(false);
    expect(sourceProjectileObjectSurvivesLanding(makeObject(10), properties, table, true, () => 0)).toBe(true);
  });

  it("rejects sight lines through solid source tiles", () => {
    const level = parseLevel(archive, 0);
    level.tiles[0]!.type = 1;
    level.tiles[1]!.type = 0;
    level.tiles[2]!.type = 1;
    expect(hasTileLineOfSight(level, 0.5, 0.5, 2.5, 0.5)).toBe(false);
    level.tiles[1]!.type = 1;
    expect(hasTileLineOfSight(level, 0.5, 0.5, 2.5, 0.5)).toBe(true);
  });

  it("builds category-correct objects on all nine levels", () => {
    for (let levelIndex = 0; levelIndex < 9; levelIndex += 1) {
      const world = new WorldObjects(parseLevel(archive, levelIndex), assets);
      expect(world.group.children.length).toBeGreaterThan(0);
    }
  });

  it("uses the sleep wake coin flip and moves an eligible hostile beside the player", () => {
    const level = parseLevel(archive, 0);
    const template = level.objects.find((object) => object.mobile)!;
    const secondTemplate = level.objects.find((object) => object.mobile && object !== template)!;
    const critter = {
      ...template,
      itemId: 0x46,
      tileX: 21,
      tileY: 5,
      x: 3,
      y: 3,
      z: 0,
      mobile: {
        ...template.mobile!,
        attitude: 0,
        goal: 1,
        goalTarget: 0,
        hitPoints: 10,
        hunger: 2,
        active: false,
        statusFlag0200: false,
        powerful: false,
        homeX: 21,
        homeY: 5,
      },
    };
    const relatedCritter = {
      ...critter,
      listIndex: secondTemplate.listIndex,
      tileX: 30,
      tileY: 5,
      mobile: {
        ...critter.mobile,
        attitude: 2,
        hitPoints: 10,
        homeX: 30,
        homeY: 5,
      },
    };
    level.objects = [...level.objects.filter((object) => !object.mobile), critter, relatedCritter];
    level.objectTable[critter.listIndex] = critter;
    level.objectTable[relatedCritter.listIndex] = relatedCritter;
    const animations: Array<number[] | undefined> = [];
    animations[0x24] = [0];
    const critterTextures = new Map(assets.critterTextures);
    critterTextures.set(6, {
      animations,
      frames: [{
        texture: new THREE.DataTexture(),
        width: 16,
        height: 16,
        hotspotX: 8,
        hotspotY: 16,
      }],
    });
    const critterProperties = [...assets.specificObjectProperties!.critters];
    critterProperties[6] = { ...critterProperties[6]!, travelRange: 15 };
    relatedCritter.mobile.hitPoints = critterProperties[6]!.vitality;
    const crossedTiles: Array<[number, number]> = [];
    const world = new WorldObjects(level, {
      ...assets,
      critterTextures,
      specificObjectProperties: {
        ...assets.specificObjectProperties!,
        critters: critterProperties,
      },
    }, {
      damagePlayer: () => undefined,
      sleepPathTile: (_object, tileX, tileY) => crossedTiles.push([tileX, tileY]),
    });

    expect(world.awareHostileNear(24.5, 5.5)).toBe(false);
    expect(world.awakenHostileForSleep(24.5, 5.5, 3, () => 0)).toBe(false);
    expect(world.awakenHostileForSleep(24.5, 5.5, 3, () => 0.75)).toBe(true);
    expect(critter.tileX).toBe(23);
    expect(critter.tileY).toBe(5);
    expect(critter.mobile.goal).toBe(5);
    expect(critter.mobile.goalTarget).toBe(1);
    expect(critter.mobile.hunger).toBe(3);
    expect(world.awareHostileNear(24.5, 5.5)).toBe(true);
    expect(crossedTiles).toContainEqual([22, 5]);
    expect(crossedTiles).toContainEqual([24, 5]);

    world.resetMobileObjectsAfterSleep(() => 0.75);
    expect(critter.tileX).toBe(23);
    expect(critter.tileY).toBe(5);
    expect(critter.heading).toBe(6);
    expect(critter.mobile.active).toBe(false);
    expect(critter.mobile.hunger).toBe(0);
    expect(world.awareHostileNear(24.5, 5.5)).toBe(false);
    expect(critter.mobile.hitPoints).toBe(Math.floor((10 + critterProperties[6]!.vitality) / 2));
    expect(relatedCritter.mobile.attitude).toBe(1);

    critter.mobile.spawnedCritter = true;
    world.resetMobileObjectsAfterSleep(() => 0);
    expect(world.isRemovedFromWorld(critter)).toBe(true);
  });

  it("creates the player Summon Monster result as a source-allied mobile", () => {
    const world = new WorldObjects(parseLevel(archive, 0), assets);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(32, 3, -2);
    camera.rotation.order = "YXZ";
    camera.rotation.set(0, 0, 0);
    vi.spyOn(world, "canPlaceSourceSpellObject").mockReturnValue(true);
    vi.spyOn(world, "createObject").mockImplementation((template) => ({
      ...template,
      listIndex: 999,
    }));
    const rolls = [0.6, 0.5];
    const summoned = world.summonPlayerMonster(camera, 10, () => rolls.shift() ?? 0.5);

    expect(summoned).toMatchObject({
      itemId: 0x46,
      tileX: 32,
      tileY: 3,
      x: 0,
      y: 4,
      quantityFlag: true,
      mobile: {
        allied: true,
        attitude: 3,
        goal: 2,
        spawnedCritter: true,
      },
    });
  });

  it("keeps independent raw X and Y coordinates for source spell placement", () => {
    expect(sourceSpellPlacement(32.5, 2.5, 0, 0, 9)).toEqual({
      heading: 0,
      rawX: 260,
      rawY: 29,
      tileX: 32,
      tileY: 3,
      x: 4,
      y: 5,
    });
    expect(sourceSpellPlacement(32.5, 2.5, 0, -13, 9).heading).toBe(243);
    expect(sourceSpellFineHeading(250, 12)).toBe(7);
  });

  it("builds every level-one door and changes collision as a door opens", () => {
    const level = parseLevel(archive, 0);
    let playerPosition = { worldX: -1, mapY: -1, height: 0 };
    const sounds: number[] = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      playerPosition: () => playerPosition,
      playSoundAt: (sound) => sounds.push(sound),
    });
    expect(world.doorCount).toBe(33);

    const floorHeight = 80 / 32;
    expect(world.canOccupy(22.3, 5.5, floorHeight, 0.2)).toBe(false);

    const door = level.objectTable[1012]!;
    const doorStyle = door.itemId & 7;
    const closedDoorZ = door.z;
    door.owner = 63;
    const camera = new THREE.PerspectiveCamera(90, 172 / 112, 0.015, 9);
    camera.position.set(21.25, floorHeight + 20 / 32, -5.5);
    camera.rotation.order = "YXZ";
    camera.rotation.set(0, -Math.PI / 2, 0);
    expect(world.interact(camera)).toBe(door);
    expect(world.doorMotionState(door)).toBe("opening");
    expect(door.itemId).toBe(0x1cf);
    expect(door.owner).toBe(doorStyle);
    expect(door.enchanted).toBe(false);
    expect(door.z).toBe((closedDoorZ + 0x18) & 0x7f);
    expect(world.useObject(door)).toBe(true);
    expect(world.doorMotionState(door)).toBe("opening");
    for (let frame = 0; frame < 30; frame += 1) world.update(0.05);
    expect(world.doorMotionState(door)).toBe("settled");
    expect(door.itemId).toBe(0x148 + doorStyle);
    expect(door.owner).toBe(0);
    expect(door.enchanted).toBe(true);
    expect(world.canOccupy(22.5, 5.5, floorHeight, 0.2)).toBe(true);
    // The source player radius is 2/8 of a tile and the doorway opening is
    // half a tile, so an open doorway must admit a source-radius mover even
    // slightly off centre. The removed frame-segment colliders sealed every
    // doorway against exactly this probe.
    expect(world.canOccupy(22.5, 5.45, floorHeight, 0.25)).toBe(true);
    expect(world.canOccupy(22.5, 5.55, floorHeight, 0.25)).toBe(true);

    expect(world.useObject(door)).toBe(true);
    const openDoorZ = door.z;
    expect(openDoorZ).toBe((closedDoorZ + 0x18) & 0x7f);
    for (let frame = 0; frame < 30; frame += 1) world.update(0.05);
    expect(world.doorMotionState(door)).toBe("settled");
    expect(world.isDoorOpen(door)).toBe(false);
    expect(door.z).toBe(closedDoorZ);
    expect(sounds).toEqual([12]);
    expect(world.useObject(door)).toBe(true);
    for (let frame = 0; frame < 30; frame += 1) world.update(0.05);

    expect(world.useObject(door)).toBe(true);
    expect(world.doorMotionState(door)).toBe("closing");
    expect(door.z).toBe(openDoorZ);
    for (let frame = 0; frame < 6; frame += 1) world.update(0.05);
    expect(world.useObject(door)).toBe(true);
    expect(world.doorMotionState(door)).toBe("opening");
    expect(door.z).toBe(openDoorZ);
    for (let frame = 0; frame < 30; frame += 1) world.update(0.05);

    playerPosition = { worldX: 22.25, mapY: 5.55, height: floorHeight };
    expect(world.useObject(door)).toBe(true);
    let reversedForPlayer = false;
    for (let frame = 0; frame < 30; frame += 1) {
      world.update(0.05);
      if (world.doorMotionState(door) === "opening") reversedForPlayer = true;
    }
    expect(reversedForPlayer).toBe(true);
    expect(world.doorMotionState(door)).toBe("settled");
    expect(world.isDoorOpen(door)).toBe(true);
    expect(sounds).toEqual([12]);
  });

  it("lets a source-skilled critter open a closed door while pursuing its goal", () => {
    const level = parseLevel(archive, 0);
    const door = level.objectTable[1012]!;
    door.owner = 0;
    const lockIndex = level.freeStaticObjectIndices!.pop()!;
    const lock: LevelObject = {
      ...door,
      listIndex: lockIndex,
      itemId: 0x10f,
      flags: 1,
      tileX: -1,
      tileY: -1,
      z: 0,
      next: 0,
      specialLink: 0,
      hidden: true,
      quantityFlag: false,
    };
    level.objectTable[lockIndex] = lock;
    door.specialLink = lockIndex;
    const template = level.objects.find((object) => object.mobile)!;
    const critter = {
      ...template,
      listIndex: -95,
      itemId: 0x46,
      tileX: 21,
      tileY: 5,
      x: 3,
      y: 3,
      z: 80,
      quality: 23,
      owner: 5,
      hidden: false,
      mobile: {
        ...template.mobile!,
        hitPoints: 20,
        goal: 1,
        goalTarget: 0,
        attitude: 2,
        homeX: 21,
        homeY: 5,
      },
    };
    level.objects = [...level.objects.filter((object) => !object.mobile), critter];
    const animations: Array<number[] | undefined> = [];
    animations[0x24] = [0];
    animations[0x84] = [0];
    const critterTextures = new Map(assets.critterTextures);
    critterTextures.set(0x46 - 0x40, {
      animations,
      frames: [{
        texture: new THREE.DataTexture(),
        width: 16,
        height: 16,
        hotspotX: 8,
        hotspotY: 16,
      }],
    });
    const unlocked: number[] = [];
    const world = new WorldObjects(level, { ...assets, critterTextures }, {
      damagePlayer: () => undefined,
      objectUnlocked: (object) => unlocked.push(object.listIndex),
      random: () => 0.50002,
    });
    const root = world.group.children.find((child) => child.userData.object === critter)!;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(21.5, 3, -5.5);
    for (let frame = 0; frame < 120; frame += 1) world.update(0.05, camera);
    expect(unlocked).toEqual([door.listIndex]);
    expect(level.objectTable[lockIndex]).toBeUndefined();
    expect(door.specialLink).toBe(0);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(root.position.x).toBeGreaterThan(22.5);
  });

  it("uses source quality and spike reinforcement when weapon damage breaks a closed door", () => {
    const level = parseLevel(archive, 0);
    const door = level.objects.find((object) => (
      object.itemId >= 0x140 && object.itemId <= 0x147 && (object.owner & 1) === 0
    ))!;
    const weaponDamage: number[] = [];
    const brokenDoors: number[] = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      damagePlayerWeapon: (damage) => weaponDamage.push(damage),
      objectBroken: (object) => brokenDoors.push(object.listIndex),
      random: () => 0,
    });
    const addLock = (): LevelObject => {
      const listIndex = level.freeStaticObjectIndices!.pop()!;
      const lock: LevelObject = {
        ...door,
        listIndex,
        itemId: 0x10f,
        flags: 1,
        tileX: -1,
        tileY: -1,
        next: 0,
        specialLink: 0,
        hidden: true,
        quantityFlag: false,
      };
      level.objectTable[listIndex] = lock;
      level.objects.push(lock);
      door.specialLink = listIndex;
      return lock;
    };
    const closedDoorLock = addLock();
    door.flags = 1;
    world.attackObject(door, 0, 100, 4, true, 0, () => 0);
    expect(weaponDamage).toEqual([2]);
    door.owner = 7;
    const spikeHit = world.attackObject(door, 2);
    expect(spikeHit).toEqual({ hit: true, killed: false, remainingVitality: 2 });
    expect(door.owner).toBe(5);
    world.attackObject(door, 2);
    expect(door.owner).toBe(3);
    world.attackObject(door, 2);
    expect(door.owner).toBe(1);
    expect(world.isDoorOpen(door)).toBe(false);
    const qualityClass = assets.objectProperties![door.itemId]!.qualityClass;
    const result = world.attackObject(door, door.quality << qualityClass);
    expect(result).toEqual({ hit: true, killed: true, remainingVitality: 0 });
    expect(door.itemId).toBe(0x1cf);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(level.objectTable[closedDoorLock.listIndex]).toBeUndefined();
    expect(door.specialLink).toBe(0);

    world.update(5 * 64 / 255.9927);
    expect(door.itemId).toBeGreaterThanOrEqual(0x148);

    const openItemId = door.itemId;
    const openQualityClass = assets.objectProperties![openItemId]!.qualityClass;
    const openDoorLock = addLock();
    const openResult = world.attackObject(door, 1 << openQualityClass);
    expect(openResult).toEqual({ hit: true, killed: true, remainingVitality: 0 });
    expect(door.itemId).toBe(openItemId);
    expect(world.isDoorOpen(door)).toBe(true);
    expect(level.objectTable[openDoorLock.listIndex]).toBeUndefined();
    expect(door.specialLink).toBe(0);
    expect(brokenDoors).toEqual([door.listIndex, door.listIndex]);
  });

  it("removes carried objects and drops them into the current level", () => {
    const firstLevel = parseLevel(archive, 0);
    const firstWorld = new WorldObjects(firstLevel, assets);
    const sack = firstLevel.objectTable[942]!;
    expect(sack.itemId).toBe(0x80);
    const sourceTile = firstLevel.tiles[sack.tileY * 64 + sack.tileX]!;
    expect(sourceTile.objectList).toBe(sack.listIndex);
    expect(firstWorld.removeFromWorld(sack)).toBe(true);
    expect(firstLevel.objects).not.toContain(sack);
    expect(firstLevel.objectTable[sack.listIndex]).toBe(sack);
    expect(sourceTile.objectList).toBe(0);

    const secondLevel = parseLevel(archive, 1);
    const secondWorld = new WorldObjects(secondLevel, assets);
    const camera = new THREE.PerspectiveCamera(90, 172 / 112, 0.015, 9);
    camera.position.set(35.5, 3, -20.2);
    camera.rotation.order = "YXZ";
    camera.rotation.set(0, 0, 0);
    expect(secondWorld.dropObject(camera, sack)).toBe(true);
    expect(secondLevel.objects).toContain(sack);
    expect(sack.tileX).toBe(35);
    expect(sack.tileY).toBe(20);
    expect(secondLevel.tiles[20 * 64 + 35]!.objectList).toBe(sack.listIndex);
    expect(sack.next).not.toBe(sack.listIndex);

    expect(secondWorld.dropObjectAt(35.5, 20.2, sack)).toBe(true);
    expect(sack.tileX).toBe(35);
    expect(sack.tileY).toBe(20);
    expect(sack.x).toBe(3);
    expect(sack.y).toBe(1);
    expect(secondLevel.tiles[20 * 64 + 35]!.objectList).toBe(sack.listIndex);
    expect(sack.next).not.toBe(sack.listIndex);

    const sourcePlaced = {
      ...sack,
      listIndex: -97,
      tileX: -1,
      tileY: -1,
      x: 6,
      y: 2,
      next: 0,
    };
    const occupancy = vi.spyOn(secondWorld, "canOccupy").mockReturnValue(true);
    expect(secondWorld.placeConversationObjectAtTile(sourcePlaced, 35, 20)).toBe(true);
    expect(sourcePlaced).toMatchObject({ tileX: 35, tileY: 20, x: 6, y: 2 });
    expect(sourcePlaced.z).toBe(floorHeightAt(secondLevel.tiles[20 * 64 + 35]!, 0, 0));
    expect(occupancy).toHaveBeenLastCalledWith(
      35,
      20,
      sourcePlaced.z / 32,
      assets.objectProperties![sourcePlaced.itemId]!.radius / 8,
      sourcePlaced,
      sourcePlaced.itemId,
    );
    const blocked = { ...sourcePlaced, listIndex: -98, tileX: -1, tileY: -1, z: 99 };
    occupancy.mockReturnValue(false);
    expect(secondWorld.placeConversationObjectAtTile(blocked, 35, 20)).toBe(false);
    expect(blocked).toMatchObject({ tileX: -1, tileY: -1, z: sourcePlaced.z });

    occupancy.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const playerPlaced = {
      ...sourcePlaced,
      listIndex: -99,
      tileX: -1,
      tileY: -1,
      x: 4,
      y: 5,
      z: 71,
    };
    const randomValues = [7 / 13, 7 / 13];
    const playerHeightRaw = Math.max(
      floorHeightAt(secondLevel.tiles[20 * 64 + 35]!, 0, 0),
      floorHeightAt(secondLevel.tiles[20 * 64 + 35]!, 1 / 8, 1 / 8),
    );
    expect(secondWorld.placeConversationObjectAtPlayer(
      playerPlaced,
      35.75,
      20.25,
      playerHeightRaw * HEIGHT_SCALE,
      () => randomValues.shift() ?? 0,
    )).toBe(true);
    expect(playerPlaced).toMatchObject({
      tileX: 35,
      tileY: 20,
      x: 1,
      y: 1,
      z: playerHeightRaw,
    });
    expect(occupancy).toHaveBeenNthCalledWith(
      3,
      35,
      20,
      playerHeightRaw * HEIGHT_SCALE,
      assets.objectProperties![playerPlaced.itemId]!.radius / 8,
      playerPlaced,
      playerPlaced.itemId,
    );
    expect(occupancy).toHaveBeenNthCalledWith(
      4,
      35.125,
      20.125,
      playerHeightRaw * HEIGHT_SCALE,
      assets.objectProperties![playerPlaced.itemId]!.radius / 8,
      playerPlaced,
      playerPlaced.itemId,
    );

    occupancy.mockReturnValue(false);
    const forced = { ...playerPlaced, listIndex: -100, tileX: -1, tileY: -1, z: 63 };
    let forcedRandomCalls = 0;
    expect(secondWorld.placeConversationObjectAtPlayer(
      forced,
      35.75,
      20.25,
      playerHeightRaw * HEIGHT_SCALE,
      () => {
        forcedRandomCalls += 1;
        return 0;
      },
    )).toBe(true);
    expect(forced).toMatchObject({ tileX: 35, tileY: 20, x: 0, y: 0, z: 63 });
    expect(forcedRandomCalls).toBe(46);
  });

  it("preserves source raw placement when creating dynamic objects", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) =>
      tile.type !== TileType.Solid && tile.floorHeight > 0);
    const tile = level.tiles[tileIndex]!;
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const world = new WorldObjects(level, assets);
    const previousHead = tile.objectList;
    const sourcePlacement = {
      x: 1,
      y: 6,
      z: Math.round(floorHeightAt(tile, 0.25, 0.875)),
    };
    const created = world.createObject({
      ...level.objects[0]!,
      ...sourcePlacement,
      itemId: 0xb0,
    }, tileX, tileY);

    expect(created).toMatchObject(sourcePlacement);
    expect(tile.objectList).toBe(created?.listIndex);
    expect(created?.next).toBe(previousHead);
  });

  it("copies and detaches the source template's first linked record", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) => tile.type === TileType.Open);
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const linkedTemplate = level.objects.find((object) => object.listIndex >= 0x100)!;
    linkedTemplate.next = 731;
    linkedTemplate.specialLink = 912;
    linkedTemplate.quantityFlag = false;
    const world = new WorldObjects(level, assets);
    const created = world.createObject({
      ...level.objects[0]!,
      itemId: 0xb0,
      x: 3,
      y: 3,
      z: level.tiles[tileIndex]!.floorHeight,
      quantityFlag: false,
      specialLink: linkedTemplate.listIndex,
      sourceSpell: {
        encodedLink: linkedTemplate.listIndex,
        flags: 3,
        linkedObjectIndex: linkedTemplate.listIndex,
      },
      sourceDamageTrap: {
        damage: 7,
        poison: true,
        linkedObjectIndex: linkedTemplate.listIndex,
      },
    }, tileX, tileY)!;
    const linkedCopy = level.objectTable[created.specialLink]!;

    expect(created.specialLink).not.toBe(linkedTemplate.listIndex);
    expect(linkedCopy).toMatchObject({
      itemId: linkedTemplate.itemId,
      next: 0,
      specialLink: 0,
      quantityFlag: false,
    });
    expect(linkedCopy).not.toBe(linkedTemplate);
    expect(level.objects).not.toContain(linkedCopy);
    expect(created.sourceSpell).toEqual({
      encodedLink: linkedTemplate.listIndex,
      flags: 3,
      linkedObjectIndex: linkedCopy.listIndex,
    });
    expect(created.sourceDamageTrap).toEqual({
      damage: 7,
      poison: true,
      linkedObjectIndex: linkedCopy.listIndex,
    });
  });

  it("uses the source bridge footprint and top as a walkable surface", () => {
    const level = parseLevel(archive, 0);
    const bridge = level.objects.find((object) => object.itemId === 0x164)!;
    level.objects = [bridge];
    const world = new WorldObjects(level, assets);
    const centerX = bridge.tileX + 0.5;
    const centerY = bridge.tileY + 0.5;
    expect(world.surfaceAt(centerX, centerY, 0)).toEqual({
      height: (bridge.z + assets.objectProperties![bridge.itemId]!.height) / 32,
      bridge: true,
    });
    expect(world.surfaceAt(centerX, centerY, 0, bridge.z / 32)).toEqual({
      height: 0,
      bridge: false,
    });
    expect(world.surfaceAt(centerX + 0.61, centerY, 0)).toEqual({ height: 0, bridge: false });
    expect(world.surfaceAt(centerX + 0.61, centerY, 0, Infinity, 0.25).bridge).toBe(true);
  });

  it("uses the shared COMOBJ collision-surface flag for solid scenery tops", () => {
    const level = parseLevel(archive, 0);
    const template = level.objects.find((object) => object.itemId === 0x164)!;
    const object: LevelObject = {
      ...template,
      itemId: 0x153,
      x: 3,
      y: 3,
      z: 32,
    };
    level.objects = [object];
    const world = new WorldObjects(level, assets);
    const worldX = object.tileX + 0.5;
    const mapY = object.tileY + 0.5;
    expect(world.surfaceAt(worldX, mapY, 0)).toEqual({ height: 44 / 32, bridge: true });
    expect(world.surfaceAt(worldX, mapY, 0, 43 / 32)).toEqual({ height: 0, bridge: false });
    expect(world.surfaceAt(worldX + 0.5, mapY, 0)).toEqual({ height: 0, bridge: false });
  });

  it("uses COMOBJ radius, height, surface, and no-collision flags for world collision", () => {
    const level = parseLevel(archive, 0);
    const pillar = level.objects.find((object) => object.itemId === 0x160)!;
    const bridge = level.objects.find((object) => object.itemId === 0x164)!;
    const decal = level.objects.find((object) => object.itemId >= 0x170 && object.itemId <= 0x17f)!;
    expect(pillar).toBeDefined();
    expect(bridge).toBeDefined();
    expect(decal).toBeDefined();
    level.objects = [pillar, bridge, decal];
    const world = new WorldObjects(level, assets);
    const sourcePosition = (object: LevelObject): [number, number] => [
      object.tileX + object.x / 8,
      object.tileY + object.y / 8,
    ];
    expect(world.canOccupy(...sourcePosition(pillar), pillar.z / 32, 0.25)).toBe(false);
    expect(world.canOccupy(
      bridge.tileX + (bridge.x + 1) / 8,
      bridge.tileY + (bridge.y + 1) / 8,
      bridge.z / 32,
      0.25,
    )).toBe(false);
    expect(world.canOccupy(
      bridge.tileX + (bridge.x + 1) / 8,
      bridge.tileY + (bridge.y + 1) / 8,
      (bridge.z + assets.objectProperties![bridge.itemId]!.height) / 32,
      0.25,
    )).toBe(true);
    expect(world.canOccupy(...sourcePosition(decal), decal.z / 32, 0.25)).toBe(true);
  });

  it("clips upward player motion against collision-volume undersides", () => {
    const level = parseLevel(archive, 0);
    const bridge = level.objects.find((object) => object.itemId === 0x164)!;
    bridge.z = 64;
    level.objects = [bridge];
    const world = new WorldObjects(level, assets);
    const worldX = bridge.tileX + (bridge.x + 1) / 8;
    const mapY = bridge.tileY + (bridge.y + 1) / 8;
    const playerHeight = assets.objectProperties![0x7f]!.height / 32;

    expect(world.ascendingBaseHeightAt(worldX, mapY, 0, 2, 0.25)).toBe(2 - playerHeight);
    expect(world.ascendingBaseHeightAt(worldX + 1, mapY, 0, 2, 0.25)).toBe(2);
    expect(world.ascendingBaseHeightAt(worldX, mapY, 2.075, 2.5, 0.25)).toBe(2.5);
  });

  it("launches source item projectiles and removes them after flight", () => {
    const level = parseLevel(archive, 0);
    const world = new WorldObjects(level, assets);
    const initialRoots = world.group.children.length;
    const initialFreeMobileObjects = level.freeMobileObjectIndices!.length;
    const projectile = world.launchProjectile({
      itemId: 0x92,
      tileX: 32,
      tileY: 2,
      offsetX: 3,
      offsetY: 3,
      height: 96,
      heading: 0,
      force: 4,
    });
    expect(projectile?.itemId).toBe(0x92);
    expect(projectile?.listIndex).toBe(198);
    expect(level.freeMobileObjectIndices).toHaveLength(initialFreeMobileObjects - 1);
    expect(world.group.children.length).toBe(initialRoots + 1);
    for (let frame = 0; frame < 100; frame += 1) world.update(0.05);
    expect(world.group.children.length).toBe(initialRoots);
    expect(level.objectTable[projectile!.listIndex]).toBeUndefined();
    expect(level.freeMobileObjectIndices).toHaveLength(initialFreeMobileObjects);
    expect(level.freeMobileObjectIndices?.at(-1)).toBe(projectile!.listIndex);
  });

  it("applies the source swimming-height correction to spells and thrown objects", () => {
    const level = parseLevel(archive, 0);
    const world = new WorldObjects(level, assets);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(32.5, 2, -32.5);
    camera.rotation.set(0.2, 0.3, 0.4);
    const adjustment = -0.15625;
    const sourceDirection = new THREE.Vector3(0, 0, -1);

    const projectile = world.launchPlayerProjectile(
      camera,
      0x17,
      8,
      100,
      undefined,
      adjustment,
      sourceDirection,
    );
    expect(projectile?.z).toBe(59);
    const projectileRoot = world.group.children.find((child) => child.userData.object === projectile);
    expect(projectileRoot?.position.y).toBeCloseTo(1.84375);
    expect(projectileRoot?.position.z).toBeCloseTo(-32.9);

    const thrown = { ...level.objects[0]!, listIndex: -97, itemId: 0xb0, hidden: false };
    expect(world.launchThrownObject(
      camera,
      thrown,
      1,
      undefined,
      adjustment,
      sourceDirection,
    )).toBe(true);
    const thrownRoot = world.group.children.find((child) => child.userData.object === thrown);
    expect(thrownRoot?.position.y).toBeCloseTo(1.84375);
    expect(thrownRoot?.position.z).toBeCloseTo(-32.9);
  });

  it("defers the physical missile skill roll until impact and ignores bow charge for speed", () => {
    const launch = (charge: number): { calls: number; distance: number; sounds: number[] } => {
      const level = parseLevel(archive, 0);
      for (const tile of level.tiles) tile.type = TileType.Open;
      for (const object of level.objects) object.hidden = true;
      let calls = 0;
      const sounds: number[] = [];
      const world = new WorldObjects(level, assets, {
        damagePlayer: () => undefined,
        random: () => {
          calls += 1;
          return 0.5;
        },
        playSoundAt: (soundId) => sounds.push(soundId),
      });
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(32.5, 2, -32.5);
      const projectile = world.launchPlayerProjectile(
        camera,
        0x10,
        3,
        charge,
        20,
        0,
        new THREE.Vector3(1, 0, 0),
        15,
      )!;
      expect(calls).toBe(0);
      const root = world.group.children.find((child) => child.userData.object === projectile)!;
      const start = root.position.clone();
      world.update(0.01, camera);
      return { calls, distance: root.position.distanceTo(start), sounds };
    };

    const uncharged = launch(0);
    const charged = launch(100);
    expect(uncharged.distance).toBeCloseTo(charged.distance);
    expect(uncharged.distance).toBeCloseTo(sourceProjectileSpeedTilesPerSecond(15) * 0.01);
    expect(uncharged.calls).toBe(0);
    expect(charged.calls).toBe(0);
    expect(uncharged.sounds).toEqual([10]);
    expect(charged.sounds).toEqual([10]);
  });

  it("spawns source Tremor boulders ahead of the caster and lands them", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) tile.type = TileType.Open;
    const soundEvents: number[] = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      playSoundAt: (soundId) => soundEvents.push(soundId),
    });
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(32.5, 3, -32.5);
    camera.rotation.set(0, 0, 0);
    const initialObjects = level.objects.length;
    let randomCall = 0;
    const maximumThenMinimumRandom = (): number => randomCall++ < 8 ? 0.999 : 0;
    const created = world.spawnTremor(camera, maximumThenMinimumRandom);
    expect(created).toBe(24);
    expect(world.projectileCount).toBe(24);
    expect(level.objects.length).toBe(initialObjects + 24);
    for (let frame = 0; frame < 100; frame += 1) world.update(0.05, camera);
    expect(world.projectileCount).toBe(0);
    expect(level.objects.slice(initialObjects).every((object) => object.itemId === 0x154)).toBe(true);
    for (const object of level.objects.slice(initialObjects)) {
      const linkedObjects: number[] = [];
      let link = level.tiles[object.tileY * 64 + object.tileX]!.objectList;
      while (link !== 0 && !linkedObjects.includes(link)) {
        linkedObjects.push(link);
        link = level.objectTable[link]?.next ?? 0;
      }
      expect(linkedObjects).toContain(object.listIndex);
    }
    expect(soundEvents).toEqual(Array.from({ length: created }, () => 15));
  });

  it("deflects Tremor boulders from solid terrain and preserves them on landing", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) tile.type = TileType.Open;
    for (let tileY = 34; tileY <= 42; tileY += 1) {
      level.tiles[tileY * 64 + 32]!.type = TileType.Solid;
    }
    const world = new WorldObjects(level, assets);
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(32.5, 3, -32.5);
    camera.rotation.set(0, 0, 0);
    const initialObjects = level.objects.length;
    let randomCall = 0;
    const eastwardRandom = (): number => {
      const call = randomCall++;
      if (call < 8) return 0.999;
      return (call - 8) % 6 === 3 ? 64 / 0x8000 : 0;
    };
    expect(world.spawnTremor(camera, eastwardRandom)).toBe(24);
    for (let frame = 0; frame < 100; frame += 1) world.update(0.05, camera);
    const boulders = level.objects.slice(initialObjects);
    expect(boulders).toHaveLength(24);
    expect(boulders.every((object) => object.tileX < 32)).toBe(true);
    expect(boulders.every((object) => level.objectTable[object.listIndex] === object)).toBe(true);
  });

  it("plays Flame Wind from its exact source ANIMO.GR frame range", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) tile.type = TileType.Open;
    const world = new WorldObjects(level, assets);
    expect(world.spawnAnimoOnTiles([
      { tileX: 30, tileY: 30 },
      { tileX: 31, tileY: 30 },
    ], 2)).toBe(2);
    expect(world.animoCount).toBe(2);
    const sprites = world.group.children.filter((child) => child.name === "ANIMO.GR 21-25");
    expect(sprites).toHaveLength(2);
    expect(sprites.map((sprite) => sprite.userData.sourceShadePosition)).toEqual([
      { worldX: 30.5, mapY: 30.5, height: 1 },
      { worldX: 31.5, mapY: 30.5, height: 1 },
    ]);
    world.update(0.79);
    expect(world.animoCount).toBe(2);
    world.update(0.02);
    expect(world.animoCount).toBe(0);
  });

  it("places source class-7 spell feedback at the target's scaled body height", () => {
    const level = parseLevel(archive, 0);
    const target = level.objects.find((object) => object.mobile)!;
    const world = new WorldObjects(level, assets);
    const property = assets.specificObjectProperties!.animations[7]!;
    expect(world.spawnAnimoAtObject(target, 7, 2)).toBe(true);
    const sprite = world.group.children.find((child) => (
      child.name === `ANIMO.GR ${property.startFrame}-${property.startFrame + property.frameCount - 1}`
    ))!;
    expect(sprite).toBeDefined();
    const heightStep = Math.max(1, assets.objectProperties![target.itemId]!.height >> 3);
    expect(sprite.position.y).toBeCloseTo((target.z + heightStep * 2) / 32);
  });

  it("applies source quality-class damage and debris conversion to ordinary world objects", () => {
    const level = parseLevel(archive, 0);
    const target = level.objects.find((object) => (
      object.listIndex >= 0x100 && object.itemId >= 0x10 && object.itemId !== 0xd6 &&
      object.itemId !== 0x15b && object.itemId !== 0x15d &&
      (object.itemId >> 6) !== 1 && (object.itemId >> 6) !== 6 && !object.doorDirection &&
      (assets.objectProperties?.[object.itemId]?.qualityClass ?? 3) < 3
    ))!;
    expect(target).toBeDefined();
    target.quality = 1;
    const broken: LevelObject[] = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      objectBroken: (object) => { broken.push(object); },
    });
    expect(world.attackObject(target, 0xff, undefined, 0x0b, true)).toEqual({
      hit: true,
      killed: true,
      remainingVitality: 0,
    });
    expect(broken).toEqual([target]);
    expect(target.itemId).toBe(0xd6);
    expect(target.quality).toBe(40);
  });

  it("detonates fireball and lightning projectiles into their source animation classes", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) tile.type = TileType.Open;
    const world = new WorldObjects(level, assets);
    expect(world.spawnMagicProjectileImpact(0x14, 30.5, 30.5, 1, () => 0)).toBe(3);
    expect(world.group.children.filter((child) => child.name === "ANIMO.GR 21-25")).toHaveLength(3);
    expect(world.spawnMagicProjectileImpact(0x15, 31.5, 30.5, 1, () => 0)).toBe(1);
    expect(world.group.children.some((child) => child.name === "ANIMO.GR 50-52")).toBe(true);
    expect(world.spawnMagicProjectileImpact(0x17, 32.5, 30.5, 1, () => 0)).toBe(0);
  });

  it("spawns the source class-11 melee terrain impact", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) => tile.type === TileType.Open);
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const world = new WorldObjects(level, assets);
    const property = assets.specificObjectProperties!.animations[11]!;
    expect(world.spawnMeleeWallImpact(tileX + 0.5, tileY + 0.5, 1)).toBe(true);
    expect(world.group.children.some((child) => (
      child.name === `ANIMO.GR ${property.startFrame}-${property.startFrame + property.frameCount - 1}`
    ))).toBe(true);
  });

  it("uses the source lightning-only 10d6 tile damage roll", () => {
    expect(sourceProjectileTileDamage(0x14, () => 0.999)).toBe(0);
    expect(sourceProjectileTileDamage(0x15, () => 0)).toBe(10);
    expect(sourceProjectileTileDamage(0x15, () => 0.999)).toBe(60);
  });

  it("stops projectiles at the source floor and fixed dungeon ceiling", () => {
    expect(sourceProjectileWithinVerticalBounds(33, 0, 32)).toBe(true);
    expect(sourceProjectileWithinVerticalBounds(32, 0, 32)).toBe(true);
    expect(sourceProjectileWithinVerticalBounds(31, 0, 32)).toBe(false);
    expect(sourceProjectileWithinVerticalBounds(120, 8, 0)).toBe(true);
    expect(sourceProjectileWithinVerticalBounds(121, 8, 0)).toBe(false);
  });

  it("sweeps fast projectile segments through source body cylinders", () => {
    expect(sourceSweptProjectileCollision(
      { xRaw: 0, yRaw: 0, zRaw: 10 },
      { xRaw: 20, yRaw: 0, zRaw: 10 },
      1,
      1,
      { xRaw: 10, yRaw: 2, zRaw: 9, radiusRaw: 1, heightRaw: 4 },
    )).toEqual({ amount: 0.5, bottomRaw: 10, topRaw: 11 });
    expect(sourceSweptProjectileCollision(
      { xRaw: 0, yRaw: 0, zRaw: 10 },
      { xRaw: 20, yRaw: 0, zRaw: 10 },
      1,
      1,
      { xRaw: 10, yRaw: 3, zRaw: 9, radiusRaw: 1, heightRaw: 4 },
    )).toBeUndefined();
  });

  it("lands a thrown orb rock after reporting its collision with Tybal's orb", () => {
    const level = parseLevel(archive, 6);
    const orb = level.objects.find((object) => object.itemId === 0x117)!;
    const rock = { ...level.objects[0]!, listIndex: -99, itemId: 0x112, hidden: false };
    const collisions: Array<[number, number]> = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      projectileHitObject: (projectile, target) => {
        collisions.push([projectile.itemId, target.itemId]);
        return target === orb;
      },
    });
    const target = new THREE.Vector3(
      orb.tileX + (orb.x + 1) / 8,
      orb.z / 32,
      -(orb.tileY + (orb.y + 1) / 8),
    );
    const camera = new THREE.PerspectiveCamera();
    camera.position.copy(target).add(new THREE.Vector3(-1, 0.6, 0));
    camera.lookAt(target);
    expect(world.launchThrownObject(camera, rock, 2, 40)).toBe(true);
    for (let frame = 0; frame < 20 && world.projectileCount > 0; frame += 1) world.update(0.05, camera);
    expect(collisions).toContainEqual([0x112, 0x117]);
    expect(world.projectileCount).toBe(0);
    expect(world.isRemovedFromWorld(rock)).toBe(false);
  });

  it("removes an ordinary thrown object when it lands in source water", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) => tile.type === TileType.Open);
    const tile = level.tiles[tileIndex]!;
    tile.isWater = true;
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const object = {
      ...level.objects[0]!,
      listIndex: -98,
      itemId: 0xb0,
      doorDirection: false,
      specialLink: 0,
      quantityFlag: false,
      hidden: false,
    };
    const sounds: number[] = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      playSoundAt: (soundId) => sounds.push(soundId),
    });
    const floor = floorHeightAt(tile, 0.5, 0.5) / 32;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(tileX + 0.5, floor + 0.8, -(tileY + 0.5));
    camera.lookAt(tileX + 0.5, floor, -(tileY + 0.5));
    expect(world.launchThrownObject(camera, object, 1)).toBe(true);
    for (let frame = 0; frame < 20 && world.projectileCount > 0; frame += 1) world.update(0.05, camera);
    expect(world.isRemovedFromWorld(object)).toBe(true);
    expect(sounds).toContain(0);
    expect(world.animoCount).toBe(1);
    expect(world.group.children.some((child) => child.name === "ANIMO.GR 36-40")).toBe(true);
  });

  it("relinks a source-surviving physical missile as a static world object", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) => tile.type === TileType.Open && tile.objectList === 0);
    const tile = level.tiles[tileIndex]!;
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const floor = floorHeightAt(tile, 0.5, 0.5) / 32;
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      random: () => 4.1 / 0x7fff,
    });
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(tileX + 0.5, floor + 0.8, -(tileY + 0.5));
    camera.lookAt(tileX + 0.5, floor, -(tileY + 0.5));
    const projectile = world.launchPlayerProjectile(camera, 0x10, 2, 100)!;
    expect(sourceProjectileObjectSurvivesLanding(
      projectile,
      assets.objectProperties!,
      level.objectTable,
      false,
      () => 4.1 / 0x7fff,
    )).toBe(true);
    for (let frame = 0; frame < 40 && world.projectileCount > 0; frame += 1) world.update(0.05, camera);
    expect(world.projectileCount).toBe(0);
    expect(world.isRemovedFromWorld(projectile)).toBe(false);
    expect(level.objectTable[projectile.listIndex]).toBe(projectile);
    expect(tile.objectList).toBe(projectile.listIndex);
  });

  it("settles every non-critter mobile onto its floor during the sleep reset", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) => tile.type === TileType.Open && tile.objectList === 0);
    const tile = level.tiles[tileIndex]!;
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const floor = floorHeightAt(tile, 0.5, 0.5) / 32;
    const object = {
      ...level.objects[0]!,
      listIndex: -95,
      itemId: 0xb0,
      doorDirection: false,
      specialLink: 0,
      quantityFlag: false,
      hidden: false,
    };
    const world = new WorldObjects(level, assets, { damagePlayer: () => undefined });
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(tileX + 0.5, floor + 0.8, -(tileY + 0.5));
    camera.lookAt(tileX + 1.5, floor + 0.8, -(tileY + 0.5));
    expect(world.launchThrownObject(camera, object, 1)).toBe(true);
    expect(world.projectileCount).toBe(1);
    world.resetMobileObjectsAfterSleep(() => 0);
    expect(world.projectileCount).toBe(0);
    expect(world.isRemovedFromWorld(object)).toBe(false);
    expect(level.objectTable[object.listIndex]).toBe(object);
    expect(object.z).toBe(tile.floorHeight);
  });

  it("sinks an ordinary object dropped directly into source water", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) => tile.type === TileType.Open);
    const tile = level.tiles[tileIndex]!;
    tile.isWater = true;
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const object = {
      ...level.objects[0]!,
      listIndex: -96,
      itemId: 0xb0,
      doorDirection: false,
      specialLink: 0,
      quantityFlag: false,
      hidden: false,
    };
    const sounds: number[] = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      playSoundAt: (soundId) => sounds.push(soundId),
    });
    const initialFreeStaticObjects = level.freeStaticObjectIndices!.length;
    expect(world.dropObjectAt(tileX + 0.5, tileY + 0.5, object)).toBe(true);
    expect(world.isRemovedFromWorld(object)).toBe(true);
    expect(level.objectTable[object.listIndex]).toBeUndefined();
    expect(level.freeStaticObjectIndices).toHaveLength(initialFreeStaticObjects);
    expect(world.animoCount).toBe(1);
    expect(sounds).toEqual([0]);
  });

  it("preserves a thrown container when its inventory tree contains a quest object", () => {
    const level = parseLevel(archive, 0);
    const tileIndex = level.tiles.findIndex((tile) => tile.type === TileType.Open);
    const tile = level.tiles[tileIndex]!;
    tile.isWater = true;
    const tileX = tileIndex % 64;
    const tileY = Math.floor(tileIndex / 64);
    const object = { ...level.objects[0]!, listIndex: -97, itemId: 0x80, hidden: false };
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      objectSurvivesFluid: (candidate) => candidate === object,
    });
    const floor = floorHeightAt(tile, 0.5, 0.5) / 32;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(tileX + 0.5, floor + 0.8, -(tileY + 0.5));
    camera.lookAt(tileX + 0.5, floor, -(tileY + 0.5));
    expect(world.launchThrownObject(camera, object, 1)).toBe(true);
    for (let frame = 0; frame < 20 && world.projectileCount > 0; frame += 1) world.update(0.05, camera);
    expect(world.isRemovedFromWorld(object)).toBe(false);
    expect(object.listIndex).toBeGreaterThan(0);
    expect(level.objectTable[object.listIndex]).toBe(object);
    expect(tile.objectList).toBe(object.listIndex);
    expect(world.animoCount).toBe(1);
    expect(world.group.children.some((child) => child.name === "ANIMO.GR 36-40")).toBe(true);
  });

  it("forces a displaced source land creature into its water-death sequence", () => {
    const level = parseLevel(archive, 0);
    const critter = level.objects.find((object) => {
      const property = assets.specificObjectProperties!.critters[object.itemId - 0x40];
      return object.mobile !== undefined && property !== undefined && !property.swimmer && !property.flier;
    })!;
    const associations = parseCritterAssociations(
      new Uint8Array(readFileSync("original/UW/CRIT/ASSOC.ANM")),
    );
    const association = associations[critter.itemId - 0x40]!;
    const pageBase = critterPageBase(association.animationId);
    const decoded = parseCritterPages([
      new Uint8Array(readFileSync(`original/UW/CRIT/${pageBase}.N00`)),
      new Uint8Array(readFileSync(`original/UW/CRIT/${pageBase}.N01`)),
    ], association.auxiliaryPalette);
    const critterTextures = new Map(assets.critterTextures);
    critterTextures.set(critter.itemId - 0x40, {
      animations: decoded.animations,
      frames: decoded.frames.map((frame) => ({
        texture: new THREE.DataTexture(),
        width: frame.width,
        height: frame.height,
        hotspotX: frame.hotspotX,
        hotspotY: frame.hotspotY,
      })),
    });
    const sounds: number[] = [];
    const deaths: number[] = [];
    const world = new WorldObjects(level, { ...assets, critterTextures }, {
      damagePlayer: () => undefined,
      playSoundAt: (soundId) => sounds.push(soundId),
      critterDied: (object) => deaths.push(object.listIndex),
    });
    level.tiles[critter.tileY * 64 + critter.tileX]!.isWater = true;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(critter.tileX + 0.5, 1, -(critter.tileY + 0.5));

    world.update(0.07, camera);
    expect(critter.mobile?.hitPoints).toBe(0);
    expect(world.isRemovedFromWorld(critter)).toBe(true);
    expect(world.animoCount).toBe(1);
    expect(sounds).toEqual([0]);
    expect(deaths).toEqual([]);

    world.update(0.07, camera);
    expect(deaths).toEqual([critter.listIndex]);
  });

  it("tracks source critter vitality and removes a slain critter", () => {
    const level = parseLevel(archive, 0);
    const critter = level.objects.find((object) => (
      object.itemId >= 0x40 && object.itemId < 0x80 && !object.hidden
    ));
    expect(critter).toBeDefined();
    const associations = parseCritterAssociations(
      new Uint8Array(readFileSync("original/UW/CRIT/ASSOC.ANM")),
    );
    const association = associations[critter!.itemId - 0x40]!;
    const pageBase = critterPageBase(association.animationId);
    const decoded = parseCritterPages([
      new Uint8Array(readFileSync(`original/UW/CRIT/${pageBase}.N00`)),
      new Uint8Array(readFileSync(`original/UW/CRIT/${pageBase}.N01`)),
    ], association.auxiliaryPalette);
    const critterTextures = new Map(assets.critterTextures);
    critterTextures.set(critter!.itemId - 0x40, {
      animations: decoded.animations,
      frames: decoded.frames.map((frame) => ({
        texture: new THREE.DataTexture(),
        width: frame.width,
        height: frame.height,
        hotspotX: frame.hotspotX,
        hotspotY: frame.hotspotY,
      })),
    });
    const damageEvents: Array<{ damage: number; poisonDamage: number; equipmentDamage: number }> = [];
    const experienceEvents: number[] = [];
    const soundEvents: number[] = [];
    critter!.mobile!.goal = 5;
    critter!.mobile!.goalTarget = 1;
    critter!.mobile!.targetX = critter!.tileX;
    critter!.mobile!.targetY = critter!.tileY;
    const world = new WorldObjects(level, { ...assets, critterTextures }, {
      damagePlayer: (damage, poisonDamage, equipmentDamage) => damageEvents.push({ damage, poisonDamage, equipmentDamage }),
      playerDefense: () => -100,
      critterKilled: (experience) => experienceEvents.push(experience),
      playSoundAt: (soundId) => soundEvents.push(soundId),
    });
    const roots = world.group.children.filter((root) => root.userData.object === critter);
    const camera = new THREE.PerspectiveCamera();
    camera.position.copy(roots[0]!.position);
    camera.position.x += 0.2;
    camera.position.y += 20 / 32;
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      for (let frame = 0; frame < 8; frame += 1) world.update(0.2, camera);
    } finally {
      random.mockRestore();
    }
    expect(damageEvents.length).toBeGreaterThan(0);
    expect(damageEvents[0]!.damage).toBeGreaterThanOrEqual(0);
    expect(soundEvents).toContain(4);
    expect(soundEvents).toContain(3);
    const initialCount = world.critterCount;
    const initialFreeMobileObjects = level.freeMobileObjectIndices!.length;
    const critterListIndex = critter!.listIndex;
    const missed = world.attackObject(critter!, 0xffff, -100);
    expect(missed).toEqual({
      hit: false,
      killed: false,
      remainingVitality: critter!.mobile!.hitPoints,
    });
    const result = world.attackObject(critter!, 0xffff);
    expect(result).toEqual({ hit: true, killed: true, remainingVitality: 0 });
    expect(experienceEvents).toEqual([
      assets.specificObjectProperties!.critters[critter!.itemId - 0x40]!.experience,
    ]);
    const deathSound = assets.specificObjectProperties!.critters[critter!.itemId - 0x40]!.deathSound;
    expect(soundEvents.includes(6)).toBe(deathSound === 1);
    expect(world.critterCount).toBe(initialCount - 1);
    expect(roots.some((root) => root.visible)).toBe(true);
    for (let frame = 0; frame < 32 && level.objectTable[critterListIndex]; frame += 1) {
      world.update(0.125, camera);
    }
    expect(roots.every((root) => !root.visible)).toBe(true);
    expect(level.objectTable[critterListIndex]).toBeUndefined();
    expect(level.freeMobileObjectIndices).toHaveLength(initialFreeMobileObjects + 1);
    expect(level.freeMobileObjectIndices?.at(-1)).toBe(critterListIndex);
    expect(world.removedObjectIndices()).not.toContain(critterListIndex);
  });

  it("applies Tybal's encoded toughness without an item-ID immunity", () => {
    const level = parseLevel(archive, 0);
    const template = level.objects.find((object) => object.mobile)!;
    const tybal = {
      ...template,
      listIndex: -96,
      itemId: 0x7c,
      tileX: 30,
      tileY: 30,
      x: 3,
      y: 3,
      z: 0,
      hidden: false,
      mobile: {
        ...template.mobile!,
        hitPoints: 250,
        goal: 5,
        goalTarget: 1,
        attitude: 0,
        homeX: 30,
        homeY: 30,
      },
    };
    level.objects = [tybal];
    const animations: Array<number[] | undefined> = [];
    animations[0x24] = [0];
    const critterTextures = new Map(assets.critterTextures);
    critterTextures.set(0x7c - 0x40, {
      animations,
      frames: [{
        texture: new THREE.DataTexture(),
        width: 16,
        height: 16,
        hotspotX: 8,
        hotspotY: 16,
      }],
    });
    const world = new WorldObjects(level, { ...assets, critterTextures });
    expect(world.attackObject(tybal, 10)).toEqual({
      hit: true,
      killed: false,
      remainingVitality: 250,
    });
    expect(world.attackObject(tybal, 100)).toEqual({
      hit: true,
      killed: false,
      remainingVitality: 170,
    });
  });

  it("lets source flying categories pursue vertically instead of snapping back to the floor", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) {
      tile.type = TileType.Open;
      tile.floorHeight = 0;
      tile.isWater = false;
      tile.isLava = false;
    }
    const template = level.objects.find((object) => object.mobile)!;
    const flier = {
      ...template,
      listIndex: -95,
      itemId: 0x42,
      tileX: 30,
      tileY: 30,
      x: 3,
      y: 3,
      z: 0,
      hidden: false,
      mobile: {
        ...template.mobile!,
        hitPoints: 20,
        goal: 5,
        goalTarget: 1,
        attitude: 0,
        targetX: 33,
        targetY: 30,
        homeX: 30,
        homeY: 30,
      },
    };
    level.objects = [flier];
    const animations: Array<number[] | undefined> = [];
    animations[0x24] = [0];
    const critterTextures = new Map(assets.critterTextures);
    critterTextures.set(0x42 - 0x40, {
      animations,
      frames: [{
        texture: new THREE.DataTexture(),
        width: 16,
        height: 16,
        hotspotX: 8,
        hotspotY: 16,
      }],
    });
    const properties = assets.specificObjectProperties!;
    const critters = [...properties.critters];
    critters[0x42 - 0x40] = { ...critters[0x42 - 0x40]!, spells: [-1, -1, -1], spellPower: 0 };
    const world = new WorldObjects(level, {
      ...assets,
      critterTextures,
      specificObjectProperties: { ...properties, critters },
    }, { damagePlayer: () => undefined });
    const root = world.group.children.find((child) => child.userData.object === flier)!;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(33.5, 3, -30.5);
    for (let frame = 0; frame < 10; frame += 1) world.update(0.05, camera);
    expect(root.position.y).toBeGreaterThan(0);
    expect(flier.z).toBeGreaterThan(0);
  });

  it("keeps stand-still critters fixed and returns range-limited wanderers to their encoded home", () => {
    const makeWorld = (goal: number, quality: number, owner: number) => {
      const level = parseLevel(archive, 0);
      for (const tile of level.tiles) {
        tile.type = TileType.Open;
        tile.floorHeight = 0;
        tile.isWater = false;
        tile.isLava = false;
      }
      const template = level.objects.find((object) => object.mobile)!;
      const critter = {
        ...template,
        listIndex: -93,
        itemId: 0x46,
        quality,
        owner,
        tileX: 30,
        tileY: 30,
        x: 3,
        y: 3,
        z: 0,
        hidden: false,
        mobile: {
          ...template.mobile!,
          hitPoints: 20,
          goal,
          goalTarget: 0,
          attitude: 2,
          homeX: 30,
          homeY: 30,
        },
      };
      level.objects = [critter];
      const animations: Array<number[] | undefined> = [];
      animations[0x24] = [0];
      const critterTextures = new Map(assets.critterTextures);
      critterTextures.set(0x46 - 0x40, {
        animations,
        frames: [{
          texture: new THREE.DataTexture(),
          width: 16,
          height: 16,
          hotspotX: 8,
          hotspotY: 16,
        }],
      });
      const world = new WorldObjects(level, { ...assets, critterTextures });
      const root = world.group.children.find((child) => child.userData.object === critter)!;
      return { world, root, critter };
    };

    const camera = new THREE.PerspectiveCamera();
    camera.position.set(35.5, 20 / 32, -30.5);
    const stationary = makeWorld(7, 10, 10);
    const stationaryPosition = stationary.root.position.clone();
    for (let frame = 0; frame < 20; frame += 1) stationary.world.update(0.05, camera);
    expect(stationary.root.position).toEqual(stationaryPosition);

    const returning = makeWorld(8, 15, 15);
    for (let frame = 0; frame < 30; frame += 1) returning.world.update(0.05, camera);
    expect(returning.root.position.z).toBeGreaterThan(-30.5);
    expect(Math.hypot(returning.root.position.x - 15.5, -returning.root.position.z - 15.5))
      .toBeLessThan(Math.hypot(15, 15));
    expect(returning.critter.mobile.homeX).toBe(returning.critter.tileX);
    expect(returning.critter.mobile.homeY).toBe(returning.critter.tileY);

    const petrified = makeWorld(15, 30, 30);
    petrified.critter.mobile.goalTarget = 1;
    for (let frame = 0; frame < 40; frame += 1) petrified.world.update(0.05, camera);
    expect(petrified.critter.mobile.projectileSpeed).toBe(7);
    expect(petrified.critter.mobile.goal).toBe(15);
    expect(petrified.critter.mobile.goalTarget).toBe(1);

    const voidCreature = makeWorld(11, 30, 30);
    for (let frame = 0; frame < 5; frame += 1) voidCreature.world.update(0.05, camera);
    expect(voidCreature.critter.mobile.projectileSpeed).toBe(4);
    expect(voidCreature.critter.mobile.projectileHeading).toBeGreaterThanOrEqual(0);
    expect(voidCreature.critter.mobile.projectileHeading).toBeLessThan(0x100);
    expect(voidCreature.critter.mobile.projectilePitch).toBeGreaterThanOrEqual(0x0f);
    expect(voidCreature.critter.mobile.projectilePitch).toBeLessThanOrEqual(0x11);

    const arrived = makeWorld(1, 30, 30);
    for (let frame = 0; frame < 20; frame += 1) arrived.world.update(0.05, camera);
    expect(arrived.critter.mobile.goal).toBe(1);
    expect(arrived.critter.mobile.goalTarget).toBe(0);

    const stationed = makeWorld(12, 30, 30);
    for (let frame = 0; frame < 20; frame += 1) stationed.world.update(0.05, camera);
    expect(stationed.critter.mobile.goal).toBe(12);
    expect(stationed.critter.mobile.projectileSpeed).toBe(6);

    const rangedHold = makeWorld(9, 30, 30);
    const nearCamera = new THREE.PerspectiveCamera();
    nearCamera.position.set(32.1, 20 / 32, -30.5);
    const holdPosition = rangedHold.root.position.clone();
    for (let frame = 0; frame < 20; frame += 1) rangedHold.world.update(0.05, nearCamera);
    expect(rangedHold.root.position).toEqual(holdPosition);
    expect(rangedHold.critter.mobile.projectileSpeed).toBe(4);
  });

  it("uses the goal-8 integer tile-square travel boundary", () => {
    expect(sourceCritterOutsideTravelRange(30, 30, 33, 34, 5)).toBe(false);
    expect(sourceCritterOutsideTravelRange(30, 30, 34, 34, 5)).toBe(true);
    expect(sourceCritterOutsideTravelRange(30, 30, 30, 30, 0)).toBe(false);
  });

  it("moves fine-heading projectiles along the source heading-zero positive-Y axis", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) {
      tile.type = TileType.Open;
      tile.floorHeight = 0;
    }
    level.objects = [];
    const sounds: number[] = [];
    const world = new WorldObjects(level, assets, {
      damagePlayer: () => undefined,
      playSoundAt: (soundId) => { sounds.push(soundId); },
    });
    const projectile = world.launchProjectile({
      itemId: 0x11,
      tileX: 30,
      tileY: 30,
      offsetX: 3,
      offsetY: 3,
      height: 0,
      heading: 0,
      force: 0,
      sourceMotionType: 24,
    })!;
    const root = world.group.children.find((child) => child.userData.object === projectile)!;
    const initialX = root.position.x;
    const initialMapY = -root.position.z;
    world.update(0.05);
    expect(root.position.x).toBeCloseTo(initialX);
    expect(-root.position.z - initialMapY).toBeCloseTo(sourceProjectileSpeedTilesPerSecond(24) * 0.05);
    expect(projectile.x).toBe(3);
    expect(sounds).toEqual([10]);
  });

  it("launches arrow traps with the source motion byte and positive packed pitch", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) {
      tile.type = TileType.Open;
      tile.floorHeight = 0;
    }
    level.objects = [];
    const world = new WorldObjects(level, assets);
    const projectile = world.launchProjectile({
      itemId: 0x11,
      tileX: 30,
      tileY: 30,
      offsetX: 3,
      offsetY: 3,
      height: 0,
      heading: 1 / 16,
      force: 0,
      sourceMotionType: 0x14,
      sourcePitch: 2,
    })!;
    const root = world.group.children.find((child) => child.userData.object === projectile)!;
    const initial = root.position.clone();
    expect(initial.x).toBeCloseTo(30 + 3 / 8 + 15 / 256);
    expect(-initial.z).toBeCloseTo(30 + 3 / 8 + 15 / 256);
    world.update(0.05);
    const speed = sourceProjectileSpeedTilesPerSecond(0x14);

    expect(root.position.y - initial.y).toBeCloseTo(0.5 * 0.05);
    expect(new THREE.Vector2(
      root.position.x - initial.x,
      root.position.z - initial.z,
    ).length()).toBeCloseTo(speed * 0.05);
  });

  it("halts a moving missile on ordinary COMOBJ collision volumes", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) {
      tile.type = TileType.Open;
      tile.floorHeight = 0;
    }
    const target = {
      ...level.objects.find((object) => object.itemId === 0x160)!,
      tileX: 30,
      tileY: 31,
      x: 3,
      y: 3,
      z: 0,
      next: 0,
      hidden: false,
    };
    level.objects = [target];
    const world = new WorldObjects(level, assets);
    expect(world.launchProjectile({
      itemId: 0x11,
      tileX: 30,
      tileY: 30,
      offsetX: 3,
      offsetY: 3,
      height: 0,
      heading: 0,
      force: 0,
    })).toBeDefined();
    for (let frame = 0; frame < 20 && world.projectileCount > 0; frame += 1) world.update(0.05);
    expect(world.projectileCount).toBe(0);
  });

  it("suppresses source critter magic on a no-magic tile without stalling pursuit", () => {
    const level = parseLevel(archive, 0);
    for (const tile of level.tiles) {
      tile.type = TileType.Open;
      tile.floorHeight = 0;
      tile.isWater = false;
      tile.isLava = false;
      tile.magicDisabled = false;
    }
    const template = level.objects.find((object) => object.mobile)!;
    const caster = {
      ...template,
      listIndex: -94,
      itemId: 0x45,
      tileX: 30,
      tileY: 30,
      x: 3,
      y: 3,
      z: 0,
      hidden: false,
      mobile: {
        ...template.mobile!,
        hitPoints: 20,
        goal: 5,
        goalTarget: 1,
        attitude: 0,
        targetX: 33,
        targetY: 30,
        homeX: 30,
        homeY: 30,
      },
    };
    level.objects = [caster];
    level.tiles[30 * 64 + 30]!.magicDisabled = true;
    const animations: Array<number[] | undefined> = [];
    animations[0x24] = [0];
    const critterTextures = new Map(assets.critterTextures);
    critterTextures.set(0x45 - 0x40, {
      animations,
      frames: [{
        texture: new THREE.DataTexture(),
        width: 16,
        height: 16,
        hotspotX: 8,
        hotspotY: 16,
      }],
    });
    const world = new WorldObjects(level, { ...assets, critterTextures }, { damagePlayer: () => undefined });
    const root = world.group.children.find((child) => child.userData.object === caster)!;
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(33.5, 20 / 32, -30.5);
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      for (let frame = 0; frame < 20; frame += 1) world.update(0.05, camera);
    } finally {
      random.mockRestore();
    }
    expect(world.projectileCount).toBe(0);
    expect(root.position.x).toBeGreaterThan(30.5);
  });
});
