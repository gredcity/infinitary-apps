import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type DisposableCustody,
  disposableCustody,
} from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationKeys } from "../integrations/secrets";
import { TailnetClientStore } from "../integrations/tailnetClientStore";
import { TailnetProtectedTransport } from "../integrations/tailnetProtectedTransport";
import { createTailnetProvider } from "../integrations/tailnetProvider";
import { SecretAppServices } from "./appServices";
import { RootKeys } from "./custody";
import { ProtectedSecrets } from "./protected";
import { openSecretHome } from "./recoveryHome";
import { SecretRequests } from "./requests";
import { signInOwnerSchema } from "./signInOwner";
import { SecretVault } from "./vault";

// Intent: an app service that keeps two hidden values under one label at the
// same moment, such as two MCP sign-ins for one server, keeps both: each gets
// its own reference and neither write replaces the other's value
// (docs/secrets.md, "App services").
const LABEL = "Notes sign-in";
const FIRST = "invented-notes-refresh-first";
const SECOND = "invented-notes-refresh-second";

async function services() {
  const dir = scratchDir("secrets-app-services-");
  const custody = disposableCustody();
  const backend = await ProtectedSecrets.open({
    dir,
    custody,
    initialize: true,
    environment: () => ({}),
    authentication: { available: async () => true, confirm: async () => true },
  });
  expect(backend.availability).toBe("available");
  const owner = { protected: backend, requests: new SecretRequests(backend) };
  const app = new SecretAppServices({
    options: { changed: () => {} },
    ready: async () => owner,
    now: Date.now,
    owner: () => owner,
    track: () => {},
    offerUse: async () => {},
    deciding: new Map(),
  });
  return { app, backend, dir, custody };
}

/** The value sealed under `ref`, read from the home on disk as recovery reads it. */
async function valueAt(dir: string, custody: DisposableCustody, ref: string) {
  const home = await openSecretHome(dir, custody);
  if (typeof home === "string") throw new Error(home);
  const keys = await RootKeys.open(home.custody, { initialize: false, hasRecords: true });
  if (typeof keys === "string") throw new Error(keys);
  try {
    return (await new SecretVault(home.dir, keys).open(ref))?.value.toString("utf8");
  } finally {
    keys.destroy();
  }
}

