import { macBookResourcesView } from "@shared/macBookResourceReading";
import { expect, it, vi } from "vitest";
import { readHomeResource } from "./homeResource";

it("SCR-50 reads the home alone without starting a remote work-computer reading", async () => {
  const home = macBookResourcesView.computers[0];
  if (!home) throw new Error("Missing recorded home reading");
  const refresh = vi.fn(async (id: string | null) => {
    if (id !== null) throw new Error("Remote reading was requested");
    return home.reading;
  });
  const read = vi.fn(() => undefined);
  expect(await readHomeResource({ refresh }, { read })).toEqual({ reading: home.reading });
  expect(refresh).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledWith(null);
  expect(read).toHaveBeenCalledWith(null);
});
