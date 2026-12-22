import { join } from "node:path";
import type { DeviceGrant } from "@shared/devices";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreDispatch } from "../dispatcher";
import { dialLocalDoor } from "./localDoor";

it("SCR-50 does not send private reports to views without withdrawal and age support", async () => {
  let reads = 0;
  const reports = [{ deviceId: "work", enabled: true, report: { status: "unavailable" } }];
  const dispatch = (async () => {
    reads++;
    return reports;
  }) as CoreDispatch;
  const door = join(scratchDir("private-resource-compatibility-"), "door");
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
    const before = reads;
    expect(await older.invoke("inf:devices:private-resources", [])).toEqual([]);
    expect(reads).toBe(before);
    await older.close();
    const withoutAges = await connect(["private-resource-reporting"]);
    expect(await withoutAges.invoke("inf:devices:private-resources", [])).toEqual([]);
    expect(reads).toBe(before);
    await withoutAges.close();
    const revisionWithoutAges = await connect([
      "private-resource-reporting",
      "private-resource-authority-revision",
    ]);
    expect(await revisionWithoutAges.invoke("inf:devices:private-resources", [])).toEqual([]);
    expect(reads).toBe(before);
    await revisionWithoutAges.close();
    const withoutRevision = await connect([
      "private-resource-reporting",
      "private-resource-report-ages",
    ]);
    expect(await withoutRevision.invoke("inf:devices:private-resources", [])).toEqual([]);
    expect(reads).toBe(before);
    await withoutRevision.close();
    const current = await connect([
      "private-resource-reporting",
      "private-resource-report-ages",
      "private-resource-authority-revision",
    ]);
    expect(await current.invoke("inf:devices:private-resources", [])).toEqual(reports);
    expect(reads).toBe(before + 1);
    await current.close();
    const phone = await connect([
      "home-resource-permission",
      "private-resource-authority-revision",
      "private-resource-report-ages",
    ]);
    expect(await phone.invoke("inf:devices:private-resources", [])).toEqual(reports);
    expect(reads).toBe(before + 2);
    await phone.close();
  }
});
