// Running in the background: closing the window hides it to the tray (unless the user chose to quit instead), and
// starting with the computer; also which graphics card the app draws with, and the power source for the page's power
// saving. Settings in <userData>/desktop-settings.json.
// Quitting (the tray, Ctrl+Q, the window closing for good, shutdown, a signal) says goodbye first: the main window's
// page leaves its call and tells every member it reaches (src/core/farewell.ts), so they see it leave at once instead
// of a connection that looks lost. The window hides right away; the quit waits for the page `farewellWaitMs` at most.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, Tray } from "electron";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { installed } from "./installed.js";
import { noticesAnswer } from "./notices.js";
import { createQuitCheck } from "./quitCheck.js";

// `hasBattery`: seen on battery or below full charge once (a laptop), for the "auto" graphics choice. `seeThrough`:
// windows are made transparent, so a theme with glass shows the desktop behind them. `blurThroughXWayland`: only set by
// hand in the file; on KDE under Wayland, see-through windows then run through XWayland, the only way Electron can have
// the desktop behind them blurred.
const defaults = { closeToTray: true, launchAtStartup: false, gpu: "auto", hasBattery: false, aiGraphics: "normal", seeThrough: false, blurThroughXWayland: false, displayServer: "auto", trayNoticeShown: false };
const gpuChoices = new Set(["auto", "integrated", "discrete"]);
const aiGraphicsChoices = new Set(["normal", "none"]);
// "auto" runs on Wayland and starts again through XWayland only for what needs it (AI graphics memory, blur).
const displayChoices = new Set(["auto", "wayland", "x11"]);
const settingsPath = () => path.join(app.getPath("userData"), "desktop-settings.json");
// Given to the copy the system starts at login, which then stays in the tray.
export const hiddenArg = "--hidden";

let settings = { ...defaults };
let tray = null;
let quitting = false;
const farewellWaitMs = 1500;
// The main window's goodbye: asked once per main window, settled when the page answered or the wait ran out.
let farewell = null;
let farewellDone = false;
let quitConfirmed = false;
let mainWindowGetter = () => null;
// A deliberate quit asks first while new uploads haven't reached a node (quitCheck.js).
const quitCheckWaitMs = 1500;
const quitCheck = createQuitCheck({
  ask: (win) => askUndelivered(win),
  show: (win, options) => {
    const parent = win && !win.isDestroyed() && win.isVisible() ? win : null;
    return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  },
});

function loadSettings() {
  try {
    settings = { ...defaults, ...JSON.parse(readFileSync(settingsPath(), "utf8")) };
  } catch {
    settings = { ...defaults };
  }
  if (!gpuChoices.has(settings.gpu)) settings.gpu = defaults.gpu;
  if (!aiGraphicsChoices.has(settings.aiGraphics)) settings.aiGraphics = defaults.aiGraphics;
  if (!displayChoices.has(settings.displayServer)) settings.displayServer = defaults.displayServer;
  settings.hasBattery = settings.hasBattery === true;
  settings.seeThrough = settings.seeThrough === true;
  settings.blurThroughXWayland = settings.blurThroughXWayland === true;
}

// "none" draws without the graphics card, leaving its memory to models (about 300 MiB at 4K on an NVIDIA card under
// Wayland, a fixed cost no Chromium switch lowered). The processor then draws every frame, which makes the whole app
// slow, so only the person picks it (ADR 0108). On Wayland a frameless window never appears without the card, so the
// app starts again through XWayland (`needsXWayland`, main.js).
let aiGraphicsAtStart = "normal";
let xwaylandNeeded = false;
// The card was kept although the choice leaves it to AI (no XWayland, or Wayland chosen): no restart would change it.
let aiCardKept = false;

// Windows draws what is behind a window from Windows 11 22H2 on. See-through windows need the graphics card.
const acrylicBuild = 22621;
const seeThroughAvailable = process.platform !== "win32" || Number(os.release().split(".")[2]) >= acrylicBuild;
const seeThroughFor = (s) => seeThroughAvailable && s.seeThrough && s.aiGraphics !== "none";
let seeThroughAtStart = false;
let onX11 = false;

// A window is made transparent or solid for good, so a change applies at the next start.
export function windowsSeeThrough() {
  return seeThroughAtStart;
}

