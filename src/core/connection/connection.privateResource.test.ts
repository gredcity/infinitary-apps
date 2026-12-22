import { macBookResourcesView } from "@shared/macBookResourceReading";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

it("SCR-50 closes a view instead of sending a home answer from a withdrawn grant", async () => {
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
  const dispatch = (async () => {
    requested();
    return pending;
  }) as CoreDispatch;
  const at = await home({ dispatch, resourceAuthority: () => String(revision) });
  const view = await connectClient(await at.join(), { changes: ["home-resource-permission"] });
  view.sendRaw(
    JSON.stringify({ t: "invoke", id: 44, channel: "inf:devices:home-resource", args: [] }),
  );
  await requestedRead;
  revision++;
  finish({ reading });
  expect(await view.closed).not.toBe(1000);
});
