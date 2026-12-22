import { macBookResourcesView } from "@shared/macBookResourceReading";
import type { ComputerResourceReading } from "@shared/resources";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { HomeResourceSamples, readHomeResource } from "./homeResource";
import { HomeResourcePermission } from "./homeResourcePermission";

afterEach(() => vi.useRealTimers());

function dashboard() {
  vi.useFakeTimers();
  const reading = macBookResourcesView.computers[0]?.reading;
  if (reading?.status !== "fresh") throw new Error("Missing home fixture");
  const permission = new HomeResourcePermission();
  const refresh = vi.fn(async (): Promise<ComputerResourceReading> => reading);
  let tick = () => {};
  const samples = new HomeResourceSamples(
    permission,
    () => ({ refresh, dispose: () => {} }),
    (onSample) => {
      tick = onSample;
      return () => {
        tick = () => {};
      };
    },
  );
  const read = () => readHomeResource(samples, { read: () => undefined }, permission);
  return { permission, reading, refresh, read, samples, tick: () => tick() };
}

it("SCR-50 shares successive home reads with active rounds and ages the cached answer", async () => {
  const { permission, reading, refresh, read, samples, tick } = dashboard();
  tick();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(refresh).not.toHaveBeenCalled();
  permission.set(true);
  tick();
  await vi.advanceTimersByTimeAsync(0);
  expect(refresh).toHaveBeenCalledOnce();
  const start = performance.now();
  for (const elapsed of [0, 1, 1_000, 1_999, 2_000]) {
    await vi.advanceTimersByTimeAsync(start + elapsed - performance.now());
    tick();
    for (let reader = 0; reader < 3; reader++) {
      expect((await read()).reading).toMatchObject({
        status: "fresh",
        ageMs: reading.ageMs + (elapsed % 2_000),
      });
    }
    expect(refresh).toHaveBeenCalledTimes(elapsed === 2_000 ? 2 : 1);
  }
  permission.set(false);
  tick();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  samples.dispose();
});

it("SCR-50 checks the home without a window, marks two missed idle checks, then recovers", async () => {
  const { permission, refresh, read, samples, tick } = dashboard();
  permission.set(true);
  refresh
    .mockResolvedValueOnce({ status: "unknown", reason: "timeout" })
    .mockResolvedValueOnce({ status: "unknown", reason: "timeout" });
  await vi.advanceTimersByTimeAsync(59_999);
  expect(refresh).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(refresh).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect((await read()).reading).toEqual({ status: "unknown", reason: "missing" });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(refresh).toHaveBeenCalledTimes(3);
  expect((await read()).reading.status).toBe("fresh");
  samples.dispose();
  tick();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(refresh).toHaveBeenCalledTimes(3);
});

it("SCR-50 rejects a home sample covering sleep even if its sampling clock paused", async () => {
  const { permission, reading, refresh, read, samples } = dashboard();
  permission.set(true);
  const delayed = deferred<ComputerResourceReading>();
  refresh.mockReturnValueOnce(delayed.promise);
  const result = read();
  vi.setSystemTime(Date.now() + 10_000);
  delayed.resolve(reading);
  expect((await result).reading.status).toBe("unknown");
  samples.dispose();
});

it("SCR-50 replaces a pre-sleep sample on wake without waiting for a viewer", async () => {
  const { permission, reading, refresh, read, samples } = dashboard();
  permission.set(true);
  const delayed = deferred<ComputerResourceReading>();
  refresh.mockReturnValueOnce(delayed.promise);
  const old = read();
  vi.setSystemTime(Date.now() + 120_000);
  samples.resume();
  expect(refresh).toHaveBeenCalledTimes(2);
  const afterSleep = read();
  delayed.resolve(reading);
  expect((await old).reading.status).toBe("unknown");
  expect((await afterSleep).reading).toEqual({ status: "unknown", reason: "missing" });
  expect((await read()).reading.status).toBe("fresh");
  samples.dispose();
});

it("SCR-50 only reports a gap after two consecutive idle misses", async () => {
  for (const first of [false, true]) {
    for (const second of [false, true]) {
      const { permission, reading, refresh, read, samples } = dashboard();
      try {
        permission.set(true);
        for (const success of [first, second]) {
          refresh.mockResolvedValueOnce(
            success ? reading : { status: "unknown", reason: "timeout" },
          );
          await vi.advanceTimersByTimeAsync(60_000);
        }
        const expected = second ? "fresh" : first ? "timeout" : "missing";
        const answer = (await read()).reading;
        expect(answer.status === "fresh" ? answer.status : answer.reason).toBe(expected);
      } finally {
        samples.dispose();
        vi.useRealTimers();
      }
    }
  }
});