// Windows and macOS blur the desktop themselves; `transparent` would cost Windows maximizing and snapping. Electron
// has no blur on Linux: the desktop shows sharp there, except on KDE's X11 windows (`blurBehind`).
const seeThroughBackgrounds = {
  win32: { backgroundMaterial: "acrylic" },
  darwin: { vibrancy: "under-window", visualEffectState: "active" },
  linux: { transparent: true },
};

// KDE blurs what is behind an X11 window that has this property (0: behind all of it). Other desktops ignore it.
const blurProperty = "_KDE_NET_WM_BLUR_BEHIND_REGION";
export function blurBehind(win) {
  if (!seeThroughAtStart || !onX11) return;
  const id = String(win.getNativeWindowHandle().readUInt32LE());
  execFile("xprop", ["-id", id, "-f", blurProperty, "32c", "-set", blurProperty, "0"], (e) => {
    if (e) console.warn("The desktop behind the window is not blurred:", e.message);
  });
}

export function windowBackground() {
  return seeThroughAtStart
    ? { ...seeThroughBackgrounds[process.platform], backgroundColor: "#00000000" }
    : { backgroundColor: "#08071d" };
}

const onWayland = () => process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY);
// The choice only matters in a Wayland session with XWayland to fall back on.
const displayServerAvailable = () => onWayland() && !!process.env.DISPLAY;

// The graphics card a choice draws with: "integrated" (the low-power one, on computers with two), "discrete", or
// "system" (no switch: Chromium and the driver decide). "auto" takes the integrated one on a computer with a battery:
// Chromium had picked a laptop's NVIDIA card while its screen hangs off the integrated GPU, so every frame was drawn
// there, copied across and composited again, and the card stayed powered on battery. Elsewhere it leaves
// the choice to the system: a desktop's monitor is usually on its graphics card, and drawing on the CPU's integrated
// GPU would copy every frame the other way.
const gpuFor = (s) => (s.gpu === "auto" ? (s.hasBattery ? "integrated" : "system") : s.gpu);
let gpuAtStart = "system";

// Called by main.js before the app is ready: Chromium picks its GPU when it starts, so a change applies at the next
// start. A switch given on the command line wins.
export function applyGpuChoice(commandLine) {
  loadSettings();
  if (commandLine.hasSwitch("force_high_performance_gpu")) gpuAtStart = "discrete";
  else if (commandLine.hasSwitch("force_low_power_gpu")) gpuAtStart = "integrated";
  else {
    gpuAtStart = gpuFor(settings);
    if (gpuAtStart === "integrated") commandLine.appendSwitch("force_low_power_gpu");
    if (gpuAtStart === "discrete") commandLine.appendSwitch("force_high_performance_gpu");
  }
  aiGraphicsAtStart = settings.aiGraphics;
  seeThroughAtStart = seeThroughFor(settings);
  onX11 = process.platform === "linux" && (!onWayland() || commandLine.getSwitchValue("ozone-platform") === "x11");
  const display = displayServerAvailable() ? settings.displayServer : "auto";
  if (display === "x11" && !onX11) {
    xwaylandNeeded = true;
    return;
  }
  if (display === "wayland") {
    // Leaving the card to AI needs XWayland here: keep the card rather than give up Wayland.
    if (aiGraphicsAtStart === "none" && !onX11) [aiGraphicsAtStart, aiCardKept] = ["normal", true];
    else if (aiGraphicsAtStart === "none") app.disableHardwareAcceleration();
    return;
  }
  if (seeThroughAtStart && settings.blurThroughXWayland && !onX11 && process.env.DISPLAY) {
    xwaylandNeeded = true;
    return;
  }
  if (aiGraphicsAtStart !== "none") return;
  if (onWayland() && commandLine.getSwitchValue("ozone-platform") !== "x11") {
    // No XWayland to start again through: keep the card rather than not start at all.
    if (!process.env.DISPLAY) {
      [aiGraphicsAtStart, aiCardKept] = ["normal", true];
      return;
    }
    xwaylandNeeded = true;
    return;
  }
  app.disableHardwareAcceleration();
}

// The app must start again with --ozone-platform=x11: the platform is chosen before main.js runs.
export function needsXWayland() {
  return xwaylandNeeded;
}

// The computer has a battery: kept, so "auto" takes the integrated GPU from the next start on.
function noteBattery() {
  if (settings.hasBattery) return;
  settings.hasBattery = true;
  saveQuietly();
}

