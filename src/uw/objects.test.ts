import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { critterPageBase, parseCritterAssociations, parseCritterPages } from "./critters";
import { parseLevel } from "./formats";
import { parseObjectProperties } from "./game-data";
import { WorldObjects, critterAttackKind, hasTileLineOfSight, type WorldObjectAssets } from "./objects";

function repeatedTextures(length: number): THREE.Texture[] {
  const texture = new THREE.Texture();
  return Array.from({ length }, () => texture);
}

describe("category-specific world objects", () => {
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
    specificObjectProperties: parseObjectProperties(
      new Uint8Array(readFileSync("original/UW/DATA/OBJECTS.DAT")),
    ),
  };

  it("selects source ranged and spell-capable critter attacks", () => {
    expect(critterAttackKind(0x46, [0, 0, 0])).toBe("ranged");
    expect(critterAttackKind(0x45, [49, 49, -1])).toBe("magic");
    expect(critterAttackKind(0x60, [-1, -1, 8])).toBe("magic");
    expect(critterAttackKind(0x40, [0, 0, 0])).toBe("melee");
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

  it("builds every level-one door and changes collision as a door opens", () => {
    const level = parseLevel(archive, 0);
    const world = new WorldObjects(level, assets);
    expect(world.doorCount).toBe(33);

    const floorHeight = 80 / 32;
    expect(world.canOccupy(22.3, 5.5, floorHeight, 0.2)).toBe(false);

    const camera = new THREE.PerspectiveCamera(90, 172 / 112, 0.015, 9);
    camera.position.set(21.25, floorHeight + 20 / 32, -5.5);
    camera.rotation.order = "YXZ";
    camera.rotation.set(0, -Math.PI / 2, 0);
    expect(world.interact(camera)?.listIndex).toBe(1012);
    for (let frame = 0; frame < 30; frame += 1) world.update(0.05);
    expect(world.canOccupy(22.5, 5.5, floorHeight, 0.2)).toBe(true);
  });

  it("removes carried objects and drops them into the current level", () => {
    const firstLevel = parseLevel(archive, 0);
    const firstWorld = new WorldObjects(firstLevel, assets);
    const sack = firstLevel.objectTable[942]!;
    expect(sack.itemId).toBe(0x80);
    expect(firstWorld.removeFromWorld(sack)).toBe(true);

    const secondLevel = parseLevel(archive, 1);
    const secondWorld = new WorldObjects(secondLevel, assets);
    const camera = new THREE.PerspectiveCamera(90, 172 / 112, 0.015, 9);
    camera.position.set(35.5, 3, -20.2);
    camera.rotation.order = "YXZ";
    camera.rotation.set(0, 0, 0);
    expect(secondWorld.dropObject(camera, sack)).toBe(true);
    expect(sack.tileX).toBe(35);
    expect(sack.tileY).toBe(20);
    expect(sack.next).toBe(0);
  });

  it("launches source item projectiles and removes them after flight", () => {
    const level = parseLevel(archive, 0);
    const world = new WorldObjects(level, assets);
    const initialRoots = world.group.children.length;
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
    expect(world.group.children.length).toBe(initialRoots + 1);
    for (let frame = 0; frame < 100; frame += 1) world.update(0.05);
    expect(world.group.children.length).toBe(initialRoots);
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
    const world = new WorldObjects(level, { ...assets, critterTextures }, {
      damagePlayer: (damage, poisonDamage, equipmentDamage) => damageEvents.push({ damage, poisonDamage, equipmentDamage }),
      playerDefense: () => -100,
      critterKilled: (experience) => experienceEvents.push(experience),
    });
    const roots = world.group.children.filter((root) => root.userData.object === critter);
    const camera = new THREE.PerspectiveCamera();
    camera.position.copy(roots[0]!.position);
    camera.position.x += 0.2;
    for (let frame = 0; frame < 5; frame += 1) world.update(0.2, camera);
    expect(damageEvents.length).toBeGreaterThan(0);
    expect(damageEvents[0]!.damage).toBeGreaterThanOrEqual(2);
    const initialCount = world.critterCount;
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
    expect(world.critterCount).toBe(initialCount - 1);
    expect(roots.some((root) => root.visible)).toBe(true);
    world.update(0.9, camera);
    expect(roots.every((root) => !root.visible)).toBe(true);
  });
});
