declare module "@malvineous/opl/lib/opl.js" {
  interface RawOplChip {
    generate(sampleCount: number): void;
    getBuffer(): Int16Array;
    write(address: number, value: number): void;
  }

  interface OplModule extends PromiseLike<OplModule> {
    OPL: new (sampleRate: number, channels: number, bufferBytes: number) => RawOplChip;
  }

  interface OplModuleOptions {
    locateFile?(path: string, scriptDirectory: string): string;
  }

  export default function loadOplModule(options?: OplModuleOptions): OplModule;
}
