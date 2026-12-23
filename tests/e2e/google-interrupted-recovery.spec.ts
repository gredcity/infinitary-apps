import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { GoogleSignInStore } from "../../src/core/integrations/providers/google/store";
import {
  earlierKeys,
  earlierRecord,
  verifiedEarlierReservation,
} from "../helpers/googleEarlierSignIn";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";

// Existing recovery contract: a move interrupted after its reference is saved
// resumes when the app starts with its disposable Secrets available.
test("Google startup finishes a verified interrupted earlier-key move", async () => {
  test.setTimeout(120_000);
  const first = await launchSecrets();
  let firstClosed = false;
  let reopened: Awaited<ReturnType<typeof launchSecrets>> | undefined;
  try {
    const initial = await first.app.evaluate(async () => {
      const fixture = (globalThis as SecretsJourneyGlobal).secretsJourney;
      const ref = await fixture.onTurn((core) => core.services.secrets.reference("Google sign-in"));
      if (!ref) throw new Error("Disposable Secrets did not start");
      return {
        ref,
        slots: [...fixture.custody.slots].map(
          ([slot, bytes]) => [slot, bytes.toString("base64")] as const,
        ),
      };
    });
    await first.close();
    firstClosed = true;
    const dir = join(first.userDataDir, "integrations");
    earlierKeys(dir, { access: "synthetic-earlier-access", refresh: "synthetic-earlier-refresh" });
    earlierRecord(dir, initial.ref);
    verifiedEarlierReservation(dir);
    const next = await launchSecrets({
      userDataDir: first.userDataDir,
      homeDir: first.homeDir,
      leftCustody: new Map(
        initial.slots.map(([slot, value]) => [slot, Buffer.from(value, "base64")]),
      ),
    });
    reopened = next;
    await expect
      .poll(async () => {
        const ownership = await next.app.evaluate(async (_electron, ref) => {
          const fixture = (globalThis as SecretsJourneyGlobal).secretsJourney;
          return fixture.onTurn((core) =>
            core.services.secrets.signInStatus([ref], "google-sign-in"),
          );
        }, initial.ref);
        return {
          ownership,
          oldFile: existsSync(join(dir, "secrets", "google", "secrets.json")),
          ref: new GoogleSignInStore(dir).read()?.key,
        };
      })
      .toEqual({ ownership: "owned", oldFile: false, ref: initial.ref });
  } finally {
    if (reopened) await reopened.close();
    else if (!firstClosed) await first.close();
  }
});
