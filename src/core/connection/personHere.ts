import { TAILNET_OWNER_CHANNELS } from "@shared/channels/ownWindow";
import { type CoreInvokeChannel, invokeContract } from "@shared/ipc";
import { WebSocket } from "ws";
import type { LoopbackEnds } from "../placed/loopbackCaller";
import type { Client } from "./connectionState";
import type { ConnectionOptions } from "./connectionTypes";

/** Ports from the accepted upgrade, never from the caller's request. */
export const doorEnds = new WeakMap<object, LoopbackEnds>();
const required = new Set<CoreInvokeChannel>([
  "inf:devices:home-resource-permission:set",
  ...TAILNET_OWNER_CHANNELS,
]);
// i18n-exempt: local protocol refusal, never shown in the window.
const UNREAD = "The local caller could not be verified.";

/** Only verified local sockets may reach the owner, including its reads. */
export async function personHereRefusal(
  channel: CoreInvokeChannel,
  client: Client,
  check: ConnectionOptions["crewAtDoor"],
  args: unknown,
): Promise<string | undefined> {
  if (required.has(channel) && (!client.local || !check)) return UNREAD;
  if (!client.local || !check) return;
  // Stop the exact pending operation as soon as its own connection reports
  // navigation. Never let a slow caller lookup race an in-flight credential save.
  // This path can only invalidate; applying still requires every check below.
  if (channel === "inf:own-window:tailnet-finish") {
    const finish = invokeContract[channel].request.safeParse(args);
    if (finish.success && finish.data[1] === "cancel")
      client.viewer?.localOwner?.withdraw?.(finish.data[0]);
  }
  const ends = doorEnds.get(client.ws);
  if (!ends) return UNREAD;
  try {
    const registration = client.viewer?.localOwner?.registration;
    const refusal = await check(ends, required.has(channel));
    if (
      TAILNET_OWNER_CHANNELS.some((name) => name === channel) &&
      (registration?.aborted || registration !== client.viewer?.localOwner?.registration)
    )
      return UNREAD;
    if (client.closing || client.ws.readyState !== WebSocket.OPEN) return UNREAD;
    return refusal;
  } catch {
    return UNREAD;
  }
}
