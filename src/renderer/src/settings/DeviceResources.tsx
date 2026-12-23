import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { resourceDashboardReading } from "@shared/resourceDashboard";
import { resourceKnownCapacity } from "@shared/resourceKnownCapacity";
import {
  type HomeResource,
  type PrivateResourceReportsView,
  RESOURCE_MAX_AGE_MS,
  RESOURCE_REFRESH_MS,
} from "@shared/resources";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "../design";
import { privateResourceFreshness, resourceElapsed } from "./privateResourceFreshness";
import { ResourceRunDetails } from "./ResourceRunDetails";
import { type ResourceDevice, resourceCoverage } from "./resourceCoverage";
import { SectionLabel } from "./settingRows";
import { TailnetInventoryPanel } from "./TailnetInventoryPanel";

// Browser deadlines may pause during sleep. Check already displayed facts before
// asking for replacements: the next request may itself be held indefinitely.
function onResourceForeground(check: () => void) {
  const visible = () => {
    if (!document.hidden) check();
  };
  window.addEventListener("focus", check);
  window.addEventListener("pageshow", check);
  document.addEventListener("visibilitychange", visible);
  return () => {
    window.removeEventListener("focus", check);
    window.removeEventListener("pageshow", check);
    document.removeEventListener("visibilitychange", visible);
  };
}

const amount = (value: number) => formatNumber(value, { maximumFractionDigits: 1 });
function measurement(
  cpuPercent: number,
  memoryUsedBytes: number | undefined,
  memoryTotalBytes: number,
) {
  return memoryUsedBytes === undefined
    ? m.resourceDashboardMemoryUnknown({ cpu: amount(cpuPercent) })
    : m.resourceDashboardMeasured({
        cpu: amount(cpuPercent),
        memory: amount(memoryUsedBytes / 1_000_000_000),
        total: amount(memoryTotalBytes / 1_000_000_000),
      });
}
const gaps = {
  off: m.resourceReportingPermissionOff,
  disconnected: m.crewOutOfReach,
  unsupported: m.resourceReportingUnavailable,
  restricted: m.resourceDashboardRestricted,
  older: m.resourceDashboardOlder,
  newer: m.resourceDashboardNewer,
  connecting: m.settingsDevicesMapConnectingSsh,
  reconnecting: m.settingsDevicesMapReconnectingSsh,
  "setting-up": m.settingsDevicesSettingUp,
  "work-not-ready": m.settingsDevicesMapWorkNotReady,
  updating: m.settingsDevicesMapUpdating,
  restarting: m.settingsDevicesMapRestarting,
  missed: m.resourceDashboardMissing,
  stale: m.resourceDashboardStale,
  failed: m.resourceDashboardFailed,
  pending: m.resourceDashboardPending,
};

