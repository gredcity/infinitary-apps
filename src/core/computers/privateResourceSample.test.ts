import type { CpuInfo } from "node:os";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import { expect, it, vi } from "vitest";
import { ResourceSampler } from "../placed/resourceSampler";
import { privateResourceSample } from "./privateResourceSample";

it("SCR-50 private aggregate sampling does not alter an overlapping public sampling window", async () => {
  const home = macBookResourcesView.computers[0];
  if (!home || home.reading.status !== "fresh") throw new Error("Missing recorded home reading");
  const memory = home.reading.observation.memory;
  const observed = vi.fn();
  const cpu = () => {
    let reads = 0;
    return (): CpuInfo[] => {
      const n = ++reads;
      return [
        {
          model: "Recorded CPU",
          speed: 0,
          times: { user: n * 70, nice: 0, sys: n * 120, idle: n * 60, irq: 0 },
        },
      ];
    };
  };
  for (const privateFirst of [true, false]) {
    let publicClock = 0;
    let privateClock = 0;
    const publicSampler = new ResourceSampler({
      memory: () => memory,
      cpus: cpu(),
      now: () => publicClock,
      wait: async (ms) => {
        publicClock += ms;
      },
      observed,
    });
    const privateRead = () =>
      privateResourceSample({
        memory: () => memory,
        cpus: cpu(),
        now: () => privateClock,
        wait: async (ms) => {
          privateClock += ms;
        },
      });
    const first = privateFirst ? privateRead() : publicSampler.read();
    const second = privateFirst ? publicSampler.read() : privateRead();
    try {
      const results = await Promise.all([first, second]);
      expect(results).toHaveLength(2);
      expect(results[0]).toMatchObject({ status: "sampled", memory });
      expect(results[1]).toMatchObject({ status: "sampled", memory });
    } finally {
      publicSampler.dispose();
    }
  }
  expect(observed).toHaveBeenCalledTimes(2);
});
