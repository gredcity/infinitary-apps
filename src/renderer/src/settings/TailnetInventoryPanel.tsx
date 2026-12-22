import type { TailnetSetupInput } from "@shared/channels/ownWindow";
import { formatDateTime, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { InvokeResponse } from "@shared/ipc";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "../design";

type Inventory = InvokeResponse<"inf:tailnet:inventory">;
type Status = InvokeResponse<"inf:tailnet:setup-status">;
const empty: Inventory = { status: "unavailable", devices: [] };

export function TailnetInventoryPanel() {
  const id = useId();
  const [status, setStatus] = useState<Status>({
    available: false,
    configured: false,
    enabled: false,
  });
  const [inventory, setInventory] = useState<Inventory>(empty);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [dedicated, setDedicated] = useState(false);
  const [network, setNetwork] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const api = window.infinitary.tailnetSetup;
    if (!api) return;
    const current = ++generation.current;
    try {
      const [nextStatus, nextInventory] = await Promise.all([api.status(), api.inventory()]);
      if (current === generation.current) {
        setStatus(nextStatus);
        setInventory(nextInventory);
      }
    } catch {
      if (current === generation.current) setInventory(empty);
    }
  }, []);
  useEffect(() => {
    const api = window.infinitary.tailnetSetup;
    if (!api) return;
    const invalidate = () => {
      ++generation.current;
      setInventory(empty);
      void refresh();
    };
    const off = api.onChange(invalidate);
    const offFirstMates = window.infinitary.devices.onFirstMates(() => {
      setStatus({ available: false, configured: false, enabled: false });
      invalidate();
    });
    void refresh();
    const interval = setInterval(() => void refresh(), 5 * 60_000);
    return () => {
      ++generation.current;
      clearInterval(interval);
      off();
      offFirstMates();
    };
  }, [refresh]);
  const run = async (input: TailnetSetupInput) => {
    setBusy(true);
    setFailed(false);
    try {
      const ok = await window.infinitary.tailnetSetup.run(input);
      setFailed(!ok);
      if (input.kind === "configure") setDedicated(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      await refresh();
    }
  };
  if (!status.available) return null;
  return (
    <section className="fm-tailnet-inventory" aria-label={m.tailnetSetupTitle()}>
      <details>
        <summary>{m.tailnetSetupTitle()}</summary>
        <div className="fm-tailnet-settings">
          <p>{m.tailnetSetupHelp()}</p>
          <p>{m.tailnetRestart()}</p>
          {!status.configured && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!dedicated) return;
                const value = secret;
                setSecret("");
                void run({ kind: "configure", clientId, secret: value, dedicated: true });
              }}
            >
              <label htmlFor={`${id}-client`}>
                {m.tailnetClientId()}
                <Input
                  id={`${id}-client`}
                  value={clientId}
                  onChange={(event) => setClientId(event.currentTarget.value)}
                  required
                  autoComplete="off"
                />
              </label>
              <label htmlFor={`${id}-secret`}>
                {m.tailnetClientSecret()}
                <Input
                  id={`${id}-secret`}
                  type="password"
                  value={secret}
                  onChange={(event) => setSecret(event.currentTarget.value)}
                  required
                  autoComplete="off"
                />
              </label>
              <label className="fm-tailnet-confirm">
                <input
                  type="checkbox"
                  checked={dedicated}
                  onChange={(event) => setDedicated(event.currentTarget.checked)}
                />
                {m.tailnetDedicated()}
              </label>
              <Button type="submit" disabled={busy || !dedicated || !clientId || !secret}>
                {m.tailnetSaveClient()}
              </Button>
            </form>
          )}
          {status.configured && !status.enabled && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run({ kind: "enable", network });
              }}
            >
              <label htmlFor={`${id}-network`}>
                {m.tailnetNetworkId()}
                <Input
                  id={`${id}-network`}
                  value={network}
                  onChange={(event) => setNetwork(event.currentTarget.value)}
                  required
                  autoComplete="off"
                />
              </label>
              <Button type="submit" disabled={busy || !network}>
                {m.tailnetEnable()}
              </Button>
            </form>
          )}
          {status.configured && (
            <div className="fm-tailnet-actions">
              {status.enabled && (
                <Button disabled={busy} onClick={() => void run({ kind: "disable" })}>
                  {m.tailnetDisable()}
                </Button>
              )}
              <Button disabled={busy} onClick={() => void run({ kind: "remove" })}>
                {m.tailnetRemove()}
              </Button>
            </div>
          )}
          {failed && <p role="alert">{m.tailnetSetupFailed()}</p>}
        </div>
      </details>
      {inventory.status === "error" && <p role="status">{m.resourceDashboardInventoryError()}</p>}
      {inventory.status === "stale" && <p role="status">{m.resourceDashboardInventoryStale()}</p>}
      {inventory.status === "current" && (inventory.unknown ?? 0) > 0 && (
        <p role="status">{m.resourceDashboardInventoryUnknown()}</p>
      )}
      {(inventory.status === "current" || inventory.status === "stale") && (
        <div>
          <h4>
            {m.tailnetNetworkDevices()} ·{" "}
            {m.resourceDashboardListed({ count: formatNumber(inventory.devices.length) })}
          </h4>
          {inventory.namespace && (
            <p>{m.tailnetSelectedNetwork({ network: inventory.namespace })}</p>
          )}
          {inventory.status === "current" &&
            inventory.unknown === 0 &&
            inventory.online !== undefined &&
            inventory.total !== undefined && (
              <p>
                {m.settingsDevicesTailscaleTitle()}:{" "}
                {m.tailnetControlCount({
                  count: formatNumber(inventory.online),
                  total: formatNumber(inventory.total),
                })}
              </p>
            )}
          {inventory.lastSuccess !== undefined && (
            <p>{m.tailnetLastSuccess({ time: formatDateTime(inventory.lastSuccess) })}</p>
          )}
          <Input
            aria-label={m.tailnetSearch()}
            placeholder={m.tailnetSearch()}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <ul>
            {inventory.devices
              .filter((device) =>
                device.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
              )
              .map((device) => {
                const seenAt = device.lastSeen === null ? NaN : Date.parse(device.lastSeen);
                return (
                  <li key={device.nodeId}>
                    {device.name} ·{" "}
                    {device.connectedToControl === true
                      ? m.tailnetOnline()
                      : device.connectedToControl === false
                        ? m.tailnetOffline()
                        : m.tailnetUnknown()}{" "}
                    · {m.tailnetUnmatched()} ·{" "}
                    {Number.isFinite(seenAt) ? (
                      <span className="fm-tailnet-last-seen">
                        {m.tailnetLastSeen({ time: formatDateTime(seenAt) })}
                      </span>
                    ) : (
                      m.tailnetLastSeenUnknown()
                    )}
                  </li>
                );
              })}
          </ul>
        </div>
      )}
    </section>
  );
}