// Whether the computer runs on battery, for the page's power saving (src/core/power.ts): Electron's own power source,
// since the Battery API's `charging` is also false on a laptop plugged in but held at a charge limit.
function setUpPowerSource() {
  const send = () => {
    const onBattery = powerMonitor.isOnBatteryPower();
    if (onBattery) noteBattery();
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send("power:changed", onBattery);
  };
  powerMonitor.on("on-battery", send);
  powerMonitor.on("on-ac", send);
  ipcMain.handle("power:on-battery", () => {
    const onBattery = powerMonitor.isOnBatteryPower();
    if (onBattery) noteBattery();
    return onBattery;
  });
  // The page saw a battery below full charge (a laptop charging on AC).
  ipcMain.on("power:has-battery", noteBattery);
}

function saveSettings() {
  writeFileSync(settingsPath(), JSON.stringify(settings));
}

function saveQuietly() {
  try {
    saveSettings();
  } catch (e) {
    console.warn("Desktop settings not saved:", e);
  }
}

// Only installed builds can be started by the system; a dev run needs its dev server.
const startupAvailable = () => installed;

// In a Flatpak, XDG_CONFIG_HOME is the sandbox's own folder, which the desktop never reads: the file goes in the
// user's real ~/.config/autostart (reachable through --filesystem=home) and starts the app through `flatpak run`.
const flatpakId = process.env.FLATPAK_ID;
const autostartFile = () =>
  path.join(flatpakId ? path.join(os.homedir(), ".config") : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
    "autostart", "makework.desktop");

