import { expect, it } from "vitest";
import { askerOf, LOCAL_DEVICE } from "./connectionClientPolicy";

it("SCR-50 carries the local window's private-resource capabilities without changing other local requests", () => {
  const changes = ["private-resource-report-ages", "private-resource-authority-revision"];
  expect(
    askerOf(LOCAL_DEVICE, "view", "inf:devices:private-resources", changes, "16.0.0", false),
  ).toEqual({
    kind: "captain",
    view: "local",
    viewVersion: "16.0.0",
    viewChanges: changes,
  });
  expect(
    askerOf(LOCAL_DEVICE, "view", "inf:devices:home-resource", changes, "16.0.0", false),
  ).toEqual({
    kind: "captain",
  });
});
