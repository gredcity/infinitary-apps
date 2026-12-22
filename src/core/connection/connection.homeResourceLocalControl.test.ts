import { join } from "node:path";
import { HOME } from "@shared/deviceNames";
import type { DeviceGrant } from "@shared/devices";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreDispatch } from "../dispatcher";
import { dialLocalDoor } from "./localDoor";

it("SCR-50 permits home reporting changes through the local window door, not paired views or crew", async () => {
  let enabled = false;
  let crew = false;
  const dispatch = (async (channel, args) => {
    if (channel === "inf:devices:home-resource-permission:set") {
      enabled = Array.isArray(args) && args[0] === true;
      return true;
    }
    if (channel === "inf:devices:home-resource-permission") return enabled;
    throw new Error("Unexpected synthetic request");
  }) as CoreDispatch;
  const door = join(scratchDir("local-resource-control-"), "door");
  const at = await home({
    localDoor: door,
    dispatch,
    crewAtDoor: async () => (crew ? "A crew program cannot change this permission." : undefined),
  });
  await at.connection.settled();
  const local = await connectClient({} as DeviceGrant, {
    as: "view",
    open: () => dialLocalDoor(door),
  });
  const paired = await connectClient(await at.join(), { changes: ["home-resource-permission"] });
  try {
    expect(await local.invoke("inf:devices:home-resource-permission:set", [true])).toBe(true);
    expect(await local.invoke("inf:devices:home-resource-permission", [])).toBe(true);
    await expect(
      paired.invoke("inf:devices:home-resource-permission:set", [false]),
    ).rejects.toThrow(`answered only on ${HOME.the}`);
    expect(enabled).toBe(true);
    crew = true;
    await expect(local.invoke("inf:devices:home-resource-permission:set", [false])).rejects.toThrow(
      "crew program",
    );
    expect(enabled).toBe(true);
    crew = false;
    expect(await local.invoke("inf:devices:home-resource-permission:set", [false])).toBe(true);
    expect(enabled).toBe(false);
  } finally {
    await local.close();
    await paired.close();
  }
});

it("SCR-50 refuses a local permission change when the door cannot verify its caller", async () => {
  let dispatched = false;
  const dispatch = (async () => {
    dispatched = true;
    return true;
  }) as CoreDispatch;
  const door = join(scratchDir("local-resource-unverified-"), "door");
  const at = await home({ localDoor: door, dispatch });
  await at.connection.settled();
  const local = await connectClient({} as DeviceGrant, {
    as: "view",
    open: () => dialLocalDoor(door),
  });
  try {
    await expect(local.invoke("inf:devices:home-resource-permission:set", [true])).rejects.toThrow(
      "could not be verified",
    );
    expect(dispatched).toBe(false);
  } finally {
    await local.close();
  }
});
