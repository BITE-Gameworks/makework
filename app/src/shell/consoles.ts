// A workspace's consoles: shells in its readable folder, kept with the code channels' terminals. The console page
// (ConsoleView) shows them; new ones also open from the channel list and the quick switcher.
import { contentSync } from "../core/content";
import { desktop, desktopError } from "../core/desktop";
import { pageOpen, togglePage } from "../core/navigation";
import { showToast } from "../core/notices";
import { readJson, writeJson } from "../core/storage";
import { closeOverlays } from "../core/ui";
import { workspaces } from "../core/workspaces";
import { openTerminal, tabTerminals } from "../plugins/builtin/code/terminals";

// Code channel terminals are keyed `workspace:channel`; no channel has id 0.
export const consolePlace = (workspaceId: string) => `${workspaceId}:0`;

// The shell new consoles of a workspace use on this device; empty for the system default.
const shellKey = (workspaceId: string) => `mw.console.shell.${workspaceId}`;
export const rememberedShell = (workspaceId: string) => readJson(shellKey(workspaceId), "");
export const rememberShell = (workspaceId: string, shell: string) => writeJson(shellKey(workspaceId), shell);

// The shells on this computer, looked for again each time a console page opens.
let installed: Promise<string[]> | null = null;
export const findShells = () => (installed = desktop?.code?.terminalShells?.().catch(() => []) ?? Promise.resolve([]));

// The name of the workspace's readable folder.
export const consoleFolder = (workspaceId: string) =>
  contentSync(workspaceId)?.folderName?.() ?? workspaces.byId[workspaceId]?.info.name ?? workspaceId;

export async function consoleOptions(workspaceId: string) {
  const picked = rememberedShell(workspaceId);
  const found = picked !== "" && (await (installed ?? findShells())).includes(picked);
  return { workspaceId, channelId: 0, shell: found ? picked : undefined, workspaceName: consoleFolder(workspaceId) };
}

export const openConsole = async (workspaceId: string) =>
  openTerminal(consolePlace(workspaceId), await consoleOptions(workspaceId), "Console", null);

// One more console from outside the page, which comes up with it. A page that comes up without any opens the first
// itself, or offers to resume the last ones.
export async function newConsole(workspaceId: string) {
  const pageOpensFirst = !pageOpen(workspaceId, "console") && !tabTerminals(consolePlace(workspaceId)).length;
  closeOverlays();
  if (!pageOpen(workspaceId, "console")) togglePage(workspaceId, "console");
  if (pageOpensFirst) return;
  try {
    await openConsole(workspaceId);
  } catch (e) {
    showToast(desktopError(e).message);
  }
}
