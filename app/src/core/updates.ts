// Tells desktop users when a newer version is on the download page, and installs it when they choose to where this
// copy can update itself (electron/update.js); elsewhere it opens the download page. The hosted web app is simply the
// newest already.
import { createSignal } from "solid-js";
import { desktop, desktopError } from "./desktop";
import { showNotice } from "./notices";
import { userServerOffline } from "./userServer";
import { appVersion, compareVersions, validVersion } from "./version";

export const downloadPage = "https://makework.dev/download";

const checkEveryMs = 6 * 3_600_000;

const [available, setAvailable] = createSignal<string | null>(null);
export const updateAvailable = available;

const [selfUpdate, setSelfUpdate] = createSignal(false);
// Whether "Update" installs it here rather than opening the download page.
export const canSelfUpdate = selfUpdate;

// The download's progress (0..1) while updating, else null.
const [progress, setProgress] = createSignal<number | null>(null);
export const updateProgress = progress;

let offered: string | null = null;
let started = false;

export function openDownloadPage(): void {
  window.open(downloadPage, "_blank", "noopener");
}

// Downloads, installs and restarts into the available version; the app quits when it's done.
export async function installUpdate(): Promise<void> {
  const version = available();
  if (!version || progress() !== null) return;
  if (!selfUpdate()) return openDownloadPage();
  setProgress(0);
  const stop = desktop?.onUpdateProgress?.(setProgress);
  try {
    await desktop!.update!(version);
  } catch (e) {
    showNotice(`MakeWork ${version} wasn't installed`, desktopError(e).message, [
      { label: "Download page", run: openDownloadPage },
      { label: "OK", run: () => {} },
    ]);
  } finally {
    stop?.();
    setProgress(null);
  }
}

export async function checkForUpdate(): Promise<void> {
  if (userServerOffline()) return;
  const latest = await desktop?.latestVersion?.().catch(() => null);
  if (!validVersion(latest) || compareVersions(latest, appVersion) <= 0) return;
  setSelfUpdate(!!(await desktop?.canUpdate?.().catch(() => false)));
  setAvailable(latest);
  if (offered === latest) return;
  offered = latest;
  showNotice(`MakeWork ${latest} is available`, `You're on version ${appVersion}.`, [
    selfUpdate() ? { label: "Update and restart", run: () => void installUpdate() } : { label: "Download", run: openDownloadPage },
    { label: "Not now", run: () => {} },
  ]);
}

export function startUpdateChecks(): void {
  if (started || import.meta.env.DEV) return;
  started = true;
  void checkForUpdate();
  setInterval(() => void checkForUpdate(), checkEveryMs);
}
