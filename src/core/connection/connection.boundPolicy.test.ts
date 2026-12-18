import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { ANOTHER_USER, home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claimLink } from "../devices/dial";
import { createManagedPolicy } from "../policy/managedPolicy";

it("SCR-50 invalidates the selected work session as soon as policy disallows it", async () => {
  const source = scratchDir("bound-policy-");
  const policy = await createManagedPolicy({ standIns: { policyDir: source } });
  const at = await home({
    policy,
    localDoor: scratchDir("bound-local-"),
    pairing: { joinsFromAnotherMac: true },
  });
  try {
    const { link } = at.pairing.invite({ kind: "mac", at: at.at });
    await at.connection.settled();
    const grant = await claimLink(link, { kind: "mac", name: "Mini", user: ANOTHER_USER });
    const work = await connectClient(grant, { as: "work" });
    const session = at.connection.workSession;
    const subscribe = at.connection.onWorkSession;
    if (!session || !subscribe) throw new Error("Expected work-session support");
    expect(session(grant.deviceId)).toBeDefined();
    const seen: boolean[] = [];
    const stop = subscribe((id, session) => {
      if (id === grant.deviceId) seen.push(session !== undefined);
    });
    writeFileSync(
      join(source, "managed-policy.json"),
      JSON.stringify({ allowRemoteAccess: ["computer-windows"] }),
    );
    await policy.refresh();
    expect(seen).toEqual([false]);
    expect(session(grant.deviceId)).toBeUndefined();
    stop();
    await work.closed;
  } finally {
    policy.stop();
  }
});