describe("an app service's hidden keeps", () => {
  it("SCR-50 distinguishes ownerless sign-ins from locked or damaged custody", async () => {
    const { app, custody, dir } = await services();
    const owned = await app.keepHidden({
      label: LABEL,
      value: Buffer.from(FIRST),
      consumer: "google-sign-in",
    });
    const legacy = await app.keepHidden({ label: LABEL, value: Buffer.from(SECOND) });
    if (!owned || !legacy) throw new Error("Synthetic sign-in entries were not saved");
    expect(await app.signInStatus([owned], "google-sign-in")).toBe("owned");
    expect(await app.signInStatus([owned, legacy], "google-sign-in")).toBe("needs-setup");
    expect(await app.signInStatus([owned], "mcp-sign-in")).toBe("needs-setup");
    custody.state = "locked";
    expect(await app.signInStatus([legacy], "google-sign-in")).toBe("unavailable");
    custody.state = "open";
    const home = await openSecretHome(dir, custody);
    if (typeof home === "string") throw new Error(home);
    const values = join(home.dir, "values");
    const files = await readdir(values);
    if (!files[0]) throw new Error("Synthetic custody has no entry");
    await writeFile(join(values, files[0]), "invalid record");
    expect(await app.signInStatus([legacy], "google-sign-in")).toBe("unavailable");
  });

  it("SCR-50 does not treat a damaged sign-in entry as an empty reserved reference", async () => {
    const { app, custody, dir } = await services();
    const ref = await app.keepHidden({
      label: LABEL,
      value: Buffer.from(FIRST),
      consumer: "google-sign-in",
    });
    if (!ref) throw new Error("Synthetic sign-in entry was not saved");
    const home = await openSecretHome(dir, custody);
    if (typeof home === "string") throw new Error(home);
    const values = join(home.dir, "values");
    const files = await readdir(values);
    if (files.length !== 1 || !files[0]) throw new Error("Expected one synthetic entry");
    const path = join(values, files[0]);
    await writeFile(path, "invalid record");
    expect(
      await app.keepHidden({
        ref,
        ifAbsent: true,
        label: LABEL,
        value: Buffer.from(SECOND),
        consumer: "google-sign-in",
      }),
    ).toBeUndefined();
    expect(await readFile(path, "utf8")).toBe("invalid record");
  });

  it("SCR-50 keeps interrupted setup across locked restarts until cleanup succeeds", async () => {
    const { app, dir, custody } = await services();
    const ref = await app.keepHidden({
      label: LABEL,
      value: Buffer.from(FIRST),
      consumer: "tailscale-inventory-client",
    });
    if (!ref) throw new Error("The synthetic key was not saved");
    const store = new TailnetClientStore(scratchDir("tailnet-restart-"));
    store.write({
      version: 1,
      stage: "pending",
      clientId: "synthetic-client",
      keyRef: ref,
      apiTailnetId: null,
      enabled: false,
    });
    let activeApp = app;
    const keys: IntegrationKeys = {
      shown: () => true,
      reference: (label) => activeApp.reference(label),
      keepHidden: (input) => activeApp.keepHidden(input),
      programKeys: () => activeApp.programKeys(),
      forgetHidden: (key, owner) => activeApp.forgetHidden(key, owner),
      forgetProgramKey: (key) => activeApp.forgetProgramKey(key),
      registerBroker: () => {},
      use: async () => ({ state: "unavailable" }),
    };
    const start = () =>
      createTailnetProvider(
        new TailnetProtectedTransport(
          keys,
          async () => {
            throw new Error("Unexpected request");
          },
          { label: "Synthetic", operation: "Synthetic", result: "Synthetic", reason: "Synthetic" },
        ),
        () => 0,
        store,
      );
    custody.state = "locked";
    const lockedBackend = await ProtectedSecrets.open({
      dir,
      custody,
      initialize: false,
      environment: () => ({}),
    });
    const lockedOwner = { protected: lockedBackend, requests: new SecretRequests(lockedBackend) };
    activeApp = new SecretAppServices({
      options: { changed: () => {} },
      ready: async () => lockedOwner,
      now: Date.now,
      owner: () => lockedOwner,
      track: () => {},
      offerUse: async () => {},
      deciding: new Map(),
    });
    expect((await start().resume()).kind).toBe("unavailable");
    expect((await start().resume()).kind).toBe("unavailable");
    expect(store.read()?.keyRef).toBe(ref);
    custody.state = "open";
    activeApp = app;
    expect(await valueAt(dir, custody, ref)).toBe(FIRST);
    expect((await start().resume()).kind).toBe("unavailable");
    expect(store.read()).toBeUndefined();
    expect(await valueAt(dir, custody, ref)).toBeUndefined();
  });
  it("SCR-50 removes a loaded inventory client once despite unrelated damaged custody", async () => {
    const { app, dir, custody } = await services();
    const ref = await app.keepHidden({
      label: "Inventory client",
      value: Buffer.from(FIRST),
      consumer: "tailscale-inventory-client",
    });
    if (!ref) throw new Error("The synthetic inventory key was not saved");
    const home = await openSecretHome(dir, custody);
    if (typeof home === "string") throw new Error(home);
    const values = join(home.dir, "values");
    const before = await readdir(values);
    await app.keepHidden({
      label: "Unrelated account",
      value: Buffer.from(SECOND),
      consumer: "web-search",
    });
    const added = (await readdir(values)).filter((file) => !before.includes(file));
    if (added.length !== 1 || !added[0]) throw new Error("The unrelated entry is missing");
    await writeFile(join(values, added[0]), "invalid record");
    const store = new TailnetClientStore(scratchDir("tailnet-remove-"));
    store.write({
      version: 1,
      stage: "ready",
      clientId: "synthetic-client",
      keyRef: ref,
      apiTailnetId: null,
      enabled: false,
    });
    const keys: IntegrationKeys = {
      shown: () => true,
      reference: (label) => app.reference(label),
      keepHidden: (input) => app.keepHidden(input),
      programKeys: () => app.programKeys(),
      forgetHidden: (key, owner) => app.forgetHidden(key, owner),
      forgetProgramKey: (key) => app.forgetProgramKey(key),
      registerBroker: () => {},
      use: async () => ({ state: "unavailable" }),
    };
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      { label: "Synthetic", operation: "Synthetic", result: "Synthetic", reason: "Synthetic" },
    );
    expect(transport.restoreClient("synthetic-client", ref)).toBe(true);
    const provider = createTailnetProvider(transport, () => 0, store);
    expect(await provider.remove()).toBe(true);
    expect(provider.status()).toEqual({ configured: false, enabled: false });
    expect(store.read()).toBeUndefined();
    expect(transport.reference()).toBeNull();
    expect(await valueAt(dir, custody, ref)).toBeUndefined();
    expect(await readdir(values)).toEqual(added);
  });

  it("SCR-50 retries cleanup after synthetic custody is locked", async () => {
    const { app, dir, custody } = await services();
    const ref = await app.keepHidden({
      label: LABEL,
      value: Buffer.from(FIRST),
      consumer: "web-search",
    });
    if (!ref) throw new Error("The synthetic key was not saved");
    custody.state = "locked";
    expect(await app.forgetHidden("missing-synthetic-key", "web-search")).toBe(false);
    expect(await app.forgetHidden(ref, "web-search")).toBe(false);
    custody.state = "open";
    expect(await valueAt(dir, custody, ref)).toBe(FIRST);
    expect(await app.forgetHidden(ref, "web-search")).toBe(true);
    expect(await valueAt(dir, custody, ref)).toBeUndefined();
  });

  it("SCR-50 rejects an absence if custody locks during the complete read", async () => {
    const { app, custody } = await services();
    const read = custody.read.bind(custody);
    let reads = 0;
    custody.read = async (slot) => {
      if (slot === "root" && ++reads === 2) custody.state = "locked";
      return read(slot);
    };
    expect(await app.forgetHidden("missing-synthetic-key", "web-search")).toBe(false);
  });

  it("SCR-50 retains a cleanup reference when a saved record is unreadable", async () => {
    const { app, dir, custody } = await services();
    const ref = await app.keepHidden({
      label: LABEL,
      value: Buffer.from(FIRST),
      consumer: "web-search",
    });
    if (!ref) throw new Error("The synthetic key was not saved");
    const home = await openSecretHome(dir, custody);
    if (typeof home === "string") throw new Error(home);
    const values = join(home.dir, "values");
    const files = await readdir(values);
    expect(files).toHaveLength(1);
    const file = files[0];
    if (!file) throw new Error("The synthetic record is missing");
    await writeFile(join(values, file), "invalid record");
    expect(await app.forgetHidden(ref, "web-search")).toBe(false);
    expect(await readdir(values)).toEqual([file]);
  });
  it("SCR-50 removes intact owned and program entries despite unrelated damaged custody", async () => {
    const { app, custody, dir } = await services();
    const owned = await app.keepHidden({
      label: "Search account",
      consumer: "web-search",
      value: Buffer.from(FIRST),
    });
    const program = await app.keepHidden({
      label: "Program key",
      forProgram: true,
      value: Buffer.from(FIRST),
    });
    if (!owned || !program) throw new Error("Synthetic target entries were not saved");
    const home = await openSecretHome(dir, custody);
    if (typeof home === "string") throw new Error(home);
    const values = join(home.dir, "values");
    const before = await readdir(values);
    const damaged = await app.keepHidden({
      label: "Other account",
      consumer: "google-sign-in",
      value: Buffer.from(SECOND),
    });
    if (!damaged) throw new Error("Synthetic unrelated entry was not saved");
    const added = (await readdir(values)).filter((file) => !before.includes(file));
    if (added.length !== 1 || !added[0]) throw new Error("Synthetic unrelated entry is missing");
    await writeFile(join(values, added[0]), "invalid record");
    expect(await app.forgetHidden(owned, "web-search")).toBe(true);
    expect(await app.forgetProgramKey(program)).toBe(true);
    expect(await app.forgetHidden(damaged, "google-sign-in")).toBe(false);
    expect(await app.forgetHidden("missing-synthetic-key", "web-search")).toBe(false);
    expect(await readdir(values)).toEqual(added);
  });

  it("gives two keeps that overlap under one label their own references and values", async () => {
    const { app, backend, dir, custody } = await services();
    const refs = await Promise.all([
      app.keepHidden({ label: LABEL, value: Buffer.from(FIRST) }),
      app.keepHidden({ label: LABEL, value: Buffer.from(SECOND) }),
    ]);
    const [first, second] = refs;
    if (!first || !second) throw new Error(`A keep was refused: ${JSON.stringify(refs)}`);
    expect(first).not.toBe(second);
    expect(await valueAt(dir, custody, first)).toBe(FIRST);
    expect(await valueAt(dir, custody, second)).toBe(SECOND);
    const entries = await backend.metadata();
    expect(
      entries.map(({ ref, label, version, discoverable }) => ({
        ref,
        label,
        version,
        discoverable,
      })),
    ).toEqual(
      expect.arrayContaining([
        { ref: first, label: LABEL, version: 1, discoverable: false },
        { ref: second, label: LABEL, version: 1, discoverable: false },
      ]),
    );
    expect(entries).toHaveLength(2);
  });

  it("keeps a reference it handed out from a keep that overlaps before that reference is written", async () => {
    // The Google sign-in's move asks for its reference, records it, then keeps the value under it.
    const { app, dir, custody } = await services();
    const moving = await app.reference(LABEL);
    if (!moving) throw new Error("No reference.");
    const other = await app.keepHidden({ label: LABEL, value: Buffer.from(SECOND) });
    expect(other).toBeDefined();
    expect(other).not.toBe(moving);
    expect(await app.keepHidden({ ref: moving, label: LABEL, value: Buffer.from(FIRST) })).toBe(
      moving,
    );
    expect(await valueAt(dir, custody, moving)).toBe(FIRST);
    expect(await valueAt(dir, custody, other as string)).toBe(SECOND);
    expect(await app.reference(LABEL)).not.toBe(moving);
  });

  it("never replaces a secret the captain adds under the reference it picked before its write", async () => {
    const { app, backend, dir, custody } = await services();
    const captains = "invented-captain-notes-token";
    const read = backend.metadata.bind(backend);
    // The captain's own save lands between the keep's read of the entries and its write.
    vi.spyOn(backend, "metadata").mockImplementationOnce(async () => {
      const before = await read();
      await backend.putSecret("notes-sign-in", LABEL, Buffer.from(captains), {
        discoverable: true,
        expectedVersion: 0,
        expectedRevision: null,
      });
      return before;
    });
    const kept = await app.keepHidden({ label: LABEL, value: Buffer.from(FIRST) });
    expect(kept).toBeDefined();
    expect(kept).not.toBe("notes-sign-in");
    expect(await valueAt(dir, custody, "notes-sign-in")).toBe(captains);
    expect(await valueAt(dir, custody, kept as string)).toBe(FIRST);
    const entries = await read();
    expect(entries.find((entry) => entry.ref === "notes-sign-in")).toMatchObject({
      discoverable: true,
      version: 1,
    });
    expect(entries.find((entry) => entry.ref === kept)).toMatchObject({
      discoverable: false,
      version: 1,
    });
  });
});

