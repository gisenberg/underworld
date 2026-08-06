import * as THREE from "three";
import {
  critterPageBase,
  parseCritterAssociations,
  parseCritterPages,
  type DecodedCritter,
} from "./critters";
import {
  expandIndexedPixels,
  parseGraphicArchive,
  parseLevel,
  parsePanelArchive,
  parsePalette,
  parseTerrainTypes,
  parseTextureArchive,
  parseWeaponGraphicArchive,
  type GraphicFrame,
  type Level,
  type TextureArchive,
} from "./formats";
import {
  parseCommonObjectProperties,
  parseConversationArchive,
  parseGameStrings,
  parseItemCombinationRules,
  parseObjectProperties,
  type CommonObjectProperty,
  type ConversationRecord,
  type GameStrings,
  type ItemCombinationRule,
  type ObjectProperties,
} from "./game-data";
import { parseBuiltInModels, type BuiltInModel } from "./models";
import { parseBitmapFont, type BitmapFont } from "./bitmap-font";
import { TextureAnimation } from "./texture-animation";
import {
  attachSourceReducedPaletteIndices,
  attachSourcePaletteIndices,
  parsePaletteLighting,
  type PaletteLightingData,
} from "./lighting";

export interface GameAssets {
  level: Level;
  wallTextures: THREE.DataTexture[];
  floorTextures: THREE.DataTexture[];
  objectTextures: Array<THREE.DataTexture | null>;
  objectFrames: Array<GraphicFrame | null>;
  animoTextures: Array<THREE.DataTexture | null>;
  animoFrames: Array<GraphicFrame | null>;
  actionFrames: Array<GraphicFrame | null>;
  optionFrames: Array<GraphicFrame | null>;
  buttonFrames: Array<GraphicFrame | null>;
  inventoryFrames: Array<GraphicFrame | null>;
  armourFrames: Array<GraphicFrame | null>;
  femaleArmourFrames: Array<GraphicFrame | null>;
  bodyFrames: Array<GraphicFrame | null>;
  flaskFrames: Array<GraphicFrame | null>;
  compassFrames: Array<GraphicFrame | null>;
  powerFrames: Array<GraphicFrame | null>;
  spellFrames: Array<GraphicFrame | null>;
  cursorFrames: Array<GraphicFrame | null>;
  panelFrames: GraphicFrame[];
  chainFrames: Array<GraphicFrame | null>;
  conversationFrames: Array<GraphicFrame | null>;
  characterHeadFrames: Array<GraphicFrame | null>;
  genericHeadFrames: Array<GraphicFrame | null>;
  playerHeadFrames: Array<GraphicFrame | null>;
  weaponFrames: GraphicFrame[];
  doorTextures: Array<THREE.DataTexture | null>;
  decalTextures: Array<THREE.DataTexture | null>;
  modelTextures: Array<THREE.DataTexture | null>;
  critterTextures: Map<number, CritterTextures>;
  builtInModels: BuiltInModel[];
  palette: Uint8Array;
  palettes: Uint8Array[];
  hudPixels: Uint8ClampedArray;
  strings: GameStrings;
  objectProperties: CommonObjectProperty[];
  specificObjectProperties: ObjectProperties;
  itemCombinationRules: ItemCombinationRule[];
  conversations: Array<ConversationRecord | undefined>;
  messageFont: BitmapFont;
  statsFont: BitmapFont;
  textureAnimation: TextureAnimation;
  automapBackground: Uint8Array;
  mapPalette: Uint8Array;
  mapFont: BitmapFont;
  mapNoteFont: BitmapFont;
  lighting: PaletteLightingData;
}

export interface CritterTextureFrame {
  texture: THREE.DataTexture;
  width: number;
  height: number;
  hotspotX: number;
  hotspotY: number;
}

export interface CritterTextures {
  frames: CritterTextureFrame[];
  animations: Array<number[] | undefined>;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/**
 * Fetches a game asset, retrying transient failures. The boot loads dozens of
 * files through Promise.all, so without retries a single hosting hiccup - a
 * 503 from the Pages CDN, a dropped connection - fails the whole game.
 */
export async function loadBytes(path: string): Promise<Uint8Array> {
  const assetUrl = `${import.meta.env.BASE_URL}${path.replace(/^\/+/, "")}`;
  const attempts = 4;
  let lastError = new Error(`Could not load ${assetUrl}`);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) {
      const backoff = 250 * 2 ** (attempt - 1) + Math.random() * 250;
      await new Promise((resolve) => setTimeout(resolve, backoff));
    }
    let response: Response;
    try {
      response = await fetch(assetUrl);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      continue;
    }
    if (response.ok) return new Uint8Array(await response.arrayBuffer());
    lastError = new Error(`Could not load ${assetUrl}: HTTP ${response.status}`);
    if (!TRANSIENT_HTTP_STATUSES.has(response.status)) break;
  }
  throw lastError;
}

