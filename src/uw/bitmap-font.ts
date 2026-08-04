export interface BitmapGlyph {
  width: number;
  pixels: Uint8Array;
}

export interface BitmapFont {
  height: number;
  maximumWidth: number;
  glyphs: BitmapGlyph[];
}

function uint16(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.byteLength) throw new RangeError("Bitmap font header is truncated");
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

// A source .SYS font begins with six 16-bit fields, and each glyph record
// stores its bitmap first with the advance width in the byte that follows.
// Reading an 11-byte header with the width first shifts every bitmap one byte
// early and takes each glyph's width from its neighbour's last bitmap row,
// which narrows and clips letters such as lowercase "a".
const FONT_HEADER_BYTES = 12;

export function parseBitmapFont(bytes: Uint8Array): BitmapFont {
  if (bytes.byteLength < FONT_HEADER_BYTES || uint16(bytes, 0) !== 1) {
    throw new Error("Unsupported bitmap font format");
  }
  const bitmapBytesPerGlyph = uint16(bytes, 2);
  const spaceWidth = uint16(bytes, 4);
  const height = uint16(bytes, 6);
  const bytesPerRow = uint16(bytes, 8);
  const maximumWidth = uint16(bytes, 10);
  if (
    bitmapBytesPerGlyph === 0 ||
    bytesPerRow === 0 ||
    height === 0 ||
    bitmapBytesPerGlyph !== bytesPerRow * height
  ) {
    throw new Error("Bitmap font has an invalid glyph layout");
  }
  const recordSize = bitmapBytesPerGlyph + 1;
  const glyphCount = Math.floor((bytes.byteLength - FONT_HEADER_BYTES) / recordSize);
  const glyphs = Array.from({ length: glyphCount }, (_, character): BitmapGlyph => {
    const offset = FONT_HEADER_BYTES + character * recordSize;
    // The header's maximum width is the font's nominal size, not a limit: in
    // FONT5X6P the "m" glyph is genuinely six pixels wide. Only the row stride
    // bounds a glyph, so clamp to that and nothing narrower.
    const width = character === 32
      ? spaceWidth
      : Math.min(bytes[offset + bitmapBytesPerGlyph]!, bytesPerRow * 8);
    const pixels = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const source = bytes[offset + y * bytesPerRow + (x >> 3)]!;
        pixels[y * width + x] = (source >> (7 - (x & 7))) & 1;
      }
    }
    return { width, pixels };
  });
  return { height, maximumWidth, glyphs };
}

function wrapLine(text: string, maximumCharacters: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (line && line.length + word.length + 1 > maximumCharacters) {
      lines.push(line);
      line = word;
    } else {
      line += `${line ? " " : ""}${word}`;
    }
  }
  if (line || lines.length === 0) lines.push(line);
  return lines;
}

export function appendBitmapMessageLines(
  history: readonly string[],
  text: string,
  maximumLines = 4,
  maximumCharacters = 65,
): string[] {
  const added = text.split("\n").flatMap((line) => wrapLine(line, maximumCharacters));
  return [...history, ...added].slice(-maximumLines);
}

export function drawBitmapText(
  context: CanvasRenderingContext2D,
  font: BitmapFont,
  text: string,
  x: number,
  y: number,
  color: string,
  lineHeight = font.height + 1,
): void {
  context.fillStyle = color;
  let cursorX = x;
  let cursorY = y;
  for (const character of text) {
    if (character === "\n") {
      cursorX = x;
      cursorY += lineHeight;
      continue;
    }
    const glyph = font.glyphs[character.charCodeAt(0)] ?? font.glyphs[63];
    if (!glyph) continue;
    for (let glyphY = 0; glyphY < font.height; glyphY += 1) {
      for (let glyphX = 0; glyphX < glyph.width; glyphX += 1) {
        if (glyph.pixels[glyphY * glyph.width + glyphX]) {
          context.fillRect(cursorX + glyphX, cursorY + glyphY, 1, 1);
        }
      }
    }
    // The stored width is the advance, and the glyph bitmap already carries its
    // own trailing gap column. Adding a further pixel spaces the text out.
    cursorX += glyph.width;
  }
}

export function bitmapTextWidth(font: BitmapFont, text: string): number {
  let width = 0;
  let maximum = 0;
  for (const character of text) {
    if (character === "\n") {
      maximum = Math.max(maximum, width);
      width = 0;
      continue;
    }
    const glyph = font.glyphs[character.charCodeAt(0)] ?? font.glyphs[63];
    if (glyph) width += glyph.width;
  }
  return Math.max(maximum, width);
}

const SOURCE_MESSAGE_EVENT = "underworld-source-message";

export function postBitmapMessage(source: HTMLElement, text: string): void {
  source.textContent = text.trimEnd();
  source.dispatchEvent(new CustomEvent<string>(SOURCE_MESSAGE_EVENT, { detail: source.textContent }));
}

export class BitmapMessageRenderer {
  private readonly context: CanvasRenderingContext2D;
  private readonly observer: MutationObserver;
  private readonly explicitMessageListener: EventListener;
  private history: string[];
  private firstMutation = true;
  private pendingExplicitMessages = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly source: HTMLElement,
    private readonly font: BitmapFont,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Bitmap message canvas is unavailable");
    this.context = context;
    this.history = appendBitmapMessageLines([], source.textContent ?? "");
    this.explicitMessageListener = (event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
      if (this.firstMutation) {
        this.history = [];
        this.firstMutation = false;
      }
      this.pendingExplicitMessages += 1;
      this.history = appendBitmapMessageLines(this.history, event.detail);
      this.render();
    };
    source.addEventListener(SOURCE_MESSAGE_EVENT, this.explicitMessageListener);
    this.observer = new MutationObserver(() => {
      if (this.pendingExplicitMessages > 0) {
        this.pendingExplicitMessages = 0;
        return;
      }
      if (this.firstMutation) {
        this.history = [];
        this.firstMutation = false;
      }
      this.history = appendBitmapMessageLines(this.history, this.source.textContent ?? "");
      this.render();
    });
    this.observer.observe(source, { childList: true, characterData: true, subtree: true });
    this.render();
  }

  disconnect(): void {
    this.observer.disconnect();
    this.source.removeEventListener(SOURCE_MESSAGE_EVENT, this.explicitMessageListener);
  }

  render(): void {
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.context.fillStyle = this.source.classList.contains("error") ? "#ffb37b" : "#b8ad8d";
    const lineHeight = this.font.height + 1;
    for (let lineIndex = 0; lineIndex < this.history.length; lineIndex += 1) {
      drawBitmapText(
        this.context,
        this.font,
        this.history[lineIndex]!,
        0,
        lineIndex * lineHeight,
        this.context.fillStyle as string,
      );
    }
  }
}