// docs/secrets.md, App services: saved references grant no authority. Only the
// hidden entry's owner can remove it, and program cleanup is a separate operation.
describe("removing a saved key", () => {
  const owners = signInOwnerSchema.options;
  for (const caller of [...owners, "program"] as const) {
    it(`checks the sealed owner and entry kind for ${caller}`, async () => {
      const { app, backend } = await services();
      for (const consumer of [...owners, undefined]) {
        for (const discoverable of [false, true]) {
          for (const forProgram of [false, true]) {
            const ref = `${consumer ?? "legacy"}-${Number(discoverable)}-${Number(forProgram)}`;
            const entry = await backend.putSecret(ref, LABEL, Buffer.from(FIRST), {
              discoverable,
              ...(forProgram ? { forProgram: true } : {}),
              ...(consumer ? { consumer } : {}),
            });
            if (!entry) throw new Error(`Could not keep ${ref}.`);
            const allowed =
              !discoverable &&
              (forProgram ? !consumer && caller === "program" : consumer === caller);
            const removed =
              caller === "program"
                ? await app.forgetProgramKey(ref)
                : await app.forgetHidden(ref, caller);
            expect(removed, ref).toBe(allowed);
            expect(
              (await backend.metadata()).find((item) => item.ref === ref),
              ref,
            ).toEqual(allowed ? undefined : entry);
          }
        }
      }
    });
  }

  it("sweeps only a registered owner’s unnamed sign-in entries after an interrupted save", async () => {
    const { app, backend } = await services();
    for (const ref of ["saved", "interrupted", "mixed"]) {
      await backend.putSecret(ref, LABEL, Buffer.from(FIRST), {
        consumer: "web-search",
        ...(ref === "mixed" ? { forProgram: true } : {}),
      });
    }
    const remaining = async () => (await backend.metadata()).map((entry) => entry.ref);
    const all = ["interrupted", "mixed", "saved"];
    expect(await remaining()).toEqual(all);
    const keeps = { consumer: "web-search" as const, named: () => ["saved"] };
    const prepare = async () => undefined;
    app.registerBroker({ id: "usage-report", signIn: true, keeps, prepare });
    await app.sweeping;
    expect(await remaining()).toEqual(all);
    app.registerBroker({ id: "web-search", signIn: true, keeps, prepare });
    await app.sweeping;
    expect(await remaining()).toEqual(["mixed", "saved"]);
    expect(await app.programKeys()).toEqual([]);
  });

  it("does not remove a different entry recreated at the same version after the ownership check", async () => {
    const { app, backend } = await services();
    const ref = "search-key";
    const first = await backend.putSecret(ref, LABEL, Buffer.from(FIRST), {
      consumer: "web-search",
    });
    if (!first) throw new Error("Missing original entry.");
    const read = backend.metadata.bind(backend);
    vi.spyOn(backend, "metadata").mockImplementationOnce(async () => {
      const checked = await read();
      await backend.forgetSecret(ref, first.version, first.revision);
      await backend.putSecret(ref, LABEL, Buffer.from(SECOND), { consumer: "usage-report" });
      return checked;
    });
    expect(await app.forgetHidden(ref, "web-search")).toBe(false);
    expect(await read()).toMatchObject([{ ref, version: first.version, consumer: "usage-report" }]);
  });
});
