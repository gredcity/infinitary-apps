import { globSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MAC_UNIT_FILES } from "../scripts/mac-unit-tests.ts";
import { macOnlyFiles, macOnlyGates } from "./lint/macUnitGates";

/**
 * Every Vitest case only a Mac runs sits in a file the Mac lane runs
 * (docs/principles.md, 2026-10-28: "A test runs on the Mac only when it needs
 * a Mac"; docs/testing.md, "Tests that need a Mac"). Linux skips such a case,
 * and the full check's Mac lane runs only the files `scripts/mac-unit-tests.ts`
 * lists, so a case behind a macOS-only gate in any other file runs nowhere in
 * CI. INF-2625's plan asks for this check before the devices piece moves
 * `remoteLogin.test.ts`'s macOS-only download cases into a file of their own.
 */

/**
 * Every file Vitest's Node projects and browser project collect, as `vitest.config.ts` includes them.
 * Only regular files count: the browser project's ignored failure screenshots sit in folders named
 * after their test file (`tests/browser/__screenshots__/<name>.test.tsx/`), which match the pattern too.
 */
function testFiles(root = "."): string[] {
  return globSync(["src/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"], {
    cwd: root,
    withFileTypes: true,
    exclude: (entry) => entry.name === "node_modules",
  })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(resolve(root), join(resolve(root, entry.parentPath), entry.name)))
    .sort();
}

describe("Mac-only cases", () => {
  // Bug fix: a failure screenshot folder left by an earlier local browser run made the scan read a
  // directory and stop with EISDIR before any gate was checked.
  it("scan test files and skip screenshot folders named like them", () => {
    const root = mkdtempSync(join(tmpdir(), "mac-unit-gates-"));
    try {
      const shots = join(root, "tests/browser/__screenshots__/devicesResources.test.tsx");
      mkdirSync(shots, { recursive: true });
      writeFileSync(join(shots, "shows-the-reading-1.png"), "");
      mkdirSync(join(root, "tests/browser"), { recursive: true });
      writeFileSync(join(root, "tests/browser/devicesResources.test.tsx"), "");
      mkdirSync(join(root, "src/core/node_modules/pkg"), { recursive: true });
      writeFileSync(join(root, "src/core/node_modules/pkg/index.test.ts"), "");
      writeFileSync(join(root, "src/core/outbox.test.ts"), "");
      expect(testFiles(root)).toEqual([
        join("src", "core", "outbox.test.ts"),
        join("tests", "browser", "devicesResources.test.tsx"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sit in files the Mac lane runs", () => {
    const listed = new Set<string>(MAC_UNIT_FILES);
    const unlisted = [...macOnlyFiles(testFiles()).keys()].filter((file) => !listed.has(file));
    expect(unlisted).toEqual([]);
  });

  it("read each gate as Linux and macOS see it", () => {
    const gates = (source: string) => macOnlyGates(source).map((gate) => gate.text.split("(")[0]);
    // The forms the project's own test files use, each read as it is written there.
    expect(
      gates(`describe.runIf(process.platform === "darwin")("a Mac's copy", () => {});`),
    ).toEqual(["describe.runIf"]);
    expect(gates(`it.skipIf(process.platform !== "darwin")("a Mac fact", () => {});`)).toEqual([
      "it.skipIf",
    ]);
    expect(
      gates(
        `const SSH_SERVER_AVAILABLE = sshServerAvailable();\n` +
          `describe.runIf(SSH_SERVER_AVAILABLE)("adding by its address", () => {});\n` +
          `describe.runIf(SSH_SERVER_AVAILABLE && process.platform === "darwin")("downloads", () => {});`,
      ),
    ).toEqual(["describe.runIf"]);
    expect(
      gates(
        `const onMacOS = process.platform === "darwin";\n` +
          `describe.skipIf(onMacOS)("off macOS", () => {});\n` +
          `describe.skipIf(!onMacOS)("signing opens the keychain", () => {});`,
      ),
    ).toEqual(["describe.skipIf"]);
    // A gate that only Windows or an opt-in decides runs on Linux too.
    expect(gates(`describe.skipIf(process.platform === "win32")("locks", () => {});`)).toEqual([]);
    expect(
      gates(
        `const enabled = process.env.KEYCHAIN === "1";\nit.runIf(enabled)("scratch", () => {});`,
      ),
    ).toEqual([]);
    expect(gates(`it.runIf(process.platform === "linux")("avahi", () => {});`)).toEqual([]);
  });
});
