import { expandIndexedPixels, type GraphicFrame } from "./formats";

export class SourceCursor {
  private readonly context: CanvasRenderingContext2D;
  private frame: GraphicFrame | null | undefined;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly shell: HTMLElement,
    private readonly palette: Uint8Array,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Source cursor canvas is unavailable");
    this.context = context;
  }

  setFrame(frame: GraphicFrame | null | undefined): void {
    if (!frame || frame === this.frame) return;
    this.frame = frame;
    this.canvas.width = frame.width + 1;
    this.canvas.height = frame.height + 1;
    const pixels = new Uint8ClampedArray(expandIndexedPixels(frame.pixels, this.palette));
    for (let index = 0; index < frame.pixels.length; index += 1) {
      pixels[index * 4 + 3] = frame.pixels[index] === 0 ? 0 : 255;
    }
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.context.putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
    const bounds = this.shell.getBoundingClientRect();
    this.canvas.style.width = `${(frame.width + 1) * bounds.width / 320}px`;
    this.canvas.style.height = `${(frame.height + 1) * bounds.height / 200}px`;
  }

  move(clientX: number, clientY: number): void {
    if (!this.frame || document.pointerLockElement) {
      this.hide();
      return;
    }
    const bounds = this.shell.getBoundingClientRect();
    const x = clientX - bounds.left;
    const y = clientY - bounds.top;
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) {
      this.hide();
      return;
    }
    this.canvas.style.left = `${x - this.frame.width * bounds.width / 640}px`;
    this.canvas.style.top = `${y - this.frame.height * bounds.height / 400}px`;
    this.canvas.hidden = false;
  }

  hide(): void {
    this.canvas.hidden = true;
  }
}
