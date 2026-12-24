import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { NOTICE_ACCEPTED } from "@shared/integrations";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  googleRenewals as renewals,
  searchGoogle as search,
} from "../../../../../tests/helpers/googleEarlierSignIn";
import {
  OWN_CLIENT_ID,
  OWN_CLIENT_SECRET,
  STAND_IN_ACCOUNT,
  STAND_IN_CLIENT_ID,
  STAND_IN_CLIENT_SECRET,
} from "../../../../../tests/helpers/googleStandIn";
import { googleWorld } from "../../../../../tests/helpers/googleWorld";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { GOOGLE_SCOPES } from "../..";
import { readGoogleClientFile } from "./clientFile";
import { GoogleClientStore, GoogleSignInStore } from "./store";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

/** A released build's Google, which names no client: a new sign-in needs the person's own. */
const released = (older?: Parameters<typeof googleWorld>[3]) =>
  googleWorld(cleanup, undefined, false, older, undefined, false);

/** A sign-in an earlier version made with no client recorded: with Infinitary's own, or a development run's. */
const signedInEarlier: Parameters<typeof googleWorld>[3] = async (dir, google, keys) => {
  const { refresh } = google.grantEarlier([...GOOGLE_SCOPES]);
  const key = await keys.keys.keepHidden({
    consumer: "google-sign-in",
    label: "Google sign-in",
    value: Buffer.from(refresh, "utf8"),
  });
  if (!key) throw new Error("Secrets keeps the sign-in");
  new GoogleSignInStore(dir).write({
    account: STAND_IN_ACCOUNT,
    scopes: [...GOOGLE_SCOPES],
    expiresAt: Date.UTC(2026, 9, 22, 15),
    health: "ok",
    signedInAt: Date.UTC(2026, 9, 1),
    key,
  });
};

/** The file Google Cloud gives for a Desktop app client, as it downloads it. */
const desktopFile = (id = OWN_CLIENT_ID, secret = OWN_CLIENT_SECRET) =>
  JSON.stringify({
    installed: {
      client_id: id,
      project_id: "ada-mail-assistant",
      auth_uri: "https://accounts.google.com/o/oauth2/auth",
      token_uri: "https://oauth2.googleapis.com/token",
      auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
      client_secret: secret,
      redirect_uris: ["http://localhost"],
    },
  });

/**
 * INF-5549's plan, piece 3: the Google row's setup "asks Secrets to keep the
 * client file through a drop target; the owner reads Google's nested
 * `installed` fields, keeps the secret hidden, and writes the client record";
 * the row states, the 7-day check, and the switch-over: "new sign-ins use
 * only an own client".
 */
