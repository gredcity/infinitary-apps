import { expect, it } from "vitest";
import { stopEachTest } from "../../tests/helpers/shellStandIns";
import { viewShell } from "../../tests/helpers/viewShell";

stopEachTest();
it("SCR-50 reconciles the shown home and its private readings on wake without a focus change", async () => {
  const { shell, pushes, own } = viewShell();
  await shell.start();
  shell.suspended();
  pushes.length = 0;
  shell.resumed();
  expect(own.core.services.homeResourceSamples.resume).toHaveBeenCalledOnce();
  expect(pushes).toContainEqual({
    channel: "inf:devices:first-mates",
    payload: shell.firstMatesView(),
  });
});
