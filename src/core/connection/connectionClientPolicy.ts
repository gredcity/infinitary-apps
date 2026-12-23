import { CATCH_UP_SHOWN, REMOVAL_NOTICE } from "@shared/connection";
import type { DeviceRole } from "@shared/devices";
import {
  CORE_INVOKE_CHANNELS,
  type CoreInvokeChannel,
  isViewInvokeChannel,
  isWorkInvokeChannel,
} from "@shared/ipc";
import { TERMINAL_HOME_ID } from "@shared/terminalStep";
import type { CoreActor } from "../dispatcher";
import type { PairedDevice } from "./connectionTypes";
import { contractChange, listsChange } from "./contractChanges";
import {
  carriesTerminalStep,
  TERMINAL_STEP,
  type TerminalStepReads,
  terminalStepFor,
} from "./terminalStepCompatibility";

/** A phone says how long its catch-up took (`catch-up-shown.md`). */
export const CATCH_UP_SHOWN_CHANGE = contractChange(CATCH_UP_SHOWN);
/** A device hears its removal as a frame and closes itself (`removal-notice.md`). */
export const REMOVAL_NOTICE_CHANGE = contractChange(REMOVAL_NOTICE);

// Older views cannot read Secrets; phones approve uses without opening its Settings page.
const SECRETS_FROM_A_VIEW = contractChange("secrets-from-a-view");
const PAIRED_SECRET_COPY = contractChange("paired-secret-copy");
const SECRETS_PAGE: ReadonlySet<CoreInvokeChannel> = new Set<CoreInvokeChannel>([
  "inf:secrets:shown",
  "inf:secrets:view",
  "inf:secrets:entry",
  "inf:secrets:action",
  "inf:secrets:history",
]);

/**
 * Who a client the local door admitted is (docs/connection.md, "The local
 * door"): no device on the list, never told to pairing, always a view.
 */
export const LOCAL_CLIENT = "local";
export const LOCAL_DEVICE: PairedDevice = { id: LOCAL_CLIENT, kind: "view" };

/**
 * The computers a window stands in front of, for Run in Terminal
 * (docs/required-actions.md, "A step that runs in your terminal"): the
 * home's own window and a view on the home's Mac stand in front of the home;
 * a paired window, of its own computer. A phone stands in front of none.
 */
export function terminalReadsOf(client: {
  device: PairedDevice;
  changes: readonly string[] | undefined;
  phone?: boolean;
}): TerminalStepReads {
  const local = client.device === LOCAL_DEVICE;
  const here = client.phone
    ? []
    : local || client.device.onThisMac
      ? [TERMINAL_HOME_ID, ...(local ? [] : [client.device.id])]
      : [client.device.id];
  return { reads: local || listsChange(client.changes, TERMINAL_STEP), here };
}

/** A pushed frame with its terminal steps as this window reads them. */
export function terminalStepPush(text: string, reads: TerminalStepReads): string {
  if (!carriesTerminalStep(text)) return text;
  const frame = JSON.parse(text);
  return JSON.stringify({ ...frame, payload: terminalStepFor(frame.payload, reads) });
}

/**
 * What a connection in each role may ask (docs/devices.md): a view the
 * channels whose reach is `views`, as the captain at another Mac, naming the
 * device so a phone's own usage events go under its own ID; a computer's work
 * the channels whose reach is `work`, as itself, about a conversation it
 * holds for this home (src/shared/work.ts).
 */