describe("setting up the person's own Google client", () => {
  it("reads a Desktop app client file, and refuses a Web one, a file not Google's and one missing its secret", () => {
    expect(readGoogleClientFile(desktopFile())).toEqual({
      id: OWN_CLIENT_ID,
      secret: OWN_CLIENT_SECRET,
    });
    expect(() =>
      readGoogleClientFile(
        JSON.stringify({
          web: { client_id: OWN_CLIENT_ID, client_secret: OWN_CLIENT_SECRET },
        }),
      ),
    ).toThrow(
      "That file is for a web application client. Make a Desktop app client on Google's page, then drop its file here.",
    );
    expect(() => readGoogleClientFile("client_id=1")).toThrow("That isn't a Google client file.");
    expect(() =>
      readGoogleClientFile(
        JSON.stringify({ installed: { client_id: "1234", client_secret: "x" } }),
      ),
    ).toThrow("That isn't a Google client file.");
    expect(() => readGoogleClientFile(desktopFile(OWN_CLIENT_ID, ""))).toThrow(
      "That client file has no client ID or secret.",
    );
  });

  it("keeps the client from its file with the secret only in Secrets, and signs in as it", async () => {
    const { dir, opened, google, integrations, keys } = await released();
    expect(integrations.view().addable.find((entry) => entry.kind === "google")?.client).toEqual({
      kept: false,
    });

    const view = await integrations.keepClient("google", desktopFile());
    expect(view.addable.find((entry) => entry.kind === "google")?.client).toEqual({ kept: true });
    expect(new GoogleClientStore(dir).read()?.id).toBe(OWN_CLIENT_ID);
    expect(readFileSync(join(dir, "google-client.json"), "utf8")).not.toContain(OWN_CLIENT_SECRET);
    expect(await keys.entries()).toEqual([
      expect.objectContaining({ label: "Google client", discoverable: false }),
    ]);

    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(new URL(opened[0] ?? "").searchParams.get("client_id")).toBe(OWN_CLIENT_ID);
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "authorization_code",
      client_id: OWN_CLIENT_ID,
      client_secret: OWN_CLIENT_SECRET,
    });
    // The stand-in's lasting key lasts 604,799 seconds, as Google says for a client in Testing.
    const row = integrations.view().integrations[0];
    expect(row).toMatchObject({ kind: "google", account: STAND_IN_ACCOUNT, health: "ok" });
    expect(row?.client).toEqual({
      kept: true,
      endsAt: Date.UTC(2026, 9, 22, 16) + 604_799_000,
    });
  });

  it("SCR-50 gives setup guidance when an ownerless Google client cannot exchange a code", async () => {
    let legacyRef = "";
    const { google, integrations, keys } = await released(async (folder, _google, saved) => {
      legacyRef =
        (await saved.keys.keepHidden({
          label: "Google client",
          value: Buffer.from(OWN_CLIENT_SECRET),
        })) ?? "";
      if (!legacyRef) throw new Error("Secrets did not keep the legacy client");
      new GoogleClientStore(folder).write({ id: OWN_CLIENT_ID, secret: legacyRef });
    });
    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "Set up the client and sign in again",
    );
    expect(google.tokens).toEqual([]);
    expect(await keys.entries()).toEqual(
      expect.arrayContaining([expect.objectContaining({ ref: legacyRef })]),
    );
  });

  it("SCR-50 replaces an ownerless client with a fresh owned reference without claiming the old entry", async () => {
    let legacyRef = "";
    const { dir, integrations, keys } = await released(async (folder, _google, saved) => {
      legacyRef =
        (await saved.keys.keepHidden({
          label: "Google client",
          value: Buffer.from(OWN_CLIENT_SECRET),
        })) ?? "";
      if (!legacyRef) throw new Error("Secrets did not keep the legacy client");
      new GoogleClientStore(folder).write({ id: OWN_CLIENT_ID, secret: legacyRef });
    });

    await integrations.keepClient("google", desktopFile());
    const current = new GoogleClientStore(dir).read();
    expect(current?.secret).toBeTruthy();
    expect(current?.secret).not.toBe(legacyRef);
    const entries = await keys.entries();
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ref: legacyRef }),
        expect.objectContaining({ ref: current?.secret, consumer: "google-sign-in" }),
      ]),
    );
    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(integrations.view().integrations[0]?.health).toBe("ok");
  });

  it("SCR-50 asks for setup again when a saved Google client has no verified owner", async () => {
    const { google, integrations, keys } = await released(async (folder, standIn, saved) => {
      const client = await saved.keys.keepHidden({
        label: "Google client",
        value: Buffer.from(OWN_CLIENT_SECRET),
      });
      const refresh = standIn.grantEarlier([...GOOGLE_SCOPES]).refresh;
      const key = await saved.keys.keepHidden({
        label: "Google sign-in",
        consumer: "google-sign-in",
        value: Buffer.from(refresh),
      });
      if (!client || !key) throw new Error("Synthetic sign-in could not be saved");
      new GoogleClientStore(folder).write({ id: OWN_CLIENT_ID, secret: client });
      new GoogleSignInStore(folder).write({
        account: STAND_IN_ACCOUNT,
        scopes: [...GOOGLE_SCOPES],
        expiresAt: 1,
        health: "ok",
        signedInAt: 1,
        client: OWN_CLIENT_ID,
        key,
      });
    });
    allowIntegrationReads(integrations);
    const answer = await integrations
      .forTask("task-1")
      .call(
        "Google",
        "search_mail",
        { max: 1 },
        undefined,
        "To perform the task’s requested action.",
      );
    expect(answer.refused).toBe("refused");
    expect(answer.text).toContain("Set up the client and sign in again");
    expect(integrations.view().integrations[0]?.health).toBe("needs_reauth");
    expect(google.tokens).toEqual([]);
    expect(await keys.entries()).toHaveLength(2);
  });

  it("keeps nothing from a file it refuses", async () => {
    const { dir, integrations, keys } = await released();
    await expect(
      integrations.keepClient(
        "google",
        JSON.stringify({ web: { client_id: OWN_CLIENT_ID, client_secret: OWN_CLIENT_SECRET } }),
      ),
    ).rejects.toThrow(
      "That file is for a web application client. Make a Desktop app client on Google's page, then drop its file here.",
    );
    await expect(integrations.keepClient("google", desktopFile(OWN_CLIENT_ID, ""))).rejects.toThrow(
      "That client file has no client ID or secret.",
    );
    expect(new GoogleClientStore(dir).read()).toBeUndefined();
    expect(await keys.entries()).toEqual([]);
  });

  it("refuses a new sign-in without an own client, opening nothing", async () => {
    const { opened, google, integrations } = await released();
    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "Set up your own Google client first, in Settings → Integrations → Google.",
    );
    expect(opened).toEqual([]);
    expect(google.tokens).toEqual([]);
    expect(integrations.view().integrations).toEqual([]);
  });

  it("SCR-50 keeps a development-client sign-in healthy when an unverified personal client cannot exchange", async () => {
    const { dir, keys, google, integrations, clock } = await googleWorld(
      cleanup,
      undefined,
      false,
      signedInEarlier,
    );
    const ref = await keys.keys.keepHidden({
      label: "Google client",
      value: Buffer.from(OWN_CLIENT_SECRET),
    });
    if (!ref) throw new Error("The synthetic client was not saved");
    new GoogleClientStore(dir).write({ id: OWN_CLIENT_ID, secret: ref });
    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "Set up the client and sign in again",
    );
    expect(integrations.view().integrations[0]?.health).toBe("ok");
    expect(google.tokens).toEqual([]);
    expect(await keys.entries()).toEqual(
      expect.arrayContaining([expect.objectContaining({ ref })]),
    );
    allowIntegrationReads(integrations);
    clock.now += 60_000;
    const answer = await integrations
      .forTask("task-1")
      .call(
        "Google",
        "search_mail",
        { max: 1 },
        undefined,
        "To perform the task’s requested action.",
      );
    expect(answer.refused).toBeUndefined();
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "refresh_token",
      client_id: STAND_IN_CLIENT_ID,
      client_secret: STAND_IN_CLIENT_SECRET,
    });
  });

  it("renews a sign-in made with a development run's own client, and moves it to the person's own client at the next sign-in", async () => {
    const { google, clock, integrations } = await googleWorld(
      cleanup,
      undefined,
      false,
      signedInEarlier,
    );
    allowIntegrationReads(integrations);
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: false, runClient: true });

    clock.now += 60_000;
    const answer = await integrations
      .forTask("task-1")
      .call(
        "Google",
        "search_mail",
        { max: 1 },
        undefined,
        "To perform the task’s requested action.",
      );
    expect(answer.refused).toBeUndefined();
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "refresh_token",
      client_id: STAND_IN_CLIENT_ID,
      client_secret: STAND_IN_CLIENT_SECRET,
    });

    // A kept own client takes the next sign-in, though the run names one of its own.
    await integrations.keepClient("google", desktopFile());
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: true, runClient: true });
    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "authorization_code",
      client_id: OWN_CLIENT_ID,
      client_secret: OWN_CLIENT_SECRET,
    });
    expect(integrations.view().integrations[0]?.client).toEqual({
      kept: true,
      endsAt: clock.now + 604_799_000,
      runClient: true,
    });
  });

  it("reads a sign-in made with Infinitary's retired client as needing a sign-in, and never sends it to Google", async () => {
    // INF-6344: Infinitary's own client is gone, so nothing can renew such a sign-in.
    const { google, clock, integrations } = await released(signedInEarlier);
    allowIntegrationReads(integrations);
    expect(integrations.view().integrations[0]?.health).toBe("needs_reauth");
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: false });

    clock.now += 60_000;
    const answer = await integrations
      .forTask("task-1")
      .call(
        "Google",
        "search_mail",
        { max: 1 },
        undefined,
        "To perform the task’s requested action.",
      );
    expect(answer.refused).toBeDefined();
    expect(google.tokens).toEqual([]);
    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "Set up your own Google client first",
    );
  });

  it("turns a sign-in to Sign in again when another client is kept in its place, and keeps it for a new secret", async () => {
    const { integrations } = await released();
    await integrations.keepClient("google", desktopFile());
    await integrations.signIn("google", NOTICE_ACCEPTED);

    // The same client with a new secret still renews the sign-in.
    await integrations.keepClient(
      "google",
      desktopFile(OWN_CLIENT_ID, "GOCSPX-rotated-secret-9Kx1"),
    );
    expect(integrations.view().integrations[0]?.health).toBe("ok");

    await integrations.keepClient(
      "google",
      desktopFile(
        "730158442917-another-desktop.apps.googleusercontent.com",
        "GOCSPX-another-secret",
      ),
    );
    expect(integrations.view().integrations[0]?.health).toBe("needs_reauth");
  });

  it("names the refused client on the row", async () => {
    const { google, clock, integrations } = await released();
    await integrations.keepClient("google", desktopFile());
    google.knobs.lasts = undefined;
    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: true });

    google.knobs.deleted.add(OWN_CLIENT_ID);
    clock.now += 3_600_000;
    await integrations.check("google");
    expect(integrations.view().integrations[0]).toMatchObject({
      health: "needs_reauth",
      client: { kept: true, refused: "deleted_client" },
    });
  });
});