export function DeviceResources({
  computers = [],
  onSelect,
}: {
  computers?: readonly ResourceDevice[];
  onSelect?: (id: string) => void;
}) {
  const [homeEnabled, setHomeEnabled] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const [homeAt, setHomeAt] = useState<number>();
  const [workAt, setWorkAt] = useState<number>();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const [query, setQuery] = useState("");
  const [privateReports, setPrivateReports] = useState<PrivateResourceReportsView>([]);
  const [homeResource, setHomeResource] = useState<HomeResource>();
  const [homePermission, setHomePermission] = useState<{ available: boolean; enabled: boolean }>();
  const [permissionRefresh, setPermissionRefresh] = useState(0);
  const homeEpoch = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a completed local permission change must reread both authority sources.
  useEffect(() => {
    let current = true;
    const epoch = homeEpoch.current;
    const isCurrent = () => current && homeEpoch.current === epoch;
    setHomeResource(undefined);
    setHomeEnabled(undefined);
    setHomeAt(undefined);
    let generation = 0;
    let pending = false;
    let requestedAgain = false;
    let permissionEpoch = 0;
    let permissionFailed = false;
    let allowed = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let recheck: (() => void) | undefined;
    const clearHomeResource = () => {
      clearTimeout(expiry);
      expiry = undefined;
      recheck = undefined;
      setHomeResource(undefined);
    };
    const read = () => {
      if (!isCurrent() || !allowed) return;
      if (pending) {
        requestedAgain = true;
        return;
      }
      pending = true;
      const requested = generation;
      const wallStart = Date.now();
      const clockStart = performance.now();
      void window.infinitary.devices
        .homeResource()
        .then((value) => {
          if (!isCurrent() || generation !== requested) return;
          const age = value.reading.status === "fresh" ? value.reading.ageMs : 0;
          const expire = () => {
            if (!isCurrent() || generation !== requested || !allowed) return;
            clearHomeResource();
            setHomeResource({ reading: { status: "unknown", reason: "stale" } });
          };
          recheck = () => {
            if (!isCurrent() || generation !== requested || !allowed) return;
            const elapsed = resourceElapsed(Date.now() - wallStart, performance.now() - clockStart);
            const remaining = RESOURCE_MAX_AGE_MS - elapsed - age;
            if (remaining <= 0) return expire();
            clearTimeout(expiry);
            setHomeResource(value);
            if (value.reading.status === "fresh") setHomeAt(Date.now() - age - elapsed);
            expiry = setTimeout(expire, remaining);
          };
          recheck();
        })
        .catch(() => {
          if (isCurrent() && generation === requested) {
            clearHomeResource();
            setHomeResource({ reading: { status: "unknown", reason: "unavailable" } });
          }
        })
        .finally(() => {
          pending = false;
          if (requestedAgain) {
            requestedAgain = false;
            read();
          }
        });
    };
    const readPermission = () => {
      if (!isCurrent()) return;
      const requested = ++permissionEpoch;
      permissionFailed = false;
      void window.infinitary.homeResourcePermission
        .status()
        .then((value) => {
          if (isCurrent() && permissionEpoch === requested) setHomePermission(value);
        })
        .catch(() => {
          if (isCurrent() && permissionEpoch === requested) setHomePermission(undefined);
        });
      void window.infinitary.devices
        .homeResourcePermission()
        .then((enabled) => {
          if (!isCurrent() || permissionEpoch !== requested) return;
          allowed = enabled;
          setHomeEnabled(enabled);
          if (!enabled) setHomeAt(undefined);
          if (enabled) read();
          else {
            generation++;
            clearHomeResource();
          }
        })
        .catch(() => {
          if (isCurrent() && permissionEpoch === requested) {
            generation++;
            allowed = false;
            permissionFailed = true;
            setHomeEnabled(undefined);
            setHomeAt(undefined);
            clearHomeResource();
            setHomeResource({ reading: { status: "unknown", reason: "unavailable" } });
          }
        });
    };
    const offPermission = window.infinitary.devices.onHomeResourcePermission((enabled) => {
      if (!isCurrent()) return;
      permissionEpoch++;
      generation++;
      allowed = enabled;
      setHomeEnabled(enabled);
      setHomeAt(undefined);
      clearHomeResource();
      setHomePermission((previous) => (previous?.available ? { ...previous, enabled } : previous));
      readPermission();
    });
    const offFirstMates = window.infinitary.devices.onFirstMates(() => {
      if (!isCurrent()) return;
      generation++;
      allowed = false;
      setHomeEnabled(undefined);
      setHomeAt(undefined);
      clearHomeResource();
      readPermission();
    });
    readPermission();
    const refresh = () => {
      recheck?.();
      if (permissionFailed) readPermission();
      else read();
    };
    const offForeground = onResourceForeground(refresh);
    const timer = setInterval(refresh, RESOURCE_REFRESH_MS);
    return () => {
      current = false;
      generation++;
      permissionEpoch++;
      offForeground();
      clearInterval(timer);
      clearTimeout(expiry);
      offPermission();
      offFirstMates();
    };
  }, [permissionRefresh]);
  useEffect(() => {
    let current = true;
    let generation = 0;
    let displayed = 0;
    let pending = false;
    let requestedAgain = false;
    let authority: number | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let recheck: (() => void) | undefined;
    const revisionOf = (reports: PrivateResourceReportsView) => {
      const revision = reports[0]?.authorityRevision;
      return revision !== undefined &&
        reports.every((entry) => entry.authorityRevision === revision)
        ? revision
        : undefined;
    };
    const clear = () => {
      displayed++;
      clearTimeout(expiry);
      expiry = undefined;
      recheck = undefined;
      setPrivateReports([]);
    };
    const refresh = () => {
      if (!current) return;
      if (pending) {
        requestedAgain = true;
        return;
      }
      pending = true;
      const request = generation;
      const wallStart = Date.now();
      const clockStart = performance.now();
      void window.infinitary.devices
        .privateResources()
        .then((reports) => {
          if (!current || generation !== request) return;
          authority = revisionOf(reports);
          const version = ++displayed;
          let visible = reports;
          const update = () => {
            if (!current || displayed !== version) return;
            clearTimeout(expiry);
            const wall = Date.now() - wallStart;
            const clock = performance.now() - clockStart;
            const elapsed = resourceElapsed(wall, clock);
            const fresh = privateResourceFreshness(visible, elapsed);
            visible = fresh.reports;
            if (fresh.next === undefined) recheck = undefined;
            setFailed(false);
            setWorkAt(Number.isFinite(elapsed) ? Date.now() - elapsed : undefined);
            setPrivateReports(fresh.reports);
            expiry = fresh.next === undefined ? undefined : setTimeout(update, fresh.next);
          };
          recheck = update;
          update();
        })
        .catch(() => {
          if (current && generation === request) {
            clear();
            setFailed(true);
          }
        })
        .finally(() => {
          pending = false;
          if (requestedAgain) {
            requestedAgain = false;
            refresh();
          }
        });
    };
    const off = window.infinitary.devices.onPrivateResources((reports) => {
      const revision = revisionOf(reports);
      if (revision === undefined || revision !== authority) {
        generation++;
        authority = revision;
        clear();
      }
      refresh();
    });
    const offFirstMates = window.infinitary.devices.onFirstMates(() => {
      generation++;
      authority = undefined;
      clear();
      refresh();
    });
    refresh();
    const offForeground = onResourceForeground(() => {
      recheck?.();
      refresh();
    });
    const timer = setInterval(refresh, RESOURCE_REFRESH_MS);
    return () => {
      current = false;
      offForeground();
      clearInterval(timer);
      clearTimeout(expiry);
      off();
      offFirstMates();
    };
  }, []);
  const coverage = resourceCoverage(computers, homeResource, homeEnabled, privateReports, failed);
  const filtered = coverage.rows.filter(({ device }) =>
    device.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const homeName = computers.find((computer) => computer.id === "")?.name;
  const localReading = homeResource
    ? resourceDashboardReading({ computerId: null, label: "", ...homeResource })
    : undefined;
  const knownCapacity = resourceKnownCapacity(
    homeResource,
    computers.map((computer) => computer.id),
    coverage.rows.flatMap((row) => row.work ?? []),
  );
  const summary = localReading?.measured;
  const pressure =
    homeResource?.reading.status === "fresh"
      ? homeResource.reading.observation.memory.memoryPressure
      : undefined;
  const homeWords = summary
    ? measurement(summary.cpuPercent, summary.memoryUsedBytes, summary.memoryTotalBytes)
    : m.resourceDashboardUnavailable();
  const age = (at: number) =>
    m.resourceDashboardLastReport({
      seconds: formatNumber(Math.max(0, Math.floor((Math.max(Date.now(), now) - at) / 1000))),
    });
  return (
    <section data-device-resources="" aria-label={m.resourceDashboardTitle()}>
      <SectionLabel>{m.resourceDashboardTitle()}</SectionLabel>
      {homePermission?.available && (
        <div>
          <p>{m.resourceDashboardHomePermission()}</p>
          <p>{m.resourceDashboardHomePermissionExplanation()}</p>
          <p>
            {homePermission.enabled
              ? m.resourceReportingPermissionOn()
              : m.resourceReportingPermissionOff()}
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              homeEpoch.current++;
              setHomeAt(undefined);
              setHomeResource(undefined);
              void window.infinitary.homeResourcePermission
                .set(!homePermission.enabled)
                .catch(() => false)
                .finally(() => setPermissionRefresh((value) => value + 1));
            }}
          >
            {homePermission.enabled
              ? m.settingsDevicesAbilityTurnOff()
              : m.settingsAutomationTurnOn()}
          </Button>
        </div>
      )}
      <div data-resource-overview="">
        <p>{m.resourceDashboardPartial()}</p>
        {coverage.listed > 0 && (
          <p>
            {m.resourceDashboardCoverage({
              listed: formatNumber(coverage.listed),
              reporting: formatNumber(coverage.reporting),
              gaps: formatNumber(coverage.gaps),
            })}
          </p>
        )}
        {knownCapacity && (
          <p>
            {m.resourceDashboardKnownCapacity({
              cpu: formatNumber(knownCapacity.logicalCpus),
              memory: amount(knownCapacity.memoryTotalBytes / 1_000_000_000),
            })}
          </p>
        )}
        {pressure && pressure !== "normal" && (
          <strong data-pressure={pressure}>
            {pressure === "critical"
              ? m.resourceDashboardCritical()
              : m.resourceDashboardPressure()}
          </strong>
        )}
        <p>
          {homeName ? `${homeName} · ` : null}
          {homeWords}
          {homeAt !== undefined && ` · ${age(homeAt)}`}
        </p>
        {localReading?.holdsCurrent && (
          <p>{m.resourceDashboardHolds({ count: formatNumber(localReading.holds.length) })}</p>
        )}
        {homeResource?.load?.status === "unknown" && <p>{m.resourceDashboardHoldsStale()}</p>}
        <ResourceRunDetails
          name={homeName}
          priorities={localReading?.priorities}
          runs={homeResource?.load?.status === "fresh" ? homeResource.load.runs : undefined}
        />
      </div>
      <TailnetInventoryPanel />
      {computers.length > 0 && (
        <>
          <Input
            aria-label={m.resourceDashboardSearch()}
            placeholder={m.resourceDashboardSearch()}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          {filtered.length ? (
            <ul>
              {filtered.map(({ device: computer, work, gap }) => {
                const report = work?.report;
                const at =
                  computer.id === ""
                    ? homeAt
                    : workAt !== undefined && work?.reportAgeMs !== undefined
                      ? workAt - work.reportAgeMs
                      : undefined;
                return (
                  <li key={computer.id}>
                    {onSelect && computer.selectable ? (
                      <Button variant="ghost" size="sm" onClick={() => onSelect(computer.id)}>
                        {computer.name}
                      </Button>
                    ) : (
                      computer.name
                    )}
                    {" · "}
                    {gap === "off"
                      ? gaps.off()
                      : computer.id === ""
                        ? homeWords
                        : report?.status === "sampled"
                          ? measurement(
                              (1 - report.idleFraction) * 100,
                              report.memoryUsedBytes,
                              report.memoryTotalBytes,
                            )
                          : m.resourceDashboardUnavailable()}
                    {gap && gap !== "off" && ` · ${gaps[gap]()}`}
                    {work?.details?.idle && ` · ${m.crewStateIdle()}`}
                    {at !== undefined && ` · ${age(at)}`}
                    {work && (
                      <ResourceRunDetails
                        priorities={work.priorities}
                        runs={work.details?.load?.runs}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p role="status">{m.resourceDashboardNoMatches()}</p>
          )}
        </>
      )}
    </section>
  );
}
