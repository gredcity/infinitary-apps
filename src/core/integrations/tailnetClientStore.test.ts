import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TailnetClientStore } from "./tailnetClientStore";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the dedicated inventory client's restart record", () => {
  it("keeps only a synthetic client reference and separate opt-in across a new store", () => {
    const folder = mkdtempSync(join(tmpdir(), "synthetic-tailnet-"));
    folders.push(folder);
    const first = new TailnetClientStore(folder);
    first.write({
      version: 1,
      stage: "ready",
      clientId: "synthetic-client",
      keyRef: "synthetic-ref",
      apiTailnetId: "T1234CNTRL",
      enabled: true,
    });
    const next = new TailnetClientStore(folder);
    expect(next.read()).toEqual({
      version: 1,
      stage: "ready",
      clientId: "synthetic-client",
      keyRef: "synthetic-ref",
      apiTailnetId: "T1234CNTRL",
      enabled: true,
    });
    next.remove();
    expect(first.read()).toBeUndefined();
  });

  it("does not restore malformed or pending enabled records", () => {
    const folder = mkdtempSync(join(tmpdir(), "synthetic-tailnet-"));
    folders.push(folder);
    const store = new TailnetClientStore(folder);
    writeFileSync(
      join(folder, "tailnet-inventory.json"),
      '{"version":1,"stage":"pending","clientId":"synthetic-client","keyRef":"synthetic-ref","apiTailnetId":"T1234CNTRL","enabled":true}',
    );
    expect(store.read()).toBeUndefined();
    writeFileSync(join(folder, "tailnet-inventory.json"), '{"version":2}');
    expect(store.read()).toBeUndefined();
  });
});
