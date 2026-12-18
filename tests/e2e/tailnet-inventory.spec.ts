import { expect, test } from "@playwright/test";
import { openDevices } from "./deviceFixtures";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";

test("SCR-50 separately authorizes inventory and clears it on revocation", async () => {
  const app = await launchSecrets({
    tailnet: true,
    env: { INFINITARY_DEVICE_NAME: "Studio computer" },
  });
  try {
    await openDevices(app.page);
    const panel = app.page.getByRole("region", { name: "Tailscale inventory" });
    await panel.getByText("Tailscale inventory", { exact: true }).focus();
    await app.page.keyboard.press("Enter");
    await panel.getByLabel("Client ID").fill("synthetic-client");
    await panel.getByLabel("Client secret").fill("synthetic-secret");
    await panel.getByLabel("This dedicated client has only devices:core:read").check();
    await panel.getByRole("button", { name: "Save client" }).click();
    await expect(panel.getByLabel("API Tailnet ID")).toBeVisible();
    expect(
      await app.app.evaluate(
        () => (globalThis as SecretsJourneyGlobal).secretsJourney.tailnetRequests,
      ),
    ).toEqual({ exchanges: 0, lists: 0 });
    await panel.getByLabel("API Tailnet ID").fill("T1234CNTRL");
    await panel.getByRole("button", { name: "Enable inventory" }).click();
    await expect(panel.getByText("Office desktop")).toBeVisible();
    await expect(panel).toContainText("Not matched to a paired computer");
    const requests = await app.app.evaluate(
      () => (globalThis as SecretsJourneyGlobal).secretsJourney.tailnetRequests,
    );
    expect(requests?.exchanges).toBe(1);
    expect(requests?.lists).toBeGreaterThanOrEqual(1);
    await panel.getByRole("button", { name: "Turn off inventory" }).click();
    await expect(panel.getByText("Office desktop")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Enable inventory" })).toBeVisible();
    await panel.getByRole("button", { name: "Remove client" }).click();
    await expect(panel.getByLabel("Client ID")).toBeVisible();
  } finally {
    await app.close();
  }
});
