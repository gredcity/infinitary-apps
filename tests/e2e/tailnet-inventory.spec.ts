import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { openDevices } from "./deviceFixtures";
import { INVENTORY_DEVICE_NAME, launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { pressKey } from "./windowKeys";

test("SCR-50 separately authorizes inventory and clears it on revocation", async () => {
  const app = await launchSecrets({
    tailnet: true,
    env: { INFINITARY_DEVICE_NAME: "Studio computer" },
  });
  try {
    await openDevices(app.page);
    const panel = app.page
      .locator("[data-devices]")
      .getByRole("region", { name: m.tailnetSetupTitle() });
    await pressKey(panel.getByText(m.tailnetSetupTitle(), { exact: true }), "Enter");
    await panel.getByLabel(m.tailnetClientId()).fill("synthetic-client");
    await panel.getByLabel(m.tailnetClientSecret()).fill("synthetic-secret");
    await panel.getByLabel(m.tailnetDedicated()).check();
    await panel.getByRole("button", { name: m.tailnetSaveClient() }).click();
    await expect(panel.getByLabel(m.tailnetNetworkId())).toBeVisible();
    expect(
      await app.app.evaluate(
        () => (globalThis as SecretsJourneyGlobal).secretsJourney.tailnetRequests,
      ),
    ).toEqual({ exchanges: 0, lists: 0 });
    await panel.getByLabel(m.tailnetNetworkId()).fill("T1234CNTRL");
    await panel.getByRole("button", { name: m.tailnetEnable() }).click();
    await expect(panel.getByText(INVENTORY_DEVICE_NAME)).toBeVisible();
    await expect(panel).toContainText(m.tailnetUnmatched());
    const requests = await app.app.evaluate(
      () => (globalThis as SecretsJourneyGlobal).secretsJourney.tailnetRequests,
    );
    expect(requests?.exchanges).toBe(1);
    expect(requests?.lists).toBeGreaterThanOrEqual(1);
    await panel.getByRole("button", { name: m.tailnetDisable() }).click();
    await expect(panel.getByText(INVENTORY_DEVICE_NAME)).toHaveCount(0);
    await expect(panel.getByRole("button", { name: m.tailnetEnable() })).toBeVisible();
    await panel.getByRole("button", { name: m.tailnetRemove() }).click();
    await expect(panel.getByLabel(m.tailnetClientId())).toBeVisible();
  } finally {
    await app.close();
  }
});
