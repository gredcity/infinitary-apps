import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GOOGLE_SCOPES, type IntegrationsService } from "../../src/core/integrations";
import { MovedGoogleKeys } from "../../src/core/integrations/providers/google/movedKeys";
import { GoogleSignInStore } from "../../src/core/integrations/providers/google/store";
import { type GoogleStandIn, STAND_IN_ACCOUNT } from "./googleStandIn";

export function earlierKeys(dir: string, keys: { access: string; refresh: string }) {
  const folder = join(dir, "secrets", "google");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(folder, "secrets.json"),
    JSON.stringify({ access_token: keys.access, refresh_token: keys.refresh }),
    { mode: 0o600 },
  );
}

export function earlierRecord(dir: string, key?: string) {
  new GoogleSignInStore(dir).write({
    account: STAND_IN_ACCOUNT,
    scopes: [...GOOGLE_SCOPES],
    expiresAt: Date.UTC(2026, 9, 22, 15),
    health: "ok",
    signedInAt: Date.UTC(2026, 9, 1),
    ...(key ? { key } : {}),
  });
}

export function verifiedEarlierReservation(dir: string) {
  const record = new GoogleSignInStore(dir).read();
  if (!record?.key) throw new Error("Missing earlier reservation");
  new MovedGoogleKeys(dir).reserve({
    account: record.account,
    signedInAt: record.signedInAt,
    client: record.client,
    key: record.key,
  });
}

export const searchGoogle = (integrations: IntegrationsService) =>
  integrations
    .forTask("task-1")
    .call(
      "Google",
      "search_mail",
      { max: 1 },
      undefined,
      "To perform the task’s requested action.",
    );

export const googleRenewals = (google: GoogleStandIn) =>
  google.tokens.filter((form) => form.grant_type === "refresh_token");
