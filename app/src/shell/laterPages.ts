// Pages most starts don't need, kept out of the code read at start. Once the app has settled they are fetched ahead, so
// opening one doesn't wait; in lightweight mode only when opened.
import { lightMode } from "../core/lightMode";

export const fetchSettings = () => import("./Settings");
export const fetchWorkspaceSettings = () => import("./WorkspaceSettings");
export const fetchConsole = () => import("./ConsoleView");
export const newConsole = async (workspaceId: string) => (await import("./consoles")).newConsole(workspaceId);

const settledMs = 10_000;

export function fetchLaterPages(): () => void {
  if (lightMode()) return () => {};
  const timer = setTimeout(() => {
    for (const fetchPage of [fetchSettings, fetchWorkspaceSettings]) void fetchPage().catch(() => {});
  }, settledMs);
  return () => clearTimeout(timer);
}