function createTextures(
  archive: TextureArchive,
  palette: Uint8Array,
  textureAnimation?: TextureAnimation,
  animations: ReadonlyMap<number, { paletteStart: number; frameCount: number; forward: boolean }> = new Map(),
): THREE.DataTexture[] {
  return archive.textures.map((indices, index) => {
    const pixels = expandIndexedPixels(indices, palette);
    const texture = new THREE.DataTexture(
      pixels,
      archive.resolution,
      archive.resolution,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.generateMipmaps = false;
    texture.flipY = true;
    texture.needsUpdate = true;
    attachSourcePaletteIndices(texture, indices, archive.resolution, archive.resolution);
    const animation = animations.get(index);
    if (textureAnimation && animation) {
      textureAnimation.add(
        texture,
        indices,
        palette,
        animation.paletteStart,
        animation.frameCount,
        animation.forward,
      );
    }
    return texture;
  });
}

function createGraphicTextures(
  archiveBytes: Uint8Array,
  auxiliaryPalettes: Uint8Array,
  palette: Uint8Array,
): Array<THREE.DataTexture | null> {
  return parseGraphicArchive(archiveBytes, auxiliaryPalettes).map((frame) => {
    if (!frame) return null;
    const texture = new THREE.DataTexture(
      expandIndexedPixels(frame.pixels, palette),
      frame.width,
      frame.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    texture.flipY = true;
    texture.needsUpdate = true;
    attachSourcePaletteIndices(texture, frame.pixels, frame.width, frame.height);
    return texture;
  });
}

function createFrameTextures(
  frames: Array<GraphicFrame | null>,
  palette: Uint8Array,
): Array<THREE.DataTexture | null> {
  return frames.map((frame) => {
    if (!frame) return null;
    const texture = new THREE.DataTexture(
      expandIndexedPixels(frame.pixels, palette),
      frame.width,
      frame.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    texture.flipY = true;
    texture.needsUpdate = true;
    attachSourcePaletteIndices(texture, frame.pixels, frame.width, frame.height);
    return texture;
  });
}

function createCritterTextures(critter: DecodedCritter, palette: Uint8Array): CritterTextures {
  return {
    animations: critter.animations,
    frames: critter.frames.map((frame) => {
      const texture = new THREE.DataTexture(
        expandIndexedPixels(frame.pixels, palette),
        frame.width,
        frame.height,
        THREE.RGBAFormat,
        THREE.UnsignedByteType,
      );
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.generateMipmaps = false;
      texture.flipY = true;
      texture.needsUpdate = true;
      attachSourcePaletteIndices(texture, frame.pixels, frame.width, frame.height);
      return { texture, width: frame.width, height: frame.height, hotspotX: frame.hotspotX, hotspotY: frame.hotspotY };
    }),
  };
}

async function loadLevelCritters(
  associationsBytes: Uint8Array,
  palette: Uint8Array,
): Promise<Map<number, CritterTextures>> {
  const associations = parseCritterAssociations(associationsBytes);
  const critterIds = Array.from({ length: 64 }, (_, critterId) => critterId);
  const pageCache = new Map<number, Promise<Uint8Array[]>>();

  const entries = await Promise.all(critterIds.map(async (critterId) => {
    const association = associations[critterId]!;
    let pages = pageCache.get(association.animationId);
    if (!pages) {
      const base = critterPageBase(association.animationId);
      pages = Promise.all([
        loadBytes(`/CRIT/${base}.N00`),
        loadBytes(`/CRIT/${base}.N01`),
      ]);
      pageCache.set(association.animationId, pages);
    }
    const decoded = parseCritterPages(await pages, association.auxiliaryPalette);
    return [critterId, createCritterTextures(decoded, palette)] as const;
  }));
  return new Map(entries);
}

export async function loadGameAssets(levelIndex = 0): Promise<GameAssets> {
  const [
    palettes,
    auxiliaryPalettes,
    wallArchive,
    floorArchive,
    reducedWallArchive,
    reducedFloorArchive,
    levelArchive,
    objects,
    animoGraphics,
    doors,
    decals,
    models,
    critterAssociations,
    executable,
    hud,
    stringBytes,
    commonObjectBytes,
    specificObjectBytes,
    actionButtons,
    optionButtons,
    buttons,
    inventoryGraphics,
    armourGraphics,
    femaleArmourGraphics,
    bodyGraphics,
    flaskGraphics,
    combinationBytes,
    weaponGraphics,
    weaponPositions,
    weaponColourMaps,
    conversationBytes,
    messageFontBytes,
    compassGraphics,
    powerGraphics,
    panelGraphics,
    chainGraphics,
    statsFontBytes,
    conversationGraphics,
    characterHeadGraphics,
    genericHeadGraphics,
    playerHeadGraphics,
    terrainBytes,
    spellGraphics,
    cursorGraphics,
    automapBackground,
    mapFontBytes,
    mapNoteFontBytes,
    lightBytes,
    shadesBytes,
    monochromeBytes,
    transferBytes,
  ] = await Promise.all([
    loadBytes("/DATA/PALS.DAT"),
    loadBytes("/DATA/ALLPALS.DAT"),
    loadBytes("/DATA/W64.TR"),
    loadBytes("/DATA/F32.TR"),
    loadBytes("/DATA/W16.TR"),
    loadBytes("/DATA/F16.TR"),
    loadBytes("/DATA/LEV.ARK"),
    loadBytes("/DATA/OBJECTS.GR"),
    loadBytes("/DATA/ANIMO.GR"),
    loadBytes("/DATA/DOORS.GR"),
    loadBytes("/DATA/TMFLAT.GR"),
    loadBytes("/DATA/TMOBJ.GR"),
    loadBytes("/CRIT/ASSOC.ANM"),
    loadBytes("/UW.EXE"),
    loadBytes("/DATA/MAIN.BYT"),
    loadBytes("/DATA/STRINGS.PAK"),
    loadBytes("/DATA/COMOBJ.DAT"),
    loadBytes("/DATA/OBJECTS.DAT"),
    loadBytes("/DATA/LFTI.GR"),
    loadBytes("/DATA/OPTBTNS.GR"),
    loadBytes("/DATA/BUTTONS.GR"),
    loadBytes("/DATA/INV.GR"),
    loadBytes("/DATA/ARMOR_M.GR"),
    loadBytes("/DATA/ARMOR_F.GR"),
    loadBytes("/DATA/BODIES.GR"),
    loadBytes("/DATA/FLASKS.GR"),
    loadBytes("/DATA/CMB.DAT"),
    loadBytes("/DATA/WEAPONS.GR"),
    loadBytes("/DATA/WEAPONS.DAT"),
    loadBytes("/DATA/WEAPONS.CM"),
    loadBytes("/DATA/CNV.ARK"),
    loadBytes("/DATA/FONT5X6P.SYS"),
    loadBytes("/DATA/COMPASS.GR"),
    loadBytes("/DATA/POWER.GR"),
    loadBytes("/DATA/PANELS.GR"),
    loadBytes("/DATA/CHAINS.GR"),
    loadBytes("/DATA/FONT5X6I.SYS"),
    loadBytes("/DATA/CONVERSE.GR"),
    loadBytes("/DATA/CHARHEAD.GR"),
    loadBytes("/DATA/GENHEAD.GR"),
    loadBytes("/DATA/HEADS.GR"),
    loadBytes("/DATA/TERRAIN.DAT"),
    loadBytes("/DATA/SPELLS.GR"),
    loadBytes("/DATA/CURSORS.GR"),
    loadBytes("/DATA/BLNKMAP.BYT"),
    loadBytes("/DATA/FONTBIG.SYS"),
    loadBytes("/DATA/FONT4X5P.SYS"),
    loadBytes("/DATA/LIGHT.DAT"),
    loadBytes("/DATA/SHADES.DAT"),
    loadBytes("/DATA/MONO.DAT"),
    loadBytes("/DATA/XFER.DAT"),
  ]);

  if (hud.byteLength !== 320 * 200) {
    throw new Error(`MAIN.BYT has ${hud.byteLength} bytes instead of 64000`);
  }

  const palette = parsePalette(palettes, 0);
  const sourcePalettes = Array.from({ length: 8 }, (_, index) => parsePalette(palettes, index));
  const mapPalette = parsePalette(palettes, 1);
  const hudPixels = new Uint8ClampedArray(expandIndexedPixels(hud, palette));
  const level = parseLevel(levelArchive, levelIndex, parseTerrainTypes(terrainBytes));
  const objectFrames = parseGraphicArchive(objects, auxiliaryPalettes);
  const animoFrames = parseGraphicArchive(animoGraphics, auxiliaryPalettes);
  const actionFrames = parseGraphicArchive(actionButtons, auxiliaryPalettes);
  const buttonFrames = parseGraphicArchive(buttons, auxiliaryPalettes);
  const inventoryFrames = parseGraphicArchive(inventoryGraphics, auxiliaryPalettes);
  const armourFrames = parseGraphicArchive(armourGraphics, auxiliaryPalettes);
  const femaleArmourFrames = parseGraphicArchive(femaleArmourGraphics, auxiliaryPalettes);
  const bodyFrames = parseGraphicArchive(bodyGraphics, auxiliaryPalettes);
  const flaskFrames = parseGraphicArchive(flaskGraphics, auxiliaryPalettes);
  const compassFrames = parseGraphicArchive(compassGraphics, auxiliaryPalettes);
  const powerFrames = parseGraphicArchive(powerGraphics, auxiliaryPalettes);
  const panelFrames = parsePanelArchive(panelGraphics);
  const chainFrames = parseGraphicArchive(chainGraphics, auxiliaryPalettes);
  const weaponFrames = parseWeaponGraphicArchive(
    weaponGraphics,
    weaponPositions,
    weaponColourMaps,
  );
  const textureAnimation = new TextureAnimation();
  const wallAnimations = new Map([
    [0xce, { paletteStart: 16, frameCount: 8, forward: false }],
  ]);
  const floorAnimations = new Map([
    [0x10, { paletteStart: 48, frameCount: 4, forward: true }],
    [0x11, { paletteStart: 48, frameCount: 4, forward: true }],
    [0x17, { paletteStart: 16, frameCount: 8, forward: false }],
    [0x18, { paletteStart: 16, frameCount: 8, forward: false }],
    [0x19, { paletteStart: 16, frameCount: 8, forward: false }],
    [0x20, { paletteStart: 48, frameCount: 4, forward: true }],
    [0x21, { paletteStart: 48, frameCount: 4, forward: true }],
    [0x22, { paletteStart: 48, frameCount: 4, forward: true }],
    [0x29, { paletteStart: 16, frameCount: 8, forward: false }],
  ]);
  const wallTextures = createTextures(parseTextureArchive(wallArchive), palette, textureAnimation, wallAnimations);
  const floorTextures = createTextures(parseTextureArchive(floorArchive), palette, textureAnimation, floorAnimations);
  const reducedWallTextures = createTextures(
    parseTextureArchive(reducedWallArchive),
    palette,
    textureAnimation,
    wallAnimations,
  );
  const reducedFloorTextures = createTextures(
    parseTextureArchive(reducedFloorArchive),
    palette,
    textureAnimation,
    floorAnimations,
  );
  if (wallTextures.length !== reducedWallTextures.length || floorTextures.length !== reducedFloorTextures.length) {
    throw new Error("Reduced terrain texture archives do not match their full-resolution archives");
  }
  wallTextures.forEach((texture, index) => attachSourceReducedPaletteIndices(texture, reducedWallTextures[index]!));
  floorTextures.forEach((texture, index) => attachSourceReducedPaletteIndices(texture, reducedFloorTextures[index]!));

  return {
    level,
    wallTextures,
    floorTextures,
    objectTextures: createFrameTextures(objectFrames, palette),
    objectFrames,
    animoTextures: createFrameTextures(animoFrames, palette),
    animoFrames,
    actionFrames,
    optionFrames: parseGraphicArchive(optionButtons, auxiliaryPalettes),
    buttonFrames,
    inventoryFrames,
    armourFrames,
    femaleArmourFrames,
    bodyFrames,
    flaskFrames,
    compassFrames,
    powerFrames,
    spellFrames: parseGraphicArchive(spellGraphics, auxiliaryPalettes),
    cursorFrames: parseGraphicArchive(cursorGraphics, auxiliaryPalettes),
    panelFrames,
    chainFrames,
    conversationFrames: parseGraphicArchive(conversationGraphics, auxiliaryPalettes),
    characterHeadFrames: parseGraphicArchive(characterHeadGraphics, auxiliaryPalettes),
    genericHeadFrames: parseGraphicArchive(genericHeadGraphics, auxiliaryPalettes),
    playerHeadFrames: parseGraphicArchive(playerHeadGraphics, auxiliaryPalettes),
    weaponFrames,
    doorTextures: createGraphicTextures(doors, auxiliaryPalettes, palette),
    decalTextures: createGraphicTextures(decals, auxiliaryPalettes, palette),
    modelTextures: createGraphicTextures(models, auxiliaryPalettes, palette),
    critterTextures: await loadLevelCritters(critterAssociations, palette),
    builtInModels: parseBuiltInModels(executable),
    palette,
    palettes: sourcePalettes,
    hudPixels,
    strings: parseGameStrings(stringBytes),
    objectProperties: parseCommonObjectProperties(commonObjectBytes),
    specificObjectProperties: parseObjectProperties(specificObjectBytes),
    itemCombinationRules: parseItemCombinationRules(combinationBytes),
    conversations: parseConversationArchive(conversationBytes),
    messageFont: parseBitmapFont(messageFontBytes),
    statsFont: parseBitmapFont(statsFontBytes),
    textureAnimation,
    automapBackground,
    mapPalette,
    mapFont: parseBitmapFont(mapFontBytes),
    mapNoteFont: parseBitmapFont(mapNoteFontBytes),
    lighting: parsePaletteLighting(lightBytes, shadesBytes, monochromeBytes, transferBytes),
  };
}
