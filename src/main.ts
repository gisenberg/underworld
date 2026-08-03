import * as THREE from "three";
import "./style.css";
import { ActivationSystem, createActivationState, type TeleportDestination } from "./uw/activation";
import { loadGameAssets, type GameAssets } from "./uw/assets";
import { buildLevelMeshes } from "./uw/geometry";
import { InteractionController, type InteractionMode, type PanelMode } from "./uw/interaction";
import { WorldObjects } from "./uw/objects";
import { PlayerController } from "./uw/player";
import type { LevelObject } from "./uw/formats";
import { BitmapMessageRenderer } from "./uw/bitmap-font";
import { revealAutomap } from "./uw/automap";
import { PaletteLightingRenderer } from "./uw/lighting";
import {
  SAVE_STORAGE_KEY,
  parseBrowserSave,
  restoreActivationState,
  restoreLevel,
  snapshotLevel,
  type BrowserSaveGame,
} from "./uw/save-game";

const VIEW_WIDTH = 172;
const VIEW_HEIGHT = 112;

interface LevelRuntime {
  assets: GameAssets;
  meshes: ReturnType<typeof buildLevelMeshes>;
  worldObjects: WorldObjects;
  activation: ActivationSystem;
}

function requiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing required element ${selector}`);
  return element;
}

async function start(): Promise<void> {
  const view = requiredElement<HTMLElement>("#view");
  const shell = requiredElement<HTMLElement>("#game-shell");
  const hud = requiredElement<HTMLCanvasElement>("#hud");
  const interactionOverlay = requiredElement<HTMLCanvasElement>("#interaction-overlay");
  const quantityInput = requiredElement<HTMLInputElement>("#quantity-input");
  const message = requiredElement<HTMLElement>("#message");
  const messageBitmap = requiredElement<HTMLCanvasElement>("#message-bitmap");
  const hudContext = hud.getContext("2d");
  if (!hudContext) throw new Error("2D canvas is unavailable");

  const search = new URLSearchParams(window.location.search);
  let restoredSave: BrowserSaveGame | undefined;
  if (search.get("resume") === "1") {
    try {
      restoredSave = parseBrowserSave(localStorage.getItem(SAVE_STORAGE_KEY));
    } catch {
      localStorage.removeItem(SAVE_STORAGE_KEY);
    }
  }
  const requestedLevel = Number(search.get("level") ?? 0);
  const levelIndex = Number.isInteger(requestedLevel) && requestedLevel >= 0 && requestedLevel < 9
    ? requestedLevel
    : 0;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(90, VIEW_WIDTH / VIEW_HEIGHT, 0.015, 9);
  const headLight = new THREE.PointLight(0xffffff, 3, 8, 1);
  camera.add(headLight);
  scene.add(new THREE.AmbientLight(0xffffff, 0.18));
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
  let playerDamageHandler: (amount: number, poison: boolean) => void = () => undefined;
  let currentRuntime: LevelRuntime;
  let player: PlayerController;
  let interaction: InteractionController;
  let changingLevel = false;

  const updateRuntimeMetadata = (): void => {
    view.dataset.level = String(currentRuntime.assets.level.index + 1);
    view.dataset.triangleCount = String(currentRuntime.meshes.triangleCount);
    view.dataset.doorCount = String(currentRuntime.worldObjects.doorCount);
    view.dataset.critterCount = String(currentRuntime.worldObjects.critterCount);
  };

  const handleTeleport = (destination: TeleportDestination): void => {
    if (destination.levelIndex === currentRuntime.assets.level.index) {
      player.teleportToTile(destination.tileX, destination.tileY, destination.heading);
    } else {
      void changeLevel(destination);
    }
  };

  const createRuntime = async (index: number): Promise<LevelRuntime> => {
    const assets = await loadGameAssets(index);
    const savedLevel = restoredSave?.levels.find((level) => level.index === index);
    if (savedLevel) restoreLevel(assets.level, savedLevel);
    const meshes = buildLevelMeshes(assets.level, assets.wallTextures, assets.floorTextures);
    const worldObjects = new WorldObjects(assets.level, assets, {
      damagePlayer: (damage, poisonDamage, equipmentDamage) => {
        if (!player) return;
        player.applyCombatDamage(damage, poisonDamage);
        interaction?.setPlayerStatus(player.status);
        interaction?.damageArmour(equipmentDamage);
      },
      damagePlayerWeapon: (equipmentDamage) => interaction?.damageWeapon(equipmentDamage),
      playerDefense: () => interaction?.combatDefense ?? 0,
      playerDetectionModifier: () => interaction?.visibilityModifier ?? 1,
      worldChanged: updateRuntimeMetadata,
      critterKilled: (experience) => {
        if (!player) return;
        const progress = player.addExperience(experience);
        interaction?.setPlayerStatus(player.status);
        if (progress.leveled) {
          message.textContent = `${assets.strings.get(1, 147).trimEnd()} ${progress.level}`;
        }
      },
      talkToNpc: (object) => interaction?.startConversation(object),
    });
    if (savedLevel) worldObjects.restoreRemovedObjectIndices(savedLevel.removedObjectIndices);
    let runtime: LevelRuntime;
    const activation = new ActivationSystem(assets.level, worldObjects, assets.strings, {
      showMessage: (text) => { message.textContent = text.trimEnd(); },
      teleport: handleTeleport,
      inventory: () => playerInventoryProvider(),
      terrainChanged: () => {
        const rebuilt = buildLevelMeshes(assets.level, assets.wallTextures, assets.floorTextures);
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
      damagePlayer: (amount, poison) => playerDamageHandler(amount, poison),
      launchProjectile: (event) => { runtime.worldObjects.launchProjectile(event); },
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
      const nextRuntime = await getRuntime(destination.levelIndex);
      scene.remove(currentRuntime.meshes.group, currentRuntime.worldObjects.group);
      currentRuntime = nextRuntime;
      scene.add(currentRuntime.meshes.group, currentRuntime.worldObjects.group);
      player.setLevel(currentRuntime.assets.level);
      interaction.changeWorld(
        currentRuntime.worldObjects,
        currentRuntime.activation,
        currentRuntime.assets,
      );
      player.teleportToTile(destination.tileX, destination.tileY, destination.heading);
      updateRuntimeMetadata();
      const updatedSearch = new URLSearchParams(window.location.search);
      updatedSearch.set("level", String(destination.levelIndex));
      updatedSearch.delete("pose");
      window.history.replaceState(null, "", `?${updatedSearch.toString()}`);
    } finally {
      changingLevel = false;
    }
  }

  currentRuntime = await getRuntime(levelIndex);
  const paletteLighting = new PaletteLightingRenderer(
    renderer,
    VIEW_WIDTH,
    VIEW_HEIGHT,
    currentRuntime.assets.palette,
    currentRuntime.assets.lighting,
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
  );
  const pose = search.get("pose")?.split(",").map(Number);
  if ((pose?.length === 3 || pose?.length === 4) && pose.every(Number.isFinite)) {
    player.setPose(pose[0]!, pose[1]!, pose[2]!, pose[3] ?? 0);
  }
  if (restoredSave) player.restore(restoredSave.player);
  player.attachPointerLock(view);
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
        const consumed = player.consumeFood(nutrition, itemId);
        if (consumed) interaction.setPlayerStatus(player.status);
        return consumed;
      },
      lightChanged: (brightness, monochrome = false) => {
        headLight.intensity = 3 + brightness * 0.8;
        headLight.distance = 8 + brightness;
        paletteLighting.setLightProfile(brightness);
        paletteLighting.setMonochrome(monochrome);
        view.dataset.lightProfile = String(brightness);
        view.dataset.monochrome = String(monochrome);
      },
      worldChanged: updateRuntimeMetadata,
      conversationChanged: (active) => {
        player.setEnabled(!active);
        if (active && document.pointerLockElement) void document.exitPointerLock();
      },
      playerSkillChanged: (skill, value) => player.setSkill(skill, value),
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
      damagePlayer: (amount) => {
        player.applyCombatDamage(amount, 0);
        interaction.setPlayerStatus(player.status);
      },
      applyPlayerSpellEffect: (effect, duration) => player.applySpellEffect(effect, duration),
      mapChanged: (active) => {
        player.setEnabled(!active);
        if (active && document.pointerLockElement) void document.exitPointerLock();
      },
      requestMapLevel: async (index) => (await getRuntime(index)).assets,
      playerMapPosition: () => ({ ...player.basePosition, levelIndex: currentRuntime.assets.level.index }),
      saveGame: () => {
        const save: BrowserSaveGame = {
          version: 1,
          currentLevel: currentRuntime.assets.level.index,
          player: player.snapshot(),
          interaction: interaction.snapshot(),
          activationVariables: [...activationState.variables],
          activationBitVariables: [...activationState.bitVariables],
          levels: [...loadedRuntimes.values()].map((runtime) => snapshotLevel(
            runtime.assets.level,
            runtime.worldObjects.removedObjectIndices(),
          )),
        };
        localStorage.setItem(SAVE_STORAGE_KEY, JSON.stringify(save));
        message.textContent = "Game saved.";
      },
      restoreGame: () => {
        const save = parseBrowserSave(localStorage.getItem(SAVE_STORAGE_KEY));
        if (!save) {
          message.textContent = "No saved game is available.";
          return;
        }
        const restoredSearch = new URLSearchParams();
        restoredSearch.set("level", String(save.currentLevel));
        restoredSearch.set("resume", "1");
        window.location.search = restoredSearch.toString();
      },
      quitGame: () => {
        window.location.search = "";
      },
    },
  );
  playerInventoryProvider = () => interaction.inventoryObjects();
  playerDamageHandler = (amount, poison) => {
    player.applyTrapDamage(amount, poison);
    interaction.setPlayerStatus(player.status);
  };
  interaction.setPlayerStatus(player.status);
  if (restoredSave) interaction.restore(restoredSave.interaction);
  const requestedPanel = search.get("panel");
  if (["inventory", "stats", "runes"].includes(requestedPanel ?? "")) {
    interaction.setPanelMode(requestedPanel as PanelMode, false);
  }
  if (search.get("runes") === "all") {
    player.setSkill(7, 30);
    player.setSkill(9, 30);
    interaction.setPlayerStatus(player.status);
    for (let rune = 0; rune < 24; rune += 1) interaction.learnRune(rune);
  }
  const modeKeys: Partial<Record<string, InteractionMode>> = {
    KeyT: "talk",
    KeyL: "look",
    KeyG: "pickup",
    KeyU: "use",
    KeyF: "attack",
  };
  window.addEventListener("keydown", (event) => {
    if (interaction.handleConversationKey(event)) return;
    if (interaction.handleMapKey(event)) return;
    if (event.repeat) return;
    if (event.code === "KeyM") interaction.openMap();
    if (event.code === "KeyE") interaction.performDirectUse();
    if (event.code === "KeyQ") interaction.dropHeldInWorld();
    const mode = modeKeys[event.code];
    if (mode) interaction.setMode(mode);
  });
  view.addEventListener("pointerdown", (event) => {
    if (interaction.conversationActive) return;
    if (event.button === 2 && !interaction.beginAttack()) interaction.performContextAction();
    if (event.button === 0) interaction.dropHeldInWorld();
  });
  window.addEventListener("pointerup", (event) => {
    if (interaction.conversationActive) return;
    if (event.button === 2) interaction.releaseAttack();
  });
  shell.addEventListener("pointerdown", (event) => {
    const bounds = shell.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * 320 / bounds.width;
    const y = (event.clientY - bounds.top) * 200 / bounds.height;
    if (interaction.conversationActive) {
      interaction.handleConversationPoint(x, y);
      return;
    }
    if (interaction.mapActive) {
      interaction.handleHudPoint(x, y, event.button);
      return;
    }
    if (view.contains(event.target as Node)) return;
    interaction.handleHudPoint(x, y, event.button);
  });
  view.addEventListener("contextmenu", (event) => event.preventDefault());
  shell.addEventListener("contextmenu", (event) => event.preventDefault());
  updateRuntimeMetadata();
  message.textContent = "You stand at the entrance to the Great Stygian Abyss.";

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const delta = clock.getDelta();
    currentRuntime.assets.textureAnimation.update(delta);
    if (!interaction.conversationActive && !interaction.mapActive && !interaction.worldFrozen) {
      currentRuntime.worldObjects.update(delta, camera);
    }
    if (player.update(delta)) interaction.setPlayerStatus(player.status);
    interaction.setCompassHeading(player.compassHeading);
    interaction.update(delta);
    const playerPosition = player.basePosition;
    revealAutomap(currentRuntime.assets.level, playerPosition.worldX, playerPosition.mapY);
    view.dataset.worldX = playerPosition.worldX.toFixed(4);
    view.dataset.mapY = playerPosition.mapY.toFixed(4);
    view.dataset.vitality = String(player.status.vitality);
    view.dataset.mana = String(player.status.mana);
    view.dataset.terrain = player.terrain;
    view.dataset.projectileCount = String(currentRuntime.worldObjects.projectileCount);
    if (!interaction.conversationActive && !interaction.mapActive) {
      currentRuntime.activation.updatePlayerPosition(
        playerPosition.worldX,
        playerPosition.mapY,
        playerPosition.height,
      );
    }
    paletteLighting.render(scene, camera);
  });
}

start().catch((error: unknown) => {
  const message = requiredElement<HTMLElement>("#message");
  message.textContent = error instanceof Error ? error.message : String(error);
  message.classList.add("error");
  console.error(error);
});