export function askerOf(
  device: PairedDevice,
  role: DeviceRole,
  channel: CoreInvokeChannel,
  changes: readonly string[] | undefined,
  version: string,
  phone: boolean,
): CoreActor | null {
  if (
    channel === "inf:secrets:paired-copy" &&
    (role !== "view" ||
      device === LOCAL_DEVICE ||
      phone ||
      !listsChange(changes, PAIRED_SECRET_COPY))
  )
    return null;
  // A client of the local door asks as the window on this computer always
  // has: everything but the work requests, as the captain himself.
  if (role === "view" && device === LOCAL_DEVICE) {
    if (isWorkInvokeChannel(channel)) return null;
    if (channel === "inf:devices:private-resources")
      return {
        kind: "captain",
        view: LOCAL_CLIENT,
        viewVersion: version,
        ...(changes ? { viewChanges: changes } : {}),
      };
    return { kind: "captain" };
  }
  if (
    role === "view" &&
    SECRETS_PAGE.has(channel) &&
    (phone || !listsChange(changes, SECRETS_FROM_A_VIEW))
  )
    return null;
  if (role === "view")
    return isViewInvokeChannel(channel)
      ? {
          kind: "captain",
          view: device.id,
          viewVersion: version,
          ...(changes ? { viewChanges: changes } : {}),
        }
      : null;
  return isWorkInvokeChannel(channel) ? { kind: "device", deviceId: device.id } : null;
}

/**
 * A request the home could not put to a computer that runs work: it is not
 * connected, takes no work, or its connection went before it answered.
 * Nothing says whether it did the work, so the home asks again under the
 * same order id once it is back (src/shared/work.ts). A caller that knows
 * which computer it was names it (`deviceId`), so a start that lost it
 * waits for that computer (docs/helper.md, "Waiting").
 */
export class DeviceOutOfReachError extends Error {
  readonly deviceId: string | undefined;
  constructor(
    message = "That computer is out of reach, so nothing was sent.",
    options: { deviceId?: string; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "DeviceOutOfReachError";
    this.deviceId = options.deviceId;
  }
}

export const CORE_CHANNELS = new Set<string>(CORE_INVOKE_CHANNELS);

/**
 * What a view reads first on a reload (docs/connection.md, "Catching up"):
 * the card list, Activity, the whole board, the last reply, the conversation's
 * state and the computers in reach. A computer's window reads more besides.
 */
export const RELOAD_READS = [
  "inf:cards:list",
  "inf:feed:recent",
  "inf:tasks:board",
  "inf:conversation:last-turn",
  "inf:conversation:state",
  "inf:computers:presence",
] as const satisfies CoreInvokeChannel[];
export const RELOAD_READ_SET: ReadonlySet<string> = new Set(RELOAD_READS);

/** The read of a reload whose answer a whole list's push is, as it would be read now. */
export const WHOLE_LIST_READS: Partial<Record<string, (typeof RELOAD_READS)[number]>> = {
  "inf:cards": "inf:cards:list",
  "inf:tasks": "inf:tasks:board",
};

/** Whether a board read asks for it without its closed rows, as a phone's reload does (`tasks.board` in src/shared/reads.ts). */
export const asksLightBoard = (args: unknown): boolean =>
  Array.isArray(args) && (args[0] as { closed?: unknown } | null)?.closed === false;

/** The push the computers' readings ride (`COMPUTER_READINGS_LIVE`). */
export const READINGS_CHANNEL = "inf:computers:resources";
const PRIVATE_REPORTING_REVISION = contractChange("private-resource-authority-revision");
const PRIVATE_REPORTING_AGES = contractChange("private-resource-report-ages");
export function readsPrivateReports(changes: readonly string[] | undefined): boolean {
  return (
    listsChange(changes, PRIVATE_REPORTING_REVISION) && listsChange(changes, PRIVATE_REPORTING_AGES)
  );
}
export const PRIVATE_RESOURCE_SELECTION = contractChange("private-resource-selection");
export const HOME_RESOURCE_PERMISSION = contractChange("home-resource-permission");

/**
 * The push a card's draft rides (`CARD_DRAFTS_CHANGE`): a window reads every
 * draft again at each welcome, so a change it missed while dropped is never
 * replayed, and a stream of picks and words never pushes a dropped view's
 * place out of the journal.
 */
export const DRAFTS_CHANNEL = "inf:cards:draft";
