import { expect, it } from "vitest";
import { readStandIns } from "../standIns";
import { physicalComputerId } from "./placementFacts";

it("SCR-50 uses the explicit synthetic physical identity fixture without a device lookup", async () => {
  const fixture = "a".repeat(64);
  const standIns = readStandIns(false, { INFINITARY_RESOURCE_IDENTITY_FIXTURE: fixture });
  expect(await physicalComputerId(standIns.resourceIdentity)).toBe(fixture);
  expect(await physicalComputerId("none")).toBeNull();
  expect(
    readStandIns(true, { INFINITARY_RESOURCE_IDENTITY_FIXTURE: fixture }).resourceIdentity,
  ).toBeUndefined();
});
