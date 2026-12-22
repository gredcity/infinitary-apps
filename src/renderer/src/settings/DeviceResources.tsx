import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { resourceDashboardReading } from "@shared/resourceDashboard";
import { resourceKnownCapacity } from "@shared/resourceKnownCapacity";
import {
  type HomeResource,
  type PrivateResourceReportsView,
  RESOURCE_DEMAND_RENEW_MS,
  RESOURCE_MAX_AGE_MS,
} from "@shared/resources";
import { useEffect, useRef, useState } from "react";
import { Button, Input } from "../design";
import { privateResourceFreshness, resourceElapsed } from "./privateResourceFreshness";
import { SectionLabel } from "./settingRows";
import { TailnetInventoryPanel } from "./TailnetInventoryPanel";

type InventoryView =
  | { status: "unavailable" | "error" }
  | { status: "current" | "stale"; total: number; online: number; unknown: number };

type ReadingView = {
  cpuPercent: number;
  memoryUsedBytes?: number;
  memoryTotalBytes: number;
  holds: number;
};

export function DeviceResources({
  inventory,
  reading,
  computers = [],
  onSelect,
}: {
  inventory?: InventoryView;
  reading?: ReadingView;
  computers?: readonly { id: string; name: string; selectable: boolean }[];
  onSelect?: (id: string) => void;
}) {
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
    let generation = 0;
    let pending = false;
    let requestedAgain = false;
    let permissionEpoch = 0;
    let allowed = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const clearHomeResource = () => {
      clearTimeout(expiry);
      expiry = undefined;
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
          const wall = Date.now() - wallStart;
          const clock = performance.now() - clockStart;
          const elapsed = resourceElapsed(wall, clock);
          const age = value.reading.status === "fresh" ? value.reading.ageMs : 0;
          const remaining = RESOURCE_MAX_AGE_MS - elapsed - age;
          if (elapsed < 0 || remaining <= 0) {
            clearHomeResource();
            return;
          }
          clearTimeout(expiry);
          setHomeResource(value);
          expiry = setTimeout(() => {
            expiry = undefined;
            setHomeResource(undefined);
          }, remaining);
        })
        .catch(() => {
          if (isCurrent() && generation === requested) clearHomeResource();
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
            clearHomeResource();
          }
        });
    };
    const offPermission = window.infinitary.devices.onHomeResourcePermission((enabled) => {
      if (!isCurrent()) return;
      permissionEpoch++;
      generation++;
      allowed = enabled;
      clearHomeResource();
      setHomePermission((previous) => (previous?.available ? { ...previous, enabled } : previous));
      readPermission();
    });
    const offFirstMates = window.infinitary.devices.onFirstMates(() => {
      if (!isCurrent()) return;
      generation++;
      allowed = false;
      clearHomeResource();
      readPermission();
    });
    readPermission();
    const timer = setInterval(read, RESOURCE_DEMAND_RENEW_MS);
    return () => {
      current = false;
      generation++;
      permissionEpoch++;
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
          clearTimeout(expiry);
          const update = () => {
            if (!current || displayed !== version) return;
            const wall = Date.now() - wallStart;
            const clock = performance.now() - clockStart;
            const elapsed = resourceElapsed(wall, clock);
            const fresh = privateResourceFreshness(reports, elapsed);
            setPrivateReports(fresh.reports);
            expiry = fresh.next === undefined ? undefined : setTimeout(update, fresh.next);
          };
          update();
        })
        .catch(() => {
          if (current && generation === request) clear();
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
    const timer = setInterval(refresh, 2000);
    return () => {
      current = false;
      clearInterval(timer);
      clearTimeout(expiry);
      off();
      offFirstMates();
    };
  }, []);
  const filtered = computers.filter((computer) =>
    computer.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  const knownInventory =
    inventory?.status === "current" && inventory.unknown === 0 ? inventory : null;
  const amount = (value: number) => formatNumber(value, { maximumFractionDigits: 1 });
  const priorities = (counts: readonly number[]) =>
    [
      m.uiTaskPriorityUrgent(),
      m.uiTaskPriorityHigh(),
      m.uiTaskPriorityNormal(),
      m.uiTaskPriorityLow(),
    ]
      .map((label, priority) => `${label}: ${formatNumber(counts[priority] ?? 0)}`)
      .join(" · ");
  const stateLabel = (state: "running" | "waiting") =>
    state === "running" ? m.crewSummaryRunning() : m.cardLastPartWaiting();
  const homeName = computers.find((computer) => computer.id === "")?.name;
  const localReading = homeResource
    ? resourceDashboardReading({ computerId: null, label: "", ...homeResource })
    : undefined;
  const knownCapacity = resourceKnownCapacity(
    homeResource,
    computers.map((computer) => computer.id),
    privateReports,
  );
  const summary =
    reading ??
    (localReading?.measured
      ? { ...localReading.measured, holds: localReading.holds.length }
      : undefined);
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
      <p>{m.resourceDashboardPartial()}</p>
      {knownCapacity && (
        <p>
          {m.resourceDashboardKnownCapacity({
            cpu: formatNumber(knownCapacity.logicalCpus),
            memory: amount(knownCapacity.memoryTotalBytes / 1_000_000_000),
          })}
        </p>
      )}
      {inventory?.status === "error" && <p role="status">{m.resourceDashboardInventoryError()}</p>}
      {inventory?.status === "stale" && <p role="status">{m.resourceDashboardInventoryStale()}</p>}
      {inventory?.status === "current" && inventory.unknown > 0 && (
        <p role="status">{m.resourceDashboardInventoryUnknown()}</p>
      )}
      {knownInventory && (
        <p>
          {m.settingsDevicesTailscaleTitle()}:{" "}
          {m.tailnetControlCount({
            count: formatNumber(knownInventory.online),
            total: formatNumber(knownInventory.total),
          })}
        </p>
      )}
      {summary ? (
        <>
          <p>
            {summary.memoryUsedBytes === undefined
              ? m.resourceDashboardMemoryUnknown({ cpu: amount(summary.cpuPercent) })
              : m.resourceDashboardMeasured({
                  cpu: amount(summary.cpuPercent),
                  memory: amount(summary.memoryUsedBytes / 1_000_000_000),
                  total: amount(summary.memoryTotalBytes / 1_000_000_000),
                })}
          </p>
          {reading || localReading?.holdsCurrent ? (
            <p>{m.resourceDashboardHolds({ count: formatNumber(summary.holds) })}</p>
          ) : null}
        </>
      ) : (
        <p>{m.resourceDashboardUnavailable()}</p>
      )}
      {!summary && localReading?.holdsCurrent && (
        <p>{m.resourceDashboardHolds({ count: formatNumber(localReading.holds.length) })}</p>
      )}
      {localReading?.priorities &&
        (["running", "waiting"] as const).map((state) => (
          <p key={state}>
            {homeName ? `${homeName} · ` : null}
            {stateLabel(state)} · {m.uiTaskFactsPriority()}:{" "}
            {priorities(localReading.priorities?.[state] ?? [])}
          </p>
        ))}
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
              {filtered.map((computer) => {
                const privateReport = privateReports.find(
                  (entry) => entry.deviceId === computer.id,
                );
                const report = privateReport?.report;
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
                    {computer.id === "" && summary
                      ? summary.memoryUsedBytes === undefined
                        ? m.resourceDashboardMemoryUnknown({ cpu: amount(summary.cpuPercent) })
                        : m.resourceDashboardMeasured({
                            cpu: amount(summary.cpuPercent),
                            memory: amount(summary.memoryUsedBytes / 1_000_000_000),
                            total: amount(summary.memoryTotalBytes / 1_000_000_000),
                          })
                      : privateReport?.enabled === false
                        ? m.resourceReportingPermissionOff()
                        : report?.status === "sampled"
                          ? report.memoryUsedBytes === undefined
                            ? m.resourceDashboardMemoryUnknown({
                                cpu: amount((1 - report.idleFraction) * 100),
                              })
                            : m.resourceDashboardMeasured({
                                cpu: amount((1 - report.idleFraction) * 100),
                                memory: amount(report.memoryUsedBytes / 1_000_000_000),
                                total: amount(report.memoryTotalBytes / 1_000_000_000),
                              })
                          : m.resourceDashboardUnavailable()}
                    {privateReport?.priorities &&
                      (["running", "waiting"] as const).map((state) => (
                        <div key={state}>
                          {stateLabel(state)} · {m.uiTaskFactsPriority()}:{" "}
                          {priorities(privateReport.priorities?.[state] ?? [])}
                        </div>
                      ))}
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
