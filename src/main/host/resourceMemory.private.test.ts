import { afterEach, expect, it, vi } from "vitest";
import { readVmmemWslResident } from "@core/placed/windowsProcesses";
import { readResourceMemory } from "./resourceMemory";

vi.mock("@core/platform", () => ({ hostPlatform: () => "win32" }));
vi.mock("@core/placed/windowsProcesses", () => ({ readVmmemWslResident: vi.fn(() => undefined) }));

const systemMemory = Object.getOwnPropertyDescriptor(process, "getSystemMemoryInfo");
afterEach(() => {
  if (systemMemory) Object.defineProperty(process, "getSystemMemoryInfo", systemMemory);
  else Reflect.deleteProperty(process, "getSystemMemoryInfo");
  vi.clearAllMocks();
});

it("SCR-50 private aggregate memory skips the Windows process table without changing public reads", async () => {
  Object.defineProperty(process, "getSystemMemoryInfo", {
    configurable: true,
    value: () => ({
      total: 16777216,
      free: 4194304,
      available: 4194304,
      swapTotal: 0,
      swapFree: 0,
    }),
  });
  for (const active of [false, true]) {
    expect(
      await readResourceMemory(undefined, { lineHoldsRun: () => active, allowProcessTable: false }),
    ).toEqual({
      totalBytes: 17179869184,
      freeBytes: 4294967296,
      availableBytes: 4294967296,
    });
    expect(readVmmemWslResident).not.toHaveBeenCalled();
  }
  expect(await readResourceMemory(undefined, { lineHoldsRun: () => false })).toEqual({
    totalBytes: 17179869184,
    freeBytes: 4294967296,
    availableBytes: 4294967296,
  });
  expect(readVmmemWslResident).toHaveBeenCalledOnce();
});
