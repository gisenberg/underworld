import type { ConversationImport, ConversationRecord } from "./game-data";

const IMPORT_VARIABLE = 0x10f;
const IMPORT_FUNCTION = 0x111;

export interface ConversationVmHost {
  say?(stringIndex: number, vm: ConversationVm): void;
  call?(name: string, vm: ConversationVm): number | void;
  getVariable?(name: string): number;
  setVariable?(name: string, value: number): void;
}

export interface ConversationVmResult {
  finished: boolean;
  suspended: boolean;
  instructionPointer: number;
  steps: number;
  resultRegister: number;
}

function word(value: number): number {
  return value & 0xffff;
}

function signed(value: number): number {
  const normalized = word(value);
  return normalized < 0x8000 ? normalized : normalized - 0x10000;
}

export class ConversationVm {
  private readonly stack = new Uint16Array(4096);
  private readonly functions = new Map<number, ConversationImport>();
  private readonly variables = new Map<number, ConversationImport>();
  private instructionPointer = 0;
  private stackPointer: number;
  private basePointer = 0xffff;
  private callLevel = 1;
  private resultRegister = 0;
  private finished = false;
  private suspended = false;
  private steps = 0;

  constructor(
    readonly record: ConversationRecord,
    private readonly host: ConversationVmHost = {},
    globals: readonly number[] = [],
  ) {
    this.stackPointer = record.memorySlotCount;
    for (let index = 0; index < record.memorySlotCount; index += 1) {
      this.stack[index] = word(globals[index] ?? 0);
    }
    for (const imported of record.imports) {
      if (imported.importType === IMPORT_FUNCTION) this.functions.set(imported.idOrAddress, imported);
      if (imported.importType === IMPORT_VARIABLE) {
        this.variables.set(imported.idOrAddress, imported);
        this.stack[imported.idOrAddress] = word(this.host.getVariable?.(imported.name) ?? 0);
      }
    }
  }

  get stackTop(): number {
    return this.stackPointer < 0 ? 0 : this.stack[this.stackPointer]!;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  get isSuspended(): boolean {
    return this.suspended;
  }

  get result(): number {
    return this.resultRegister;
  }

  stackAt(index: number): number {
    this.ensureStackIndex(index);
    return this.stack[index]!;
  }

  setResult(value: number): void {
    this.resultRegister = word(value);
  }

  suspend(): void {
    this.suspended = true;
  }

  resume(result?: number): void {
    if (result !== undefined) this.setResult(result);
    this.suspended = false;
  }

  importedArgumentCount(): number {
    return this.stackTop;
  }

  importedArgument(index: number, dereference = true): number {
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError(`Conversation import argument ${index} is invalid`);
    }
    const pointerPosition = this.stackPointer - 1 - index;
    this.ensureStackIndex(pointerPosition);
    const pointer = this.stackAt(pointerPosition);
    return dereference ? this.stackAt(pointer) : pointer;
  }

  readMemory(address: number): number {
    return this.stackAt(address);
  }

  writeMemory(address: number, value: number): void {
    this.ensureStackIndex(address);
    this.stack[address] = word(value);
  }

  replacePlaceholders(text: string, localString: (index: number) => string): string {
    return text.replace(/@([GSP])([SI])(-?\d+)(?:C\d+)?/g, (_match, source: string, type: string, raw: string) => {
      const parameter = Number(raw);
      let value = 0;
      if (source === "G") value = this.stackAt(word(parameter));
      if (source === "S") value = this.stackAt(word(this.basePointer + parameter));
      if (source === "P") {
        const pointer = this.stackAt(word(this.basePointer + parameter));
        value = this.stackAt(pointer);
      }
      return type === "S" ? localString(value) : String(value);
    });
  }

  pop(): number {
    if (this.stackPointer < 0) throw new RangeError("Conversation stack underflow");
    return this.stack[this.stackPointer--]!;
  }

  push(value: number): void {
    this.ensureStackIndex(this.stackPointer + 1);
    this.stack[++this.stackPointer] = word(value);
  }

  run(maximumSteps = 100_000): ConversationVmResult {
    const stoppingStep = this.steps + maximumSteps;
    while (!this.finished && !this.suspended && this.steps < stoppingStep) this.step();
    if (!this.finished && !this.suspended && this.steps >= stoppingStep) {
      throw new Error(`Conversation exceeded ${maximumSteps} VM steps`);
    }
    return {
      finished: this.finished,
      suspended: this.suspended,
      instructionPointer: this.instructionPointer,
      steps: this.steps,
      resultRegister: this.resultRegister,
    };
  }

