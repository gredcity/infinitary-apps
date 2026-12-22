import { macBookResourcesView } from "@shared/macBookResourceReading";
import type { PrivateResourceReportsView } from "@shared/resources";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { DeviceResources } from "../../src/renderer/src/settings/DeviceResources";
import { fakeBridge } from "./bridge";

test.each(["focus", "visibilitychange"])(
  "SCR-50 expires both displayed readings before stalled refresh on %s",
  async (event) => {
    const reading = macBookResourcesView.computers[0]?.reading;
    if (reading?.status !== "fresh") throw new Error("Missing home fixture");
    const sample: PrivateResourceReportsView[number] = {
      deviceId: "workstation",
      authorityRevision: 3,
      enabled: true,
      reportAgeMs: 0,
      physicalGroup: 2,
      sameAsHome: false,
      report: {
        status: "sampled",
        sampleMs: 250,
        logicalCpus: 8,
        idleFraction: 0.625,
        memoryTotalBytes: 16000000000,
      },
      priorities: { running: [1, 0, 0, 0], waiting: [0, 0, 0, 1] },
      prioritiesAgeMs: 0,
    };
    let stall = false;
    const held = new Promise<never>(() => {});
    const bridge = fakeBridge({
      "inf:home-resource:permission": () => ({ available: true, enabled: true }),
      "inf:devices:home-resource-permission": () => true,
      "inf:devices:home-resource": () =>
        stall
          ? held
          : {
              reading,
              load: {
                status: "fresh",
                runs: [
                  {
                    id: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
                    taskId: "build",
                    demand: { cpu: 2, memoryBytes: 4294967296 },
                    state: "running",
                    ahead: 0,
                    priority: 2,
                  },
                ],
              },
            },
      "inf:devices:private-resources": () => (stall ? held : [sample]),
    });
    Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
    const mount = document.createElement("div");
    document.body.append(mount);
    const root = createRoot(mount);
    const now = Date.now.bind(Date);
    let slept = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + slept);
    try {
      root.render(
        <DeviceResources
          computers={[{ id: "workstation", name: "Workstation", selectable: true }]}
        />,
      );
      await expect.poll(() => mount.textContent).toContain("60% CPU");
      await expect.poll(() => mount.textContent).toContain("37.5% CPU");
      expect(mount.textContent).toContain("Known reporting capacity");
      expect(mount.textContent).toContain("Declared holds: 1");
      expect(mount.textContent).toContain("Urgent: 1");
      stall = true;
      slept = 10_000;
      (event === "focus" ? window : document).dispatchEvent(new Event(event));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      expect(mount.textContent).not.toContain("60% CPU");
      expect(mount.textContent).not.toContain("37.5% CPU");
      expect(mount.textContent).not.toContain("Known reporting capacity");
      expect(mount.textContent).not.toContain("Declared holds: 1");
      expect(mount.textContent).not.toContain("Urgent: 1");
    } finally {
      clock.mockRestore();
      root.unmount();
      mount.remove();
    }
  },
);
