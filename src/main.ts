import * as THREE from "three";
import "./style.css";
import { ActivationSystem, createActivationState, type TeleportDestination } from "./uw/activation";
import { loadBytes, loadGameAssets, type GameAssets } from "./uw/assets";
import { buildLevelMeshes, setLevelCeilingsVisible } from "./uw/geometry";
import {
  InteractionController,
  sourcePlayerMovementQuietness,
  type InteractionMode,
  type PanelMode,
} from "./uw/interaction";
import { WorldObjects } from "./uw/objects";
import {
  configureSourceCameraProjection,
  PlayerController,
  sourceViewportMouseMotion,
} from "./uw/player";
import { HEIGHT_SCALE, parseTerrainTypes, type LevelObject } from "./uw/formats";
import { BitmapMessageRenderer, postBitmapMessage } from "./uw/bitmap-font";
import { revealAutomap } from "./uw/automap";
import { PaletteLightingRenderer } from "./uw/lighting";
import {
  decodeUw1DosSaveBundle,
  decodeUw1DosSaveZip,
  encodeUw1DosSaveBundle,
  encodeUw1DosSaveZip,
  nativeSaveStorageKey,
  parseBrowserSave,
  restoreActivationState,
  restoreLevel,
  SAVE_SLOT_COUNT,
  saveStorageKey,
  snapshotLevel,
  type BrowserSaveGame,
} from "./uw/save-game";
import { runPresentation, runSourceCutscene, runVictorySequence, showSourceStill } from "./uw/presentation";
import type { PlayerCharacter } from "./uw/character-generation";
import { SourceCursor } from "./uw/source-cursor";
import { SourceSoundEffects } from "./uw/opl-synth";
import { musicThemeFilename, SourceMusic } from "./uw/music";
import { sourceRandom, sourceRandomMask, sourceRandomModulo, sourceRng } from "./uw/rng";

const VIEW_WIDTH = 172;
const VIEW_HEIGHT = 112;

interface LevelRuntime {
  assets: GameAssets;
  meshes: ReturnType<typeof buildLevelMeshes>;
  worldObjects: WorldObjects;
  activation: ActivationSystem;
}

/** One captured frame, with the byte buffers base64 encoded so the capture
 * harness can carry them out of the page. */
export interface CapturedSourceFrame {
  width: number;
  height: number;
  indices: string;
  tiles: string;
  worldX: number;
  mapY: number;
  eyeHeight: number;
  yaw: number;
  pitch: number;
  lightProfile: number;
}

export interface SourceFrameCapture {
  setPose(worldX: number, mapY: number, yaw: number, pitch?: number): void;
  /**
   * Writes a DOS-format save for the current state. It lands in local storage
   * under `nativeSaveStorageKey(slot)`, from where the frame oracle can load
   * the same state into the original executable.
   */
  setLightProfile(profile: number): void;
  saveNative(slot: number): void;
  readFrame(): CapturedSourceFrame;
  /** Diagnostic access to the live scene graph for capture harnesses. */
  scene(): unknown;
}

