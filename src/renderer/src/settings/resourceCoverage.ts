import { type DeviceView, reachFrom } from "@shared/devices";
import type { HomeResource, PrivateResourceReportsView } from "@shared/resources";

export type ResourceDevice = {
  id: string;
  name: string;
  selectable: boolean;
  unsupported?: boolean;
  restricted?: boolean;
  disconnected?: boolean;
  older?: boolean;
  transition?:
    | "connecting"
    | "reconnecting"
    | "updating"
    | "restarting"
    | "newer"
    | "setting-up"
    | "work-not-ready";
};

type Gap =
  | "unsupported"
  | "restricted"
  | "disconnected"
  | "older"
  | "connecting"
  | "reconnecting"
  | "updating"
  | "restarting"
  | "newer"
  | "setting-up"
  | "work-not-ready"
  | "off"
  | "stale"
  | "failed"
  | "missed"
  | "pending";
type WorkReport = PrivateResourceReportsView[number];

export function resourceTransition(
  device: DeviceView,
  updating: boolean,
): ResourceDevice["transition"] {
  if (device.inReach !== false) return undefined;
  if (device.restarting) return "restarting";
  if (updating) return "updating";
  if (device.otherVersion?.than === "newer") return "newer";
  if (device.otherVersion?.than === "older") return undefined;
  if (device.workSetup?.state === "starting") return "setting-up";
  if (device.controlling) return "work-not-ready";
  const reach = reachFrom(device);
  if (reach === "connecting" || reach === "reconnecting")
    return reach === "reconnecting" && device.seenAt !== undefined ? "reconnecting" : "connecting";
  return undefined;
}

function homeGap(home: HomeResource | undefined, enabled: boolean | undefined): Gap | undefined {
  if (enabled === false) return "off";
  if (!home) return "pending";
  if (home.reading.status === "fresh") return undefined;
  switch (home.reading.reason) {
    case "missing":
      return "missed";
    case "out-of-reach":
      return "disconnected";
    case "unsupported":
      return "unsupported";
    case "stale":
      return "stale";
    default:
      return "failed";
  }
}

/** The paired list owns the denominator. Nothing in a Tailscale listing identifies a reporter. */
export function resourceCoverage(
  devices: readonly ResourceDevice[],
  home: HomeResource | undefined,
  enabled: boolean | undefined,
  reports: PrivateResourceReportsView,
  failed: boolean,
) {
  const byId = new Map(reports.map((entry) => [entry.deviceId, entry]));
  const rows = devices.map((device) => {
    let gap: Gap | undefined;
    let work: WorkReport | undefined;
    if (!device.id) gap = homeGap(home, enabled);
    else if (device.unsupported) gap = "unsupported";
    else if (device.restricted) gap = "restricted";
    else if (device.transition) gap = device.transition;
    else if (device.disconnected) gap = "disconnected";
    else if (failed) gap = "failed";
    else {
      const entry = byId.get(device.id);
      if (entry?.enabled === false) gap = "off";
      else {
        work = entry;
        if (entry?.report.status !== "sampled") {
          if (entry?.details?.missed) gap = "missed";
          else if (entry?.details?.failed) gap = "failed";
          else if (
            entry?.details?.lastReportAgeMs !== undefined ||
            entry?.reportAgeMs !== undefined
          )
            gap = "stale";
          else if (device.older) gap = "older";
          else gap = entry?.enabled && !entry.details ? "failed" : "pending";
        }
      }
    }
    return { device, gap, work };
  });
  const reporting = rows.filter((row) => !row.gap).length;
  return { rows, listed: rows.length, reporting, gaps: rows.length - reporting };
}
