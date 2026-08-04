import { bitmapTextWidth, parseBitmapFont, type BitmapFont } from "./bitmap-font";
import { SourceAudio } from "./audio";
import { CharacterGenerator, type PlayerCharacter } from "./character-generation";
import { CutsceneAnimation } from "./cutscene";
import { cutsceneFileName, parseCutsceneCommands, type CutsceneCommand } from "./cutscene-control";
import { expandIndexedPixels, parseGraphicArchive, parsePalette, type GraphicFrame } from "./formats";
import { parseGameStrings, type GameStrings } from "./game-data";
import { parseBrowserSave, SAVE_SLOT_COUNT, saveStorageKey } from "./save-game";
import { SourceCursor } from "./source-cursor";

const SCREEN_WIDTH = 320;
const SCREEN_HEIGHT = 200;
const MENU_BUTTON_COORDINATES = [[98, 81], [81, 104], [72, 128], [85, 153]] as const;
const MENU_HIT_TOPS = [81, 104, 128, 153, 181] as const;
const SPLASH_SECONDS = 4;
const TITLE_FRAME_SECONDS = 0.2;
const TITLE_FADE_SECONDS = 0.8;
const CREDITS_FRAME_SECONDS = 3;
const CREDITS_CROSSFADE_SECONDS = 0.5;

interface PresentationAssets {
  menu: Uint8Array;
  menuPalette: Uint8Array;
  menuButtons: Array<GraphicFrame | null>;
  characterBackground: Uint8Array;
  characterPalette: Uint8Array;
  characterButtons: Array<GraphicFrame | null>;
  characterFont: BitmapFont;
  strings: GameStrings;
  generator: CharacterGenerator;
  splashes: Uint8Array[];
  splashPalette: Uint8Array;
  title: CutsceneAnimation;
  credits: CutsceneAnimation;
  introductionCommands: CutsceneCommand[];
  cutsceneFont: BitmapFont;
  victoryMessage: Uint8Array;
  victoryStats: Uint8Array;
  victoryPalette: Uint8Array;
  victoryFont: BitmapFont;
  cursorFrames: Array<GraphicFrame | null>;
  cursorPalette: Uint8Array;
}

