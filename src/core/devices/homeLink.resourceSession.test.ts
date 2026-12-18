import { afterEach, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";

afterEach(stopHomeLinks);

it("SCR-50 binds a work-side request to the welcomed connection until it closes", async () => {
  const at = await home();
  const grant = await at.joinWork();
  let release!: () => void;
  let entered!: () => void;
  let session: { current(): boolean } | undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const { link, until } = follow(grant, {
    onInvoke: async (_channel, _args, selected) => {
      session = selected;
      entered();
      await held;
      return { tasksDir: "/work/tasks", tasks: [] };
    },
  });
  link.start();
  await until(() => link.state().contact === "in-reach");
  const answer = at
    .connection()
    .ask(grant.deviceId, "inf:session:roster", [])
    .catch(() => undefined);
  try {
    await reached;
    expect(session?.current()).toBe(true);
    link.close();
    expect(session?.current()).toBe(false);
  } finally {
    release();
  }
  await answer;
});
