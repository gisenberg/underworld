import { readFileSync } from "node:fs";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  allocateLevelObjectIndex,
  parseLevel,
  parseTerrainTypes,
  registerLevelObject,
} from "./formats";
import {
  cryptUw1PlayerDat,
  decodeUw1BGlobals,
  decodeUw1BGlobalsLayout,
  decodeUw1DosSaveBundle,
  decodeUw1DosSaveZip,
  decodeUw1PlayerDat,
  encodeUw1BGlobals,
  encodeUw1DosSaveBundle,
  encodeUw1DosSaveZip,
  encodeUw1LevelArchive,
  encodeUw1PlayerDat,
  nativeSaveStorageKey,
  restoreLevel,
  saveStorageKey,
  snapshotLevel,
  type BrowserSaveGame,
} from "./save-game";
import { sourceGameClockFromElapsedSeconds } from "./player";

describe("browser save state", () => {
  it("maps the four original save slots to stable browser keys", () => {
    expect([1, 2, 3, 4].map(saveStorageKey)).toEqual([
      "ultima-underworld-save-1",
      "ultima-underworld-save-2",
      "ultima-underworld-save-3",
      "ultima-underworld-save-4",
    ]);
    expect(() => saveStorageKey(0)).toThrow(RangeError);
    expect(nativeSaveStorageKey(4)).toBe("ultima-underworld-native-save-4");
    expect(() => nativeSaveStorageKey(5)).toThrow(RangeError);
  });

  it("reproduces the native UW1 PLAYER.DAT XOR stream and is its own inverse", () => {
    const decoded = new Uint8Array(312 + 16 * 8);
    decoded[0] = 0x10;
    decoded[211] = 0xa5;
    decoded[311] = 0x5a;
    decoded[312] = 0xc3;
    const encoded = cryptUw1PlayerDat(decoded);
    expect(encoded[0]).toBe(0x10);
    expect(encoded[1]).toBe(0x13);
    expect(encoded[80]).toBe(0x00);
    expect(encoded[81]).toBe(0x13);
    expect(encoded[160]).toBe(0x00);
    expect(encoded[161]).toBe(0x13);
    expect(encoded[210]).toBe(0xa6);
    expect(encoded[211]).toBe(0xa5);
    expect(encoded[311]).toBe(0x5a);
    expect(encoded[312]).toBe(0xc3);
    expect(cryptUw1PlayerDat(encoded)).toEqual(decoded);
    expect(() => cryptUw1PlayerDat(new Uint8Array(210))).toThrow(RangeError);
  });

  it("round-trips native UW1 player fields, slot links, and eight-byte inventory records", () => {
    const blank = new Uint8Array(0x138);
    blank[0] = 0x6d;
    blank[211] = 1;
    const save = decodeUw1PlayerDat(cryptUw1PlayerDat(blank));
    Object.assign(save, {
      name: "Ayla",
      strength: 24,
      dexterity: 19,
      intelligence: 27,
      skills: Array.from({ length: 20 }, (_value, index) => index + 1),
      vitality: 71,
      maximumVitality: 85,
      mana: 38,
      maximumMana: 52,
      foodLevel: 192,
      foodHealthBonus: 83,
      fatigue: 64,
      level: 7,
      activeSpellEffects: [
        { effectId: 0xb2, stability: 33 },
        { effectId: 0x4f, stability: 91 },
      ],
      knownRunes: Array.from({ length: 24 }, (_value, index) => index % 3 === 0),
      activeRunes: [0, 12, -1],
      maximumCarryWeightTenths: 427,
      experience: 0x89abcdef,
      trainingPoints: 9,
      xPosition: 0x1234,
      yPosition: 0x4567,
      zPosition: 0x0189,
      heading: 0xc947,
      dungeonLevel: 5,
      silverTreeLevel: 4,
      moonstoneLevel: 7,
      incenseCounter: 2,
      poisonStrength: 11,
      orbDestroyed: true,
      cupFound: true,
      armageddon: true,
      intoxication: 37,
      hallucinationStability: 3,
      garamonBuried: true,
      rightHanded: false,
      gender: 1,
      appearance: 4,
      classIndex: 6,
      questFlags: Array.from({ length: 39 }, (_value, index) => index < 32 ? index % 2 : index),
      variables: Array.from({ length: 64 }, (_value, index) => 255 - index),
      trueMaximumMana: 61,
      difficulty: 1,
      soundEnabled: true,
      musicEnabled: false,
      detailLevel: 3,
      gameClock: 0xfedcba98,
    });
    save.inventory.push(
      {
        listIndex: 1,
        itemId: 0x81,
        flags: 5,
        enchanted: true,
        doorDirection: false,
        hidden: false,
        quantityFlag: false,
        tileX: -1,
        tileY: -1,
        x: 2,
        y: 6,
        z: 55,
        heading: 7,
        next: 2,
        quality: 43,
        owner: 17,
        specialLink: 2,
      },
      {
        listIndex: 2,
        itemId: 0xa0,
        flags: 3,
        enchanted: false,
        doorDirection: true,
        hidden: true,
        quantityFlag: true,
        tileX: -1,
        tileY: -1,
        x: 7,
        y: 1,
        z: 99,
        heading: 2,
        next: 0,
        quality: 12,
        owner: 9,
        specialLink: 37,
      },
    );
    save.inventorySlots.rightHand = 1;
    save.inventorySlots.backpack0 = 2;
    save.heldObject = {
      ...save.inventory[0]!,
      listIndex: 0,
      itemId: 0x82,
      next: 0,
    };

    const encoded = encodeUw1PlayerDat(save);
    const restored = decodeUw1PlayerDat(encoded);
    expect(restored).toMatchObject({
      xorKey: 0x6d,
      name: "Ayla",
      strength: 24,
      dexterity: 19,
      intelligence: 27,
      vitality: 71,
      maximumVitality: 85,
      mana: 38,
      maximumMana: 52,
      foodHealthBonus: 83,
      level: 7,
      maximumCarryWeightTenths: 427,
      experience: 0x89abcdef,
      xPosition: 0x1234,
      yPosition: 0x4567,
      zPosition: 0x0189,
      heading: 0xc947,
      dungeonLevel: 5,
      silverTreeLevel: 4,
      moonstoneLevel: 7,
      poisonStrength: 11,
      intoxication: 37,
      hallucinationStability: 3,
      garamonBuried: true,
      armageddon: true,
      classIndex: 6,
      gameClock: 0xfedcba98,
    });
    expect(restored.skills).toEqual(save.skills);
    expect(restored.activeSpellEffects).toEqual(save.activeSpellEffects);
    expect(restored.knownRunes).toEqual(save.knownRunes);
    expect(restored.activeRunes).toEqual(save.activeRunes);
    expect(restored.questFlags).toEqual(save.questFlags);
    expect(restored.variables).toEqual(save.variables);
    expect(restored.inventorySlots.rightHand).toBe(1);
    expect(restored.inventorySlots.backpack0).toBe(2);
    expect(restored.inventory).toEqual(save.inventory);
    expect(restored.heldObject).toEqual(save.heldObject);
    expect(encodeUw1PlayerDat(restored)).toEqual(encoded);
  });

  it("preserves the complete native fixed header before the first inventory record", () => {
    const blank = new Uint8Array(0x138);
    blank[0] = 0x6d;
    blank[211] = 1;
    const save = decodeUw1PlayerDat(cryptUw1PlayerDat(blank));

    const encoded = encodeUw1PlayerDat(save);
    const restored = decodeUw1PlayerDat(encoded);
    expect(encoded).toHaveLength(312);
    expect(restored.decodedHeader.slice(0x130, 0x138)).toEqual(new Uint8Array(8));
    expect(restored.inventory).toEqual([]);
  });

  it("encodes every BABGLOBS slot as signed persistent BGLOBALS memory", () => {
    const layout = decodeUw1BGlobalsLayout(
      new Uint8Array(readFileSync("original/UW/DATA/BABGLOBS.DAT")),
    );
    expect(layout).toHaveLength(97);
    expect(layout[0]).toEqual({ slot: 1, size: 34 });
    const globals = new Map<number, number[]>([
      [1, [12, -1, -32768, 32767]],
      [314, [55]],
    ]);
    const encoded = encodeUw1BGlobals(globals, layout);
    const restored = decodeUw1BGlobals(encoded);
    expect(restored.size).toBe(layout.length);
    expect(restored.get(1)?.slice(0, 6)).toEqual([12, -1, -32768, 32767, 0, 0]);
    expect(restored.get(314)?.[0]).toBe(55);
    expect(() => decodeUw1BGlobals(encoded.slice(0, -1))).toThrow(RangeError);
  });

  it("writes mutable UW1 LEV.ARK maps, object records, automaps, and notes", () => {
    const levArk = new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK"));
    const terrain = parseTerrainTypes(new Uint8Array(readFileSync("original/UW/DATA/TERRAIN.DAT")));
    const level = parseLevel(levArk, 0, terrain);
    level.tiles[0x321]!.floorHeight = 72;
    level.tiles[0x321]!.magicDisabled = true;
    const object = level.objects[0]!;
    object.quality = 17;
    if (object.mobile) {
      object.mobile.hitPoints = 93;
      object.mobile.goal = 6;
      object.mobile.attitude = 2;
    }
    level.automap[42] = 0x41;
    level.mapNotes.push({ text: "Silver Tree", x: 91, y: 37 });

    const encoded = encodeUw1LevelArchive(levArk, [level]);
    const restored = parseLevel(encoded, 0, terrain);
    expect(restored.tiles[0x321]).toMatchObject({ floorHeight: 72, magicDisabled: true });
    expect(restored.objectTable[object.listIndex]?.quality).toBe(17);
    if (object.mobile) {
      expect(restored.objectTable[object.listIndex]?.mobile).toMatchObject({
        hitPoints: 93,
        goal: 6,
        attitude: 2,
      });
    }
    expect(restored.automap[42]).toBe(0x41);
    expect(restored.mapNotes).toEqual([{ text: "Silver Tree", x: 91, y: 37 }]);
    expect(parseLevel(encoded, 1, terrain).tiles).toEqual(parseLevel(levArk, 1, terrain).tiles);
    expect(encodeUw1LevelArchive(encoded, [restored])).toEqual(encoded);
  });

  it("builds the four executable-compatible UW1 save-directory files from a browser save", () => {
    const levArk = new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK"));
    const level = parseLevel(levArk, 0);
    level.automap[77] = 0x31;
    const inventoryObjects = [
      { ...level.objectTable[0x101]!, listIndex: 0x101, itemId: 1, tileX: -1, tileY: -1 },
      { ...level.objectTable[0x102]!, listIndex: 0x102, itemId: 0x80, tileX: -1, tileY: -1 },
      { ...level.objectTable[0x103]!, listIndex: 0x103, itemId: 0xa0, tileX: -1, tileY: -1 },
    ];
    const browserSave: BrowserSaveGame = {
      version: 1,
      currentLevel: 0,
      player: {
        worldX: 39.5,
        mapY: 40.25,
        height: 1.25,
        yaw: -Math.PI / 2,
        pitch: 0,
        vitality: 63,
        maximumVitality: 70,
        mana: 21,
        maximumMana: 44,
        skills: Array.from({ length: 20 }, (_value, index) => index),
        level: 3,
        experience: 12345,
        trainingPoints: 2,
        poisoned: true,
        poisonStrength: 4,
        foodLevel: 155,
        fatigue: 52,
        intoxication: 6,
        elapsedGameSeconds: 70000,
        spellEffects: [["speed", 80]],
        name: "Nystul",
        classIndex: 2,
        gender: 1,
        handedness: 0,
        appearance: 3,
        difficulty: 1,
        strength: 18,
        dexterity: 21,
        intelligence: 25,
      },
      interaction: {
        inventory: {
          objects: inventoryObjects,
          backpack: [1, null, null, null, null, null, null, null],
          equipment: { rightHand: 0 },
          held: null,
          contents: [[1, [2]]],
          openContainers: [],
          scrollOffset: 0,
        },
        knownRunes: Array.from({ length: 24 }, (_value, index) => index < 5),
        activeRunes: [0, 1, 2],
        activeSpellEffects: [["speed", 40], ["speed", 80], ["luck", 21]],
        panelMode: "inventory",
        musicEnabled: true,
        soundEnabled: false,
        detailLevel: 3,
        conversationGlobals: [[1, [7, -1]]],
        questFlags: Array.from({ length: 256 }, (_value, index) => index === 12 ? 1 : 0),
        trapFlags: new Array(512).fill(0),
        incenseCounter: 2,
        gotCupOfWonder: true,
        silverTreeLevel: 4,
        moonstoneLevel: 2,
        garamonBuried: true,
        tybalOrbDestroyed: true,
        armageddon: true,
      },
      activationVariables: Array.from({ length: 512 }, (_value, index) => index & 0x3f),
      activationBitVariables: [],
      levels: [snapshotLevel(level, [])],
    };
    const bundle = encodeUw1DosSaveBundle(
      browserSave,
      "The Abyss",
      levArk,
      new Uint8Array(readFileSync("original/UW/DATA/BABGLOBS.DAT")),
      0x42,
    );
    expect(String.fromCharCode(...bundle.desc)).toBe("The Abyss");
    const playerDat = decodeUw1PlayerDat(bundle.playerDat);
    expect(playerDat.gameClock).toBe(sourceGameClockFromElapsedSeconds(70000));
    expect(playerDat).toMatchObject({
      xorKey: 0x42,
      name: "Nystul",
      xPosition: 39.5 * 256,
      yPosition: 40.25 * 256,
      zPosition: 1.25 * 256,
      heading: 0x4000,
      dungeonLevel: 0,
      relatedMotionState: 8,
      lastDamagedNpcType: 0xff,
      poisonStrength: 4,
      cupFound: true,
      orbDestroyed: true,
      armageddon: true,
      garamonBuried: true,
    });
    expect(playerDat.activeSpellEffects).toEqual([
      { effectId: 0xb2, stability: 2 },
      { effectId: 0xb2, stability: 4 },
      { effectId: 0x31, stability: 1 },
    ]);
    expect(playerDat.inventory).toHaveLength(3);
    expect(playerDat.heldObject).toBeUndefined();
    expect(playerDat.inventorySlots.rightHand).toBe(1);
    expect(playerDat.inventorySlots.backpack0).toBe(2);
    const decodedPlayerDat = cryptUw1PlayerDat(bundle.playerDat);
    expect(decodedPlayerDat[75]).toBe(3 << 2);
    expect(decodedPlayerDat[211]).toBe(4);
    expect(decodedPlayerDat[212]).toBe(0);
    expect(playerDat.inventory.map((object) => ({
      itemId: object.itemId,
      next: object.next,
      specialLink: object.specialLink,
    }))).toEqual([
      { itemId: 1, next: 2, specialLink: 0 },
      { itemId: 0x80, next: 0, specialLink: 3 },
      { itemId: 0xa0, next: 0, specialLink: 0 },
    ]);
    expect([...playerDat.decodedHeader.slice(0xd5, 0xf0)]).toEqual([
      0x7f, 0x20, 0x28, 0x89, 0x00, 0x00, 0x40, 0x00, 0x3f,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x2c, 0x80, 0x9e, 0x00, 0x00, 0xfd,
    ]);
    expect(decodeUw1BGlobals(bundle.bGlobalsDat).get(1)?.slice(0, 2)).toEqual([7, -1]);
    const nativeLevel = parseLevel(bundle.levArk, 0);
    expect(nativeLevel.automap[77]).toBe(0x31);
    expect(nativeLevel.objectTable[1]).toMatchObject({
      itemId: 0x3f,
      flags: 0,
      enchanted: false,
      doorDirection: true,
      x: 4,
      y: 2,
      z: 40,
      heading: 2,
      next: 0,
      mobile: {
        hitPoints: 63,
        animation: 0x2c,
        homeX: 39,
        homeY: 40,
        whoAmI: 0xfd,
      },
    });
    expect(nativeLevel.tiles.every((tile) => tile.objectList !== 1)).toBe(true);
    const archiveView = new DataView(
      bundle.levArk.buffer,
      bundle.levArk.byteOffset,
      bundle.levArk.byteLength,
    );
    const levelZeroOffset = archiveView.getUint32(2, true);
    const levelPlayerOffset = levelZeroOffset + 0x4000 + 27;
    expect([...bundle.levArk.slice(levelPlayerOffset, levelPlayerOffset + 27)]).toEqual([
      0x3f,
      ...playerDat.decodedHeader.slice(0xd6, 0xdb),
      0x00,
      0x00,
      ...playerDat.decodedHeader.slice(0xdd, 0xf0),
    ]);
    const restored = decodeUw1DosSaveBundle(bundle);
    expect(restored).toMatchObject({
      version: 1,
      currentLevel: 0,
      player: {
        worldX: 39.5,
        mapY: 40.25,
        height: 1.25,
        yaw: -Math.PI / 2,
        vitality: 63,
        maximumVitality: 70,
        mana: 21,
        maximumMana: 44,
        poisonStrength: 4,
        elapsedGameSeconds: 70000,
        name: "Nystul",
        classIndex: 2,
        gender: 1,
        handedness: 0,
        appearance: 3,
        difficulty: 1,
      },
      interaction: {
        activeRunes: [0, 1, 2],
        activeSpellEffects: [["speed", 42], ["speed", 84], ["luck", 21]],
        conversationGlobals: expect.arrayContaining([[1, expect.arrayContaining([7, -1])]]),
        musicEnabled: true,
        soundEnabled: false,
        detailLevel: 3,
        incenseCounter: 2,
        gotCupOfWonder: true,
        silverTreeLevel: 4,
        moonstoneLevel: 2,
        garamonBuried: true,
        tybalOrbDestroyed: true,
        armageddon: true,
      },
    });
    expect(restored.player.skills).toEqual(browserSave.player.skills);
    expect(restored.player.spellEffects).toEqual([["speed", 42], ["speed", 84], ["luck", 21]]);
    expect(restored.interaction.knownRunes).toEqual(browserSave.interaction.knownRunes);
    expect(restored.interaction.questFlags[12]).toBe(1);
    expect(restored.activationVariables.slice(0, 64)).toEqual(browserSave.activationVariables.slice(0, 64));
    expect(restored.activationVariables).toHaveLength(256);
    expect(restored.interaction.inventory).toMatchObject({
      backpack: [1, null, null, null, null, null, null, null],
      equipment: { rightHand: 0 },
      held: null,
      contents: [[1, [2]]],
    });
    expect(restored.interaction.inventory.objects.map((object) => object.itemId)).toEqual([1, 0x80, 0xa0]);
    expect(restored.levels).toHaveLength(9);
    expect(restored.levels[0]!.automap[77]).toBe(0x31);

    const heldInventorySave = structuredClone(browserSave);
    heldInventorySave.interaction.inventory.objects.push({
      ...level.objectTable[0x104]!,
      listIndex: 0x104,
      itemId: 0x81,
      tileX: -1,
      tileY: -1,
    });
    heldInventorySave.interaction.inventory.held = 3;
    expect(() => encodeUw1DosSaveBundle(
      heldInventorySave,
      "Held object",
      levArk,
      new Uint8Array(readFileSync("original/UW/DATA/BABGLOBS.DAT")),
    )).toThrow("cannot preserve an object held by the cursor");

    const emptyInventorySave = structuredClone(browserSave);
    emptyInventorySave.interaction.inventory = {
      objects: [],
      backpack: [null, null, null, null, null, null, null, null],
      equipment: {},
      held: null,
      contents: [],
      openContainers: [],
      scrollOffset: 0,
    };
    const emptyInventoryBundle = encodeUw1DosSaveBundle(
      emptyInventorySave,
      "Empty inventory",
      levArk,
      new Uint8Array(readFileSync("original/UW/DATA/BABGLOBS.DAT")),
    );
    expect(emptyInventoryBundle.playerDat).toHaveLength(312);
    expect(decodeUw1DosSaveBundle(emptyInventoryBundle).interaction.inventory.objects).toEqual([]);

    const zip = encodeUw1DosSaveZip(bundle, 3);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint32(zip.length - 22, true)).toBe(0x06054b50);
    expect(new TextDecoder().decode(zip)).toContain("SAVE3/PLAYER.DAT");
    expect(new TextDecoder().decode(zip)).toContain("SAVE3/BGLOBALS.DAT");
    expect(decodeUw1DosSaveZip(zip)).toEqual({ slot: 3, bundle });
    const compressedZip = zipSync({
      "backup/SAVE2/DESC": bundle.desc,
      "backup/SAVE2/PLAYER.DAT": bundle.playerDat,
      "backup/SAVE2/BGLOBALS.DAT": bundle.bGlobalsDat,
      "backup/SAVE2/LEV.ARK": bundle.levArk,
    });
    expect(decodeUw1DosSaveZip(compressedZip)).toEqual({ slot: 2, bundle });
    expect(() => decodeUw1DosSaveZip(zipSync({ "SAVE1/DESC": bundle.desc }))).toThrow(/complete/);
  });

  it("round-trips mutable level, object, automap, and note state", () => {
    const terrain = parseTerrainTypes(new Uint8Array(readFileSync("original/UW/DATA/TERRAIN.DAT")));
    const level = parseLevel(new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")), 0, terrain);
    level.tiles[0]!.floorHeight = 88;
    level.objects[0]!.quality = 7;
    level.objectTable[543]!.quality = 19;
    level.automap[42] = 3;
    level.mapNotes.push({ text: "saved", x: 10, y: 20 });
    const dynamicIndex = allocateLevelObjectIndex(level, false)!;
    const dynamicObject = { ...level.objectTable[dynamicIndex]!, listIndex: dynamicIndex, itemId: 0xb0 };
    registerLevelObject(level, dynamicObject, true);
    const snapshot = snapshotLevel(level, [level.objects[0]!.listIndex]);
    const restored = parseLevel(new Uint8Array(readFileSync("original/UW/DATA/LEV.ARK")), 0, terrain);
    restoreLevel(restored, snapshot);
    expect(restored.tiles[0]!.floorHeight).toBe(88);
    expect(restored.objects[0]!.quality).toBe(7);
    expect(restored.objectTable[restored.objects[0]!.listIndex]).toBe(restored.objects[0]);
    expect(restored.objectTable[543]!.quality).toBe(19);
    expect(restored.objectTable[dynamicIndex]?.itemId).toBe(0xb0);
    expect(restored.freeStaticObjectIndices).toEqual(level.freeStaticObjectIndices);
    expect(allocateLevelObjectIndex(restored, false)).not.toBe(dynamicIndex);
    expect(restored.automap[42]).toBe(3);
    expect(restored.mapNotes[0]?.text).toBe("saved");
  });
});
