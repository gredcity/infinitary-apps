import { existsSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { NOTICE_ACCEPTED } from "@shared/integrations";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  earlierKeys,
  earlierRecord,
  googleRenewals as renewals,
  searchGoogle as search,
  verifiedEarlierReservation,
} from "../../../../../tests/helpers/googleEarlierSignIn";
import {
  OWN_CLIENT_ID,
  OWN_CLIENT_SECRET,
  STAND_IN_ACCOUNT,
} from "../../../../../tests/helpers/googleStandIn";
import { type GoogleWorldOptions, googleWorld } from "../../../../../tests/helpers/googleWorld";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { GOOGLE_SCOPES, googleIntegration } from "../..";
import { MovedGoogleKeys } from "./movedKeys";
import { GoogleClientStore, GoogleSignInStore } from "./store";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});
const fixture = (...args: GoogleWorldOptions) => googleWorld(cleanup, ...args);

describe("Google earlier-key recovery", () => {
  it("keeps a replacement key when an earlier removal finishes later", async () => {
    const world = await googleWorld(
      cleanup,
      undefined,
      false,
      async (dir, google) => {
        google.knobs.account = "earlier@example.com";
        earlierKeys(dir, google.grantEarlier([...GOOGLE_SCOPES]));
        earlierRecord(dir, "google-sign-in");
        const store = new GoogleSignInStore(dir);
        const earlier = store.read();
        if (!earlier) throw new Error("Missing disposable earlier sign-in");
        store.write({ ...earlier, client: OWN_CLIENT_ID });
        new GoogleClientStore(dir).write({ id: OWN_CLIENT_ID, secret: "google-client" });
      },
      undefined,
      false,
    );
    const { google, integrations, keys, dir, clock } = world;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const cleanupStarted = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let finished!: () => void;
    const cleanupFinished = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const originalUse = keys.keys.use.bind(keys.keys);
    const use = vi.spyOn(keys.keys, "use").mockImplementation(async (input) => {
      if (input.reason === "Infinitary tells Google to forget the Google sign-in you removed.") {
        reached();
        await waiting;
      }
      return originalUse(input);
    });
    cleanup.push(() => {
      release();
      use.mockRestore();
    });
    await integrations.remove("google");
    await cleanupStarted;
    google.knobs.account = "replacement@example.com";
    await integrations.keepClient(
      "google",
      JSON.stringify({ installed: { client_id: OWN_CLIENT_ID, client_secret: OWN_CLIENT_SECRET } }),
    );
    await integrations.signIn("google", NOTICE_ACCEPTED);
    const replacement = new GoogleSignInStore(dir).read();
    const originalRemove = MovedGoogleKeys.prototype.remove;
    const removed = vi.spyOn(MovedGoogleKeys.prototype, "remove").mockImplementation(function (
      this: MovedGoogleKeys,
    ) {
      originalRemove.call(this);
      finished();
    });
    cleanup.push(() => removed.mockRestore());
    release();
    await cleanupFinished;
    expect(google.revoked).toEqual([]);
    expect(renewals(google)).toHaveLength(0);
    expect(new GoogleSignInStore(dir).read()?.key).toBe(replacement?.key);
    expect(await keys.entries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ref: replacement?.key, consumer: "google-sign-in" }),
      ]),
    );
    clock.now += 2 * 60 * 60 * 1000;
    allowIntegrationReads(integrations);
    google.deliver({
      from: "Lena <lena@example.com>",
      subject: "Recovery receipt",
      text: "Confirmed.",
    });
    const result = await search(integrations);
    expect(result.refused).toBeUndefined();
    expect(result.text).toContain("Recovery receipt");
    expect(renewals(google)).toHaveLength(1);
  });

  it("keeps a newer personal client when an earlier save finishes after removal", async () => {
    const world = await googleWorld(
      cleanup,
      undefined,
      false,
      async (dir) => {
        new GoogleClientStore(dir).write({ id: OWN_CLIENT_ID, secret: "google-client" });
      },
      undefined,
      false,
    );
    const { integrations, keys, dir, binding, google, clock } = world;
    const file = JSON.stringify({
      installed: { client_id: OWN_CLIENT_ID, client_secret: OWN_CLIENT_SECRET },
    });
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const started = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const original = keys.keys.keepHidden.bind(keys.keys);
    let first = true;
    const held = vi.spyOn(keys.keys, "keepHidden").mockImplementation(async (input) => {
      if (input.label === "Google client" && first) {
        first = false;
        reached();
        await waiting;
      }
      return original(input);
    });
    cleanup.push(() => {
      release();
      held.mockRestore();
    });
    let retired!: () => void;
    const retirement = new Promise<void>((resolve) => {
      retired = resolve;
    });
    const originalRemove = MovedGoogleKeys.prototype.remove;
    const removed = vi.spyOn(MovedGoogleKeys.prototype, "remove").mockImplementation(function (
      this: MovedGoogleKeys,
    ) {
      originalRemove.call(this);
      retired();
    });
    cleanup.push(() => removed.mockRestore());
    const staleFile = JSON.stringify({
      installed: {
        client_id: "582093176224-stale.apps.googleusercontent.com",
        client_secret: "GOCSPX-stale-desktop-secret",
      },
    });
    const saving = expect(integrations.keepClient("google", staleFile)).rejects.toThrow(
      m.integrationsSignInCancelled(),
    );
    await started;
    await binding.remove("google");
    await retirement;
    await Promise.resolve();
    await integrations.keepClient("google", file);
    const newer = new GoogleClientStore(dir).read();
    release();
    await saving;
    expect(new GoogleClientStore(dir).read()).toEqual(newer);
    expect((await keys.entries()).map((entry) => entry.ref)).toEqual([newer?.secret]);
    await integrations.signIn("google", NOTICE_ACCEPTED);
    clock.now += 2 * 60 * 60 * 1000;
    allowIntegrationReads(integrations);
    google.deliver({
      from: "Lena <lena@example.com>",
      subject: "Client receipt",
      text: "Confirmed.",
    });
    const result = await search(integrations);
    expect(result.refused).toBeUndefined();
    expect(result.text).toContain("Client receipt");
    expect(renewals(google)).toHaveLength(1);
  });

  it.each(["cancel", "complete", "remove"] as const)(
    "does not reuse a missing earlier reference while replacement is pending: %s",
    async (finish) => {
      const world = await fixture(undefined, false, async (dir, google) => {
        google.knobs.account = "earlier@example.com";
        earlierKeys(dir, google.grantEarlier([...GOOGLE_SCOPES]));
        earlierRecord(dir, "google-sign-in");
      });
      const { google, integrations, keys, dir, binding } = world;
      google.knobs.account = "replacement@example.com";
      let release!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached!: (ref: string) => void;
      const saved = new Promise<string>((resolve) => {
        reached = resolve;
      });
      const original = keys.keys.keepHidden.bind(keys.keys);
      const hold = vi.spyOn(keys.keys, "keepHidden").mockImplementation(async (input) => {
        const ref = await original(input);
        if (input.label === "Google sign-in" && !input.ref && ref) {
          reached(ref);
          await waiting;
        }
        return ref;
      });
      cleanup.push(() => {
        release();
        hold.mockRestore();
      });
      const signing = integrations.signIn("google", NOTICE_ACCEPTED);
      const outcome = signing.then(
        () => "complete",
        () => "cancelled",
      );
      const pending = await saved;
      expect(pending).not.toBe("google-sign-in");
      expect(new GoogleSignInStore(dir).read()?.key).toBe("google-sign-in");
      const restarted = googleIntegration({
        root: dir,
        keys: keys.restart(),
        client: world.setup.client,
        endpoints: world.setup.endpoints,
        open: async () => {},
        now: () => world.clock.now,
        changed: () => {},
      });
      await restarted.moveKeys();
      await restarted.check("google");
      expect(renewals(google)).toHaveLength(0);
      expect(new GoogleSignInStore(dir).read()?.health).toBe("needs_reauth");
      await binding.moveKeys();
      allowIntegrationReads(integrations);
      const refused = await search(integrations);
      expect(refused.refused).toBe("refused");
      expect(renewals(google)).toHaveLength(0);
      if (finish === "remove") {
        let finished!: () => void;
        const completed = new Promise<void>((resolve) => {
          finished = resolve;
        });
        const originalRemove = MovedGoogleKeys.prototype.remove;
        const removed = vi.spyOn(MovedGoogleKeys.prototype, "remove").mockImplementation(function (
          this: MovedGoogleKeys,
        ) {
          originalRemove.call(this);
          finished();
        });
        cleanup.push(() => removed.mockRestore());
        await integrations.remove("google");
        await completed;
        expect(google.revoked).toEqual([]);
        expect(renewals(google)).toHaveLength(0);
        expect((await keys.entries()).some((entry) => entry.ref === pending)).toBe(true);
        integrations.cancelSignIn();
      } else if (finish === "cancel") integrations.cancelSignIn();
      release();
      if (finish === "complete") {
        expect(await outcome).toBe("complete");
        expect(new GoogleSignInStore(dir).read()).toMatchObject({
          account: "replacement@example.com",
          key: pending,
        });
      } else {
        expect(await outcome).toBe("cancelled");
        expect((await keys.entries()).some((entry) => entry.ref === pending)).toBe(false);
      }
    },
  );

  it("requires sign-in when an unverified saved Google key is missing", async () => {
    const { dir, integrations, keys, google } = await fixture(
      undefined,
      false,
      async (dir, google, keys) => {
        const temporary = await keys.keys.keepHidden({
          consumer: "google-sign-in",
          label: "Google sign-in",
          value: Buffer.from("synthetic-removed-key"),
        });
        if (!temporary || !(await keys.keys.forgetHidden(temporary, "google-sign-in")))
          throw new Error("Could not initialize disposable Secrets");
        earlierKeys(dir, google.grantEarlier([...GOOGLE_SCOPES]));
        earlierRecord(dir, "google-sign-in-2");
      },
    );
    allowIntegrationReads(integrations);
    const result = await search(integrations);
    expect(result.refused).toBe("refused");
    expect(result.text).toContain(m.integrationsGoogleSavedSignInUnverified());
    expect(await keys.entries()).toEqual([]);
    expect(existsSync(join(dir, "secrets", "google", "secrets.json"))).toBe(true);
    expect(renewals(google)).toHaveLength(0);
  });

  it("does not use an earlier reservation for a replacement Google sign-in", async () => {
    const { dir, integrations, keys, google } = await fixture(
      undefined,
      false,
      async (dir, google, keys) => {
        const temporary = await keys.keys.keepHidden({
          consumer: "google-sign-in",
          label: "Google sign-in",
          value: Buffer.from("synthetic-removed-key"),
        });
        if (!temporary || !(await keys.keys.forgetHidden(temporary, "google-sign-in")))
          throw new Error("Could not initialize disposable Secrets");
        earlierKeys(dir, google.grantEarlier([...GOOGLE_SCOPES]));
        earlierRecord(dir, "google-sign-in-2");
        verifiedEarlierReservation(dir);
        const store = new GoogleSignInStore(dir);
        const prior = store.read();
        if (!prior) throw new Error("Missing earlier sign-in");
        store.write({
          ...prior,
          account: "replacement@example.com",
          signedInAt: prior.signedInAt + 1,
          key: "google-sign-in-3",
        });
      },
    );
    allowIntegrationReads(integrations);
    const result = await search(integrations);
    expect(result.refused).toBe("refused");
    expect(result.text).toContain(m.integrationsGoogleSavedSignInUnverified());
    expect(await keys.entries()).toEqual([]);
    expect(existsSync(join(dir, "secrets", "google", "secrets.json"))).toBe(true);
    expect(renewals(google)).toHaveLength(0);
  });

  it("an interrupted earlier Google key move asks for sign-in again without claiming its ownerless entry", async () => {
    let reference = "";
    const { dir, integrations, keys, google } = await fixture(
      undefined,
      false,
      async (dir, google, keys) => {
        const earlier = google.grantEarlier([...GOOGLE_SCOPES]);
        reference =
          (await keys.keys.keepHidden({
            label: "Google sign-in",
            value: Buffer.from(earlier.refresh),
          })) ?? "";
        if (!reference) throw new Error("Missing earlier sign-in entry");
        earlierKeys(dir, earlier);
        earlierRecord(dir, reference);
      },
    );
    allowIntegrationReads(integrations);
    const before = await keys.entries();
    const result = await search(integrations);
    expect(result.refused).toBe("refused");
    expect(result.text).toContain(m.integrationsGoogleSavedSignInUnverified());
    expect(integrations.view().integrations[0]).toMatchObject({ health: "needs_reauth" });
    expect(new GoogleSignInStore(dir).read()?.key).toBe(reference);
    expect(await keys.entries()).toEqual(before);
    expect(existsSync(join(dir, "secrets", "google", "secrets.json"))).toBe(true);
    expect(renewals(google)).toHaveLength(0);
  });

  it("keeps the replacement Google account after an interrupted earlier-key cleanup", async () => {
    const removal = vi.spyOn(MovedGoogleKeys.prototype, "remove").mockImplementation(() => {
      throw new Error("The earlier file could not be removed");
    });
    cleanup.push(() => removal.mockRestore());
    let earlier!: { access: string; refresh: string };
    let replacement!: { access: string; refresh: string };
    let reference = "";
    const { dir, integrations, keys, google, clock } = await fixture(
      undefined,
      false,
      async (dir, google, keys) => {
        google.knobs.account = "lena.ortiz@gmail.com";
        earlier = google.grantEarlier([...GOOGLE_SCOPES]);
        google.knobs.account = STAND_IN_ACCOUNT;
        replacement = google.grantEarlier([...GOOGLE_SCOPES]);
        reference =
          (await keys.keys.keepHidden({
            consumer: "google-sign-in",
            label: "Google sign-in",
            value: Buffer.from(replacement.refresh),
          })) ?? "";
        if (!reference) throw new Error("Missing replacement sign-in entry");
        earlierKeys(dir, earlier);
        earlierRecord(dir, reference);
      },
    );
    allowIntegrationReads(integrations);
    expect((await search(integrations)).refused).toBeUndefined();
    expect(new GoogleSignInStore(dir).read()).toMatchObject({
      account: STAND_IN_ACCOUNT,
      key: reference,
    });
    expect(renewals(google).at(-1)?.refresh_token).toBe(replacement.refresh);
    expect(existsSync(join(dir, "secrets", "google", "secrets.json"))).toBe(true);
    clock.now += 3_600_000;
    expect((await search(integrations)).refused).toBeUndefined();
    expect(renewals(google).at(-1)?.refresh_token).toBe(replacement.refresh);
    expect((await keys.entries()).map((entry) => entry.ref)).toContain(reference);
    expect(existsSync(join(dir, "secrets", "google", "secrets.json"))).toBe(true);
    removal.mockRestore();
  });

  it("does not change a replacement sign-in while earlier-key ownership is being checked", async () => {
    let earlierReference = "";
    const { dir, keys, google, binding } = await fixture(
      undefined,
      false,
      async (dir, google, keys) => {
        const earlier = google.grantEarlier([...GOOGLE_SCOPES]);
        earlierReference =
          (await keys.keys.keepHidden({
            label: "Google sign-in",
            value: Buffer.from(earlier.refresh),
          })) ?? "";
        if (!earlierReference) throw new Error("Missing earlier sign-in entry");
        earlierKeys(dir, earlier);
        earlierRecord(dir, earlierReference);
      },
    );
    let reached!: () => void;
    const checking = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    cleanup.push(() => release());
    const original = keys.keys.signInStatus;
    if (!original) throw new Error("Missing sign-in ownership check");
    const ownership = vi.spyOn(keys.keys, "signInStatus").mockImplementation(async (...args) => {
      reached();
      await blocked;
      return original.apply(keys.keys, args);
    });
    cleanup.push(() => ownership.mockRestore());
    const moving = binding.moveKeys();
    await checking;
    const replacement = google.grantEarlier([...GOOGLE_SCOPES]);
    const replacementReference = await keys.keys.keepHidden({
      consumer: "google-sign-in",
      label: "Google sign-in",
      value: Buffer.from(replacement.refresh),
    });
    if (!replacementReference) throw new Error("Missing replacement sign-in entry");
    const store = new GoogleSignInStore(dir);
    const record = store.read();
    if (!record) throw new Error("Missing earlier sign-in record");
    store.write({
      ...record,
      key: replacementReference,
      signedInAt: record.signedInAt + 1,
      health: "ok",
    });
    release();
    await moving;
    expect(store.read()).toMatchObject({ key: replacementReference, health: "ok" });
    expect(existsSync(join(dir, "secrets", "google", "secrets.json"))).toBe(true);
    expect((await keys.entries()).map((entry) => entry.ref)).toContain(earlierReference);
    ownership.mockRestore();
  });

  it.each(["remove", "replace"] as const)(
    "does not restore a %s sign-in while its earlier-key reference is pending",
    async (change) => {
      const { dir, keys, google, binding, integrations } = await fixture(
        undefined,
        false,
        async (dir, google) => {
          const earlier = google.grantEarlier([...GOOGLE_SCOPES]);
          earlierKeys(dir, earlier);
          earlierRecord(dir);
        },
      );
      let reached!: () => void;
      const checking = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      cleanup.push(() => release());
      const original = keys.keys.reference;
      const reference = vi.spyOn(keys.keys, "reference").mockImplementation(async (...args) => {
        reached();
        await blocked;
        return original.apply(keys.keys, args);
      });
      cleanup.push(() => reference.mockRestore());
      const moving = binding.moveKeys();
      await checking;
      const store = new GoogleSignInStore(dir);
      if (change === "remove") {
        await integrations.remove("google");
      } else {
        const record = store.read();
        if (!record) throw new Error("Missing earlier sign-in record");
        store.write({
          ...record,
          account: "lena.ortiz@gmail.com",
          signedInAt: record.signedInAt + 1,
        });
      }
      const expected = store.read();
      release();
      await moving;
      expect(store.read()).toEqual(expected);
      expect(await keys.entries()).toHaveLength(0);
      expect(renewals(google)).toHaveLength(0);
    },
  );

  it.each(["remove", "replace"] as const)(
    "does not finish the earlier-key move after a %s during storage",
    async (change) => {
      let earlier!: { access: string; refresh: string };
      let other!: { access: string; refresh: string };
      const { dir, keys, google, binding, integrations } = await fixture(
        undefined,
        false,
        async (dir, google) => {
          google.knobs.account = "lena.ortiz@gmail.com";
          other = google.grantEarlier([...GOOGLE_SCOPES]);
          google.knobs.account = STAND_IN_ACCOUNT;
          earlier = google.grantEarlier([...GOOGLE_SCOPES]);
          earlierKeys(dir, earlier);
          earlierRecord(dir);
        },
      );
      let reached!: () => void;
      const keeping = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      cleanup.push(() => release());
      const original = keys.keys.keepHidden;
      let stored: string | undefined;
      const keep = vi.spyOn(keys.keys, "keepHidden").mockImplementation(async (...args) => {
        reached();
        await blocked;
        stored = await original.apply(keys.keys, args);
        return stored;
      });
      cleanup.push(() => keep.mockRestore());
      let cleanupFinished!: () => void;
      const cleaned = new Promise<void>((resolve) => {
        cleanupFinished = resolve;
      });
      const originalForget = keys.keys.forgetHidden;
      const forget = vi.spyOn(keys.keys, "forgetHidden").mockImplementation(async (...args) => {
        const result = await originalForget.apply(keys.keys, args);
        cleanupFinished();
        return result;
      });
      cleanup.push(() => forget.mockRestore());
      const moving = binding.moveKeys();
      await keeping;
      const store = new GoogleSignInStore(dir);
      let replacementReference: string | undefined;
      if (change === "remove") {
        await integrations.remove("google");
        await cleaned;
      } else {
        const record = store.read();
        if (!record) throw new Error("Missing earlier sign-in record");
        replacementReference = await original.call(keys.keys, {
          consumer: "google-sign-in",
          label: "Google sign-in",
          value: Buffer.from(other.refresh),
        });
        if (!replacementReference) throw new Error("Missing replacement sign-in entry");
        store.write({
          ...record,
          account: "lena.ortiz@gmail.com",
          key: replacementReference,
          signedInAt: record.signedInAt + 1,
        });
      }
      const expected = store.read();
      release();
      await moving;
      expect(stored).toBeTruthy();
      expect(store.read()).toEqual(expected);
      expect(renewals(google)).toHaveLength(0);
      if (change === "remove") {
        expect((await keys.entries()).map((entry) => entry.ref)).toContain(stored);
        expect(google.revoked).toContain(earlier.refresh);
        expect(google.issued()).not.toContain(earlier.refresh);
        expect(google.issued()).toContain(other.refresh);
      }
      if (change === "replace") {
        expect((await keys.entries()).map((entry) => entry.ref)).toContain(replacementReference);
        expect(existsSync(join(dir, "secrets", "google", "secrets.json"))).toBe(true);
        allowIntegrationReads(integrations);
        expect((await search(integrations)).refused).toBeUndefined();
        expect(renewals(google).at(-1)?.refresh_token).toBe(other.refresh);
      }
    },
  );

  it("removes the replacement Google account without revoking an earlier account's remaining file", async () => {
    const removal = vi.spyOn(MovedGoogleKeys.prototype, "remove").mockImplementation(() => {
      throw new Error("The earlier file could not be removed");
    });
    cleanup.push(() => removal.mockRestore());
    let earlier!: { access: string; refresh: string };
    let replacement!: { access: string; refresh: string };
    const { integrations, google } = await fixture(undefined, false, async (dir, google, keys) => {
      google.knobs.account = "lena.ortiz@gmail.com";
      earlier = google.grantEarlier([...GOOGLE_SCOPES]);
      google.knobs.account = STAND_IN_ACCOUNT;
      replacement = google.grantEarlier([...GOOGLE_SCOPES]);
      const reference = await keys.keys.keepHidden({
        consumer: "google-sign-in",
        label: "Google sign-in",
        value: Buffer.from(replacement.refresh),
      });
      if (!reference) throw new Error("Missing replacement sign-in entry");
      earlierKeys(dir, earlier);
      earlierRecord(dir, reference);
    });
    await integrations.remove("google");
    await vi.waitFor(() => expect(google.revoked).toHaveLength(1));
    expect(google.issued()).toContain(earlier.refresh);
    expect(google.issued()).not.toContain(replacement.refresh);
    removal.mockRestore();
  });
});