declare global {
  interface Window {
    uwSourceFrameCapture?: SourceFrameCapture;
  }
}

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required element ${selector}`);
  return element;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function mergeBrowserSave(base: BrowserSaveGame, overlay: BrowserSaveGame): BrowserSaveGame {
  const levels = new Map(base.levels.map((level) => [level.index, level]));
  for (const level of overlay.levels) levels.set(level.index, level);
  return {
    ...base,
    ...overlay,
    levels: [...levels.values()].sort((left, right) => left.index - right.index),
  };
}

async function start(): Promise<void> {
  const view = requiredElement<HTMLElement>("#view");
  const shell = requiredElement<HTMLElement>("#game-shell");
  const presentation = requiredElement<HTMLCanvasElement>("#presentation");
  const sourceCursorCanvas = requiredElement<HTMLCanvasElement>("#source-cursor");
  const hud = requiredElement<HTMLCanvasElement>("#hud");
  const interactionOverlay = requiredElement<HTMLCanvasElement>("#interaction-overlay");
  const quantityInput = requiredElement<HTMLInputElement>("#quantity-input");
  const nativeSaveInput = requiredElement<HTMLInputElement>("#native-save-input");
  const nativeSaveImport = requiredElement<HTMLButtonElement>("#native-save-import");
  const diagnosticCopy = requiredElement<HTMLButtonElement>("#diagnostic-copy");
  const nativeSaveStatus = requiredElement<HTMLElement>("#native-save-status");
  const message = requiredElement<HTMLElement>("#message");
  const messageBitmap = requiredElement<HTMLCanvasElement>("#message-bitmap");
  const hudContext = hud.getContext("2d");
  if (!hudContext) throw new Error("2D canvas is unavailable");

  const search = new URLSearchParams(window.location.search);

  // Audio contexts created before the first user gesture start suspended, and
  // resuming them later from scattered input hooks proved hit or miss. Gating
  // the whole boot behind a Play click guarantees every context is created
  // inside a granted gesture. Capture harnesses have no user and no need for
  // audio, so they skip the gate.
  if (!search.has("capture")) {
    const gameStart = requiredElement<HTMLButtonElement>("#game-start");
    message.hidden = true;
    gameStart.hidden = false;
    await new Promise<void>((resolve) => {
      gameStart.addEventListener("click", () => resolve(), { once: true });
    });
    gameStart.remove();
    message.hidden = false;
  }

  const requestedSaveSlot = Number(search.get("slot") ?? 1);
  let activeSaveSlot = Number.isInteger(requestedSaveSlot) && requestedSaveSlot >= 1 && requestedSaveSlot <= 4
    ? requestedSaveSlot
    : 1;
  const persistNativeSave = (slot: number, zipBytes: Uint8Array, metadata: BrowserSaveGame): void => {
    const browserKey = saveStorageKey(slot);
    const nativeKey = nativeSaveStorageKey(slot);
    const previousBrowser = localStorage.getItem(browserKey);
    const previousNative = localStorage.getItem(nativeKey);
    try {
      localStorage.removeItem(browserKey);
      localStorage.removeItem(nativeKey);
      localStorage.setItem(nativeKey, bytesToBase64(zipBytes));
      localStorage.setItem(browserKey, JSON.stringify({ ...metadata, levels: [] }));
    } catch (error) {
      localStorage.removeItem(browserKey);
      localStorage.removeItem(nativeKey);
      if (previousNative !== null) localStorage.setItem(nativeKey, previousNative);
      if (previousBrowser !== null) localStorage.setItem(browserKey, previousBrowser);
      throw error;
    }
  };
  const importNativeSave = async (file: File): Promise<void> => {
    nativeSaveStatus.dataset.error = "false";
    nativeSaveStatus.textContent = "Importing...";
    nativeSaveImport.disabled = true;
    try {
      const zipBytes = new Uint8Array(await file.arrayBuffer());
      const zip = decodeUw1DosSaveZip(zipBytes);
      const terrain = parseTerrainTypes(await loadBytes("/DATA/TERRAIN.DAT"));
      const save = decodeUw1DosSaveBundle(zip.bundle, terrain);
      if (save.currentLevel < 0 || save.currentLevel >= 9) {
        throw new RangeError(`The native save refers to invalid dungeon level ${save.currentLevel + 1}`);
      }
      persistNativeSave(zip.slot, zipBytes, save);
      activeSaveSlot = zip.slot;
      view.dataset.dosSaveImport = `SAVE${zip.slot}`;
      nativeSaveStatus.textContent = `Imported SAVE${zip.slot}. Resuming...`;
      const restoredSearch = new URLSearchParams();
      restoredSearch.set("level", String(save.currentLevel));
      restoredSearch.set("resume", "1");
      restoredSearch.set("slot", String(zip.slot));
      window.location.search = restoredSearch.toString();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      nativeSaveStatus.dataset.error = "true";
      nativeSaveStatus.textContent = detail;
      view.dataset.dosSaveImportError = detail;
      nativeSaveImport.disabled = false;
      console.error("Could not import the native UW1 save", error);
    }
  };
  nativeSaveImport.addEventListener("click", () => nativeSaveInput.click());
  nativeSaveInput.addEventListener("change", () => {
    const file = nativeSaveInput.files?.[0];
    nativeSaveInput.value = "";
    if (file) void importNativeSave(file);
  });
  shell.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    shell.dataset.saveDropTarget = "true";
  });
  shell.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  shell.addEventListener("dragleave", (event) => {
    if (!shell.contains(event.relatedTarget as Node | null)) delete shell.dataset.saveDropTarget;
  });
  shell.addEventListener("drop", (event) => {
    event.preventDefault();
    delete shell.dataset.saveDropTarget;
    const file = event.dataTransfer?.files[0];
    if (file) void importNativeSave(file);
  });
  let newCharacter: PlayerCharacter | undefined;
  const presentationRequest = search.get("presentation");
  const directGame = ["game", "level", "pose", "panel", "runes", "resume", "death", "victory", "void"].some((key) => search.has(key));
  view.dataset.musicReady = "false";
  const musicBankPromise = loadBytes("/SOUND/UW.AD");
  let handleMusicThemeEnded = (theme: number): number | undefined => theme;
  const sourceMusicPromise = musicBankPromise.then((bank) => SourceMusic.create(
    bank,
    (theme) => loadBytes(`/SOUND/${musicThemeFilename(theme)}`),
    undefined,
    (theme) => handleMusicThemeEnded(theme),
  ));
  const presentationMusic = (theme: number): void => {
    view.dataset.musicTheme = String(theme);
    void sourceMusicPromise
      .then((music) => {
        view.dataset.musicReady = "true";
        return music.requestTheme(theme);
      })
      .then(() => { view.dataset.musicPlayingTheme = String(theme); })
      .catch(() => undefined);
  };
  if (!directGame || presentationRequest === "menu" || presentationRequest === "chargen") {
    shell.dataset.presentation = "true";
    const result = await runPresentation(
      presentation,
      presentationRequest === "menu" || presentationRequest === "chargen" ? presentationRequest : undefined,
      { playMusicTheme: presentationMusic, random: sourceRandom },
    );
    if (result.kind === "resume") {
      const restoredSearch = new URLSearchParams();
      restoredSearch.set("level", String(result.level));
      restoredSearch.set("resume", "1");
      restoredSearch.set("slot", String(result.slot));
      window.location.search = restoredSearch.toString();
      return;
    }
    newCharacter = result.character;
    shell.dataset.presentation = "false";
    window.history.replaceState(null, "", "?game=1");
  }
  let restoredSave: BrowserSaveGame | undefined;
  if (search.get("resume") === "1") {
    const browserKey = saveStorageKey(activeSaveSlot);
    const nativeKey = nativeSaveStorageKey(activeSaveSlot);
    try {
      const browserSave = parseBrowserSave(localStorage.getItem(browserKey));
      const nativeArchive = localStorage.getItem(nativeKey);
      if (nativeArchive) {
        const zip = decodeUw1DosSaveZip(base64ToBytes(nativeArchive));
        const terrain = parseTerrainTypes(await loadBytes("/DATA/TERRAIN.DAT"));
        const nativeSave = decodeUw1DosSaveBundle(zip.bundle, terrain);
        restoredSave = browserSave ? mergeBrowserSave(nativeSave, browserSave) : nativeSave;
      } else {
        restoredSave = browserSave;
      }
    } catch (error) {
      const browserSave = parseBrowserSave(localStorage.getItem(browserKey));
      if (browserSave && browserSave.levels.length > 0) {
        restoredSave = browserSave;
        localStorage.removeItem(nativeKey);
      } else {
        throw new Error(`Save slot ${activeSaveSlot} could not be restored`, { cause: error });
      }
    }
  }
  const requestedLevel = Number(search.get("level") ?? 0);
  const levelIndex = Number.isInteger(requestedLevel) && requestedLevel >= 0 && requestedLevel < 9
    ? requestedLevel
    : 0;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(90, VIEW_WIDTH / VIEW_HEIGHT, 0.015, 9);
  configureSourceCameraProjection(camera, VIEW_WIDTH, VIEW_HEIGHT);
  scene.add(camera);
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(1);
  renderer.setSize(VIEW_WIDTH, VIEW_HEIGHT, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  view.append(renderer.domElement);

  const runtimeCache = new Map<number, Promise<LevelRuntime>>();
  const loadedRuntimes = new Map<number, LevelRuntime>();
  const activationState = createActivationState();
  if (restoredSave) restoreActivationState(activationState, restoredSave);
  let playerInventoryProvider: () => readonly LevelObject[] = () => [];
  let playerDamageHandler: (amount: number, poison: boolean, damageType?: number) => void = () => undefined;
  let currentRuntime: LevelRuntime;
  let player: PlayerController;
  let interaction: InteractionController;
  let changingLevel = false;
  let launchingIntoVoid = false;
  let terminalSequenceTriggered = false;
  let endGameHandler: () => void = () => undefined;
  let soundEffects: SourceSoundEffects | undefined;
  let sourceMusic: SourceMusic | undefined;
  let musicEnabled = true;
  let ambientMusicTheme = 2 + sourceRandomModulo(sourceRandom, 3);
  let combatMusicTheme: 5 | 6 | 7 | undefined;
  let combatMusicDeadline = 0;
  let armedMusic = false;
  let mapMusic = false;
  let conversationMusic = false;
  let voidHazardTimer = 0;
  let terminalMusicTheme: 9 | 11 | undefined;
  const desiredMusicTheme = (): number => (
    terminalMusicTheme ??
    (mapMusic || conversationMusic ? 13 : undefined) ??
    (combatMusicDeadline > performance.now() ? combatMusicTheme : undefined) ??
    (armedMusic ? 8 : ambientMusicTheme)
  );
  const refreshMusicTheme = (): void => {
    const theme = desiredMusicTheme();
    sourceMusic?.requestTheme(theme);
    view.dataset.musicTheme = String(theme);
  };
  const triggerCombatMusic = (theme: 5 | 6 | 7): void => {
    combatMusicTheme = theme;
    combatMusicDeadline = performance.now() + 0x0a00 / 256 * 1000;
    refreshMusicTheme();
  };
  const playGameplayCutscene = async (cutsceneNumber: number): Promise<void> => {
    player.setEnabled(false);
    if (document.pointerLockElement) await document.exitPointerLock();
    shell.dataset.presentation = "true";
    try {
      await runSourceCutscene(presentation, cutsceneNumber, {
        playMusicTheme: presentationMusic,
        playSoundEffect: (soundId, velocityOffset) => soundEffects?.play(soundId, velocityOffset),
      });
    } finally {
      shell.dataset.presentation = "false";
      player.setEnabled(true);
      refreshMusicTheme();
    }
  };
  handleMusicThemeEnded = (theme): number => {
    if (
      theme >= 2 && theme <= 4 &&
      terminalMusicTheme === undefined && !mapMusic && !conversationMusic &&
      combatMusicDeadline <= performance.now() && !armedMusic
    ) {
    ambientMusicTheme = 2 + sourceRandomModulo(sourceRandom, 3);
    }
    return desiredMusicTheme();
  };
  view.dataset.sfxReady = "false";
  const bankPromise = musicBankPromise;
  void Promise.all([
    loadBytes("/SOUND/SOUNDS.DAT"),
    bankPromise,
  ]).then(([sounds, bank]) => SourceSoundEffects.create(sounds, bank))
    .then((created) => {
      soundEffects = created;
      view.dataset.sfxReady = "true";
      const diagnosticSound = search.get("sfx");
      if (diagnosticSound !== null && Number.isInteger(Number(diagnosticSound))) {
        created.play(Number(diagnosticSound));
      }
    })
    .catch((error: unknown) => {
      console.warn("Original AdLib sound effects could not be initialized", error);
    });
  void sourceMusicPromise
    .then((created) => {
      sourceMusic = created;
      created.setEnabled(musicEnabled);
      view.dataset.musicReady = "true";
      const diagnosticTheme = search.get("music");
      if (diagnosticTheme !== null && Number.isInteger(Number(diagnosticTheme))) {
        terminalMusicTheme = Number(diagnosticTheme) === 9 ? 9 : Number(diagnosticTheme) === 11 ? 11 : undefined;
        created.requestTheme(Number(diagnosticTheme));
        view.dataset.musicTheme = diagnosticTheme;
      } else {
        refreshMusicTheme();
      }
    })
    .catch((error: unknown) => {
      console.warn("Original XMI music could not be initialized", error);
    });

  const updateRuntimeMetadata = (): void => {
    view.dataset.level = String(currentRuntime.assets.level.index + 1);
    view.dataset.triangleCount = String(currentRuntime.meshes.triangleCount);
    view.dataset.doorCount = String(currentRuntime.worldObjects.doorCount);
    view.dataset.critterCount = String(currentRuntime.worldObjects.critterCount);
  };

  const handleTeleport = (destination: TeleportDestination): void => {
    void changeLevel(destination);
  };

  const createRuntime = async (index: number): Promise<LevelRuntime> => {
    const assets = await loadGameAssets(index);
    const savedLevel = restoredSave?.levels.find((level) => level.index === index);
    if (savedLevel) restoreLevel(assets.level, savedLevel);
    const meshes = buildLevelMeshes(assets.level, assets.wallTextures, assets.floorTextures);
    let activation: ActivationSystem;
    const worldObjects = new WorldObjects(assets.level, assets, {
      damagePlayer: (damage, poisonDamage, equipmentDamage, damageType, poisonToughness) => {
        if (!player) return;
        player.applyCombatDamage(damage, poisonDamage, damageType, undefined, poisonToughness);
        interaction?.setPlayerStatus(player.status);
        interaction?.damageArmour(equipmentDamage);
        triggerCombatMusic(player.status.vitality * 4 < player.status.maximumVitality ? 7 : 6);
      },
      damagePlayerWeapon: (equipmentDamage) => interaction?.damageWeapon(equipmentDamage),
      playerDefense: (bodyPart) => interaction?.combatDefenseForBodyPart(bodyPart ?? 0) ?? 0,
      playerToughness: (bodyPart) => interaction?.combatToughnessForBodyPart(bodyPart) ?? 0,
      playerVisibilityScore: () => interaction?.visibilityScore ?? 15,
      playerQuietnessScore: () => player?.currentQuietnessScore ?? 0,
      playerPosition: () => player?.basePosition ?? { worldX: -1, mapY: -1, height: 0 },
      worldChanged: updateRuntimeMetadata,
      critterDied: (object) => interaction?.handleCritterDeath(object),
      critterFatalHit: (object) => interaction?.handleCritterFatalHit(object),
      projectileHitObject: (projectile, target) => interaction?.handleProjectileHit(projectile, target) ?? false,
      projectileLanded: (object) => interaction?.handleProjectileLanded(object),
      objectBroken: (object) => interaction?.handleWorldObjectBroken(object),
      objectUnlocked: (object) => activation.notify("unlock", object),
      critterKilled: (experience) => {
        if (!player) return;
        const progress = player.addExperience(experience);
        interaction?.setPlayerStatus(player.status);
        if (progress.leveled) {
          postBitmapMessage(message, `${assets.strings.get(1, 147).trimEnd()} ${progress.level}`);
        }
      },
      talkToNpc: (object) => interaction?.startConversation(object),
      playSoundAt: (soundId, object) => {
        if (!player || !soundEffects) return;
        view.dataset.lastWorldSound = String(soundId);
        view.dataset.worldSoundCount = String(Number(view.dataset.worldSoundCount ?? 0) + 1);
        const listener = player.basePosition;
        soundEffects.playAt(
          soundId,
          object.tileX * 8 + object.x,
          object.tileY * 8 + object.y,
          Math.floor(listener.worldX * 8),
          Math.floor(listener.mapY * 8),
        );
      },
      applyPlayerSpellEffect: (effect, duration) => interaction?.applyExternalSpellEffect(effect, duration),
      dispelPlayerHunger: () => {
        if (!player) return;
        player.dispelHunger();
        interaction?.setPlayerStatus(player.status);
      },
      tybalOrbDestroyed: () => interaction?.isTybalOrbDestroyed ?? false,
      shakePlayer: (sourceTicks) => player?.shakeScreen(sourceTicks),
      combatMusic: triggerCombatMusic,
      sleepPathTile: (critter, tileX, tileY) => {
        interaction?.triggerWardForCritterAt(critter, tileX, tileY);
      },
      critterMoved: (critter, worldX, mapY, height) => {
        activation.updateObjectPosition(critter, worldX, mapY, height);
      },
      random: sourceRandom,
    });
    if (savedLevel) worldObjects.restoreRemovedObjectIndices(savedLevel.removedObjectIndices);
    let runtime: LevelRuntime;
    activation = new ActivationSystem(assets.level, worldObjects, assets.strings, {
      showMessage: (text) => { postBitmapMessage(message, text); },
      teleport: handleTeleport,
      inventory: () => playerInventoryProvider(),
      playerPosition: () => {
        const position = player?.basePosition;
        return position
          ? { worldX: position.worldX, mapY: position.mapY, height: position.height }
          : { worldX: -1, mapY: -1, height: 0 };
      },
      raisePlayerTo: (floorHeight) => player?.raiseToFloorHeight(floorHeight * HEIGHT_SCALE),
      terrainChanged: () => {
        const rebuilt = buildLevelMeshes(assets.level, assets.wallTextures, assets.floorTextures);
        if (player?.roamingSightActive) setLevelCeilingsVisible(rebuilt, false);
        if (currentRuntime === runtime) {
          scene.remove(runtime.meshes.group);
          scene.add(rebuilt.group);
        }
        runtime.meshes = rebuilt;
        if (currentRuntime === runtime) updateRuntimeMetadata();
      },
      objectCreated: () => {
        if (currentRuntime === runtime) updateRuntimeMetadata();
      },
      damagePlayer: (amount, poison, damageType) => playerDamageHandler(amount, poison, damageType),
      damageObject: (object, amount, damageType) => {
        worldObjects.attackObject(object, amount, undefined, damageType, false);
      },
      launchProjectile: (event) => { runtime.worldObjects.launchProjectile(event); },
      castSpell: (major, minor, trap) => {
        if (major === 5 && minor >= 1 && minor <= 4) {
          const projectileItemIds = [0x17, 0x15, 0x14, 0x16] as const;
          const itemId = projectileItemIds[minor - 1]!;
          runtime.worldObjects.launchProjectile({
            itemId,
            tileX: trap.tileX,
            tileY: trap.tileY,
            offsetX: trap.x,
            offsetY: trap.y,
            height: trap.z,
            heading: trap.heading,
            force: 20,
            sourceMotionType: assets.specificObjectProperties.rangedProjectiles[itemId - 0x10]?.motionType,
            sourcePitch: 0,
          });
        } else if (major === 14) {
          void playGameplayCutscene(minor);
        }
      },
      remoteView: (trap) => {
        if (document.pointerLockElement) void document.exitPointerLock();
        player.beginRemoteView(
          trap.tileX + trap.x / 8,
          trap.tileY + trap.y / 8,
          trap.z * HEIGHT_SCALE,
          trap.heading,
        );
        view.dataset.remoteView = "true";
      },
      trespass: (owner) => {
        const position = player.basePosition;
        return runtime.worldObjects.reportTrespass(position.worldX, position.mapY, owner);
      },
      endGame: () => endGameHandler(),
      explodeBook: () => { interaction?.triggerExplodingBook(); },
      talkToIdentity: (whoAmI) => interaction?.startTemporaryConversation(whoAmI),
      talkToObject: (listIndex, whoAmI) => {
        const object = assets.level.objectTable[listIndex];
        if (object?.mobile?.whoAmI === whoAmI) interaction?.startConversation(object);
      },
      playCutscene: (cutsceneNumber) => { void playGameplayCutscene(cutsceneNumber); },
      quake: (shake, bounceIntensity) => {
        if (shake) player?.shakeScreen(0x1e);
        if (bounceIntensity !== undefined) player?.bounceFromQuake(bounceIntensity);
      },
      random: sourceRandom,
      searchSkill: () => interaction?.searchSkill ?? 0,
      playSound: (soundId, object) => {
        if (!object || !player || !soundEffects) {
          soundEffects?.play(soundId);
          return;
        }
        const listener = player.basePosition;
        soundEffects.playAt(
          soundId,
          object.tileX * 8 + object.x,
          object.tileY * 8 + object.y,
          Math.floor(listener.worldX * 8),
          Math.floor(listener.mapY * 8),
        );
      },
    }, activationState);
    runtime = { assets, meshes, worldObjects, activation };
    loadedRuntimes.set(index, runtime);
    return runtime;
  };

  const getRuntime = (index: number): Promise<LevelRuntime> => {
    let runtime = runtimeCache.get(index);
    if (!runtime) {
      runtime = createRuntime(index);
      runtimeCache.set(index, runtime);
    }
    return runtime;
  };

  async function changeLevel(destination: TeleportDestination): Promise<void> {
    if (changingLevel || destination.levelIndex < 0 || destination.levelIndex >= 9) return;
    changingLevel = true;
    try {
      paletteLighting.flashColour(1, 0.1);
      view.dataset.flashColour = "1";
      if (destination.levelIndex === currentRuntime.assets.level.index) {
        player.teleportToTile(destination.tileX, destination.tileY, destination.heading);
        return;
      }
      const nextRuntime = await getRuntime(destination.levelIndex);
      interaction.handleLevelExit(currentRuntime.assets.level.index);
      const departure = player.basePosition;
      interaction.prepareLevelChange(departure.worldX, departure.mapY);
      scene.remove(currentRuntime.meshes.group, currentRuntime.worldObjects.group);
      currentRuntime = nextRuntime;
      scene.add(currentRuntime.meshes.group, currentRuntime.worldObjects.group);
      player.setLevel(currentRuntime.assets.level);
      paletteLighting.setLevel(currentRuntime.assets.level);
      interaction.changeWorld(
        currentRuntime.worldObjects,
        currentRuntime.activation,
        currentRuntime.assets,
      );
      interaction.handleLevelEnter(currentRuntime.assets.level.index);
      player.teleportToTile(destination.tileX, destination.tileY, destination.heading);
      ambientMusicTheme = 2 + sourceRandomModulo(sourceRandom, 3);
      refreshMusicTheme();
      updateRuntimeMetadata();
      const updatedSearch = new URLSearchParams(window.location.search);
      updatedSearch.set("level", String(destination.levelIndex));
      updatedSearch.delete("pose");
      window.history.replaceState(null, "", `?${updatedSearch.toString()}`);
    } finally {
      changingLevel = false;
    }
  }

  const launchIntoVoid = (): void => {
    if (launchingIntoVoid) return;
    launchingIntoVoid = true;
    void (async () => {
      const template = currentRuntime.assets.level.objects[0];
      if (template) {
        currentRuntime.worldObjects.createObject({
          ...template,
          itemId: 0x15a,
          mobile: undefined,
          sourceSpell: undefined,
          sourceDamageTrap: undefined,
          enchanted: false,
          hidden: false,
          quantityFlag: true,
          specialLink: 1,
        }, 32, 32);
      }
      try {
        await player.beginMoongateSuction(32.5, 32.5);
        await changeLevel({ levelIndex: 8, tileX: 27, tileY: 23, heading: 0, dropFromAbove: false });
      } finally {
        player.setEnabled(true);
        launchingIntoVoid = false;
      }
    })().catch((error: unknown) => console.error("Ethereal Void launch failed", error));
  };

  currentRuntime = await getRuntime(levelIndex);
  const terrainRaycaster = new THREE.Raycaster();
  const sourceCursor = new SourceCursor(sourceCursorCanvas, shell, currentRuntime.assets.palette);
  sourceCursor.setFrame(currentRuntime.assets.cursorFrames[0]);
  shell.style.cursor = "none";
  const paletteLighting = new PaletteLightingRenderer(
    renderer,
    VIEW_WIDTH,
    VIEW_HEIGHT,
    currentRuntime.assets.palettes,
    currentRuntime.assets.lighting,
    currentRuntime.assets.level,
    sourceRandom,
  );
  new BitmapMessageRenderer(messageBitmap, message, currentRuntime.assets.messageFont);
  hudContext.putImageData(
    new ImageData(new Uint8ClampedArray(currentRuntime.assets.hudPixels), 320, 200),
    0,
    0,
  );
  scene.add(currentRuntime.meshes.group, currentRuntime.worldObjects.group);
  player = new PlayerController(
    camera,
    currentRuntime.assets.level,
    (x, y, floor, radius) => currentRuntime.worldObjects.canOccupy(x, y, floor, radius),
    newCharacter,
    (soundId, velocityOffset = 0) => {
      view.dataset.lastPlayerSound = String(soundId);
      view.dataset.playerSoundCount = String(Number(view.dataset.playerSoundCount ?? 0) + 1);
      soundEffects?.play(soundId, velocityOffset);
    },
    (x, y, terrainHeight, maximumHeight, radius) =>
      currentRuntime.worldObjects.surfaceAt(x, y, terrainHeight, maximumHeight, radius),
    () => {
      const position = player.basePosition;
      currentRuntime.activation.runCreateObjectTraps(position.worldX, position.mapY);
    },
    sourceRandom,
    (x, y, floor, radius, motionX, motionY) =>
      currentRuntime.worldObjects.collisionSlideYaw(x, y, floor, radius, motionX, motionY),
    (x, y, currentBaseHeight, desiredBaseHeight, radius) =>
      currentRuntime.worldObjects.ascendingBaseHeightAt(
        x,
        y,
        currentBaseHeight,
        desiredBaseHeight,
        radius,
      ),
  );
  const pose = search.get("pose")?.split(",").map(Number);
  if ((pose?.length === 3 || pose?.length === 4) && pose.every(Number.isFinite)) {
    player.setPose(pose[0]!, pose[1]!, pose[2]!, pose[3] ?? 0);
  }
  if (restoredSave) player.restore(restoredSave.player);
  interaction = new InteractionController(
    camera,
    currentRuntime.worldObjects,
    currentRuntime.activation,
    currentRuntime.assets,
    interactionOverlay,
    message,
    quantityInput,
    {
      consumeFood: (nutrition, itemId) => {
        const result = player.consumeFood(nutrition, itemId);
        if (result.consumed) interaction.setPlayerStatus(player.status);
        return result;
      },
      lightChanged: (brightness, monochrome = false) => {
        paletteLighting.setLightProfile(brightness);
        paletteLighting.setMonochrome(monochrome);
        view.dataset.lightProfile = String(brightness);
        view.dataset.monochrome = String(monochrome);
      },
      worldChanged: updateRuntimeMetadata,
      random: sourceRandom,
      reseedRandom: (seed) => sourceRng.seed(seed),
      conversationChanged: (active) => {
        player.setEnabled(!active);
        if (active && document.pointerLockElement) void document.exitPointerLock();
        conversationMusic = active;
        refreshMusicTheme();
      },
      conversationPlayerUpdate: (update) => {
        player.applyConversationUpdate(update);
        interaction.setPlayerStatus(player.status);
      },
      playerSkillChanged: (skill, value) => player.setSkill(skill, value),
      spendTrainingPoint: () => player.spendTrainingPoint(),
      spendMana: (amount) => {
        const spent = player.spendMana(amount);
        if (spent) interaction.setPlayerStatus(player.status);
        return spent;
      },
      healPlayer: (amount) => {
        player.heal(amount);
        interaction.setPlayerStatus(player.status);
      },
      curePoison: () => {
        player.curePoison();
        interaction.setPlayerStatus(player.status);
      },
      poisonPlayer: (strength = 1) => {
        player.applyTrapDamage(strength, true);
        interaction.setPlayerStatus(player.status);
      },
      cursePlayer: (diceCount) => {
        player.applyCurse(diceCount);
        interaction.setPlayerStatus(player.status);
      },
      flashViewport: (paletteIndex, durationSeconds) => {
        paletteLighting.flashColour(paletteIndex, durationSeconds);
        view.dataset.flashColour = String(paletteIndex);
      },
      restoreMana: (factor) => {
        player.restoreManaByFactor(factor);
        interaction.setPlayerStatus(player.status);
      },
      damagePlayer: (amount) => {
        player.applyCombatDamage(amount, 0);
        interaction.setPlayerStatus(player.status);
      },
      setPlayerVitality: (value) => {
        player.setVitality(value);
        interaction.setPlayerStatus(player.status);
      },
      grantExperience: (amount) => {
        const progress = player.addExperience(amount);
        interaction.setPlayerStatus(player.status);
        if (progress.leveled) {
          postBitmapMessage(message, `${currentRuntime.assets.strings.get(1, 147).trimEnd()} ${progress.level}`);
        }
      },
      applyPlayerSpellEffect: (effect, duration) => {
        player.applySpellEffect(effect, duration);
        if (effect === "hallucination") paletteLighting.setHallucination(duration > 0);
        if (effect === "roaming-sight") {
          if (duration > 0) {
            if (document.pointerLockElement) void document.exitPointerLock();
            player.beginRoamingSight();
          } else {
            player.endRoamingSight();
          }
          setLevelCeilingsVisible(currentRuntime.meshes, duration <= 0);
          view.dataset.roamingSight = String(duration > 0);
        }
      },
      mapChanged: (active) => {
        player.setEnabled(!active);
        if (active && document.pointerLockElement) void document.exitPointerLock();
        mapMusic = active;
        refreshMusicTheme();
      },
      requestMapLevel: async (index) => (await getRuntime(index)).assets,
      playerMapPosition: () => ({ ...player.basePosition, levelIndex: currentRuntime.assets.level.index }),
      gateTravel: (levelIndex) => {
        void (async () => {
          await changeLevel({ levelIndex, tileX: 32, tileY: 32, heading: 0, dropFromAbove: false });
          const moonstone = currentRuntime.assets.level.objects.find((object) =>
            object.itemId === 0x126 && !currentRuntime.worldObjects.isRemovedFromWorld(object));
          if (moonstone) player.teleportToTile(moonstone.tileX, moonstone.tileY, 0);
        })();
      },
      saveGame: (slot) => {
        const levelSnapshots = [...loadedRuntimes.values()].map((runtime) => snapshotLevel(
          runtime.assets.level,
          runtime.worldObjects.removedObjectIndices(),
        ));
        const save: BrowserSaveGame = {
          version: 1,
          currentLevel: currentRuntime.assets.level.index,
          player: player.snapshot(),
          interaction: interaction.snapshot(),
          activationVariables: [...activationState.variables],
          activationBitVariables: [...activationState.bitVariables],
          levels: levelSnapshots,
        };
        const completeSave = restoredSave ? mergeBrowserSave(restoredSave, save) : save;
        restoredSave = completeSave;
        activeSaveSlot = slot;
        localStorage.setItem(saveStorageKey(slot), JSON.stringify(save));
        postBitmapMessage(message, "Game saved.");
        void Promise.all([
          loadBytes("/DATA/LEV.ARK"),
          loadBytes("/DATA/BABGLOBS.DAT"),
        ]).then(([levelArchive, bGlobalsLayout]) => {
          const description = `${save.player.name ?? "Avatar"} - Level ${save.currentLevel + 1}`;
          const bundle = encodeUw1DosSaveBundle(
            completeSave,
            description,
            levelArchive,
            bGlobalsLayout,
          );
          const zip = encodeUw1DosSaveZip(bundle, slot);
          persistNativeSave(slot, zip, save);
          const blob = new Blob([Uint8Array.from(zip).buffer], { type: "application/zip" });
          const url = URL.createObjectURL(blob);
          const download = document.createElement("a");
          download.href = url;
          download.download = `UW1-SAVE${slot}.zip`;
          download.click();
          URL.revokeObjectURL(url);
          view.dataset.dosSaveExport = `SAVE${slot}`;
        }).catch((error: unknown) => {
          console.error("Could not export the DOS-compatible save", error);
          postBitmapMessage(message, "The browser save succeeded, but DOS export failed.");
        });
      },
      restoreGame: (slot) => {
        const save = parseBrowserSave(localStorage.getItem(saveStorageKey(slot)));
        if (!save) {
      postBitmapMessage(message, "No saved game is available.");
          return;
        }
        const restoredSearch = new URLSearchParams();
        restoredSearch.set("level", String(save.currentLevel));
        restoredSearch.set("resume", "1");
        restoredSearch.set("slot", String(slot));
        window.location.search = restoredSearch.toString();
      },
      saveNames: () => Array.from({ length: SAVE_SLOT_COUNT }, (_, index) => {
        try {
          return parseBrowserSave(localStorage.getItem(saveStorageKey(index + 1)))?.player.name;
        } catch {
          return undefined;
        }
      }),
      playSound: (soundId, velocityOffset = 0) => {
        soundEffects?.play(soundId, velocityOffset);
      },
      playInstrumentNote: (itemId, digit) => sourceMusic?.playInstrumentNote(itemId, digit),
      audioChanged: (nextMusicEnabled, soundEnabled) => {
        musicEnabled = nextMusicEnabled;
        sourceMusic?.setEnabled(nextMusicEnabled);
        soundEffects?.setEnabled(soundEnabled);
      },
      modeChanged: (mode) => {
        armedMusic = mode === "attack";
        refreshMusicTheme();
      },
      advanceTime: (seconds) => {
        player.advanceTime(seconds);
        interaction.setPlayerStatus(player.status);
      },
      sleepWithBedroll: (sleepMethod = 1) => {
        if (!player.canCamp) return "unsafe-terrain";
        const position = player.basePosition;
        if (currentRuntime.worldObjects.awareHostileNear(position.worldX, position.mapY)) {
          return "enemies-nearby";
        }
        currentRuntime.worldObjects.closeAllDoors();
        interaction.clearActiveSpellEffectsForSleep();
        let firstPhaseApplied = false;
        const result = player.sleepWithBedroll(sleepMethod, sourceRandom, (firstHours) => {
          interaction.advanceLightSourcesForSleepPhase(firstHours);
          firstPhaseApplied = true;
          const interrupted = currentRuntime.worldObjects.awakenHostileForSleep(
            position.worldX,
            position.mapY,
            position.height,
            sourceRandom,
          );
          if (!interrupted) {
            currentRuntime.worldObjects.resetMobileObjectsAfterSleep(sourceRandom);
            currentRuntime.activation.runCreateObjectTraps(position.worldX, position.mapY, true);
          }
          return interrupted;
        });
        if (!firstPhaseApplied) interaction.advanceLightSourcesForSleepPhase(result.firstHours);
        interaction.advanceLightSourcesForSleepPhase(result.secondHours);
        interaction.setPlayerStatus(player.status);
        return result;
      },
      sleepFromAlcohol: () => {
        const position = player.basePosition;
        currentRuntime.worldObjects.closeAllDoors();
        interaction.clearActiveSpellEffectsForSleep();
        let firstPhaseApplied = false;
        const result = player.sleepWithBedroll(-2, sourceRandom, (firstHours, vitality) => {
          interaction.advanceLightSourcesForSleepPhase(firstHours);
          firstPhaseApplied = true;
          const surface = player.resolveAlcoholSleepSurface(vitality, sourceRandom);
          if (surface.vitality === 0) return { vitality: 0, terminal: true };
          const interrupted = currentRuntime.worldObjects.awakenHostileForSleep(
            position.worldX,
            position.mapY,
            position.height,
            sourceRandom,
          );
          if (!interrupted) {
            currentRuntime.worldObjects.resetMobileObjectsAfterSleep(sourceRandom);
            currentRuntime.activation.runCreateObjectTraps(position.worldX, position.mapY, true);
          }
          return { interrupted, vitality: surface.vitality };
        });
        if (!firstPhaseApplied) interaction.advanceLightSourcesForSleepPhase(result.firstHours);
        interaction.advanceLightSourcesForSleepPhase(result.secondHours);
        interaction.setPlayerStatus(player.status);
        return result;
      },
      shakeScreen: (sourceTicks) => player.shakeScreen(sourceTicks),
      tybalManaChanged: (mode) => {
        player.applyTybalManaEvent(mode);
        interaction.setPlayerStatus(player.status);
      },
      launchIntoVoid,
      playerProjectileCameraAdjustment: (launcherHeight) => (
        player.projectileCameraAdjustment(launcherHeight)
      ),
      playerProjectileDirection: () => player.projectileDirection,
      playerSwimCounter: () => player.swimmingCounter,
      worldSurfaceTarget: (screenPoint, maximumDistance) => {
        camera.updateMatrixWorld();
        currentRuntime.meshes.group.updateMatrixWorld(true);
        terrainRaycaster.far = maximumDistance;
        terrainRaycaster.setFromCamera(screenPoint ?? new THREE.Vector2(0, 0), camera);
        const hit = terrainRaycaster.intersectObjects(currentRuntime.meshes.group.children, true)[0];
        if (!hit) return undefined;
        const match = /^([wfc]):(\d+)$/.exec(hit.object.name);
        if (!match) return undefined;
        return {
          kind: match[1] === "w" ? "wall" as const : match[1] === "f" ? "floor" as const : "ceiling" as const,
          textureIndex: Number(match[2]),
          distance: hit.distance,
          worldX: hit.point.x,
          mapY: -hit.point.z,
          height: hit.point.y,
        };
      },
      playRepairCutscene: async () => {
        await playGameplayCutscene(260);
      },
      playSourceCutscene: async (cutsceneNumber) => {
        await playGameplayCutscene(cutsceneNumber);
      },
      showGrave: async (stringLink) => {
        const graves = await loadBytes("/DATA/GRAVE.DAT");
        const frame = Math.max(0, (graves[stringLink - 0x200] ?? 1) - 1);
        player.setEnabled(false);
        if (document.pointerLockElement) await document.exitPointerLock();
        shell.dataset.presentation = "true";
        try {
          await showSourceStill(presentation, 0x101, frame);
        } finally {
          shell.dataset.presentation = "false";
          player.setEnabled(true);
        }
      },
      showSourceStill: async (cutsceneFileNumber, frameNumber) => {
        player.setEnabled(false);
        if (document.pointerLockElement) await document.exitPointerLock();
        shell.dataset.presentation = "true";
        try {
          await showSourceStill(presentation, cutsceneFileNumber, frameNumber);
        } finally {
          shell.dataset.presentation = "false";
          player.setEnabled(true);
        }
      },
      quitGame: () => {
        window.location.search = "";
      },
    },
  );
  playerInventoryProvider = () => interaction.inventoryObjects();
  playerDamageHandler = (amount, poison, damageType) => {
    if (!poison && damageType !== undefined) player.applyCombatDamage(amount, 0, damageType);
    else player.applyTrapDamage(amount, poison);
    interaction.setPlayerStatus(player.status);
  };
  interaction.setPlayerStatus(player.status);
  if (search.get("death") === "1") {
    player.applyCombatDamage(999, 0);
    interaction.setPlayerStatus(player.status);
  }
  if (restoredSave) interaction.restore(restoredSave.interaction);
  interaction.handleLevelEnter(currentRuntime.assets.level.index);
  const requestedPanel = search.get("panel");
  if (["inventory", "stats", "runes"].includes(requestedPanel ?? "")) {
    interaction.setPanelMode(requestedPanel as PanelMode, false);
  }
  if (search.get("runes") === "all") {
    player.addExperience(0x2580);
    player.setSkill(7, 30);
    player.setSkill(9, 30);
    player.restoreManaByFactor(0xff);
    interaction.setPlayerStatus(player.status);
    for (let rune = 0; rune < 24; rune += 1) interaction.learnRune(rune);
  }
  const modeKeys: Partial<Record<string, InteractionMode>> = {
    KeyT: "talk",
    KeyL: "look",
    KeyG: "pickup",
    KeyU: "use",
    KeyF: "attack",
    F2: "talk",
    F3: "pickup",
    F4: "look",
    F5: "attack",
    F6: "use",
  };
  // Copies the exact camera and lighting state so a rendering report can be
  // reproduced without guessing at the location. Reached from the backquote
  // key and from the button beside the native-save import, and the payload is
  // also shown beside that button because clipboard access can be denied
  // outside a secure context.
  const copyDiagnostic = (): void => {
    const diagnostic = JSON.stringify({
      level: currentRuntime ? currentRuntime.assets.level.index : -1,
      worldX: Number(view.dataset.worldX),
      mapY: Number(view.dataset.mapY),
      height: Number(view.dataset.height),
      viewWorldX: Number(view.dataset.viewWorldX),
      viewMapY: Number(view.dataset.viewMapY),
      viewHeight: Number(view.dataset.viewHeight),
      yaw: Number(view.dataset.viewYaw),
      pitch: Number(view.dataset.viewPitch),
      lightProfile: Number(view.dataset.lightProfile ?? 0),
      monochrome: view.dataset.monochrome === "true",
      terrain: view.dataset.terrain ?? "",
    });
    nativeSaveStatus.dataset.error = "false";
    nativeSaveStatus.textContent = diagnostic;
    navigator.clipboard.writeText(diagnostic).then(
      () => postBitmapMessage(message, "Diagnostic copied to clipboard."),
      () => postBitmapMessage(message, "Clipboard denied; the diagnostic is shown below the view."),
    );
  };
  diagnosticCopy.addEventListener("click", copyDiagnostic);
  window.addEventListener("keydown", (event) => {
    if (player.remoteViewActive) {
      if (player.remoteViewCancelable && !event.repeat) {
        player.endRemoteView();
        view.dataset.remoteView = "false";
      }
      event.preventDefault();
      return;
    }
    if (interaction.handleInstrumentKey(event)) return;
    if (interaction.handleConversationKey(event)) return;
    if (interaction.handleMapKey(event)) return;
    if (event.repeat) return;
    if (event.ctrlKey) {
      if (event.code === "KeyS") interaction.openSaveMenu();
      if (event.code === "KeyR") interaction.openRestoreMenu();
      if (event.code === "KeyM") interaction.toggleMusic();
      if (event.code === "KeyF") interaction.toggleSound();
      if (event.code === "KeyD") interaction.cycleDetail();
      if (event.code === "KeyQ") interaction.openQuitMenu();
      if (["KeyS", "KeyR", "KeyM", "KeyF", "KeyD", "KeyQ"].includes(event.code)) {
        event.preventDefault();
        return;
      }
    }
    const keyboardAttack = event.code === "Semicolon" ? 0
      : event.code === "KeyP" ? 1
        : event.code === "Period" ? 2
          : undefined;
    if (keyboardAttack !== undefined && interaction.beginKeyboardAttack(keyboardAttack)) {
      event.preventDefault();
      return;
    }
    if (event.code === "Escape") interaction.cancelCommand();
    if (event.code === "KeyM") interaction.openMap();
    if (event.code === "F1") interaction.openOptions();
    if (event.code === "F7") interaction.flipPanel();
    if (event.code === "F8") interaction.castPreparedRunes();
    if (event.code === "F9") interaction.useTrackingSkill();
    if (event.code === "F10") interaction.makeCamp();
    if (["F1", "F7", "F8", "F9", "F10"].includes(event.code)) event.preventDefault();
    if (event.code === "Backquote") {
      event.preventDefault();
      copyDiagnostic();
      return;
    }
    const mode = modeKeys[event.code];
    if (mode) {
      event.preventDefault();
      interaction.setMode(mode);
    }
  });
  window.addEventListener("keyup", (event) => {
    if (!["Semicolon", "KeyP", "Period"].includes(event.code)) return;
    if (interaction.releaseAttack()) event.preventDefault();
  });
  shell.addEventListener("pointerdown", (event) => {
    if (!player.remoteViewActive) return;
    if (!player.remoteViewCancelable) return;
    player.endRemoteView();
    view.dataset.remoteView = "false";
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true });
  let inventoryDrag: {
    pointerId: number;
    startClientX: number;
    startClientY: number;
    sourceX: number;
    sourceY: number;
    started: boolean;
  } | undefined;
  let sourceMovementPointerId: number | undefined;
  let sourceMovementCursorIndex: number | undefined;
  const viewPointerPoint = (event: PointerEvent): THREE.Vector2 | undefined => {
    if (document.pointerLockElement) return undefined;
    const bounds = view.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return undefined;
    if (
      event.clientX < bounds.left || event.clientX >= bounds.right ||
      event.clientY < bounds.top || event.clientY >= bounds.bottom
    ) return undefined;
    return new THREE.Vector2(
      (event.clientX - bounds.left) * 2 / bounds.width - 1,
      1 - (event.clientY - bounds.top) * 2 / bounds.height,
    );
  };
  const viewportMouseMotion = (event: PointerEvent) => {
    if (document.pointerLockElement) return undefined;
    const bounds = view.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return undefined;
    const inside = event.clientX >= bounds.left && event.clientX < bounds.right &&
      event.clientY >= bounds.top && event.clientY < bounds.bottom;
    if (!inside && sourceMovementPointerId !== event.pointerId) return undefined;
    return sourceViewportMouseMotion(
      THREE.MathUtils.clamp(event.clientX - bounds.left, 0, bounds.width),
      THREE.MathUtils.clamp(event.clientY - bounds.top, 0, bounds.height),
      bounds.width,
      bounds.height,
    );
  };
  const stopSourceMovement = (pointerId: number): boolean => {
    if (sourceMovementPointerId !== pointerId) return false;
    sourceMovementPointerId = undefined;
    player.setSourceMouseMotion(undefined);
    if (view.hasPointerCapture(pointerId)) view.releasePointerCapture(pointerId);
    return true;
  };
  view.addEventListener("pointerdown", (event) => {
    if (player.roamingSightActive) return;
    if (interaction.conversationActive) return;
    const screenPoint = viewPointerPoint(event);
    if (event.button === 2 && !interaction.beginAttack(screenPoint)) interaction.performContextAction(screenPoint);
    if (event.button === 0 && !interaction.releasePendingSpell(screenPoint)) {
      if (interaction.holdingObject) {
        interaction.throwHeldInWorld(screenPoint);
      } else {
        const motion = viewportMouseMotion(event);
        if (!motion) return;
        sourceMovementPointerId = event.pointerId;
        sourceMovementCursorIndex = motion.cursor;
        player.setSourceMouseMotion(motion);
        view.setPointerCapture(event.pointerId);
        event.preventDefault();
      }
    }
  });
  window.addEventListener("pointerup", (event) => {
    if (inventoryDrag?.pointerId === event.pointerId) {
      const drag = inventoryDrag;
      inventoryDrag = undefined;
      if (shell.hasPointerCapture(event.pointerId)) shell.releasePointerCapture(event.pointerId);
      if (!drag.started) {
        if (
          !interaction.conversationActive ||
          !interaction.handleConversationPoint(drag.sourceX, drag.sourceY)
        ) {
          interaction.handleHudPoint(drag.sourceX, drag.sourceY, 0);
        }
      } else if (interaction.conversationActive) {
        const shellBounds = shell.getBoundingClientRect();
        const x = (event.clientX - shellBounds.left) * 320 / shellBounds.width;
        const y = (event.clientY - shellBounds.top) * 200 / shellBounds.height;
        if (x >= 0 && x < 320 && y >= 0 && y < 200) interaction.endConversationDrag(x, y);
      } else {
        const viewBounds = view.getBoundingClientRect();
        const overView = event.clientX >= viewBounds.left && event.clientX < viewBounds.right &&
          event.clientY >= viewBounds.top && event.clientY < viewBounds.bottom;
        if (overView) {
          interaction.endInventoryDragInWorld(viewPointerPoint(event));
        } else {
          const shellBounds = shell.getBoundingClientRect();
          const x = (event.clientX - shellBounds.left) * 320 / shellBounds.width;
          const y = (event.clientY - shellBounds.top) * 200 / shellBounds.height;
          if (x >= 0 && x < 320 && y >= 0 && y < 200) interaction.endInventoryDragOnHud(x, y);
        }
      }
      event.preventDefault();
      return;
    }
    if (stopSourceMovement(event.pointerId)) {
      event.preventDefault();
      return;
    }
    if (event.button === 2) interaction.releaseAttack(viewPointerPoint(event));
  });
  shell.addEventListener("pointerdown", (event) => {
    const bounds = shell.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * 320 / bounds.width;
    const y = (event.clientY - bounds.top) * 200 / bounds.height;
    if (interaction.conversationActive) {
      if (interaction.canBeginConversationDrag(x, y, event.button)) {
        inventoryDrag = {
          pointerId: event.pointerId,
          startClientX: event.clientX,
          startClientY: event.clientY,
          sourceX: x,
          sourceY: y,
          started: false,
        };
        shell.setPointerCapture(event.pointerId);
        event.preventDefault();
      } else if (!interaction.handleConversationPoint(x, y)) {
        interaction.handleHudPoint(x, y, event.button);
      }
      return;
    }
    if (interaction.mapActive) {
      interaction.handleHudPoint(x, y, event.button);
      return;
    }
    if (view.contains(event.target as Node)) return;
    if (interaction.canBeginInventoryDrag(x, y, event.button)) {
      inventoryDrag = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        sourceX: x,
        sourceY: y,
        started: false,
      };
      shell.setPointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    interaction.handleHudPoint(x, y, event.button);
  });
  shell.addEventListener("pointermove", (event) => {
    const bounds = shell.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * 320 / bounds.width;
    const motion = viewportMouseMotion(event);
    sourceMovementCursorIndex = motion?.cursor;
    if (motion && sourceMovementPointerId === event.pointerId) player.setSourceMouseMotion(motion);
    if (inventoryDrag?.pointerId === event.pointerId && !inventoryDrag.started) {
      const distance = Math.hypot(
        event.clientX - inventoryDrag.startClientX,
        event.clientY - inventoryDrag.startClientY,
      );
      if (distance >= 4) {
        inventoryDrag.started = interaction.conversationActive
          ? interaction.beginConversationDrag(inventoryDrag.sourceX, inventoryDrag.sourceY)
          : interaction.beginInventoryDrag(inventoryDrag.sourceX, inventoryDrag.sourceY);
      }
    }
    sourceCursor.setFrame(interaction.cursorFrame(x, sourceMovementCursorIndex));
    sourceCursor.move(event.clientX, event.clientY);
  });
  window.addEventListener("pointercancel", (event) => {
    stopSourceMovement(event.pointerId);
    if (inventoryDrag?.pointerId === event.pointerId) {
      inventoryDrag = undefined;
      if (shell.hasPointerCapture(event.pointerId)) shell.releasePointerCapture(event.pointerId);
    }
  });
  shell.addEventListener("pointerleave", () => {
    sourceMovementCursorIndex = undefined;
    if (sourceMovementPointerId === undefined) sourceCursor.hide();
  });
  document.addEventListener("pointerlockchange", () => {
    if (document.pointerLockElement) sourceCursor.hide();
  });
  view.addEventListener("contextmenu", (event) => event.preventDefault());
  shell.addEventListener("contextmenu", (event) => event.preventDefault());
  updateRuntimeMetadata();
  postBitmapMessage(message, "You stand at the entrance to the Great Stygian Abyss.");

  const clock = new THREE.Clock();
  const handlePlayerDeath = async (): Promise<void> => {
    if (terminalSequenceTriggered) return;
    terminalSequenceTriggered = true;
    terminalMusicTheme = 11;
    refreshMusicTheme();
    player.setEnabled(false);
    document.exitPointerLock();
    shell.dataset.presentation = "true";
    const silverTreeLevel = interaction.silverTreeDungeonLevel;
    if (silverTreeLevel > 0) {
      await runSourceCutscene(presentation, 0x102, {
        playMusicTheme: presentationMusic,
        playSoundEffect: (soundId, velocityOffset) => soundEffects?.play(soundId, velocityOffset),
      });
      player.resurrectAtSilverTree();
      await changeLevel({ levelIndex: silverTreeLevel - 1, tileX: 32, tileY: 32, heading: 0, dropFromAbove: false });
      const tree = currentRuntime.assets.level.objects.find((object) =>
        object.itemId === 0x1ca && !object.hidden);
      if (tree) player.teleportToTile(tree.tileX, tree.tileY, 0);
      interaction.setPlayerStatus(player.status);
      shell.dataset.presentation = "false";
      terminalMusicTheme = undefined;
      terminalSequenceTriggered = false;
      player.setEnabled(true);
      refreshMusicTheme();
      return;
    }
    renderer.setAnimationLoop(null);
    await runSourceCutscene(presentation, 0x103, {
      playMusicTheme: presentationMusic,
      playSoundEffect: (soundId, velocityOffset) => soundEffects?.play(soundId, velocityOffset),
    });
    window.location.search = "";
  };
  const handleVictory = async (): Promise<void> => {
    if (terminalSequenceTriggered) return;
    terminalSequenceTriggered = true;
    terminalMusicTheme = 9;
    refreshMusicTheme();
    player.setEnabled(false);
    document.exitPointerLock();
    renderer.setAnimationLoop(null);
    shell.dataset.presentation = "true";
    const status = player.status;
    await runVictorySequence(presentation, {
      name: status.name,
      classIndex: status.classIndex,
      level: status.level,
      strength: status.strength,
      dexterity: status.dexterity,
      intelligence: status.intelligence,
      maximumVitality: status.maximumVitality,
      maximumMana: status.maximumMana,
      experience: status.experience,
      skills: status.skills,
      gameDays: player.gameDays,
    }, { playMusicTheme: presentationMusic });
    window.location.search = "";
  };
  endGameHandler = () => { void handleVictory(); };
  renderer.setAnimationLoop(() => {
    const delta = clock.getDelta();
    currentRuntime.assets.textureAnimation.update(delta);
    if (!launchingIntoVoid && !player.roamingSightActive && !interaction.conversationActive &&
      !interaction.mapActive && !interaction.worldFrozen) {
      currentRuntime.worldObjects.update(delta, camera);
    }
    player.setEncumbrance(interaction.inventoryWeightTenths, interaction.carryLimitTenths);
    player.setEquipmentEffects(interaction.equipmentEffects);
    const playerStatusChanged = player.update(delta);
    interaction.syncPlayerClock(player.status);
    if (playerStatusChanged) interaction.setPlayerStatus(player.status);
    interaction.syncPlayerSwimmingState();
    player.updateQuietness(delta, sourcePlayerMovementQuietness(
      interaction.quietnessScore,
      player.movementNoiseRatio,
      player.terrain !== "ground",
    ));
    if (player.consumeCurseFlash()) paletteLighting.flashColour(0xa8, 0.1);
    interaction.setCompassHeading(player.compassHeading);
    if (currentRuntime.assets.level.index === 8) {
      voidHazardTimer += delta;
      if (voidHazardTimer > 0.2 && sourceRandomMask(sourceRandom, 0x1f) === 0) {
        if (player.applyEtherealVoidHazard()) interaction.setPlayerStatus(player.status);
        paletteLighting.flashColour(0xb5, 0.05);
        view.dataset.flashColour = String(0xb5);
        player.shakeScreen(0x0f + sourceRandomModulo(sourceRandom, 0x1e));
        interaction.setCompassHeading(sourceRandomMask(sourceRandom, 0x0f));
        view.dataset.voidHazardCount = String(Number(view.dataset.voidHazardCount ?? 0) + 1);
      }
      if (voidHazardTimer >= 1) voidHazardTimer %= 1;
    } else {
      voidHazardTimer = 0;
    }
    interaction.update(delta);
    if (combatMusicTheme !== undefined && combatMusicDeadline <= performance.now()) {
      combatMusicTheme = undefined;
      refreshMusicTheme();
    }
    const playerPosition = player.basePosition;
    revealAutomap(currentRuntime.assets.level, playerPosition.worldX, playerPosition.mapY);
    view.dataset.worldX = playerPosition.worldX.toFixed(4);
    view.dataset.mapY = playerPosition.mapY.toFixed(4);
    view.dataset.height = playerPosition.height.toFixed(4);
    view.dataset.viewWorldX = camera.position.x.toFixed(4);
    view.dataset.viewMapY = (-camera.position.z).toFixed(4);
    view.dataset.viewHeight = camera.position.y.toFixed(4);
    view.dataset.viewPitch = camera.rotation.x.toFixed(6);
    view.dataset.viewYaw = camera.rotation.y.toFixed(6);
    view.dataset.viewRoll = camera.rotation.z.toFixed(6);
    view.dataset.lastImpactSpeed = player.landingDiagnostic.impactSpeed.toFixed(4);
    view.dataset.lastFallDamage = String(player.landingDiagnostic.damage);
    view.dataset.vitality = String(player.status.vitality);
    view.dataset.mana = String(player.status.mana);
    view.dataset.maximumMana = String(player.status.maximumMana);
    view.dataset.playerName = player.status.name;
    view.dataset.playerClass = String(player.status.classIndex);
    view.dataset.playerGender = String(player.status.gender ?? 0);
    view.dataset.playerAppearance = String(player.status.appearance ?? 0);
    view.dataset.terrain = player.terrain;
    view.dataset.screenShake = String(player.screenShakeActive);
    view.dataset.moongateSuction = String(player.moongateSuctionActive);
    view.dataset.roamingSight = String(player.roamingSightActive);
    view.dataset.projectileCount = String(currentRuntime.worldObjects.projectileCount);
    view.dataset.animoCount = String(currentRuntime.worldObjects.animoCount);
    view.dataset.musicPlayingTheme = sourceMusic?.currentTheme === undefined ? "" : String(sourceMusic.currentTheme);
    view.dataset.musicContext = sourceMusic?.contextState ?? "unavailable";
    if (player.status.vitality <= 0) {
      void handlePlayerDeath();
      return;
    }
    if (!interaction.conversationActive && !interaction.mapActive) {
      currentRuntime.activation.updatePlayerPosition(
        playerPosition.worldX,
        playerPosition.mapY,
        playerPosition.height,
      );
    }
    paletteLighting.render(scene, camera);
  });
  if (search.has("capture")) {
    // Frame oracle hook for scripts/capture-frames.mjs. It is only installed
    // when the capture parameter is present so ordinary play carries no cost,
    // and it reports the raw renderer buffers rather than the composited view
    // because a texture defect and a lighting defect look identical in colour.
    window.uwSourceFrameCapture = {
      setPose: (worldX, mapY, yaw, pitch = 0) => {
        player.setPose(worldX, mapY, yaw, pitch);
      },
      setLightProfile: (profile) => {
        paletteLighting.setLightProfile(profile);
        // readFrame reports the dataset value, so record the override here or
        // every capture claims the ambient profile it did not use.
        view.dataset.lightProfile = String(profile);
      },
      // Diagnostic access to the live scene graph, so a capture harness can
      // inspect object placement without screen-space guesswork.
      scene: () => scene,
      saveNative: (slot) => {
        // Reuses the ordinary save path, which also persists the DOS-format
        // archive under nativeSaveStorageKey. The frame oracle reads it from
        // there to boot the same state in the original executable.
        interaction.callbacks.saveGame?.(slot);
      },
      readFrame: () => {
        const buffers = paletteLighting.readSourceFrameBuffers();
        return {
          width: buffers.width,
          height: buffers.height,
          indices: bytesToBase64(buffers.indices),
          tiles: bytesToBase64(buffers.tiles),
          worldX: Number(view.dataset.viewWorldX),
          mapY: Number(view.dataset.viewMapY),
          eyeHeight: Number(view.dataset.viewHeight),
          yaw: Number(view.dataset.viewYaw),
          pitch: Number(view.dataset.viewPitch),
          lightProfile: Number(view.dataset.lightProfile ?? 0),
        };
      },
    };
  }
  if (search.get("victory") === "1") void handleVictory();
  if (search.get("void") === "1") launchIntoVoid();

  const resumeAudio = (): void => {
    void sourceMusic?.resume().catch(() => undefined);
    void soundEffects?.resume().catch(() => undefined);
  };
  window.addEventListener("keydown", resumeAudio, { passive: true });
  shell.addEventListener("pointerdown", resumeAudio, { passive: true });
  window.addEventListener("beforeunload", () => {
    sourceMusic?.dispose();
    soundEffects?.dispose();
  }, { once: true });
}

start().catch((error: unknown) => {
  const message = requiredElement<HTMLElement>("#message");
  postBitmapMessage(message, error instanceof Error ? error.message : String(error));
  message.classList.add("error");
  console.error(error);
});