it.each(["complete", "fail"] as const)(
  "updates sign-in health when a competing client save fails during %s cleanup",
  async (finish) => {
    const { integrations, keys, dir, pushed } = await released();
    await integrations.keepClient("google", desktopFile());
    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(integrations.view().integrations[0]?.health).toBe("ok");
    const earlier = new GoogleClientStore(dir).read();
    if (!earlier) throw new Error("Missing earlier client");
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const started = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const original = keys.keys.forgetHidden.bind(keys.keys);
    const held = vi.spyOn(keys.keys, "forgetHidden").mockImplementation(async (ref, consumer) => {
      if (ref === earlier.secret) {
        reached();
        await waiting;
        if (finish === "fail") throw new Error("Earlier client cleanup failed");
      }
      return original(ref, consumer);
    });
    cleanup.push(() => {
      release();
      held.mockRestore();
    });
    const replacementId = "730158442917-another-desktop.apps.googleusercontent.com";
    const saving = expect(
      integrations.keepClient("google", desktopFile(replacementId, "GOCSPX-another-secret")),
    ).rejects.toThrow(
      finish === "fail" ? "Earlier client cleanup failed" : m.integrationsSignInCancelled(),
    );
    await started;
    const refused = vi.spyOn(keys.keys, "keepHidden").mockResolvedValueOnce(undefined);
    cleanup.push(() => refused.mockRestore());
    await expect(integrations.keepClient("google", desktopFile())).rejects.toThrow();
    refused.mockRestore();
    const before = pushed.length;
    release();
    await saving;
    expect(new GoogleClientStore(dir).read()?.id).toBe(replacementId);
    expect(integrations.view().integrations[0]?.health).toBe("needs_reauth");
    expect(pushed.slice(before).map((view) => JSON.parse(view))).toContainEqual(
      expect.objectContaining({
        integrations: expect.arrayContaining([expect.objectContaining({ health: "needs_reauth" })]),
      }),
    );
  },
);

it("refuses an earlier client save displaced during cleanup", async () => {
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
  const { integrations, keys, dir, google, clock } = world;
  const file = JSON.stringify({
    installed: { client_id: OWN_CLIENT_ID, client_secret: OWN_CLIENT_SECRET },
  });
  const staleFile = JSON.stringify({
    installed: {
      client_id: "582093176224-stale.apps.googleusercontent.com",
      client_secret: "GOCSPX-stale-desktop-secret",
    },
  });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const started = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const original = keys.keys.forgetHidden.bind(keys.keys);
  const held = vi.spyOn(keys.keys, "forgetHidden").mockImplementation(async (ref, consumer) => {
    if (ref === "google-client") {
      reached();
      await waiting;
    }
    return original(ref, consumer);
  });
  cleanup.push(() => {
    release();
    held.mockRestore();
  });
  const saving = expect(integrations.keepClient("google", staleFile)).rejects.toThrow(
    m.integrationsSignInCancelled(),
  );
  await started;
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
