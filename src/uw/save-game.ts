import type { ActivationState } from "./activation";
import type { Level, LevelObject, Tile } from "./formats";
import type { InteractionSnapshot } from "./interaction";
import type { PlayerSnapshot } from "./player";

export const SAVE_STORAGE_KEY = "ultima-underworld-save-1";

export interface LevelSnapshot {
  index: number;
  tiles: Tile[];
  objects: LevelObject[];
  automap: number[];
  mapNotes: Array<{ text: string; x: number; y: number }>;
  removedObjectIndices: number[];
}

export interface BrowserSaveGame {
  version: 1;
  currentLevel: number;
  player: PlayerSnapshot;
  interaction: InteractionSnapshot;
  activationVariables: number[];
  activationBitVariables: number[];
  levels: LevelSnapshot[];
}

function cloneObject(object: LevelObject): LevelObject {
  return { ...object, mobile: object.mobile ? { ...object.mobile } : undefined };
}

export function snapshotLevel(level: Level, removedObjectIndices: readonly number[]): LevelSnapshot {
  return {
    index: level.index,
    tiles: level.tiles.map((tile) => ({ ...tile })),
    objects: level.objects.map(cloneObject),
    automap: [...level.automap],
    mapNotes: level.mapNotes.map((note) => ({ ...note })),
    removedObjectIndices: [...removedObjectIndices],
  };
}

export function restoreLevel(level: Level, snapshot: LevelSnapshot): void {
  if (snapshot.index !== level.index || snapshot.tiles.length !== level.tiles.length) {
    throw new Error(`Save level ${snapshot.index + 1} does not match loaded level ${level.index + 1}`);
  }
  level.tiles = snapshot.tiles.map((tile) => ({ ...tile }));
  level.objects = snapshot.objects.map(cloneObject);
  level.objectTable = new Array(1024);
  for (const object of level.objects) {
    if (object.listIndex >= 0 && object.listIndex < level.objectTable.length) level.objectTable[object.listIndex] = object;
  }
  level.automap = Uint8Array.from(snapshot.automap);
  level.mapNotes = snapshot.mapNotes.map((note) => ({ ...note }));
}

export function restoreActivationState(state: ActivationState, save: BrowserSaveGame): void {
  state.variables.set(save.activationVariables);
  state.bitVariables.clear();
  for (const variable of save.activationBitVariables) state.bitVariables.add(variable);
}

export function parseBrowserSave(raw: string | null): BrowserSaveGame | undefined {
  if (!raw) return undefined;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1) return undefined;
  return parsed as BrowserSaveGame;
}