interface ButtonArea {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PresentationResult =
  | { kind: "new-game"; character: PlayerCharacter }
  | { kind: "resume"; level: number; slot: number };

export interface VictoryStats {
  name: string;
  classIndex: number;
  level: number;
  strength: number;
  dexterity: number;
  intelligence: number;
  maximumVitality: number;
  maximumMana: number;
  experience: number;
  skills: readonly number[];
  gameDays?: number;
}

export interface PresentationCallbacks {
  playMusicTheme?(theme: number): void;
  playSoundEffect?(soundId: number, velocityOffset?: number): void;
  random?(): number;
}

export interface SourceCutsceneCommandEffect {
  cancelable?: boolean;
  clearSubtitle?: boolean;
  pauseSeconds?: number;
  repeatCount?: number;
  soundEffect?: { soundId: number; velocityOffset: number };
  waitForVoice?: boolean;
}

export interface SourceCutsceneRepeatState {
  endFrame: number;
  frame: number;
  remaining: number;
}

export function advanceSourceCutsceneRepeat(
  state: SourceCutsceneRepeatState,
): { frame: number; next?: SourceCutsceneRepeatState } {
  const frame = state.frame;
  const nextFrame = frame + 1;
  if (nextFrame <= state.endFrame) {
    return { frame, next: { ...state, frame: nextFrame } };
  }
  const remaining = state.remaining - 1;
  return remaining > 0
    ? { frame, next: { ...state, frame: 0, remaining } }
    : { frame };
}

export function sourceCutsceneCommandEffect(
  command: CutsceneCommand,
  digitalAudio = true,
): SourceCutsceneCommandEffect {
  const [first = 0, second = 0] = command.parameters;
  if (command.functionNumber === 1) return { clearSubtitle: true };
  if (command.functionNumber === 3) return { pauseSeconds: first / 2 };
  if (command.functionNumber === 7) return { repeatCount: first };
  if (command.functionNumber === 12) return { cancelable: (first & 1) !== 0 };
  if (command.functionNumber === 14) {
    return {
      pauseSeconds: digitalAudio ? second : first,
      waitForVoice: digitalAudio,
    };
  }
  if (command.functionNumber === 15) {
    return { soundEffect: { soundId: 17, velocityOffset: 0x40 } };
  }
  return {};
}

async function loadBytes(path: string): Promise<Uint8Array> {
  const assetUrl = `${import.meta.env.BASE_URL}${path.replace(/^\/+/, "")}`;
  const response = await fetch(assetUrl);
  if (!response.ok) throw new Error(`Could not load ${assetUrl}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function loadPresentationAssets(random: () => number = Math.random): Promise<PresentationAssets> {
  const [
    palettes,
    auxiliaryPalettes,
    menu,
    menuButtonBytes,
    characterBackground,
    characterButtonBytes,
    characterFontBytes,
    stringBytes,
    characterData,
    skillData,
    firstSplash,
    secondSplash,
    titleBytes,
    creditsBytes,
    introductionCommands,
    cutsceneFontBytes,
    victoryMessage,
    victoryStats,
    victoryFontBytes,
    cursorBytes,
  ] = await Promise.all([
    loadBytes("/DATA/PALS.DAT"),
    loadBytes("/DATA/ALLPALS.DAT"),
    loadBytes("/DATA/OPSCR.BYT"),
    loadBytes("/DATA/OPBTN.GR"),
    loadBytes("/DATA/CHARGEN.BYT"),
    loadBytes("/DATA/CHRBTNS.GR"),
    loadBytes("/DATA/FONTCHAR.SYS"),
    loadBytes("/DATA/STRINGS.PAK"),
    loadBytes("/DATA/CHRGEN.DAT"),
    loadBytes("/DATA/SKILLS.DAT"),
    loadBytes("/DATA/PRES1.BYT"),
    loadBytes("/DATA/PRES2.BYT"),
    loadBytes("/CUTS/CS011.N01"),
    loadBytes("/CUTS/CS012.N01"),
    loadBytes("/CUTS/CS000.N00"),
    loadBytes("/DATA/FONTBIG.SYS"),
    loadBytes("/DATA/WIN1.BYT"),
    loadBytes("/DATA/WIN2.BYT"),
    loadBytes("/DATA/FONT5X6P.SYS"),
    loadBytes("/DATA/CURSORS.GR"),
  ]);
  for (const [name, bitmap] of [["OPSCR.BYT", menu], ["CHARGEN.BYT", characterBackground], ["PRES1.BYT", firstSplash], ["PRES2.BYT", secondSplash]] as const) {
    if (bitmap.byteLength !== SCREEN_WIDTH * SCREEN_HEIGHT) {
      throw new Error(`${name} has ${bitmap.byteLength} pixels instead of 64000`);
    }
  }
  return {
    menu,
    menuPalette: parsePalette(palettes, 2),
    menuButtons: parseGraphicArchive(menuButtonBytes, auxiliaryPalettes),
    characterBackground,
    characterPalette: parsePalette(palettes, 3),
    characterButtons: parseGraphicArchive(characterButtonBytes, auxiliaryPalettes),
    characterFont: parseBitmapFont(characterFontBytes),
    strings: parseGameStrings(stringBytes),
    generator: new CharacterGenerator(characterData, skillData, random),
    splashes: [firstSplash, secondSplash],
    splashPalette: parsePalette(palettes, 5),
    title: new CutsceneAnimation(titleBytes),
    credits: new CutsceneAnimation(creditsBytes),
    introductionCommands: parseCutsceneCommands(introductionCommands),
    cutsceneFont: parseBitmapFont(cutsceneFontBytes),
    victoryMessage,
    victoryStats,
    victoryPalette: parsePalette(palettes, 7),
    victoryFont: parseBitmapFont(victoryFontBytes),
    cursorFrames: parseGraphicArchive(cursorBytes, auxiliaryPalettes),
    cursorPalette: parsePalette(palettes, 0),
  };
}

function pasteFrame(target: Uint8Array, frame: GraphicFrame | null | undefined, x: number, y: number): void {
  if (!frame) return;
  for (let sourceY = 0; sourceY < frame.height; sourceY += 1) {
    const destinationY = y + sourceY;
    if (destinationY < 0 || destinationY >= SCREEN_HEIGHT) continue;
    for (let sourceX = 0; sourceX < frame.width; sourceX += 1) {
      const destinationX = x + sourceX;
      if (destinationX < 0 || destinationX >= SCREEN_WIDTH) continue;
      const pixel = frame.pixels[sourceY * frame.width + sourceX]!;
      if (pixel !== 0) target[destinationY * SCREEN_WIDTH + destinationX] = pixel;
    }
  }
}

function indexedTextWidth(font: BitmapFont, text: string): number {
  return bitmapTextWidth(font, text);
}

function drawIndexedText(
  target: Uint8Array,
  font: BitmapFont,
  text: string,
  x: number,
  y: number,
  color: number,
  alignment: 0 | 1 | 2 = 0,
): void {
  const width = indexedTextWidth(font, text);
  let cursorX = alignment === 1 ? x - Math.floor(width / 2) : alignment === 2 ? x - width : x;
  for (const character of text) {
    const glyph = font.glyphs[character.charCodeAt(0)] ?? font.glyphs[63];
    if (!glyph) continue;
    for (let glyphY = 0; glyphY < font.height; glyphY += 1) {
      const destinationY = y + glyphY;
      if (destinationY < 0 || destinationY >= SCREEN_HEIGHT) continue;
      for (let glyphX = 0; glyphX < glyph.width; glyphX += 1) {
        const destinationX = cursorX + glyphX;
        if (
          destinationX >= 0 &&
          destinationX < SCREEN_WIDTH &&
          glyph.pixels[glyphY * glyph.width + glyphX]
        ) target[destinationY * SCREEN_WIDTH + destinationX] = color;
      }
    }
    // The stored glyph width is the advance and already carries the trailing
    // gap column, exactly as drawBitmapText documents. The extra pixel that
    // used to be added here made the drawn text one pixel per character wider
    // than bitmapTextWidth measures, which pushed every centred introduction
    // line right of centre by half that difference.
    cursorX += glyph.width;
  }
}

function rotatePaletteBackward(palette: Uint8Array, start: number, count: number): void {
  const saved = palette.slice((start + count - 1) * 4, (start + count) * 4);
  palette.copyWithin((start + 1) * 4, start * 4, (start + count - 1) * 4);
  palette.set(saved, start * 4);
}

const TRANSPARENT_CUTSCENES = new Set([0o401, 0o402, 0o403, 0o404, 0o410]);
export const SMALL_CUTSCENE_OFFSET_X = -96;
export const SMALL_CUTSCENE_OFFSET_Y = -67;

export function expandSmallCutsceneFrame(
  pixels: Uint8Array,
  palette: Uint8Array,
  brightness: number,
): Uint8ClampedArray<ArrayBuffer> {
  const adjusted = palette.slice();
  const amount = Math.max(0, Math.min(1, brightness));
  for (let offset = 0; offset < adjusted.length; offset += 4) {
    adjusted[offset] = Math.round(adjusted[offset]! * amount);
    adjusted[offset + 1] = Math.round(adjusted[offset + 1]! * amount);
    adjusted[offset + 2] = Math.round(adjusted[offset + 2]! * amount);
  }
  const expanded = new Uint8ClampedArray(expandIndexedPixels(pixels, adjusted));
  for (let index = 0; index < pixels.length; index += 1) {
    expanded[index * 4 + 3] = pixels[index] === 0 ? 0 : 255;
  }
  return expanded;
}

export function compositeCutsceneFrame(
  previous: Uint8Array,
  next: Uint8Array,
  transparentIndex = 255,
): Uint8Array<ArrayBuffer> {
  if (previous.byteLength !== next.byteLength) throw new RangeError("Cutscene frame sizes do not match");
  const composited = new Uint8Array(previous.byteLength);
  composited.set(previous);
  for (let index = 0; index < next.length; index += 1) {
    if (next[index] !== transparentIndex) composited[index] = next[index]!;
  }
  return composited;
}

class PresentationController {
  private readonly context: CanvasRenderingContext2D;
  private readonly sourceCursor: SourceCursor;
  private readonly framePixels = new Uint8Array(SCREEN_WIDTH * SCREEN_HEIGHT);
  private readonly menuPalette: Uint8Array;
  private readonly buttonAreas: ButtonArea[] = [];
  private screen = "loading";
  private menuSelection = -1;
  private splashIndex = 0;
  private splashTimer: number | undefined;
  private animationFrame: number | undefined;
  private previousTime = 0;
  private titleElapsed = 0;
  private titleFrame = 0;
  private titleStarted = 0;
  private creditsFrame = 0;
  private creditsStarted = 0;
  private introductionElapsed = 0;
  private cutsceneNumber = 0;
  private currentCutsceneFileNumber = 0;
  private standaloneCutscene = false;
  private smallCutscene = false;
  private cutsceneEnding = false;
  private resolveCutscene: (() => void) | undefined;
  private readonly introductionAnimations = new Map<string, CutsceneAnimation>();
  private readonly introductionVoices = new Map<number, Uint8Array>();
  private readonly sourceAudio = new SourceAudio();
  private introductionSegments: CutsceneCommand[][] = [];
  private introductionSegment = 0;
  private introductionSegmentFrame = 0;
  private introductionAnimationFrame = 0;
  private introductionExtension = 1;
  private introductionPixels = new Uint8Array(SCREEN_WIDTH * SCREEN_HEIGHT);
  private introductionPalette = new Uint8Array(256 * 4);
  private introductionSubtitle = "";
  private introductionTextColor = 240;
  private introductionBrightness = 0;
  private introductionFade: { from: number; to: number; elapsed: number; duration: number } | undefined;
  private introductionPause = 0;
  private introductionWaitForVoice = false;
  private introductionCancelable = true;
  private introductionRepeat: SourceCutsceneRepeatState | undefined;
  private readonly introductionCommandLog: string[] = [];
  private characterStage = 0;
  private skillPage = 0;
  private characterSelection = 0;
  private characterName = "";
  private pointerSelection = -1;
  private journeySelection = 0;
  private resolveResult!: (result: PresentationResult) => void;
  private readonly hasSave: boolean;
  private readonly savedSlots: Array<{ slot: number; level: number; name: string }>;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly assets: PresentationAssets,
    private readonly callbacks: PresentationCallbacks = {},
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Presentation canvas is unavailable");
    this.context = context;
    if (!canvas.parentElement) throw new Error("Presentation canvas has no game shell");
    const cursorCanvas = canvas.parentElement.querySelector<HTMLCanvasElement>("#source-cursor");
    if (!cursorCanvas) throw new Error("Presentation source cursor is unavailable");
    this.sourceCursor = new SourceCursor(cursorCanvas, canvas.parentElement, assets.cursorPalette);
    this.sourceCursor.setFrame(assets.cursorFrames[0]);
    this.canvas.style.cursor = "none";
    this.menuPalette = assets.menuPalette.slice();
    this.savedSlots = [];
    for (let slot = 1; slot <= SAVE_SLOT_COUNT; slot += 1) {
      try {
        const save = parseBrowserSave(localStorage.getItem(saveStorageKey(slot)));
        if (save) this.savedSlots.push({ slot, level: save.currentLevel, name: save.player.name ?? `Save ${slot}` });
      } catch {
        localStorage.removeItem(saveStorageKey(slot));
      }
    }
    this.hasSave = this.savedSlots.length > 0;
  }

  run(initialScreen?: "menu" | "chargen"): Promise<PresentationResult> {
    this.canvas.hidden = false;
    this.canvas.dataset.active = "true";
    this.canvas.addEventListener("pointerdown", this.handlePointerDown);
    this.canvas.addEventListener("pointermove", this.handlePointerMove);
    this.canvas.addEventListener("pointermove", this.handlePresentationCursor);
    this.canvas.addEventListener("pointerleave", this.hidePresentationCursor);
    this.canvas.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("keydown", this.handleKeyDown);
    if (initialScreen === "menu") this.showMenu();
    else if (initialScreen === "chargen") this.beginCharacterGeneration();
    else if (this.hasSave) this.beginTitle();
    else this.showSplash(0);
    return new Promise((resolve) => { this.resolveResult = resolve; });
  }

  runCutscene(cutsceneNumber: number): Promise<void> {
    this.canvas.hidden = false;
    this.canvas.dataset.active = "true";
    this.canvas.addEventListener("pointerdown", this.handlePointerDown);
    window.addEventListener("keydown", this.handleKeyDown);
    this.standaloneCutscene = true;
    void this.beginSourceCutscene(cutsceneNumber);
    return new Promise((resolve) => { this.resolveCutscene = resolve; });
  }

  private finish(result: PresentationResult): void {
    if (this.splashTimer !== undefined) window.clearTimeout(this.splashTimer);
    if (this.animationFrame !== undefined) cancelAnimationFrame(this.animationFrame);
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.canvas.removeEventListener("pointermove", this.handlePointerMove);
    this.canvas.removeEventListener("pointermove", this.handlePresentationCursor);
    this.canvas.removeEventListener("pointerleave", this.hidePresentationCursor);
    this.canvas.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("keydown", this.handleKeyDown);
    this.sourceAudio.stopVoice();
    this.sourceCursor.hide();
    this.canvas.hidden = true;
    this.canvas.dataset.active = "false";
    this.resolveResult(result);
  }

  private endCutscene(): void {
    this.sourceAudio.stopVoice();
    if (!this.standaloneCutscene) {
      this.showMenu();
      return;
    }
    if (this.animationFrame !== undefined) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = undefined;
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    window.removeEventListener("keydown", this.handleKeyDown);
    this.canvas.hidden = true;
    this.canvas.dataset.active = "false";
    this.resolveCutscene?.();
  }

  private showSplash(index: number): void {
    this.screen = `splash-${index + 1}`;
    this.canvas.dataset.screen = this.screen;
    this.splashIndex = index;
    this.putPixels(this.assets.splashes[index]!, this.assets.splashPalette);
    if (this.splashTimer !== undefined) window.clearTimeout(this.splashTimer);
    this.splashTimer = window.setTimeout(() => this.advanceSplash(), SPLASH_SECONDS * 1000);
  }

  private advanceSplash(): void {
    if (this.splashTimer !== undefined) window.clearTimeout(this.splashTimer);
    this.splashTimer = undefined;
    if (this.splashIndex === 0) this.showSplash(1);
    else this.beginTitle();
  }

  private beginTitle(): void {
    this.callbacks.playMusicTheme?.(1);
    this.screen = "animated-title";
    this.canvas.dataset.screen = this.screen;
    this.titleElapsed = 0;
    this.titleFrame = 0;
    this.titleStarted = performance.now();
    this.previousTime = this.titleStarted;
    this.animate(this.previousTime);
  }

  private showMenu(): void {
    if (this.screen === "introduction") this.sourceAudio.stopVoice();
    this.callbacks.playMusicTheme?.(1);
    this.screen = "main-menu";
    this.canvas.dataset.screen = this.screen;
    this.menuSelection = -1;
    this.previousTime = performance.now();
    this.renderMenu();
    this.animate(this.previousTime);
  }

  private renderMenu(): void {
    this.framePixels.set(this.assets.menu);
    const buttonCount = this.hasSave ? 4 : 3;
    for (let index = 0; index < buttonCount; index += 1) {
      const [x, y] = MENU_BUTTON_COORDINATES[index]!;
      pasteFrame(this.framePixels, this.assets.menuButtons[index * 2 + (index === this.menuSelection ? 1 : 0)], x, y);
    }
    this.putPixels(this.framePixels, this.menuPalette);
    this.canvas.dataset.menuSelection = String(this.menuSelection);
    this.canvas.dataset.journeyOnward = String(this.hasSave);
  }

  private beginJourneyOnward(): void {
    this.screen = "journey-onward";
    this.canvas.dataset.screen = this.screen;
    this.journeySelection = 0;
    this.renderJourneyOnward();
  }

  private renderJourneyOnward(): void {
    this.framePixels.set(this.assets.menu);
    const yPositions = [91, 115, 140, 162];
    for (const save of this.savedSlots) {
      const selected = this.savedSlots[this.journeySelection]?.slot === save.slot;
      drawIndexedText(
        this.framePixels,
        this.assets.cutsceneFont,
        save.name,
        160,
        yPositions[save.slot - 1]!,
        selected ? 0xa2 : 0xaa,
        1,
      );
    }
    this.putPixels(this.framePixels, this.menuPalette);
    this.canvas.dataset.journeySelection = String(this.savedSlots[this.journeySelection]?.slot ?? 0);
    this.canvas.dataset.saveSlots = this.savedSlots.map((save) => `${save.slot}:${save.name}`).join("|");
  }

  private journeyArea(y: number): number {
    const centers = [95, 119, 144, 166];
    const slot = centers.findIndex((center) => Math.abs(y - center) <= 10) + 1;
    return this.savedSlots.findIndex((save) => save.slot === slot);
  }

  private beginCharacterGeneration(): void {
    this.screen = "character-generation";
    this.canvas.dataset.screen = this.screen;
    this.assets.generator.reset();
    this.characterStage = 0;
    this.skillPage = 0;
    this.characterSelection = 0;
    this.characterName = "";
    this.renderCharacter();
  }

  private currentCharacterChoices(): number[] {
    if (this.characterStage === 0) return this.assets.generator.questions[0]!.choices;
    if (this.characterStage === 1) return this.assets.generator.questions[1]!.choices;
    if (this.characterStage === 2) return this.assets.generator.questions[2]!.choices;
    if (this.characterStage === 3) return this.assets.generator.skillPages[this.skillPage] ?? [];
    if (this.characterStage === 4) return [0, 1, 2, 3, 4];
    if (this.characterStage === 5) return this.assets.generator.questions[5]!.choices;
    if (this.characterStage === 6) return [7];
    if (this.characterStage === 7) return this.assets.generator.questions[7]!.choices;
    return [];
  }

  private characterCaption(): number {
    if (this.characterStage <= 3) return this.assets.generator.questions[this.characterStage]!.questionString;
    if (this.characterStage === 5) return this.assets.generator.questions[5]!.questionString;
    if (this.characterStage === 7) return this.assets.generator.questions[7]!.questionString;
    return 0;
  }

  private renderCharacter(): void {
    this.framePixels.set(this.assets.characterBackground);
    this.buttonAreas.length = 0;
    const character = this.assets.generator.character;
    const font = this.assets.characterFont;
    const normalColor = 73;
    const highlightedColor = 68;
    const string = (index: number): string => this.assets.strings.get(2, index);
    if (this.characterStage >= 1) drawIndexedText(this.framePixels, font, string(9 + character.gender), 18, 21, normalColor);
    if (this.characterStage >= 3) {
      drawIndexedText(this.framePixels, font, string(23 + character.classIndex), 141, 21, normalColor, 2);
      const labels = [17, 18, 19, 20];
      const values = [
        character.strength,
        character.dexterity,
        character.intelligence,
        30 + Math.floor(character.strength / 5),
      ];
      labels.forEach((label, index) => {
        drawIndexedText(this.framePixels, font, string(label), 93, 50 + index * 17, normalColor);
        drawIndexedText(this.framePixels, font, String(values[index]), 139, 50 + index * 17, normalColor, 2);
      });
      let skillRow = 0;
      character.skills.forEach((value, skill) => {
        if (value === 0) return;
        const y = 132 + skillRow * 11;
        drawIndexedText(this.framePixels, font, string(31 + skill), 30, y, normalColor);
        drawIndexedText(this.framePixels, font, String(value), 125, y, normalColor, 2);
        skillRow += 1;
      });
    }
    if (this.characterStage >= 5) {
      pasteFrame(this.framePixels, this.assets.characterButtons[17 + character.appearance + character.gender * 5], 44 - Math.floor((character.gender ? 27 : 31) / 2), 47);
    }
    if (this.characterStage >= 7) {
      drawIndexedText(this.framePixels, font, character.name, 80, 10, normalColor, 1);
    }
    if (this.characterStage === 8) {
      drawIndexedText(this.framePixels, font, character.name, 240, 90, normalColor, 1);
      drawIndexedText(this.framePixels, font, this.assets.strings.get(1, 256), 240, 100, normalColor, 1);
    } else {
      const choices = this.currentCharacterChoices();
      const caption = this.characterCaption();
      const buttonType = this.characterStage === 4 ? "image" : this.characterStage === 6 ? "input" : "text";
      const normalFrame = this.assets.characterButtons[buttonType === "image" ? 3 : buttonType === "input" ? 6 : 0]!;
      const buttonsPerColumn = choices.length > 8 ? choices.length / 2 : choices.length;
      let initialY = buttonsPerColumn * normalFrame.height + Math.max(0, buttonsPerColumn - 1) * 5;
      if (caption !== 0) initialY += 15;
      initialY = Math.floor((SCREEN_HEIGHT - initialY) / 2);
      if (caption !== 0) {
        drawIndexedText(this.framePixels, font, string(caption), 240, initialY, normalColor, 1);
        initialY += 15;
      }
      let x = 240;
      let y = initialY;
      const columnBreak = buttonsPerColumn !== choices.length ? buttonsPerColumn : -1;
      if (columnBreak !== -1) x -= Math.floor(normalFrame.width / 2) + 3;
      choices.forEach((choice, index) => {
        const left = x - Math.floor(normalFrame.width / 2);
        pasteFrame(this.framePixels, normalFrame, left, y);
        if (buttonType === "text") {
          const label = this.characterStage === 3 ? string(31 + choice) : string(choice);
          drawIndexedText(
            this.framePixels,
            font,
            label,
            x,
            y + 3,
            index === this.characterSelection ? highlightedColor : normalColor,
            1,
          );
          if (index === this.characterSelection) pasteFrame(this.framePixels, this.assets.characterButtons[2], left, y);
        } else if (buttonType === "image") {
          pasteFrame(this.framePixels, this.assets.characterButtons[7 + character.gender * 5 + choice], left, y);
          if (index === this.characterSelection) pasteFrame(this.framePixels, this.assets.characterButtons[5], left, y);
        } else {
          const label = string(7);
          drawIndexedText(this.framePixels, font, label, left + 4, y + 3, normalColor);
          let displayedName = this.characterName;
          const maximumWidth = normalFrame.width - indexedTextWidth(font, label) - 7;
          while (displayedName && indexedTextWidth(font, displayedName) > maximumWidth) displayedName = displayedName.slice(0, -1);
          drawIndexedText(this.framePixels, font, displayedName, left + 4 + indexedTextWidth(font, label), y + 3, highlightedColor);
        }
        this.buttonAreas.push({ index, x: left, y, width: normalFrame.width, height: normalFrame.height });
        if (index === columnBreak - 1) {
          y = initialY;
          x += normalFrame.width + 6;
        } else y += normalFrame.height + 5;
      });
    }
    this.putPixels(this.framePixels, this.assets.characterPalette);
    this.canvas.dataset.chargenStage = String(this.characterStage);
    this.canvas.dataset.chargenSelection = String(this.characterSelection);
    this.canvas.dataset.chargenClass = String(character.classIndex);
    this.canvas.dataset.chargenName = this.characterName;
  }

  private selectCharacterChoice(index: number): void {
    const choices = this.currentCharacterChoices();
    if (index < 0 || index >= choices.length) return;
    const value = choices[index]!;
    const character = this.assets.generator.character;
    if (this.characterStage === 0) character.gender = index;
    else if (this.characterStage === 1) character.handedness = index;
    else if (this.characterStage === 2) {
      this.assets.generator.selectClass(index);
      this.skillPage = 0;
    } else if (this.characterStage === 3) {
      this.assets.generator.rollSkill(value);
      this.skillPage += 1;
      if (this.skillPage < this.assets.generator.skillPages.length) {
        this.characterSelection = 0;
        this.renderCharacter();
        return;
      }
    } else if (this.characterStage === 4) character.appearance = index;
    else if (this.characterStage === 5) character.difficulty = index;
    else if (this.characterStage === 6) {
      if (!this.characterName) return;
      character.name = this.characterName;
    } else if (this.characterStage === 7) {
      if (index === 1) {
        this.beginCharacterGeneration();
        return;
      }
      this.characterStage = 8;
      this.renderCharacter();
      window.setTimeout(() => this.finish({ kind: "new-game", character: this.assets.generator.result() }), 2000);
      return;
    }
    this.characterStage += 1;
    this.characterSelection = 0;
    this.renderCharacter();
  }

  private activateMenuSelection(): void {
    if (this.menuSelection === 0) void this.beginSourceCutscene(0);
    else if (this.menuSelection === 1) this.beginCharacterGeneration();
    else if (this.menuSelection === 2) this.beginCredits();
    else if (this.menuSelection === 3 && this.hasSave) this.beginJourneyOnward();
  }

  private beginCredits(): void {
    this.screen = "acknowledgements";
    this.canvas.dataset.screen = this.screen;
    this.creditsFrame = 0;
    this.creditsStarted = performance.now();
    this.previousTime = this.creditsStarted;
    this.animate(this.previousTime);
  }

  private async beginSourceCutscene(cutsceneNumber: number): Promise<void> {
    if (this.animationFrame !== undefined) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = undefined;
    }
    this.screen = "introduction";
    this.cutsceneNumber = cutsceneNumber;
    this.smallCutscene = cutsceneNumber >= 256;
    this.currentCutsceneFileNumber = cutsceneNumber;
    this.sourceAudio.enable();
    this.canvas.dataset.screen = this.screen;
    this.canvas.dataset.cutsceneNumber = String(cutsceneNumber);
    if (this.smallCutscene) this.context.clearRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
    else {
      this.context.fillStyle = "#000";
      this.context.fillRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
    }
    this.introductionSegments = [];
    const commands = cutsceneNumber === 0
      ? this.assets.introductionCommands
      : parseCutsceneCommands(await loadBytes(`/CUTS/${cutsceneFileName(cutsceneNumber, 0)}`));
    let start = 0;
    commands.forEach((command, index) => {
      if (command.functionNumber === 5 || command.functionNumber === 6) {
        this.introductionSegments.push(commands.slice(start, index + 1));
        start = index + 1;
      }
    });
    const animationFiles = sourceCutsceneAnimationFiles(cutsceneNumber, this.introductionSegments);
    const voiceNumbers = new Set<number>();
    for (const command of commands) {
      if (command.functionNumber === 13 && command.parameters[2] !== 999) voiceNumbers.add(command.parameters[2]!);
    }
    try {
      const [loaded, loadedVoices] = await Promise.all([
        Promise.all([...animationFiles].map(async (key) => {
          const [fileNumber, extension] = key.split(":").map(Number) as [number, number];
          return [
            key,
            new CutsceneAnimation(await loadBytes(`/CUTS/${cutsceneFileName(fileNumber, extension)}`)),
          ] as const;
        })),
        Promise.all([...voiceNumbers].map(async (voiceNumber) => [
          voiceNumber,
          await loadBytes(`/SOUND/${String(voiceNumber).padStart(2, "0")}.VOC`),
        ] as const)),
      ]);
      if (this.screen !== "introduction") return;
      this.introductionAnimations.clear();
      for (const [key, animation] of loaded) this.introductionAnimations.set(key, animation);
      this.introductionVoices.clear();
      for (const [voiceNumber, bytes] of loadedVoices) this.introductionVoices.set(voiceNumber, bytes);
    } catch (error) {
      console.error(error);
      if (this.screen === "introduction") this.endCutscene();
      return;
    }
    this.introductionElapsed = 0;
    this.introductionSegment = 0;
    this.introductionSegmentFrame = 0;
    this.introductionAnimationFrame = 0;
    this.currentCutsceneFileNumber = cutsceneNumber;
    this.introductionExtension = 1;
    this.introductionPixels.fill(0);
    this.introductionSubtitle = "";
    this.introductionTextColor = 240;
    this.introductionBrightness = 0;
    this.introductionFade = { from: 0, to: 1, elapsed: 0, duration: 1 };
    this.introductionPause = 0;
    this.introductionWaitForVoice = false;
    this.introductionCancelable = true;
    this.introductionRepeat = undefined;
    this.cutsceneEnding = false;
    this.introductionCommandLog.length = 0;
    this.executeIntroductionFrame(0);
    this.renderIntroduction();
    this.previousTime = performance.now();
    this.animate(this.previousTime);
  }

  private currentIntroductionAnimation(): CutsceneAnimation {
    const animation = this.introductionAnimations.get(
      `${this.currentCutsceneFileNumber}:${this.introductionExtension}`,
    );
    if (!animation) {
      throw new Error(`Cutscene animation ${cutsceneFileName(this.currentCutsceneFileNumber, this.introductionExtension)} is missing`);
    }
    return animation;
  }

  private executeIntroductionCommand(command: CutsceneCommand): void {
    this.introductionCommandLog.push(`${this.introductionSegment}:${command.frame}:${command.functionNumber}`);
    if (this.introductionCommandLog.length > 24) this.introductionCommandLog.shift();
    const [first = 0, second = 0, third = 999] = command.parameters;
    const effect = sourceCutsceneCommandEffect(command);
    if (effect.clearSubtitle) this.introductionSubtitle = "";
    if (effect.pauseSeconds !== undefined) this.introductionPause += effect.pauseSeconds;
    if (effect.waitForVoice) this.introductionWaitForVoice = true;
    if (effect.cancelable !== undefined) this.introductionCancelable = effect.cancelable;
    if (effect.repeatCount !== undefined && effect.repeatCount > 0) {
      this.introductionRepeat = {
        endFrame: command.frame,
        frame: 0,
        remaining: effect.repeatCount,
      };
    }
    if (effect.soundEffect) {
      this.callbacks.playSoundEffect?.(effect.soundEffect.soundId, effect.soundEffect.velocityOffset);
    }
    if (command.functionNumber === 8) {
      if (first === 996) return;
      this.currentCutsceneFileNumber = first;
      this.introductionExtension = second;
      this.introductionAnimationFrame = 0;
    } else if (command.functionNumber === 9 || command.functionNumber === 10) {
      const target = command.functionNumber === 9 ? 0 : 1;
      if (first === 0) {
        this.introductionBrightness = target;
        this.introductionFade = undefined;
      } else {
        this.introductionFade = {
          from: this.introductionBrightness,
          to: target,
          elapsed: 0,
          duration: 2 / first,
        };
      }
    } else if (command.functionNumber === 13 || command.functionNumber === 0) {
      this.introductionTextColor = first & 0xff;
      this.introductionSubtitle = second === 0xffff
        ? ""
        : this.assets.strings.get(0x0c00 + this.cutsceneNumber, second).trimEnd().replaceAll("_.", " .");
      if (command.functionNumber === 13 && third !== 999) {
        const voice = this.introductionVoices.get(third);
        if (voice) this.sourceAudio.playVoc(voice);
      }
    } else if (command.functionNumber === 25) {
      this.callbacks.playMusicTheme?.(first);
    }
  }

  private displayIntroductionAnimationFrame(frame: number): void {
    const decoded = this.currentIntroductionAnimation().frame(
      frame % this.currentIntroductionAnimation().frameCount,
    );
    this.introductionPixels = TRANSPARENT_CUTSCENES.has(this.currentCutsceneFileNumber)
      ? compositeCutsceneFrame(this.introductionPixels, decoded.pixels)
      : new Uint8Array(decoded.pixels);
    this.introductionPalette = new Uint8Array(decoded.palette);
  }

  private executeIntroductionFrame(frame: number): void {
    const segment = this.introductionSegments[this.introductionSegment];
    if (!segment) {
      this.endCutscene();
      return;
    }
    for (const command of segment) {
      if (command.frame === frame && command.functionNumber !== 5 && command.functionNumber !== 6) {
        this.executeIntroductionCommand(command);
      }
    }
    this.displayIntroductionAnimationFrame(this.introductionAnimationFrame);
    this.introductionAnimationFrame += 1;
  }

  private advanceIntroductionRepeat(): boolean {
    const repeat = this.introductionRepeat;
    if (!repeat) return false;
    const step = advanceSourceCutsceneRepeat(repeat);
    this.displayIntroductionAnimationFrame(step.frame);
    this.introductionRepeat = step.next;
    if (!step.next) {
      this.introductionAnimationFrame = repeat.endFrame + 1;
    }
    return true;
  }

  private advanceIntroductionSegment(): void {
    const segment = this.introductionSegments[this.introductionSegment];
    if (!segment) return;
    const boundary = segment.at(-1)!;
    let fileChanged = false;
    for (const command of segment) {
      if (command.frame === boundary.frame && command.functionNumber !== 5 && command.functionNumber !== 6) {
        this.executeIntroductionCommand(command);
        fileChanged ||= command.functionNumber === 8;
      }
    }
    if (boundary.functionNumber === 6) {
      if (this.introductionPause > 0 || this.introductionWaitForVoice) this.cutsceneEnding = true;
      else this.endCutscene();
      return;
    }
    this.introductionSegment += 1;
    this.introductionSegmentFrame = 0;
    if (!fileChanged) {
      const nextExtension = this.introductionExtension + 1;
      const nextAnimation = this.introductionAnimations.get(`${this.cutsceneNumber}:${nextExtension}`);
      if (nextAnimation) {
        nextAnimation.seed(this.introductionPixels);
        this.currentCutsceneFileNumber = this.cutsceneNumber;
        this.introductionExtension = nextExtension;
        this.introductionAnimationFrame = 0;
      }
    }
    this.executeIntroductionFrame(0);
  }

  private wrapCutsceneText(text: string): string[] {
    const lines: string[] = [];
    let remaining = text.trim();
    while (remaining) {
      let line = remaining;
      while (line && indexedTextWidth(this.assets.cutsceneFont, line) > 310) {
        const breakAt = line.lastIndexOf(" ");
        if (breakAt < 0) break;
        line = line.slice(0, breakAt);
      }
      if (!line) break;
      lines.push(line);
      remaining = remaining.slice(line.length).trimStart();
    }
    return lines;
  }

  private renderIntroduction(): void {
    const pixels = this.introductionPixels.slice();
    const lines = this.wrapCutsceneText(this.introductionSubtitle);
    const lineHeight = this.assets.cutsceneFont.height;
    const startY = SCREEN_HEIGHT - 5 - lines.length * lineHeight;
    lines.forEach((line, index) => {
      drawIndexedText(
        pixels,
        this.assets.cutsceneFont,
        line,
        160,
        startY + index * lineHeight,
        this.introductionTextColor,
        1,
      );
    });
    const palette = this.introductionPalette.slice();
    for (let offset = 0; offset < palette.length; offset += 4) {
      palette[offset] = Math.round(palette[offset]! * this.introductionBrightness);
      palette[offset + 1] = Math.round(palette[offset + 1]! * this.introductionBrightness);
      palette[offset + 2] = Math.round(palette[offset + 2]! * this.introductionBrightness);
    }
    if (this.smallCutscene) {
      const expanded = expandSmallCutsceneFrame(pixels, this.assets.cursorPalette, this.introductionBrightness);
      this.context.clearRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
      this.context.putImageData(
        new ImageData(expanded, SCREEN_WIDTH, SCREEN_HEIGHT),
        SMALL_CUTSCENE_OFFSET_X,
        SMALL_CUTSCENE_OFFSET_Y,
      );
    } else {
      this.putPixels(pixels, palette);
    }
    this.canvas.dataset.cutsceneNumber = String(this.cutsceneNumber);
    this.canvas.dataset.introductionSegment = String(this.introductionSegment);
    this.canvas.dataset.introductionFrame = String(this.introductionSegmentFrame);
    this.canvas.dataset.introductionFile = String(this.currentCutsceneFileNumber);
    this.canvas.dataset.introductionExtension = String(this.introductionExtension);
    this.canvas.dataset.introductionSubtitle = this.introductionSubtitle;
    this.canvas.dataset.introductionCommands = this.introductionCommandLog.join(",");
    this.canvas.dataset.introductionBrightness = this.introductionBrightness.toFixed(3);
    this.canvas.dataset.smallCutscene = String(this.smallCutscene);
    this.canvas.dataset.introductionTextPixels = String(
      pixels.reduce((count, pixel) => count + Number(pixel === this.introductionTextColor), 0),
    );
  }

  private animate = (time: number): void => {
    if (this.animationFrame !== undefined) cancelAnimationFrame(this.animationFrame);
    const delta = Math.min(0.1, Math.max(0, (time - this.previousTime) / 1000));
    this.previousTime = time;
    if (this.screen === "animated-title") {
      this.titleElapsed += delta;
      if (this.titleElapsed >= TITLE_FRAME_SECONDS) {
        this.titleElapsed -= TITLE_FRAME_SECONDS;
        this.titleFrame += 1;
        if (this.titleFrame >= this.assets.title.frameCount - 2) this.titleFrame = 0;
      }
      const frame = this.assets.title.frame(this.titleFrame);
      this.putPixelsWithBrightness(
        frame.pixels,
        frame.palette,
        Math.min(1, (time - this.titleStarted) / 1000 / TITLE_FADE_SECONDS),
      );
    } else if (this.screen === "main-menu" || this.screen === "journey-onward") {
      this.titleElapsed += delta;
      if (this.titleElapsed >= 0.05) {
        this.titleElapsed -= 0.05;
        rotatePaletteBackward(this.menuPalette, 64, 64);
        if (this.screen === "main-menu") this.renderMenu();
        else this.renderJourneyOnward();
      }
    } else if (this.screen === "acknowledgements") {
      const elapsed = (time - this.creditsStarted) / 1000;
      const frameDuration = CREDITS_FRAME_SECONDS + CREDITS_CROSSFADE_SECONDS;
      const adjustedElapsed = Math.max(0, elapsed - CREDITS_CROSSFADE_SECONDS);
      const targetFrame = Math.min(13, Math.floor(adjustedElapsed / frameDuration));
      if (targetFrame > this.creditsFrame) this.creditsFrame = targetFrame;
      const local = adjustedElapsed - this.creditsFrame * frameDuration;
      const current = this.assets.credits.frame(this.creditsFrame);
      if (elapsed < CREDITS_CROSSFADE_SECONDS) {
        this.putPixelsWithBrightness(current.pixels, current.palette, elapsed / CREDITS_CROSSFADE_SECONDS);
      } else if (local >= CREDITS_FRAME_SECONDS) {
        const blend = Math.min(1, (local - CREDITS_FRAME_SECONDS) / CREDITS_CROSSFADE_SECONDS);
        if (this.creditsFrame < 13) {
          const next = this.assets.credits.frame(this.creditsFrame + 1);
          this.putBlendedPixels(current.pixels, current.palette, next.pixels, next.palette, blend);
        } else this.putPixelsWithBrightness(current.pixels, current.palette, 1 - blend);
      } else this.putPixels(current.pixels, current.palette);
      if (this.creditsFrame === 13 && local >= CREDITS_FRAME_SECONDS + CREDITS_CROSSFADE_SECONDS) {
        this.showMenu();
        return;
      }
    } else if (this.screen === "introduction") {
      if (this.introductionFade) {
        this.introductionFade.elapsed += delta;
        const amount = Math.min(1, this.introductionFade.elapsed / this.introductionFade.duration);
        this.introductionBrightness = this.introductionFade.from + (this.introductionFade.to - this.introductionFade.from) * amount;
        if (amount >= 1) this.introductionFade = undefined;
      }
      if (this.introductionWaitForVoice && !this.sourceAudio.voicePlaying) {
        this.introductionWaitForVoice = false;
      }
      if (this.introductionWaitForVoice) {
        // The DOS digital-audio path waits for the active VOC before applying
        // command 14's second, post-voice delay argument.
      } else if (this.introductionPause > 0) {
        this.introductionPause = Math.max(0, this.introductionPause - delta);
        if (this.introductionPause === 0 && this.cutsceneEnding) {
          this.endCutscene();
          return;
        }
      }
      else {
        this.introductionElapsed += delta;
        const frameSeconds = 1 / this.currentIntroductionAnimation().framesPerSecond;
        while (
          this.introductionElapsed >= frameSeconds &&
          this.screen === "introduction" &&
          !this.cutsceneEnding
        ) {
          this.introductionElapsed -= frameSeconds;
          if (this.advanceIntroductionRepeat()) continue;
          const segment = this.introductionSegments[this.introductionSegment];
          if (!segment) break;
          const frameCount = segment.at(-1)!.frame;
          this.introductionSegmentFrame += 1;
          if (this.introductionSegmentFrame >= frameCount) this.advanceIntroductionSegment();
          else this.executeIntroductionFrame(this.introductionSegmentFrame);
        }
      }
      if (this.screen !== "introduction") return;
      this.renderIntroduction();
    } else return;
    this.animationFrame = requestAnimationFrame(this.animate);
  };

  private point(event: PointerEvent): { x: number; y: number } {
    const bounds = this.canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * SCREEN_WIDTH / bounds.width,
      y: (event.clientY - bounds.top) * SCREEN_HEIGHT / bounds.height,
    };
  }

  private handlePresentationCursor = (event: PointerEvent): void => {
    this.sourceCursor.move(event.clientX, event.clientY);
  };

  private hidePresentationCursor = (): void => this.sourceCursor.hide();

  private menuArea(x: number, y: number): number {
    if (x <= 64 || x >= 240 || y < 81 || y > 180) return -1;
    for (let area = 0; area < 4; area += 1) {
      if (y < MENU_HIT_TOPS[area + 1]!) return area === 3 && !this.hasSave ? -1 : area;
    }
    return -1;
  }

  private characterArea(x: number, y: number): number {
    return this.buttonAreas.find((area) => (
      x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height
    ))?.index ?? -1;
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (this.screen.startsWith("splash-")) {
      this.advanceSplash();
      return;
    }
    if (this.screen === "animated-title") {
      this.showMenu();
      return;
    }
    if (this.screen === "acknowledgements" || this.screen === "introduction") {
      if (this.screen === "introduction") {
        if (this.introductionCancelable) this.endCutscene();
      } else this.showMenu();
      return;
    }
    const { x, y } = this.point(event);
    if (this.screen === "main-menu") {
      this.pointerSelection = this.menuArea(x, y);
      this.menuSelection = this.pointerSelection;
      this.renderMenu();
    } else if (this.screen === "journey-onward") {
      this.pointerSelection = this.journeyArea(y);
      if (this.pointerSelection >= 0) {
        this.journeySelection = this.pointerSelection;
        this.renderJourneyOnward();
      }
    } else if (this.screen === "character-generation") {
      this.pointerSelection = this.characterArea(x, y);
      if (this.pointerSelection >= 0) {
        this.characterSelection = this.pointerSelection;
        this.renderCharacter();
      }
    }
  };

  private handlePointerMove = (event: PointerEvent): void => {
    if (event.buttons === 0) return;
    const { x, y } = this.point(event);
    if (this.screen === "main-menu") {
      const area = this.menuArea(x, y);
      if (area >= 0 && area !== this.menuSelection) {
        this.menuSelection = area;
        this.renderMenu();
      }
    } else if (this.screen === "journey-onward") {
      const area = this.journeyArea(y);
      if (area >= 0 && area !== this.journeySelection) {
        this.journeySelection = area;
        this.renderJourneyOnward();
      }
    } else if (this.screen === "character-generation") {
      const area = this.characterArea(x, y);
      if (area >= 0 && area !== this.characterSelection) {
        this.characterSelection = area;
        this.renderCharacter();
      }
    }
  };

  private handlePointerUp = (event: PointerEvent): void => {
    const { x, y } = this.point(event);
    if (this.screen === "main-menu") {
      const area = this.menuArea(x, y);
      if (area >= 0 && area === this.pointerSelection) this.activateMenuSelection();
    } else if (this.screen === "journey-onward") {
      const area = this.journeyArea(y);
      if (area >= 0 && area === this.pointerSelection) {
        const save = this.savedSlots[area]!;
        this.finish({ kind: "resume", level: save.level, slot: save.slot });
      }
    } else if (this.screen === "character-generation") {
      const area = this.characterArea(x, y);
      if (area >= 0 && area === this.pointerSelection) this.selectCharacterChoice(area);
    }
    this.pointerSelection = -1;
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.screen.startsWith("splash-")) {
      this.advanceSplash();
      event.preventDefault();
      return;
    }
    if (this.screen === "animated-title") {
      this.showMenu();
      event.preventDefault();
      return;
    }
    if (this.screen === "acknowledgements" || this.screen === "introduction") {
      if (["Escape", "Enter", " "].includes(event.key)) {
        if (this.screen === "introduction") {
          if (this.introductionCancelable) this.endCutscene();
        } else this.showMenu();
      }
      return;
    }
    if (this.screen === "main-menu") {
      const maximum = this.hasSave ? 3 : 2;
      if (event.key === "ArrowUp") this.menuSelection = Math.max(0, this.menuSelection < 0 ? 0 : this.menuSelection - 1);
      else if (event.key === "ArrowDown") this.menuSelection = Math.min(maximum, this.menuSelection + 1);
      else if (event.key === "Enter" && this.menuSelection >= 0) {
        this.activateMenuSelection();
        if (this.screen !== "main-menu") {
          event.preventDefault();
          return;
        }
      }
      else return;
      this.renderMenu();
      event.preventDefault();
      return;
    }
    if (this.screen === "journey-onward") {
      if (event.key === "Escape") this.showMenu();
      else if (event.key === "ArrowUp") this.journeySelection = Math.max(0, this.journeySelection - 1);
      else if (event.key === "ArrowDown") {
        this.journeySelection = Math.min(this.savedSlots.length - 1, this.journeySelection + 1);
      } else if (event.key === "Enter") {
        const save = this.savedSlots[this.journeySelection];
        if (save) this.finish({ kind: "resume", level: save.level, slot: save.slot });
      } else return;
      if (this.screen === "journey-onward") this.renderJourneyOnward();
      event.preventDefault();
      return;
    }
    if (this.screen !== "character-generation" || this.characterStage === 8) return;
    const count = this.currentCharacterChoices().length;
    const buttonsPerColumn = count > 8 ? count / 2 : count;
    if (this.characterStage === 6) {
      if (event.key === "Backspace") this.characterName = this.characterName.slice(0, -1);
      else if (event.key === "Enter") this.selectCharacterChoice(0);
      else if (/^[A-Za-z0-9 _-]$/.test(event.key) && this.characterName.length < 31) this.characterName += event.key;
      else if (event.key === "Escape") this.beginCharacterGeneration();
      else return;
      this.renderCharacter();
      event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      if (this.characterStage === 0) this.showMenu();
      else this.beginCharacterGeneration();
    } else if (event.key === "ArrowUp") this.characterSelection = Math.max(0, this.characterSelection - 1);
    else if (event.key === "ArrowDown") this.characterSelection = Math.min(count - 1, this.characterSelection + 1);
    else if (event.key === "ArrowLeft") this.characterSelection = Math.max(0, this.characterSelection - buttonsPerColumn);
    else if (event.key === "ArrowRight") this.characterSelection = Math.min(count - 1, this.characterSelection + buttonsPerColumn);
    else if (event.key === "Home" || event.key === "PageUp") this.characterSelection = 0;
    else if (event.key === "End" || event.key === "PageDown") this.characterSelection = count - 1;
    else if (event.key === "Enter") this.selectCharacterChoice(this.characterSelection);
    else return;
    this.renderCharacter();
    event.preventDefault();
  };

  private putPixels(pixels: Uint8Array, palette: Uint8Array): void {
    const expanded = new Uint8ClampedArray(expandIndexedPixels(pixels, palette));
    for (let offset = 3; offset < expanded.length; offset += 4) expanded[offset] = 255;
    this.context.putImageData(new ImageData(expanded, SCREEN_WIDTH, SCREEN_HEIGHT), 0, 0);
  }

  private putPixelsWithBrightness(pixels: Uint8Array, palette: Uint8Array, brightness: number): void {
    const adjusted = palette.slice();
    const amount = Math.max(0, Math.min(1, brightness));
    for (let offset = 0; offset < adjusted.length; offset += 4) {
      adjusted[offset] = Math.round(adjusted[offset]! * amount);
      adjusted[offset + 1] = Math.round(adjusted[offset + 1]! * amount);
      adjusted[offset + 2] = Math.round(adjusted[offset + 2]! * amount);
    }
    this.putPixels(pixels, adjusted);
  }

  private putBlendedPixels(
    firstPixels: Uint8Array,
    firstPalette: Uint8Array,
    secondPixels: Uint8Array,
    secondPalette: Uint8Array,
    blend: number,
  ): void {
    const first = expandIndexedPixels(firstPixels, firstPalette);
    const second = expandIndexedPixels(secondPixels, secondPalette);
    const amount = Math.max(0, Math.min(1, blend));
    const output = new Uint8ClampedArray(first.length);
    for (let offset = 0; offset < output.length; offset += 4) {
      output[offset] = Math.round(first[offset]! + (second[offset]! - first[offset]!) * amount);
      output[offset + 1] = Math.round(first[offset + 1]! + (second[offset + 1]! - first[offset + 1]!) * amount);
      output[offset + 2] = Math.round(first[offset + 2]! + (second[offset + 2]! - first[offset + 2]!) * amount);
      output[offset + 3] = 255;
    }
    this.context.putImageData(new ImageData(output, SCREEN_WIDTH, SCREEN_HEIGHT), 0, 0);
  }
}

function putPresentationPixels(
  context: CanvasRenderingContext2D,
  pixels: Uint8Array,
  palette: Uint8Array,
): void {
  const expanded = new Uint8ClampedArray(expandIndexedPixels(pixels, palette));
  for (let offset = 3; offset < expanded.length; offset += 4) expanded[offset] = 255;
  context.putImageData(new ImageData(expanded, SCREEN_WIDTH, SCREEN_HEIGHT), 0, 0);
}

function waitForVictoryAdvance(canvas: HTMLCanvasElement): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      canvas.removeEventListener("pointerdown", pointer);
      window.removeEventListener("keydown", key);
      resolve();
    };
    const pointer = (): void => finish();
    const key = (event: KeyboardEvent): void => {
      if (!["Escape", "Enter", " "].includes(event.key)) return;
      event.preventDefault();
      finish();
    };
    canvas.addEventListener("pointerdown", pointer);
    window.addEventListener("keydown", key);
  });
}

export function sourceCutsceneAnimationFiles(
  cutsceneNumber: number,
  segments: readonly (readonly CutsceneCommand[])[],
): Set<string> {
  const animationFiles = new Set<string>();
  let inferredFileNumber = cutsceneNumber;
  let inferredExtension = 1;
  const firstCommand = segments[0]?.[0];
  if (!firstCommand || firstCommand.functionNumber !== 8 || firstCommand.frame !== 0) {
    animationFiles.add(`${cutsceneNumber}:1`);
  }
  for (const segment of segments) {
    let fileChangedAtBoundary = false;
    const boundaryFrame = segment.at(-1)?.frame;
    for (const command of segment) {
      if (command.functionNumber !== 8 || command.parameters[0] === 996) continue;
      animationFiles.add(`${command.parameters[0]}:${command.parameters[1]}`);
      inferredFileNumber = command.parameters[0]!;
      inferredExtension = command.parameters[1]!;
      if (command.frame === boundaryFrame) fileChangedAtBoundary = true;
    }
    if (segment.at(-1)?.functionNumber === 5 && !fileChangedAtBoundary) inferredExtension += 1;
    animationFiles.add(`${inferredFileNumber}:${inferredExtension}`);
  }
  if (animationFiles.size === 0) animationFiles.add(`${cutsceneNumber}:1`);
  return animationFiles;
}

function wrapVictoryText(font: BitmapFont, text: string, maximumWidth: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && indexedTextWidth(font, candidate) > maximumWidth) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  if (line) lines.push(line);
  return lines;
}

async function showVictoryScreens(
  canvas: HTMLCanvasElement,
  assets: PresentationAssets,
  stats: VictoryStats,
): Promise<void> {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Victory canvas is unavailable");
  canvas.hidden = false;
  canvas.dataset.active = "true";
  canvas.dataset.screen = "victory-message";
  putPresentationPixels(context, assets.victoryMessage, assets.victoryPalette);
  await waitForVictoryAdvance(canvas);

  const pixels = assets.victoryStats.slice();
  const font = assets.victoryFont;
  const color = 0x5c;
  const strings = assets.strings;
  const className = strings.get(2, 23 + stats.classIndex).trim();
  drawIndexedText(pixels, font, stats.name, 160, 36, color, 1);
  const achievement = `${strings.get(1, 187).trim()} ${stats.level} ${className} ${strings.get(1, 188).trim()}`;
  const achievementLines = wrapVictoryText(font, achievement, 250);
  achievementLines.forEach((line, index) => drawIndexedText(pixels, font, line, 160, 47 + index * 7, color, 1));
  const days = `${strings.get(1, 189).trim()} ${stats.gameDays ?? 0}${strings.get(1, 190).trimEnd()}`;
  drawIndexedText(pixels, font, days, 160, 47 + achievementLines.length * 7, color, 1);

  const values = [
    stats.strength,
    stats.dexterity,
    stats.intelligence,
    stats.maximumVitality,
    stats.maximumMana,
    Math.floor(stats.experience / 10),
  ];
  for (let index = 0; index < values.length; index += 1) {
    const column = index < 3 ? 0 : 1;
    const row = index % 3;
    const x = column === 0 ? 42 : 170;
    const label = strings.get(2, 17 + index).trim();
    drawIndexedText(pixels, font, label, x, 78 + row * 8, color);
    drawIndexedText(pixels, font, String(values[index]), x + 91, 78 + row * 8, color, 2);
  }

  for (let skill = 0; skill < 20; skill += 1) {
    const column = Math.floor(skill / 7);
    const row = skill % 7;
    const x = 24 + column * 98;
    const label = strings.get(2, 31 + skill).trim();
    drawIndexedText(pixels, font, label, x, 104 + row * 7, color);
    drawIndexedText(pixels, font, String(stats.skills[skill] ?? 0), x + 88, 104 + row * 7, color, 2);
  }
  canvas.dataset.screen = "victory-stats";
  putPresentationPixels(context, pixels, assets.victoryPalette);
  await waitForVictoryAdvance(canvas);
  canvas.hidden = true;
  canvas.dataset.active = "false";
}

export async function runPresentation(
  canvas: HTMLCanvasElement,
  initialScreen?: "menu" | "chargen",
  callbacks: PresentationCallbacks = {},
): Promise<PresentationResult> {
  const assets = await loadPresentationAssets(callbacks.random);
  return new PresentationController(canvas, assets, callbacks).run(initialScreen);
}

export async function runSourceCutscene(
  canvas: HTMLCanvasElement,
  cutsceneNumber: number,
  callbacks: PresentationCallbacks = {},
): Promise<void> {
  const assets = await loadPresentationAssets();
  return new PresentationController(canvas, assets, callbacks).runCutscene(cutsceneNumber);
}

export async function showSourceStill(
  canvas: HTMLCanvasElement,
  cutsceneFileNumber: number,
  frameNumber: number,
): Promise<void> {
  const assets = await loadPresentationAssets();
  const animation = new CutsceneAnimation(
    await loadBytes(`/CUTS/${cutsceneFileName(cutsceneFileNumber, 1)}`),
  );
  const frame = animation.frame(Math.max(0, Math.min(animation.frameCount - 1, frameNumber)));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2D presentation canvas is unavailable");
  canvas.hidden = false;
  canvas.dataset.active = "true";
  canvas.dataset.screen = "source-still";
  canvas.dataset.cutsceneNumber = String(cutsceneFileNumber);
  canvas.dataset.introductionFrame = String(frameNumber);
  context.clearRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
  context.putImageData(
    new ImageData(expandSmallCutsceneFrame(frame.pixels, assets.cursorPalette, 1), SCREEN_WIDTH, SCREEN_HEIGHT),
    SMALL_CUTSCENE_OFFSET_X,
    SMALL_CUTSCENE_OFFSET_Y,
  );
  await waitForVictoryAdvance(canvas);
  context.clearRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
  canvas.hidden = true;
  canvas.dataset.active = "false";
}

export async function runVictorySequence(
  canvas: HTMLCanvasElement,
  stats: VictoryStats,
  callbacks: PresentationCallbacks = {},
): Promise<void> {
  const assets = await loadPresentationAssets();
  await new PresentationController(canvas, assets, callbacks).runCutscene(1);
  await showVictoryScreens(canvas, assets, stats);
  await new PresentationController(canvas, assets, callbacks).runCutscene(0x0a);
}
