import { existsSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  earlierKeys,
  earlierRecord,
  googleRenewals as renewals,
  searchGoogle as search,
} from "../../../../../tests/helpers/googleEarlierSignIn";
import { STAND_IN_ACCOUNT } from "../../../../../tests/helpers/googleStandIn";
import { type GoogleWorldOptions, googleWorld } from "../../../../../tests/helpers/googleWorld";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { GOOGLE_SCOPES } from "../..";
import { MovedGoogleKeys } from "./movedKeys";
import { GoogleSignInStore } from "./store";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});
const fixture = (...args: GoogleWorldOptions) => googleWorld(cleanup, ...args);

describe("Google earlier-key recovery", () => {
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
