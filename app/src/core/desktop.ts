// Bridge to the Electron shell (electron/preload.cjs). Undefined in the browser.
import { ShownError } from "../api/client";
import type { DesktopBridge } from "./desktopTypes";

export type * from "./desktopTypes";

// This is deliberately data-only so browser channel code can choose its persistent Electron partition without
// depending on Electron. Length-prefixing keeps pairs distinct even when an ID contains separators.
export function browserPartitionFor(workspaceId: string | number, channelId: string | number): string {
  const part = (value: string | number) => {
    const encoded = encodeURIComponent(String(value));
    return `${encoded.length}-${encoded}`;
  };
  return `persist:mw-browser-${part(workspaceId)}-${part(channelId)}`;
}

export const desktop: DesktopBridge | undefined =
  typeof window !== "undefined" ? (window as { makeworkDesktop?: DesktopBridge }).makeworkDesktop : undefined;

// An error from a desktop call as a message for the user: without Electron's "Error invoking remote method …" prefix.
// A call the running app doesn't know means the page is newer than the app (an update that needs a restart).
export function desktopError(e: unknown): ShownError {
  const text = String((e as Error)?.message ?? e);
  if (text.includes("No handler registered")) return new ShownError("Restart the app to finish updating it.", { cause: e });
  return new ShownError(text.replace(/^Error invoking remote method '[^']*': (Error: )?/, ""), { cause: e });
}

// A desktop call that fails with the desktop side's own message.
export const bridged = <T,>(call: Promise<T>): Promise<T> =>
  call.catch((e: unknown) => {
    throw desktopError(e);
  });