async function applyStartup(on) {
  if (!startupAvailable()) return;
  if (process.platform !== "linux") {
    app.setLoginItemSettings({ openAtLogin: on, args: [hiddenArg] });
    return;
  }
  // AppImages run from a temporary mount; APPIMAGE is the file itself.
  const exec = process.env.APPIMAGE || process.execPath;
  const command = flatpakId ? `flatpak run ${flatpakId}` : `"${exec.replace(/(["`$\\])/g, String.raw`\$1`)}"`;
  if (!on) {
    await fs.rm(autostartFile(), { force: true });
    return;
  }
  await fs.mkdir(path.dirname(autostartFile()), { recursive: true });
  await fs.writeFile(autostartFile(), [
    "[Desktop Entry]",
    "Type=Application",
    "Name=MakeWork",
    `Exec=${command} ${hiddenArg}`,
    `Icon=${flatpakId ?? "makework"}`,
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n"));
}

export function startedHidden() {
  if (!settings.closeToTray) return false;
  return process.argv.includes(hiddenArg) || (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin);
}

export function isQuitting() {
  return quitting;
}

// The icon the page drew (theme colors, mention badge); the tray uses it from then on.
let trayImage = null;
const traySize = () => (process.platform === "darwin" ? 16 : 32);

export function setTrayIcon(image) {
  trayImage = image;
  tray?.setImage(image.resize({ width: traySize(), height: traySize() }));
}

// The call, uploads and the update this copy can install as the main window's page last told them (src/core/trayStatus.ts).
let trayStatus = { inCall: false, muted: false, microphoneOn: false, sharing: false, uploads: 0, uploadProgress: 0, update: null, updateProgress: null };
let trayOpen = () => {};
let trayWindow = () => null;
let trayRestart = () => {};

function updateTray({ getWindow, showWindow, iconPath, restart }) {
  if (!settings.closeToTray) {
    tray?.destroy();
    tray = null;
    return;
  }
  trayWindow = getWindow;
  trayRestart = restart;
  trayOpen = () => {
    const win = getWindow();
    if (win) showWindow(win);
  };
  if (tray) return;
  const size = traySize();
  tray = new Tray((trayImage ?? nativeImage.createFromPath(iconPath)).resize({ width: size, height: size }));
  tray.on("click", () => trayOpen());
  showTrayStatus();
}

function trayStatusLines() {
  const { inCall, muted, microphoneOn, sharing, uploads, uploadProgress } = trayStatus;
  const lines = [];
  if (inCall) lines.push(`In a call, ${muted ? "muted" : microphoneOn ? "microphone on" : "microphone off"}${sharing ? ", sharing" : ""}`);
  if (uploads > 0) lines.push(`Uploading ${uploads === 1 ? "1 file" : `${uploads} files`} (${Math.floor(uploadProgress * 100)}%)`);
  return lines;
}

function showTrayStatus() {
  if (!tray) return;
  const lines = trayStatusLines();
  tray.setToolTip(["MakeWork", ...lines].join("\n"));
  const act = (action) => {
    const win = trayWindow();
    if (win && !win.isDestroyed()) win.webContents.send("tray:action", action);
  };
  tray.setContextMenu(Menu.buildFromTemplate(trayMenu(trayStatus, lines, { open: () => trayOpen(), restart: () => trayRestart(), quit: () => app.quit(), act })));
}

function updateLabel({ update, updateProgress }) {
  return updateProgress === null ? `Update to ${update} and restart` : `Updating to ${update} (${Math.floor(updateProgress * 100)}%)`;
}

// Restarting is the app's own work, so it is there also when the page is stuck.
export function trayMenu(status, lines, { open, restart, quit, act }) {
  return [
    { label: "Open MakeWork", click: open },
    ...lines.map((label) => ({ label, enabled: false })),
    ...(status.inCall ? [
      { type: "separator" },
      { label: status.muted ? "Unmute" : "Mute", click: () => act("mute") },
      { label: "Leave call", click: () => act("leave") },
    ] : []),
    { type: "separator" },
    ...(status.update ? [{ label: updateLabel(status), enabled: status.updateProgress === null, click: () => act("update") }] : []),
    { label: "Restart MakeWork", click: restart },
    { label: "Quit MakeWork", click: quit },
  ];
}

function setTrayStatus(status) {
  const next = {
    inCall: status?.inCall === true, muted: status?.muted === true, microphoneOn: status?.microphoneOn === true,
    sharing: status?.sharing === true, uploads: Number(status?.uploads) || 0, uploadProgress: Number(status?.uploadProgress) || 0,
    update: typeof status?.update === "string" ? status.update : null,
    updateProgress: typeof status?.updateProgress === "number" ? status.updateProgress : null,
  };
  const shown = () => [...trayStatusLines(), trayStatus.inCall, trayStatus.muted, updateLabel(trayStatus)].join("|");
  const before = shown();
  trayStatus = next;
  if (shown() !== before) showTrayStatus();
}

// The first time closing the window keeps the app in the tray, it says so once.
async function noteHiddenToTray() {
  if (settings.trayNoticeShown || !(await noticesAnswer()) || !Notification.isSupported()) return;
  settings.trayNoticeShown = true;
  saveQuietly();
  const notice = new Notification({
    title: "MakeWork is still running",
    body: trayStatus.inCall ? "Your call goes on. Quit from the tray icon to leave it." : "It keeps running in the tray. Quit from the tray icon.",
  });
  notice.on("click", () => trayOpen());
  notice.show();
}

// The page's goodbye (src/core/farewell.ts), once: a window gone or crashed has nothing to say.
function sayFarewell(win) {
  farewell ??= askFarewell(win).finally(() => (farewellDone = true));
  return farewell;
}

function askFarewell(win) {
  if (!win || win.isDestroyed() || win.webContents.isCrashed?.()) return Promise.resolve();
  const contents = win.webContents;
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      ipcMain.off("app:farewell-done", answered);
      contents.off("render-process-gone", finish);
      contents.off("destroyed", finish);
      resolve();
    };
    const answered = (event) => event.sender === contents && finish();
    const timer = setTimeout(finish, farewellWaitMs);
    ipcMain.on("app:farewell-done", answered);
    contents.on("render-process-gone", finish);
    contents.on("destroyed", finish);
    // After the event that asked (a close's other handlers save the window's size and place while it is shown).
    setImmediate(() => !win.isDestroyed() && win.hide());
    contents.send("app:farewell");
  });
}

// How many new uploads haven't reached a node, from the main window's page (src/core/farewell.ts); 0 when it doesn't
// answer in time or goes away meanwhile (a page that hangs or crashes never holds a quit back), like `askFarewell`.
function askUndelivered(win) {
  if (!win || win.isDestroyed() || win.webContents.isCrashed?.()) return Promise.resolve(0);
  const contents = win.webContents;
  return new Promise((resolve) => {
    const finish = (count) => {
      clearTimeout(timer);
      ipcMain.off("app:quit-check-done", answered);
      contents.off("render-process-gone", gone);
      contents.off("destroyed", gone);
      resolve(count);
    };
    const answered = (event, count) => event.sender === contents && finish(Number(count) || 0);
    const gone = () => finish(0);
    const timer = setTimeout(gone, quitCheckWaitMs);
    ipcMain.on("app:quit-check-done", answered);
    contents.on("render-process-gone", gone);
    contents.on("destroyed", gone);
    contents.send("app:quit-check");
  });
}

