import { join } from "node:path";
import type { DeviceGrant } from "@shared/devices";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreDispatch } from "../dispatcher";
import { dialLocalDoor } from "./localDoor";

it("SCR-50 does not sample for connected local or paired views without permission-change support", async () => {
  const reading = macBookResourcesView.computers[0]?.reading;
  if (!reading) throw new Error("Missing recorded home reading");
  let samples = 0;
  const dispatch = (async () => {
    samples++;
    return { reading };
  }) as CoreDispatch;
  const door = join(scratchDir("resource-compatibility-"), "door");
  const at = await home({ dispatch, localDoor: door });
  await at.connection.settled();
  const grant = await at.join();
  const local = (changes: string[]) =>
    connectClient({} as DeviceGrant, {
      open: () => dialLocalDoor(door),
      as: "view",
      changes,
    });
  const paired = (changes: string[]) => connectClient(grant, { changes });
  for (const connect of [local, paired]) {
    const older = await connect([]);
    const before = samples;
    expect(await older.invoke("inf:devices:home-resource", [])).toEqual({
      reading: { status: "unknown", reason: "unavailable" },
    });
    expect(samples).toBe(before);
    await older.close();
    const current = await connect(["home-resource-permission"]);
    expect(await current.invoke("inf:devices:home-resource", [])).toEqual({ reading });
    expect(samples).toBe(connect === local ? 1 : 2);
    await current.close();
  }
});
