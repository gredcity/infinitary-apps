import { HOME_CAPABILITIES, PROTOCOL_VERSION } from "@shared/ipc";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

it("SCR-50 refuses a withdrawn home answer without closing unrelated view requests", async () => {
  const reading = macBookResourcesView.computers[0]?.reading;
  if (!reading) throw new Error("Missing recorded home reading");
  let revision = 1;
  let requested: () => void = () => {};
  const requestedRead = new Promise<void>((resolve) => {
    requested = resolve;
  });
  let finish: (value: unknown) => void = () => {};
  const pending = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  const health = {
    ok: true,
    version: "9.9.9",
    platform: "test-os",
    protocolVersion: PROTOCOL_VERSION,
    capabilities: [...HOME_CAPABILITIES],
  };
  const dispatch = (async (channel) => {
    if (channel === "inf:app:healthcheck") return health;
    requested();
    return pending;
  }) as CoreDispatch;
  const at = await home({ dispatch, resourceAuthority: () => String(revision) });
  const view = await connectClient(await at.join(), { changes: ["home-resource-permission"] });
  const privateRead = view.invoke("inf:devices:home-resource", []);
  await requestedRead;
  const ordinary = view.invoke("inf:app:healthcheck", []);
  revision++;
  finish({ reading });
  await expect(privateRead).rejects.toThrow("resource permission changed");
  expect(await ordinary).toEqual(health);
  expect(await view.invoke("inf:app:healthcheck", [])).toEqual(health);
  await view.close();
});

it("SCR-50 keeps a home reading valid when only a work session changes", async () => {
  const reading = macBookResourcesView.computers[0]?.reading;
  if (!reading) throw new Error("Missing recorded home reading");
  let workRevision = 1;
  let requested: () => void = () => {};
  const entered = new Promise<void>((resolve) => {
    requested = resolve;
  });
  let finish: (value: unknown) => void = () => {};
  const pending = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  const dispatch = (async () => {
    requested();
    return pending;
  }) as CoreDispatch;
  const at = await home({
    dispatch,
    resourceAuthority: (scope) => (scope === "home" ? "home-1" : `work-${workRevision}`),
  });
  const view = await connectClient(await at.join(), { changes: ["home-resource-permission"] });
  const homeRead = view.invoke("inf:devices:home-resource", []);
  await entered;
  workRevision++;
  finish({ reading });
  expect(await homeRead).toEqual({ reading });
  await view.close();
});
