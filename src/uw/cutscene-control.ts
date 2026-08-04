export interface CutsceneCommand {
  offset: number;
  frame: number;
  functionNumber: number;
  parameters: number[];
}

const UW1_ARGUMENT_COUNTS = [
  2, 0, 2, 1, 2, 1, 0, 1,
  2, 1, 1, 1, 1, 3, 2, 0,
  0, 0, 4, 3, 3, 2, 3, 3,
  1, 1, 1, 1,
] as const;

function uint16(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.byteLength) throw new RangeError("Cutscene command data is truncated");
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

export function cutsceneArgumentCount(functionNumber: number): number {
  return UW1_ARGUMENT_COUNTS[functionNumber] ?? 0;
}

export function parseCutsceneCommands(bytes: Uint8Array): CutsceneCommand[] {
  const commands: CutsceneCommand[] = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    if (offset + 4 > bytes.byteLength) throw new Error("Cutscene command stream has a partial command header");
    const commandOffset = offset;
    const frame = uint16(bytes, offset);
    const functionNumber = uint16(bytes, offset + 2);
    offset += 4;
    const argumentCount = cutsceneArgumentCount(functionNumber);
    if (functionNumber >= UW1_ARGUMENT_COUNTS.length) {
      throw new Error(`Cutscene command ${functionNumber} at ${commandOffset} is unsupported`);
    }
    if (offset + argumentCount * 2 > bytes.byteLength) {
      throw new Error(`Cutscene command ${functionNumber} at ${commandOffset} has truncated parameters`);
    }
    const parameters = Array.from({ length: argumentCount }, (_, index) => uint16(bytes, offset + index * 2));
    offset += argumentCount * 2;
    commands.push({ offset: commandOffset, frame, functionNumber, parameters });
  }
  return commands;
}

export function cutsceneFileName(cutsceneNumber: number, extensionNumber: number): string {
  const cutscene = (cutsceneNumber & 0x1ff).toString(8).padStart(3, "0");
  const extension = (extensionNumber & 0x3f).toString(8).padStart(2, "0");
  return `CS${cutscene}.N${extension}`;
}