// A quit nobody can answer a question for (shutdown, a signal, the session ending).
function quitNow() {
  quitCheck.force();
  app.quit();
}

// `getWindow` returns the main window, `showWindow` brings it forward.
export function setUpBackground({ getWindow, showWindow, iconPath, restart }) {
  mainWindowGetter = getWindow;
  loadSettings();
  app.on("before-quit", (event) => {
    if (farewellDone) {
      quitting = true;
      return;
    }
    event.preventDefault();
    void (quitConfirmed ? Promise.resolve(true) : quitCheck.confirm(getWindow())).then((go) => {
      if (!go) return;
      quitting = true;
      void sayFarewell(getWindow()).then(() => app.quit());
    });
  });
  // Shutting down (macOS, Linux; Windows ends the session on the window, `hideOnClose`) or a signal (a terminal's
  // Ctrl+C, `kill`): a quit like any other, the system waiting for it a moment.
  powerMonitor.on("shutdown", (event) => {
    event.preventDefault();
    quitNow();
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, quitNow);
  updateTray({ getWindow, showWindow, iconPath, restart });

  setUpPowerSource();

  // `gpuRestart`, `aiGraphicsRestart`, `seeThroughRestart`: a choice as saved now would draw differently than this run does.
  const current = () => ({
    ...settings, startupAvailable: startupAvailable(), gpuRestart: gpuFor(settings) !== gpuAtStart,
    aiGraphicsRestart: settings.aiGraphics !== aiGraphicsAtStart && !(aiCardKept && settings.aiGraphics === "none"),
    seeThroughAvailable, seeThroughRestart: seeThroughFor(settings) !== seeThroughAtStart,
    displayServerAvailable: displayServerAvailable(),
    displayServerRestart: displayServerAvailable() && settings.displayServer !== "auto" && (settings.displayServer === "x11") !== onX11,
  });
  ipcMain.on("tray:status", (event, status) => {
    if (event.sender === getWindow()?.webContents) setTrayStatus(status);
  });
  ipcMain.handle("background:get", current);
  ipcMain.handle("background:set", async (_event, changes) => {
    const before = { ...settings };
    try {
      await applyChanges(changes);
    } catch (e) {
      settings = before;
      throw new Error(`Desktop settings not saved: ${e?.message ?? e}`);
    }
    updateTray({ getWindow, showWindow, iconPath, restart });
    return current();
  });
  async function applyChanges(changes) {
    if (typeof changes?.closeToTray === "boolean") settings.closeToTray = changes.closeToTray;
    if (gpuChoices.has(changes?.gpu)) settings.gpu = changes.gpu;
    if (aiGraphicsChoices.has(changes?.aiGraphics)) settings.aiGraphics = changes.aiGraphics;
    if (displayChoices.has(changes?.displayServer)) settings.displayServer = changes.displayServer;
    if (typeof changes?.seeThrough === "boolean") settings.seeThrough = changes.seeThrough;
    if (typeof changes?.launchAtStartup === "boolean" && startupAvailable()) {
      await applyStartup(changes.launchAtStartup);
      settings.launchAtStartup = changes.launchAtStartup;
    }
    saveSettings();
  }
}

// Asks the quit question ahead of work that must only happen on a quit (installing an update, scheduling a
// restart); the quit that follows doesn't ask again.
export async function confirmQuit() {
  const go = await quitCheck.confirm(mainWindowGetter());
  if (go) quitConfirmed = true;
  return go;
}

// Closing the window hides it while the tray is on (the app and its call stay); quitting from the tray (or the system)
// closes it for real, as does closing it with the tray off, after the page said goodbye.
export function hideOnClose(win) {
  // A new main window (macOS opens one again after the last closed) says its own goodbye.
  farewell = null;
  farewellDone = false;
  // Windows ends the session (shutdown, log off): quit for real, the tray must not keep the window.
  win.on("session-end", quitNow);
  win.on("close", (event) => {
    if (!quitting && settings.closeToTray) {
      event.preventDefault();
      win.hide();
      noteHiddenToTray();
      return;
    }
    if (farewellDone) return;
    event.preventDefault();
    // Closing it with the tray off is quitting: the same question first.
    void quitCheck.confirm(win).then((go) => {
      if (go) void sayFarewell(win).then(() => !win.isDestroyed() && win.close());
    });
  });
}