  step(): boolean {
    if (this.finished || this.suspended) return false;
    if (this.instructionPointer < 0 || this.instructionPointer >= this.record.instructions.length) {
      throw new RangeError(`Conversation instruction pointer ${this.instructionPointer} is outside its code`);
    }
    const opcode = this.record.instructions[this.instructionPointer]!;
    let first: number;
    let second: number;
    switch (opcode) {
      case 0x00:
      case 0x22:
      case 0x28:
        break;
      case 0x01:
        this.push(this.pop() + this.pop());
        break;
      case 0x02:
        this.push(this.pop() * this.pop());
        break;
      case 0x03:
        first = this.pop();
        second = this.pop();
        this.push(second - first);
        break;
      case 0x04:
        first = this.pop();
        second = this.pop();
        if (first === 0) throw new RangeError("Conversation divided by zero");
        this.push(Math.trunc(second / first));
        break;
      case 0x05:
        first = this.pop();
        second = this.pop();
        if (first === 0) throw new RangeError("Conversation divided by zero");
        this.push(second % first);
        break;
      case 0x06:
        first = this.pop();
        second = this.pop();
        this.push(first !== 0 || second !== 0 ? 1 : 0);
        break;
      case 0x07:
        first = this.pop();
        second = this.pop();
        this.push(first !== 0 && second !== 0 ? 1 : 0);
        break;
      case 0x08:
        this.push(this.pop() === 0 ? 1 : 0);
        break;
      case 0x09:
      case 0x0a:
      case 0x0b:
      case 0x0c:
      case 0x0d:
      case 0x0e: {
        first = this.pop();
        second = this.pop();
        const passed = opcode === 0x09 ? second > first
          : opcode === 0x0a ? second >= first
            : opcode === 0x0b ? second < first
              : opcode === 0x0c ? second <= first
                : opcode === 0x0d ? second === first
                  : second !== first;
        this.push(passed ? 1 : 0);
        break;
      }
      case 0x0f:
        this.instructionPointer = this.argument() - 1;
        break;
      case 0x10:
      case 0x11: {
        const condition = this.pop() !== 0;
        const take = opcode === 0x10 ? !condition : condition;
        this.instructionPointer += take ? signed(this.argument()) : 1;
        break;
      }
      case 0x12:
        this.instructionPointer += signed(this.argument());
        break;
      case 0x13:
        this.push(this.instructionPointer + 1);
        this.instructionPointer = this.argument() - 1;
        this.callLevel += 1;
        break;
      case 0x14: {
        const id = this.argument();
        this.instructionPointer += 1;
        const imported = this.functions.get(word(id));
        if (!imported) throw new Error(`Unknown conversation import ${word(id)}`);
        const intrinsic = this.callIntrinsic(imported.name);
        if (intrinsic === undefined) {
          const result = this.host.call?.(imported.name, this);
          if (result !== undefined) this.resultRegister = word(result);
        } else {
          this.resultRegister = word(intrinsic);
        }
        break;
      }
      case 0x15:
        if (this.callLevel <= 1) this.finished = true;
        else {
          this.callLevel -= 1;
          this.instructionPointer = this.pop();
        }
        break;
      case 0x16:
        this.instructionPointer += 1;
        this.push(this.argument(0));
        break;
      case 0x17: {
        this.instructionPointer += 1;
        let offset = signed(this.argument(0));
        if (offset < 0) offset -= 1;
        this.push(this.basePointer + offset);
        break;
      }
      case 0x18:
        this.pop();
        break;
      case 0x19:
        first = this.pop();
        second = this.pop();
        this.push(first);
        this.push(second);
        break;
      case 0x1a:
        this.push(this.basePointer);
        break;
      case 0x1b:
        this.basePointer = this.pop();
        break;
      case 0x1c:
        this.basePointer = this.stackPointer;
        break;
      case 0x1d:
        this.stackPointer = this.basePointer;
        break;
      case 0x1e:
        first = this.pop();
        for (let count = 0; count < first; count += 1) this.push(0);
        break;
      case 0x1f:
        this.push(this.stackAt(this.pop()));
        break;
      case 0x20:
        first = this.pop();
        second = this.pop();
        this.ensureStackIndex(second);
        this.stack[second] = word(first);
        if (this.variables.has(second)) this.host.setVariable?.(this.variables.get(second)!.name, word(first));
        break;
      case 0x21:
        first = this.pop();
        second = this.pop();
        this.push(first + second - 1);
        break;
      case 0x23:
        this.resultRegister = this.pop();
        break;
      case 0x24:
        this.push(this.resultRegister);
        break;
      case 0x25:
        throw new Error("Conversation STRCMP opcode is not defined by the UW1 VM");
      case 0x26:
        this.finished = true;
        break;
      case 0x27:
        this.host.say?.(this.pop(), this);
        break;
      case 0x29:
        this.push(-signed(this.pop()));
        break;
      default:
        throw new Error(`Unknown conversation opcode ${word(opcode)}`);
    }
    this.instructionPointer += 1;
    this.steps += 1;
    return !this.finished;
  }

  globals(): number[] {
    return Array.from(this.stack.slice(0, this.record.memorySlotCount));
  }

  private argument(offset = 1): number {
    const position = this.instructionPointer + offset;
    if (position < 0 || position >= this.record.instructions.length) {
      throw new RangeError("Conversation opcode argument is truncated");
    }
    return this.record.instructions[position]!;
  }

  private ensureStackIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.stack.length) {
      throw new RangeError(`Conversation stack index ${index} is invalid`);
    }
  }

  private callIntrinsic(name: string): number | undefined {
    const argumentCount = this.stackTop;
    const argumentPosition = this.stackPointer - 1;
    const dereference = (position: number): number => this.stackAt(this.stackAt(position));
    if (name === "random") {
      if (argumentCount !== 1) throw new Error("random() requires one argument");
      const maximum = dereference(argumentPosition);
      return maximum <= 0 ? 0 : 1 + Math.floor(Math.random() * maximum);
    }
    return undefined;
  }
}
