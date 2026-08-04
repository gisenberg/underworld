import { describe, expect, it } from "vitest";
import { ConversationVm } from "./conversation-vm";
import type { ConversationRecord } from "./game-data";

function record(instructions: number[]): ConversationRecord {
  return {
    stringBlock: 0,
    memorySlotCount: 2,
    imports: [],
    instructions: Int16Array.from(instructions),
  };
}

describe("conversation virtual machine", () => {
  it("executes arithmetic, memory, comparisons, and branches", () => {
    const vm = new ConversationVm(record([
      0x16, 0,
      0x16, 7,
      0x16, 5,
      0x01,
      0x20,
      0x16, 0,
      0x1f,
      0x16, 12,
      0x0d,
      0x10, 3,
      0x16, 99,
      0x23,
      0x26,
    ]));
    const result = vm.run();
    expect(result.finished).toBe(true);
    expect(result.resultRegister).toBe(99);
    expect(vm.globals()[0]).toBe(12);
  });

  it("calls imported functions and propagates the result register", () => {
    const conversation = record([0x14, 42, 0x24, 0x23, 0x26]);
    conversation.imports.push({ name: "test", idOrAddress: 42, importType: 0x111, returnType: 0x129 });
    const calls: string[] = [];
    const vm = new ConversationVm(conversation, {
      call: (name) => {
        calls.push(name);
        return 77;
      },
    });
    expect(vm.run().resultRegister).toBe(77);
    expect(calls).toEqual(["test"]);
  });

  it("loads and writes imported global variables", () => {
    const conversation = record([0x16, 1, 0x16, 23, 0x20, 0x26]);
    conversation.imports.push({ name: "npc_attitude", idOrAddress: 1, importType: 0x10f, returnType: 0x129 });
    let stored = 0;
    const vm = new ConversationVm(conversation, {
      getVariable: () => 4,
      setVariable: (_name, value) => { stored = value; },
    });
    vm.run();
    expect(stored).toBe(23);
    expect(vm.globals()[1]).toBe(23);
  });

  it("suspends imported calls and resumes from the following instruction", () => {
    const conversation = record([0x16, 1, 0x14, 42, 0x16, 9, 0x23, 0x26]);
    conversation.imports.push({ name: "menu", idOrAddress: 42, importType: 0x111, returnType: 0x129 });
    const vm = new ConversationVm(conversation, {
      call: (_name, runningVm) => {
        expect(runningVm.importedArgumentCount()).toBe(1);
        runningVm.suspend();
      },
    });

    expect(vm.run()).toMatchObject({ finished: false, suspended: true });
    vm.resume(3);
    expect(vm.run()).toMatchObject({ finished: true, suspended: false, resultRegister: 9 });
  });

  it("substitutes global, stack, and pointer placeholders", () => {
    const conversation = record([0x1c, 0x26]);
    conversation.memorySlotCount = 3;
    const vm = new ConversationVm(conversation, {}, [7, 2, 41]);
    vm.step();
    expect(vm.replacePlaceholders("@GI0 @SI-1 @PI-2 @GI0C2 @SI-2C2", () => ""))
      .toBe("7 41 41 2 41");
  });

  it("uses signed 16-bit values and bitwise OR and AND operations", () => {
    const signedComparison = new ConversationVm(record([
      0x16, -2,
      0x16, 1,
      0x0b,
      0x23,
      0x26,
    ]));
    expect(signedComparison.run().resultRegister).toBe(1);

    const bitwiseOr = new ConversationVm(record([
      0x16, 0x10,
      0x16, 1,
      0x06,
      0x23,
      0x26,
    ]));
    expect(bitwiseOr.run().resultRegister).toBe(0x11);

    const bitwiseAnd = new ConversationVm(record([
      0x16, 6,
      0x16, 3,
      0x07,
      0x23,
      0x26,
    ]));
    expect(bitwiseAnd.run().resultRegister).toBe(2);
  });

  it("resolves effective addresses from the source memory-slot base", () => {
    const vm = new ConversationVm(record([
      0x17, -1,
      0x1f,
      0x23,
      0x26,
    ]), {}, [7, 42]);
    expect(vm.run().resultRegister).toBe(42);
  });

  it("preserves the source 0x7fff divide-by-zero stack result", () => {
    const vm = new ConversationVm(record([
      0x16, 10,
      0x16, 0,
      0x04,
      0x26,
    ]));
    vm.run();
    expect(vm.stackTop).toBe(0x7fff);
  });
});
