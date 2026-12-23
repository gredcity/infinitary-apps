import { expect, it } from "vitest";
import { askerOf, LOCAL_DEVICE } from "./connectionClientPolicy";

it("SCR-50 keeps local resource requests as the unpaired local captain", () => {
  const changes = ["private-resource-report-ages", "private-resource-authority-revision"];
  expect(
    askerOf(LOCAL_DEVICE, "view", "inf:devices:private-resources", changes, "16.0.0", false),
  ).toEqual({ kind: "captain" });
});
