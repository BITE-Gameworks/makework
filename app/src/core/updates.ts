// Tells desktop users when a newer version is on the download page, and installs it when they choose to where this
// copy can update itself (electron/update.js); elsewhere it opens the download page. The hosted web app is simply the
// newest already.
import { createSignal } from "solid-js";
import { desktop, desktopError, type UpdateProgress } from "./desktop";
import { showNotice, showToast } from "./notices";
import { notify } from "./notifier";
import { readJson, writeJson } from "./storage";
import { userServerOffline } from "./userServer";
import { appVersion, compareVersions, validVersion } from "./version";

export const downloadPage = "https://makework.dev/download";

const checkEveryMs = 6 * 3_600_000;

const [available, setAvailable] = createSignal<string | null>(null);
export const updateAvailable = available;

const [selfUpdate, setSelfUpdate] = createSignal(false);
// Whether "Update" installs it here rather than opening the download page.
export const canSelfUpdate = selfUpdate;

// How far an update is while updating, else null.
const [progress, setProgress] = createSignal<UpdateProgress | null>(null);
export const updateProgress = progress;

// Whether a new version is announced on this device; Settings > About shows it either way.
const noticesKey = "mw.updateNotices";
const [noticesOn, setNoticesOn] = createSignal(readJson<unknown>(noticesKey, true) !== false);
export const updateNotices = noticesOn;

export function setUpdateNotices(on: boolean): void {
  setNoticesOn(on);
  writeJson(noticesKey, on);
}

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
  setProgress({ done: 0, total: 0 });
  const stop = desktop?.onUpdateProgress?.(setProgress);
  try {
    await desktop!.update!(version);
  } catch (e) {
    // Started from the tray, nobody may be looking at the window.
    if (document.hidden) notify({ kind: "workspace", tag: "update-failed", title: `MakeWork ${version} wasn't installed`, body: desktopError(e).message });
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
  if (offered === latest || !updateNotices()) return;
  offered = latest;
  showNotice(`MakeWork ${latest} is available`, `You're on version ${appVersion}.`, [
    selfUpdate() ? { label: "Update and restart", run: () => void installUpdate() } : { label: "Download", run: openDownloadPage },
    { label: "Not now", run: () => {} },
    {
      label: "Don't ask again",
      run: () => {
        setUpdateNotices(false);
        showToast("You can still update in Settings > About");
      },
    },
  ]);
}

export function startUpdateChecks(): void {
  if (started || import.meta.env.DEV) return;
  started = true;
  void checkForUpdate();
  setInterval(() => void checkForUpdate(), checkEveryMs);
}
