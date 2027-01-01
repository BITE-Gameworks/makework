// Desktop shell: one frameless window running the web build.
import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, nativeImage, net, protocol, safeStorage, screen, session, shell, webContents } from "electron";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, rmSync, constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isInside, removeOrDefer, safeSegment } from "./files.js";
import { trimEnd } from "./text.js";
import { installed } from "./installed.js";
import { loopbackOnce } from "./loopback.js";
import {
  appendCommits, compactCommits, contentDirOf, copyData, dataDir, deleteCheckpoint, describeFolder, folderState, loadCheckpoint, loadCommits,
  partialDirOf, prepareFolder, readRegistry, readServerFile, saveCheckpoint, writeRegistry,
} from "./storage.js";
import { startShareAudio, stopShareAudio } from "./shareAudio.js";
import { build as buildRelease, checkPlan, detectBuild, uploadAsset } from "./release.js";
import * as appUpdate from "./update.js";
import { forgetOtherAppImage, relaunch, restartNow } from "./relaunch.js";
import * as gitOps from "./gitOps.js";
import { checkHash, createPlaces } from "./mirror.js";
import { createConnector } from "./connector.js";
import { createProgramModels } from "./programModels.js";
import { setLauncherCount, setLauncherIcon, setLauncherUrgent } from "./launcherIcon.js";
import { noticesAnswer } from "./notices.js";
import { appUserModelId, removeStaleDevShortcut, setShortcutIcon } from "./windowsShortcut.js";
import { applyGpuChoice, askPage, blurBehind, confirmQuit, hiddenArg, hideOnClose, isQuitting, needsKdeRule, needsXWayland, setTrayIcon, setUpBackground, startedHidden, windowBackground, windowsSeeThrough } from "./background.js";
import { allowSharedBrowser, serveBrowserProxy, setExtensionConfirm, takeBrowserCapture } from "./sharedBrowser.js";
import { connectPublic, createLookup, publicUrl } from "./webLookup.js";
import { aiModelsFolder, findAiNodes, localAiNode, localFetch, stopLocalFetch } from "./aiNode.js";
import { serviceRequest, serviceSignIn } from "./services.js";
import { createMcpPrograms, mcpFetch, stopMcpFetch } from "./mcp.js";
import { createAiNodeHost, createNodeHost, nodeScript } from "./nodeHost.js";
import { createSearchHost, outsideEnv, outsideQuestion } from "./searchHost.js";
import { createNodeFolders, listDrives, nodeKinds } from "./nodeFolders.js";
import { nodeRuns } from "./nodeStatus.js";
import { closePage, isPageOpen, openPage, readerImage, renderPage, takePage } from "./pageReader.js";
import { createMediaSource } from "./mediaSource.js";
import { headersId } from "./cHeaders.js";
import { clearTemp, createCodeTools, tempSize } from "./codeTools.js";
import { createCodeFolders } from "./codeFolders.js";
import { codeArg, codeRequest, splitArgs } from "./codeArgs.js";
import { createCodeEditors } from "./codeEditors.js";
import { homeTrash } from "./homeTrash.js";
import { createAgentUsage, usageAgents } from "./agentUsage.js";
import { createHostTerminals } from "./hostTerminal.js";
import { commandText, createCommandApproval, createTerminalTrust, terminalApproval } from "./commandApproval.js";
import { createProjectFolders } from "./projectFolders.js";
import * as videoTools from "./videoTools.js";

const here = path.dirname(fileURLToPath(import.meta.url));
forgetOtherAppImage();

// A dev run (not packaged) keeps its own profile, so it can run next to an installed copy like a second computer:
// two copies on one profile can't both open IndexedDB, and would sign as the same account and replica.
// An explicit --user-data-dir (test instances) still wins.
if (!installed && !app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", path.join(app.getPath("appData"), "makework-dev"));
const distDir = path.join(here, "..", "dist");
// Settings for dev runs and automated checks; an installed app takes its page and paths from no one's environment.
const testEnv = (name) => (installed ? undefined : process.env[name]);
const devUrl = testEnv("MAKEWORK_DEV_URL");
// Read by preload.cjs: tells the page it isn't an installed app (src/core/devBuild.ts).
const pageArguments = installed ? [] : ["--makework-dev"];
// The second tells the page its window is transparent (src/theme/store.ts).
const windowArguments = () => [...pageArguments, ...(windowsSeeThrough() ? ["--makework-see-through"] : [])];

const appOrigin = devUrl ? new URL(devUrl).origin : "app://makework";

// A packaged build has no terminal, so the renderer's console (the "[sync] ..." connection lines included) is
// mirrored to <userData>/logs/main.log, rotated at 2 MB. MAKEWORK_LOG=1 turns it on for a dev run too.
const logFile = path.join(app.getPath("userData"), "logs", "main.log");
const logging = installed || process.env.MAKEWORK_LOG === "1";
// Lines are collected and written together a moment later, off the main process's way; quitting writes the rest.
const logFlushMs = 1000;
let logLines = [];
let logTimer = null;
let logFolderMade = false;
function logLine(...parts) {
  if (!logging) return;
  logLines.push(`${new Date().toISOString()} ${parts.map((p) => (typeof p === "string" ? p : String(p))).join(" ")}\n`);
  logTimer ??= setTimeout(() => void flushLog(), logFlushMs);
}
async function flushLog() {
  logTimer = null;
  const text = logLines.join("");
  logLines = [];
  if (!text) return;
  try {
    if (!logFolderMade) await fs.mkdir(path.dirname(logFile), { recursive: true });
    logFolderMade = true;
    if (((await fs.stat(logFile).catch(() => null))?.size ?? 0) > 2 * 1024 * 1024) await fs.writeFile(logFile, "");
    await fs.appendFile(logFile, text);
  } catch { /* logging must never take the window down */ }
}
function flushLogNow() {
  clearTimeout(logTimer);
  logTimer = null;
  const text = logLines.join("");
  logLines = [];
  if (!text) return;
  try {
    mkdirSync(path.dirname(logFile), { recursive: true });
    appendFileSync(logFile, text);
  } catch { /* as above */ }
}
// A crashed page can't say so itself: the next start offers to report it (core/crashReports.ts).
const lastCrashFile = path.join(app.getPath("userData"), "last-crash.json");
function noteCrash({ reason, exitCode }) {
  try {
    writeFileSync(lastCrashFile, JSON.stringify({ reason, exitCode, version: app.getVersion(), at: new Date().toISOString() }));
  } catch { /* only the offer to report it is lost */ }
}
if (logging) {
  process.on("uncaughtException", (e) => logLine("[main] uncaught:", e?.stack ?? e));
  process.on("unhandledRejection", (e) => logLine("[main] rejection:", e?.stack ?? e));
  logLine(`[main] started ${app.getVersion()} (${app.getPath("userData")})`);
  process.on("exit", flushLogNow);
}

// Served from a custom scheme instead of file:// so the app has a real, secure origin.
// mwc://content/<hash> serves file content straight from disk, so the page never loads a whole file to show it.
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: "mwc", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: "mwmedia", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: "mwbrowser", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

function serveDist() {
  protocol.handle("app", (request) => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(distDir, decodeURIComponent(pathname)));
    if (!file.startsWith(distDir + path.sep)) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(pathname === "/" ? path.join(distDir, "index.html") : file).toString());
  });
}

// Peers on the same network connect over their real local addresses. Chromium hides them behind mDNS names by
// default, which often don't resolve between Linux machines, and many routers can't loop back to their own public
// address, so two members at the same place could not reach each other.
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");

// Chromium's own error lines flood the terminal in normal use: every TURN permission the relay refuses for a peer's
// local address, every closed data channel. Pass --log-level=0 to see them again.
if (!app.commandLine.hasSwitch("log-level")) app.commandLine.appendSwitch("log-level", "3");

// Which graphics card to draw with on computers with two (Settings > Application > Graphics, electron/background.js),
// set before the app is ready: Chromium picks it when it starts.
applyGpuChoice(app.commandLine);
// Leaving the graphics card to AI on Wayland, or blur behind see-through windows: start again through XWayland. dev.js does that itself on this exit code.
if (needsXWayland()) {
  if (devUrl) app.exit(75);
  else restartNow(app, [...process.argv.slice(1), "--ozone-platform=x11"]);
}

const grantedPermissions = new Set(["media", "display-capture", "fullscreen", "notifications", "clipboard-read", "clipboard-sanitized-write", "local-fonts", "fileSystem"]);

// Sandboxed server UI (iframes) gets nothing; the app's own window gets what voice and chat need.
function allowed(permission, url, isMainFrame) {
  return isMainFrame && isAppUrl(url) && grantedPermissions.has(permission);
}

// Compared as text: Node gives custom schemes like app:// a "null" origin.
function isAppUrl(url) {
  return url === appOrigin || url.startsWith(appOrigin + "/");
}

function setUpSession() {
  const ses = session.defaultSession;
  ses.on("will-download", saveDownload);
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(allowed(permission, details.requestingUrl, details.isMainFrame));
  });
  ses.setPermissionCheckHandler((_contents, permission, origin, details) =>
    allowed(permission, origin, details.isMainFrame));

  // Video embeds in chat: the app:// page sends no referrer, and YouTube refuses to play without one.
  ses.webRequest.onBeforeSendHeaders({ urls: ["https://www.youtube-nocookie.com/*", "https://player.vimeo.com/*"] }, (details, callback) => {
    if (!details.requestHeaders.Referer) details.requestHeaders.Referer = "https://makework.dev/";
    callback({ requestHeaders: details.requestHeaders });
  });

  // On Wayland this opens the desktop portal picker, which hands back the one source chosen there. Elsewhere the
  // page shows its own picker first (`screen-share:sources`) and names the source with `screen-share:choose`.
  // No source means the picker was cancelled; the page hears that first, since the error it then gets
  // looks like any other failure.
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    const page = takeBrowserCapture(request.frame);
    if (page) return callback({ video: page, audio: page, enableLocalEcho: true });
    const choice = chosenSource;
    chosenSource = null;
    try {
      const asked = Date.now();
      console.info("Screen share: asking the system for sources");
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"] });
      console.info(`Screen share: ${sources.length} source(s) after ${Date.now() - asked} ms`);
      const source = (choice && sources.find((s) => s.id === choice.id)) ?? sources.find((s) => s.id.startsWith("screen:")) ?? sources[0];
      if (!source) {
        request.frame?.send("screen-share:cancelled");
        return callback({});
      }
      const loopback = process.platform === "win32" && request.audioRequested && choice?.audio !== false;
      callback(loopback ? { video: source, audio: "loopback" } : { video: source });
    } catch {
      callback({});
    }
  });
}

const usesPortalPicker = process.platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY);
let chosenSource = null;

// Screens and windows for the page's picker; null where the system shows its own (Wayland portal).
ipcMain.handle("screen-share:sources", async () => {
  if (usesPortalPicker) return null;
  const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 180 } });
  return sources.map((s) => ({ id: s.id, name: s.name, screen: s.id.startsWith("screen:"), thumbnail: s.thumbnail.isEmpty() ? "" : s.thumbnail.toDataURL() }));
});

// The source the next screen share request gets, and whether it records system sound (Windows).
ipcMain.handle("screen-share:choose", (_event, id, audio) => {
  chosenSource = { id: String(id), audio: audio !== false };
});

// The window's last size, place and maximized state, kept in <userData>/window-state.json. Wayland decides window
// positions itself, so there only the size and maximized state come back.
const windowStatePath = () => path.join(app.getPath("userData"), "window-state.json");

function savedWindowState(file = windowStatePath()) {
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    const bounds = boundsOnScreen(state.bounds);
    return bounds && { bounds, maximized: state.maximized === true };
  } catch {
    return null;
  }
}

// Saved bounds as they fit the screens now. A place on a screen that is gone (unplugged monitor) is dropped and the
// size is kept, within the primary screen's edges.
function boundsOnScreen(saved) {
  const { x, y } = saved ?? {};
  let { width, height } = saved ?? {};
  if (![width, height].every(Number.isFinite)) return null;
  const onScreen = Number.isFinite(x) && Number.isFinite(y) && screen.getAllDisplays().some(({ workArea: a }) =>
    x < a.x + a.width - 100 && x + width > a.x + 100 && y >= a.y - 10 && y < a.y + a.height - 100);
  if (onScreen) return { x, y, width, height };
  const area = screen.getPrimaryDisplay().workAreaSize;
  return { width: Math.min(width, area.width), height: Math.min(height, area.height) };
}

function rememberWindowState(win, file = windowStatePath()) {
  let timer;
  // Never while hidden (in the tray, or quitting: background.js hides it at once): a hidden window can say it isn't
  // maximized (Linux drops the state). It was saved while shown: on each change, on close, and as a quit starts.
  const save = () => {
    clearTimeout(timer);
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || win.isFullScreen()) return;
    try {
      writeFileSync(file, JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
    } catch (e) {
      console.warn("Window state not saved:", e);
    }
  };
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 500);
  };
  win.on("resize", later);
  win.on("move", later);
  win.on("maximize", later);
  win.on("unmaximize", later);
  win.on("close", save);
  app.on("before-quit", save);
  win.once("closed", () => app.off("before-quit", save));
}

const iconPath = path.join(here, "..", "resources", "icon.png");
const crashReloads = 3;
const crashReloadWindowMs = 5 * 60_000;
// On Linux maximize() also shows the window, so a window started hidden maximizes when first shown.
let maximizeOnShow = false;

// The main window (bars, tabs, calls, notifications), the view windows tabs were popped out into, the terminal
// windows code channels' terminals were popped out into (by terminal id), and the code editor's windows other programs
// opened. None of the others ever becomes the main one, so account-wide effects have a single owner.
let mainWindow = null;
const popouts = new Map();
const terminalWindows = new Map();
const editorWindows = new Set();

// Any window but the main one.
function isPopoutWindow(win) {
  return !!win && (popouts.has(win) || editorWindows.has(win) || [...terminalWindows.values()].includes(win));
}

// null while only code editors are open.
const mainWindowOf = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);

// Brings the main window forward, or makes it.
function openMain() {
  const win = mainWindowOf();
  if (win) showWindow(win);
  else if (app.isReady()) createWindow();
}

// The app goes on while its main window or a code editor is open. Other windows belong to the main one.
function quitWhenUnused() {
  if (process.platform === "darwin" || mainWindowOf()) return;
  if (!editorWindows.size) return app.quit();
  for (const win of [...popouts.keys(), ...terminalWindows.values()]) win.destroy();
  popoutsRestored = false;
}

function showWindow(win) {
  if (maximizeOnShow) win.maximize();
  maximizeOnShow = false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Everything a window's page gets regardless of what the window shows: the log mirror, the hidden developer tools
// key, links leaving for the system browser, the window never navigating away, and its uploads and share ending
// with it. The main window's own extras (window state, tray, hide-on-close) stay in createWindow.
function secureWindow(win) {
  allowSharedBrowser(win.webContents);

  // Mirror the page's console to the log file, so a packaged build's "[sync] ..." lines can be read after the fact.
  win.webContents.on("console-message", (event) => {
    logLine(`[page:${event.level}]`, event.message, `(${event.sourceId}:${event.lineNumber})`);
  });
  // A crashed or killed page comes back by itself: it rejoins its call, tells the others which connection it replaces
  // (src/core/lastRun.ts) and offers the crash report (a kill isn't one). At most `crashReloads` times in
  // `crashReloadWindowMs`, so a page that crashes on start doesn't spin.
  const crashes = [];
  win.webContents.on("render-process-gone", (_event, details) => {
    logLine("[renderer gone]", JSON.stringify(details));
    if (details.reason === "clean-exit") return;
    if (details.reason !== "killed") noteCrash(details);
    if (isQuitting()) return;
    const now = Date.now();
    while (crashes.length > 0 && now - crashes[0] > crashReloadWindowMs) crashes.shift();
    if (crashes.length >= crashReloads) {
      logLine("[renderer gone] not reloaded: crashed too often");
      void offerCrashRecovery(win, crashes);
      return;
    }
    crashes.push(now);
    setTimeout(() => !win.isDestroyed() && win.webContents.reload(), 1000);
  });

  // Hidden: Ctrl+Shift+I opens the developer tools (the app has no menu bar), for diagnosing connection problems.
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.control && input.shift && input.key.toLowerCase() === "i") {
      event.preventDefault();
      win.webContents.toggleDevTools();
    }
  });

  // A reload or crash ends any screen share, so its audio source goes too.
  win.webContents.on("did-start-navigation", (details) => details.isMainFrame && !details.isSameDocument && stopShareAudio());
  win.webContents.on("render-process-gone", () => stopShareAudio());

  // Links leave the app for the system browser; the window itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/.test(url)) openInBrowser(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  const contentsId = win.webContents.id;
  win.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) { closePartsOf(contentsId); endDragFrom(win); }
  });
  win.webContents.on("destroyed", () => {
    closePartsOf(contentsId);
    endDragFrom(win);
    if (mainWindow === win) mainWindow = null;
  });

  // The frameless window's own buttons draw their state from the page, so it is told when the window maximizes.
  const sendMaximized = () => win.webContents.send("window:maximized", win.isMaximized());
  win.on("maximize", sendMaximized);
  win.on("unmaximize", sendMaximized);
}

// After too many crashes in a row the page stays gone: the user decides to try again, read the logs or quit.
async function offerCrashRecovery(win, crashes) {
  for (;;) {
    if (win.isDestroyed()) return;
    const { response } = await dialog.showMessageBox(win, {
      type: "error", title: "MakeWork", noLink: true, buttons: ["Reload", "Open logs", "Quit"], defaultId: 0, cancelId: 2,
      message: "MakeWork keeps crashing",
      detail: "The window crashed several times in a few minutes. Reload to try again, or open the logs to see what happened.",
    });
    if (response === 1) {
      flushLogNow();
      void openPath(path.dirname(logFile));
      continue;
    }
    if (response === 2) return app.quit();
    crashes.length = 0;
    if (!win.isDestroyed()) win.webContents.reload();
    return;
  }
}

let popoutsRestored = false;

function createWindow() {
  // Large by default, but never past the screen's edges (Linux doesn't keep it on screen for us).
  const area = screen.getPrimaryDisplay().workAreaSize;
  const saved = savedWindowState();
  const win = new BrowserWindow({
    title: "MakeWork",
    width: Math.min(2560, area.width),
    height: Math.min(1600, area.height),
    ...saved?.bounds,
    minWidth: 800,
    minHeight: 500,
    frame: false,
    show: false,
    ...windowBackground(),
    icon: iconPath,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      additionalArguments: windowArguments(),
      sandbox: true,
      // Browser channels; guests are locked down in sharedBrowser.js.
      webviewTag: true,
    },
  });
  secureWindow(win);
  blurBehind(win);
  mainWindow = win;

  // Starts as it was left (maximized the first time); the size above is what restore returns to. Started with the
  // computer, it waits in the tray until opened.
  maximizeOnShow = saved?.maximized ?? true;
  win.once("ready-to-show", () => {
    if (!startedHidden()) showWindow(win);
    rememberWindowState(win);
    if (!popoutsRestored && !startedHidden()) {
      popoutsRestored = true;
      void restorePopouts();
    }
  });
  hideOnClose(win);
  win.on("closed", quitWhenUnused);

  void win.loadURL(devUrl ?? "app://makework/");
}

// A view window: one tab on its own, frameless like the main window since the user arranges it themselves. It
// shares the session, so the account and the content are right there. It is closed, not hidden. Open view windows,
// with their place and size, are kept in <userData>/view-windows.json and come back with the main window.
const popoutKey = (place) =>
  JSON.stringify({ w: place?.workspaceId ?? "", c: place?.channelId ?? null, p: place?.peer ?? null, t: place?.target ?? null });

function popoutUrl(place) {
  const url = new URL(devUrl ?? "app://makework/");
  url.searchParams.set("popout", JSON.stringify(place ?? {}));
  return url.toString();
}

function findPopout(place) {
  const key = popoutKey(place);
  for (const [win, stored] of popouts) if (!win.isDestroyed() && popoutKey(stored) === key) return win;
  return null;
}

function showPopoutWindow(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// A frameless window of the app's own (a view window, a terminal window) opened at a point on the screen (where a
// tab was dropped, else the cursor), kept inside that display's work area, shown once it has drawn.
function placedWindow(at, { width: wide, height: tall, minWidth, minHeight, webviewTag = false }) {
  const point = at ?? screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(point).workArea;
  const width = Math.max(minWidth, Math.min(wide, area.width));
  const height = Math.max(minHeight, Math.min(tall, area.height));
  const clamp = (value, min, max) => Math.round(Math.min(Math.max(value, min), max));
  const win = new BrowserWindow({
    title: "MakeWork",
    width,
    height,
    x: clamp(point.x - width / 2, area.x, area.x + area.width - width),
    y: clamp(point.y - 24, area.y, area.y + area.height - height),
    minWidth,
    minHeight,
    frame: false,
    show: false,
    ...windowBackground(),
    icon: iconPath,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      additionalArguments: windowArguments(),
      sandbox: true,
      // Browser channels; guests are locked down in sharedBrowser.js.
      ...(webviewTag ? { webviewTag: true } : {}),
    },
  });
  secureWindow(win);
  blurBehind(win);
  win.once("ready-to-show", () => {
    win.show();
    win.focus();
  });
  return win;
}

function createPopoutWindow(place, at, saved) {
  const win = placedWindow(at, { width: 1100, height: 750, minWidth: 420, minHeight: 320, webviewTag: true });
  const bounds = boundsOnScreen(saved?.bounds);
  if (bounds) win.setBounds(bounds);
  if (saved?.maximized) win.once("ready-to-show", () => win.maximize());
  popouts.set(win, place ?? null);
  win.on("closed", () => {
    popouts.delete(win);
    savePopoutsLater();
  });
  for (const change of ["resize", "move", "maximize", "unmaximize"]) win.on(change, savePopoutsLater);
  void win.loadURL(popoutUrl(place));
  logLine("[popout] opened", popoutKey(place));
  savePopoutsLater();
  return win;
}

const popoutsPath = () => path.join(app.getPath("userData"), "view-windows.json");
let popoutsTimer = null;
// Not while quitting or without a main window: the windows closing then are the ones to bring back.
function savePopoutsLater() {
  if (isQuitting() || !mainWindowOf()) return;
  clearTimeout(popoutsTimer);
  popoutsTimer = setTimeout(savePopouts, 500);
}
function savePopouts() {
  if (isQuitting() || !mainWindowOf()) return;
  const list = [...popouts].filter(([win]) => !win.isDestroyed()).map(([win, place]) => ({
    place, bounds: win.getNormalBounds(), maximized: win.isMaximized(),
  }));
  void fs.writeFile(popoutsPath(), JSON.stringify(list)).catch((e) => console.warn("View windows not saved:", e));
}

// One at a time after the main window has shown, so a start with many of them isn't slowed all at once.
async function restorePopouts() {
  let list;
  try {
    list = JSON.parse(await fs.readFile(popoutsPath(), "utf8"));
  } catch {
    return;
  }
  if (!Array.isArray(list)) return;
  for (const saved of list) {
    if (!saved?.place?.workspaceId || findPopout(saved.place) || codeEditors.places().some((place) => sameChannel(place, saved.place))) continue;
    const win = createPopoutWindow(saved.place, undefined, saved);
    await new Promise((resolve) => {
      win.once("ready-to-show", resolve);
      win.once("closed", resolve);
    });
  }
}

// A terminal window: one code channel terminal popped out of its panel. Its page opens no workspace; it takes the
// running terminal over (codeTools adoptTerminal), and closing it returns the terminal to the page it came from.
function createTerminalWindow(id, at) {
  const win = placedWindow(at, { width: 800, height: 500, minWidth: 320, minHeight: 200 });
  terminalWindows.set(id, win);
  win.on("closed", () => terminalWindows.delete(id));
  const url = new URL(devUrl ?? "app://makework/");
  url.searchParams.set("terminal", String(id));
  void win.loadURL(url.toString());
  return win;
}

// A code editor window (codeEditors.js): the code of one folder with pages beside it. It opens where the last one was.
const editorStatePath = () => path.join(app.getPath("userData"), "editor-window.json");
function createEditorWindow({ folder }) {
  const saved = savedWindowState(editorStatePath());
  const win = placedWindow(undefined, { width: 1500, height: 950, minWidth: 700, minHeight: 400, webviewTag: true });
  const { id } = win.webContents;
  editorWindows.add(win);
  if (saved) win.setBounds(saved.bounds);
  if (saved?.maximized) win.once("ready-to-show", () => win.maximize());
  rememberWindowState(win, editorStatePath());
  win.on("page-title-updated", (event) => event.preventDefault());
  win.setTitle(folder ? `${path.basename(folder)} - MakeWork Code` : "MakeWork Code");
  win.on("closed", () => {
    editorWindows.delete(win);
    codeEditors.closed(id);
    quitWhenUnused();
  });
  const url = new URL(devUrl ?? "app://makework/");
  url.searchParams.set("editor", "1");
  void win.loadURL(url.toString());
  logLine("[editor] opened", folder ?? "without a folder");
  return { id, show: () => showPopoutWindow(win), tell: () => win.webContents.send("code:waiting"), close: () => win.close() };
}

// A view window asking the main window to take something it can't hold itself: a tab back, or a new tab for a
// link that points elsewhere. The main window comes forward, since what was asked for is now there.
function sendToMain(channel, ...args) {
  const main = mainWindowOf();
  if (!main) return false;
  main.webContents.send(channel, ...args);
  showWindow(main);
  return true;
}

// `at`: where on the screen a dragged tab was dropped, so the window opens there; the cursor otherwise.
ipcMain.handle("popout:open", (_event, place, at) => {
  if (!place?.workspaceId) return;
  const point = Number.isFinite(at?.x) && Number.isFinite(at?.y) ? { x: Math.round(at.x), y: Math.round(at.y) } : undefined;
  const win = findPopout(place);
  if (win) showPopoutWindow(win);
  else createPopoutWindow(place, point);
});

// A tab handed back to the main window ("Move to main window"), or a link opened there: the same thing for main.
// Without a main window it opens, and takes the place as a link once its workspaces are there.
const toMain = (_event, place) => {
  if (sendToMain("window:tab-received", { location: place, activate: true })) return true;
  if (!place?.workspaceId || !Number.isSafeInteger(place.channelId)) return false;
  const target = place.target ? `/${encodeURIComponent(place.target.kind)}/${encodeURIComponent(place.target.id)}` : "";
  waitingLinks.push(`${linkScheme}://${encodeURIComponent(place.workspaceId)}/${place.channelId}${target}`);
  openMain();
  return true;
};
ipcMain.handle("popout:return", toMain);
ipcMain.handle("popout:open-in-main", toMain);

// Dragging a tab between windows. The page captures the pointer and reports the cursor's screen position, so what
// is under it (and whether that means a new view window) is decided here, in one place per pointer move.
let dragSession = null;

function windowAtScreenPoint(x, y) {
  const wins = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
  for (let i = wins.length - 1; i >= 0; i--) {
    const { x: wx, y: wy, width, height } = wins[i].getContentBounds();
    if (x >= wx && x < wx + width && y >= wy && y < wy + height) return wins[i];
  }
  return null;
}

function sendTabDragOver(win, point) {
  if (!win || win.isDestroyed()) return;
  const { x, y } = win.getContentBounds();
  win.webContents.send("window:tab-drag-over", { x: point.x - x, y: point.y - y });
}

function sendTabDragLeave(win) {
  if (win && !win.isDestroyed()) win.webContents.send("window:tab-drag-leave");
}

// A window whose page is reloaded or closed can't finish its drag; the session goes with it.
function endDragFrom(win) {
  if (!dragSession || dragSession.source !== win) return;
  const over = dragSession.over;
  dragSession = null;
  sendTabDragLeave(over);
}

ipcMain.on("popout:drag-start", (event, place) => {
  const win = windowOf(event);
  if (win) dragSession = { source: win, place, over: null };
});

ipcMain.on("popout:drag-move", (event, x, y) => {
  if (dragSession?.source.webContents.id !== event.sender.id) return;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const target = windowAtScreenPoint(x, y);
  const source = dragSession.source;
  const hover = target && target !== source ? target : null;
  if (hover !== dragSession.over) {
    sendTabDragLeave(dragSession.over);
    dragSession.over = hover;
  }
  event.sender.send("popout:drag-state", !target ? "desktop" : target === source ? "self" : target === mainWindowOf() ? "main" : "popout");
  if (hover) sendTabDragOver(hover, { x, y });
});

ipcMain.handle("popout:drag-end", (event, _place, x, y) => {
  const session = dragSession;
  if (session?.source.webContents.id !== event.sender.id) return "none";
  dragSession = null;
  sendTabDragLeave(session.over);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return "none";
  const main = mainWindowOf();
  const target = windowAtScreenPoint(x, y);
  if (target === main) {
    // Dropped back on the main window: it takes the tab. A tab that started there just snaps back.
    if (session.source === main) return "none";
    main.webContents.send("window:tab-received", { location: session.place, activate: true });
    showWindow(main);
    return "returned";
  }
  if (!target && session.source === main) {
    // Released over the desktop: the tab gets its own window there. Already having one brings that forward.
    const existing = findPopout(session.place);
    if (existing) showPopoutWindow(existing);
    else createPopoutWindow(session.place, { x, y });
    return "created";
  }
  // Anywhere else (over another view window, or the edge of the screen with no window): the tab snaps back.
  return "none";
});

ipcMain.on("popout:drag-cancel", (event) => {
  if (dragSession?.source.webContents.id !== event.sender.id) return;
  const over = dragSession.over;
  dragSession = null;
  sendTabDragLeave(over);
});

// On Linux Electron's shell.openExternal and shell.openPath can report success without opening anything (seen on
// KDE), so xdg-open is run directly. Resolves like shell.openPath: "" when it started, else the problem. xdg-open
// may wait for the program it starts, so no word after a moment counts as started.
function xdgOpen(target) {
  console.info(`Opening ${target} with xdg-open`);
  return new Promise((resolve) => {
    const child = spawn("xdg-open", [target], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    const timer = setTimeout(() => resolve(""), 1500);
    child.stderr.on("data", (chunk) => (errors += chunk));
    child.on("error", (e) => {
      clearTimeout(timer);
      console.warn(`xdg-open could not start: ${e.message}`);
      resolve(`Couldn't open it: ${e.message}`);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code) console.warn(`xdg-open exited with ${code}: ${errors.trim()}`);
      resolve(code ? `Couldn't open it: ${errors.trim() || `xdg-open exited with ${code}`}` : "");
    });
    child.unref();
  });
}

function openInBrowser(url) {
  if (process.platform === "linux") void xdgOpen(url);
  else shell.openExternal(url).catch((e) => console.warn(`Opening ${url} in the browser failed: ${e.message}`));
}

const openPath = (target) => (process.platform === "linux" ? xdgOpen(target) : shell.openPath(target));

function windowOf(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

ipcMain.on("window:minimize", (event) => windowOf(event)?.minimize());
ipcMain.on("window:toggle-maximize", (event) => {
  const win = windowOf(event);
  if (win) win.isMaximized() ? win.unmaximize() : win.maximize();
});
ipcMain.on("window:close", (event) => windowOf(event)?.close());
// A clicked notification brings the window forward.
ipcMain.on("window:focus", (event) => {
  const win = windowOf(event);
  if (win) showWindow(win);
});
ipcMain.on("window:attention", (event) => {
  const win = windowOf(event);
  if (!win || win.isFocused()) return;
  win.flashFrame(true);
  setLauncherUrgent(true);
  if (process.platform === "darwin") app.dock?.bounce("critical");
  win.once("focus", () => {
    win.flashFrame(false);
    setLauncherUrgent(false);
  });
});
// The page's icon in the theme's colors, with its mention badge drawn on, plus the macOS dock's own badge. Linux
// taskbars take the launcher's icon, which they read only when the window opens, so it gets the icon without the
// badge and the count goes to the taskbar as a launcher entry (launcherIcon.js), which updates at once. Windows
// draws the taskbar button from our Start Menu shortcut (windowsShortcut.js), so the shortcut and the windows get the
// icon without the badge (`extra.plain`) and the count goes over the button as an overlay (`extra.badge`): drawn in
// as well, it would show twice while no shortcut exists yet.
const pngUrl = (url) => typeof url === "string" && url.startsWith("data:image/png;base64,");
const pngImage = (url) => {
  const image = pngUrl(url) ? nativeImage.createFromDataURL(url) : null;
  return image && !image.isEmpty() ? image : null;
};
ipcMain.on("window:set-icon", (event, dataUrl, count, extra) => {
  // Only the main window owns the icon and the badge; a view window's page doesn't draw them.
  if (isPopoutWindow(windowOf(event))) return;
  const image = pngImage(dataUrl);
  if (!image) return;
  if (process.platform === "linux") {
    const plain = pngImage(extra?.plain) ?? image;
    setLauncherIcon(plain.toPNG());
    for (const win of BrowserWindow.getAllWindows()) win.setIcon?.(plain);
    if (Number.isInteger(count) && count >= 0) setLauncherCount(count);
  } else if (process.platform === "win32") {
    const plain = pngImage(extra?.plain) ?? image;
    const badge = pngImage(extra?.badge);
    for (const win of BrowserWindow.getAllWindows()) win.setIcon?.(plain);
    mainWindowOf()?.setOverlayIcon(badge, badge ? `${count} unread` : "");
    setShortcutIcon(plain.toPNG());
  } else {
    for (const win of BrowserWindow.getAllWindows()) win.setIcon?.(image);
  }
  if (process.platform === "darwin") app.dock?.setIcon(image);
  setTrayIcon(image);
  if (process.platform === "darwin" && Number.isInteger(count) && count >= 0) app.setBadgeCount(count);
});
ipcMain.handle("window:is-maximized", (event) => windowOf(event)?.isMaximized() ?? false);
ipcMain.handle("app:latest-version", latestVersion);
ipcMain.handle("app:notices-answer", () => noticesAnswer());
// Here and not in the page, so the download site needs no CORS rules (core/updates.ts).
async function latestVersion() {
  try {
    const response = await net.fetch("https://makework.dev/download/latest.json", { cache: "no-store" });
    return response.ok ? (await response.json()).version ?? null : null;
  } catch {
    return null;
  }
}
const installKind = installed ? appUpdate.installKind() : Promise.resolve(null);
let updating = null;
ipcMain.handle("app:can-update", async () => !!(await installKind));
// Downloads and installs the version the download page offers, then restarts into it. Progress goes to the asking
// page as "app:update-progress".
ipcMain.handle("app:update", (event, version) => {
  updating ??= (async () => {
    const kind = await installKind;
    if (!kind) throw new Error("This copy of MakeWork updates from the download page.");
    if (version !== await latestVersion()) throw new Error("The download page offers another version now. Try again.");
    const send = (value) => !event.sender.isDestroyed() && event.sender.send("app:update-progress", value);
    const file = await appUpdate.download({
      version, name: appUpdate.assetName(kind, version), fetch: net.fetch,
      onProgress: (value) => send({ ...value, stage: "downloading" }),
    });
    if (!(await confirmQuit())) return;
    const args = argsAgain();
    send({ done: 1, total: 1, stage: "installing" });
    const next = await appUpdate.install(kind, file);
    send({ done: 1, total: 1, stage: "restarting" });
    if (next.onQuit) app.once("will-quit", next.onQuit);
    if (next.relaunch) relaunch(app, args);
    app.quit();
  })().finally(() => {
    if (!isQuitting()) updating = null;
  });
  return updating;
});
// Quits as usual and starts again, deciding afresh whether to run through XWayland. Under dev.js, which restarts it
// on exit code 76.
ipcMain.handle("app:restart", restartApp);
async function restartApp() {
  if (!(await confirmQuit())) return;
  if (devUrl) {
    app.once("will-quit", (event) => {
      event.preventDefault();
      app.exit(76);
    });
  } else {
    relaunch(app, argsAgain().filter((arg) => arg !== "--ozone-platform=x11"));
  }
  app.quit();
}
// What to start again with: hidden in the tray only when it is now, however this run started, and without the files or
// link it was started to open.
function argsAgain() {
  const args = splitArgs(process.argv).own.filter((arg) => arg !== hiddenArg);
  return mainWindowOf()?.isVisible() === false ? [...args, hiddenArg] : args;
}
ipcMain.handle("app:take-last-crash", () => {
  try {
    const crash = JSON.parse(readFileSync(lastCrashFile, "utf8"));
    rmSync(lastCrashFile, { force: true });
    return crash;
  } catch {
    return null;
  }
});

// Google sign-in for installed apps: the system browser signs in and redirects to a one-off loopback server
// here; the code is exchanged with PKCE. Resolves with Google's ID and access tokens.
let googleSignIn = null;
async function signInWithGoogle({ clientId, clientSecret, nonce, scope, loginHint }) {
  googleSignIn?.cancel();
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  let redirectUri = "";
  const flow = loopbackOnce({
    path: "/",
    accept: (url) => url.searchParams.get("state") === state,
    page: (url) => url.searchParams.get("code")
      ? { ok: true, title: "Signed in with Google", message: "You can close this tab and go back to MakeWork." }
      : { ok: false, title: "Sign-in cancelled", message: "Nothing changed. Go back to MakeWork to try again." },
    timeoutMs: 5 * 60_000,
    open: (base) => {
      redirectUri = base;
      const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      auth.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
        prompt: "select_account", state, nonce,
        ...(loginHint ? { login_hint: loginHint } : {}),
      }).toString();
      openInBrowser(auth.toString());
    },
  });
  googleSignIn = flow;
  let url;
  try {
    url = await flow.promise;
  } finally {
    if (googleSignIn === flow) googleSignIn = null;
  }
  const code = url.searchParams.get("code");
  if (!code) throw new Error("Sign-in was cancelled.");
  const token = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, client_id: clientId, client_secret: clientSecret, code_verifier: verifier,
      grant_type: "authorization_code", redirect_uri: redirectUri,
    }),
  }).then((r) => r.json());
  if (!token.id_token) throw new Error(token.error_description ?? token.error ?? "Google sent no ID token.");
  return { idToken: token.id_token, accessToken: token.access_token };
}
ipcMain.handle("google:sign-in", (_event, options) => signInWithGoogle(options));

// GitHub sign-in through the user server: the system browser goes to GitHub, and the user server sends it back to a
// one-off loopback port here with a one-time code. Only this computer's browser can reach that port, so a sign-in
// link someone else started can't hand them this person's answer. Resolves with the code; the app then fetches the
// answer with it and its session id.
let githubSignIn = null;
async function signInWithGitHub({ server, session }) {
  const base = new URL(String(server));
  if (base.protocol !== "https:" && base.protocol !== "http:") throw new Error("Not a user server address.");
  if (!/^[A-Za-z0-9_-]{22,64}$/.test(String(session))) throw new Error("Bad session.");
  githubSignIn?.cancel();
  const flow = loopbackOnce({
    path: "/github",
    accept: (url) => /^[A-Za-z0-9_-]{16,64}$/.test(url.searchParams.get("once") ?? ""),
    page: (url) => url.searchParams.get("status") === "error"
      ? { ok: false, title: "GitHub sign-in didn't finish", message: "Go back to MakeWork to see why and try again." }
      : { ok: true, title: "Signed in with GitHub", message: "You can close this tab and go back to MakeWork to finish." },
    timeoutMs: 10 * 60_000,
    open: (_base, port) => {
      const start = new URL(`${trimEnd(base.href, "/")}/github/start`);
      start.search = new URLSearchParams({ session, port: String(port) }).toString();
      openInBrowser(start.toString());
    },
  });
  githubSignIn = flow;
  try {
    return (await flow.promise).searchParams.get("once");
  } finally {
    if (githubSignIn === flow) githubSignIn = null;
  }
}
ipcMain.handle("github:sign-in", (_event, options) => signInWithGitHub(options ?? {}));
ipcMain.handle("github:cancel", () => githubSignIn?.cancel());

// Server file content, one file per SHA-256 (hex). Servers in the app's storage share <userData>/local/content;
// a server in a folder of its own keeps its content in <folder>/.makework/content (electron/storage.js). Written only
// when the data matches its hash, so a file is always exactly what its name says, wherever it is.
const localDir = () => path.join(app.getPath("userData"), "local");
const exists = (file) => fs.access(file).then(() => true, () => false);

const checkServerId = (id) => {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id ?? "")) throw new Error("Not a workspace id.");
  return id;
};

// workspaceId -> its folder, for servers kept in a folder of their own (loaded at start).
const registryFile = () => path.join(app.getPath("userData"), "server-locations.json");
// No prototype: ids come from the page, and "__proto__" or "constructor" must not find Object.prototype's members.
let locations = Object.create(null);
const sharedContentDir = () => path.join(localDir(), "content");
const contentDir = (workspaceId) => (workspaceId && locations[workspaceId] ? contentDirOf(locations[workspaceId]) : sharedContentDir());
const partialDir = (workspaceId) => (workspaceId && locations[workspaceId] ? partialDirOf(locations[workspaceId]) : path.join(localDir(), "content-partial"));
const allContentDirs = () => [...Object.values(locations).map(contentDirOf), sharedContentDir()];
const allPartialDirs = () => [...Object.values(locations).map(partialDirOf), path.join(localDir(), "content-partial")];

// Dev runs are another computer (their own profile): their readable folders never mix with the installed app's.
const mirrorRoot = () => path.join(app.getPath("home"), installed ? "MakeWork" : "MakeWork-dev");
const {
  findContent, loadPlacements, applyMirror, readManifest, manifestPath, mirrorBase, unchanged, isText, removeMirrorFiles,
  remember, forget, removePlaced, scan: scanMirror, scannedImage, adopt: adoptMirrorFile, unwatch: unwatchMirror,
} = createPlaces({
  localDir, mirrorRoot, locations: () => locations, contentDir, sharedContentDir, allContentDirs, trashLater: (file) => trashLater(file),
  onChanges: (key, changes) => BrowserWindow.getAllWindows().forEach((win) => win.webContents.send("mirror:changes", key, changes)),
});

async function requireContent(hash) {
  const file = await findContent(hash);
  if (!file) throw new Error("That file isn't on this computer.");
  return file;
}

// Never whole files over IPC: Chromium kills the page for messages over about 128 MB. Content comes in and
// goes out one chunk at a time; uploads build up in content-temp (emptied at start), downloads in
// content-partial/<hash>.part, kept until finished so they can resume.
const partialPath = (hash, workspaceId) => path.join(partialDir(workspaceId), `${checkHash(hash)}.part`);
const tempDir = () => path.join(localDir(), "content-temp");
const parts = new Map();

ipcMain.handle("content:has", async (_event, hash) => !!(await findContent(hash)));
ipcMain.handle("content:size", async (_event, hash) => {
  try {
    return (await fs.stat(await requireContent(hash))).size;
  } catch {
    return null;
  }
});
ipcMain.handle("content:read-range", async (_event, hash, start, end) => {
  let handle;
  try {
    handle = await fs.open(await requireContent(hash), "r");
  } catch {
    return null;
  }
  try {
    const bytes = new Uint8Array(Math.max(0, end - start));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
    return bytesRead === bytes.length ? bytes : bytes.slice(0, bytesRead);
  } finally {
    await handle.close();
  }
});

// `workspaceId`: the server the content is for; it lands in that server's store.
ipcMain.handle("content:part-open", async (event, resumeHash, workspaceId) => {
  const file = resumeHash ? partialPath(resumeHash, workspaceId) : path.join(tempDir(), `${randomBytes(8).toString("hex")}.part`);
  for (const [id, part] of parts) if (part.file === file) await closePart(id, false);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const hash = createHash("sha256");
  let size = 0;
  if (resumeHash && await exists(file)) {
    for await (const chunk of createReadStream(file)) {
      hash.update(chunk);
      size += chunk.length;
    }
  }
  const id = randomBytes(8).toString("hex");
  parts.set(id, { file, handle: await fs.open(file, resumeHash ? "a" : "w"), hash, size, owner: event.sender.id, workspaceId, keep: !!resumeHash });
  return { id, size };
});
ipcMain.handle("content:part-append", async (_event, id, data) => {
  const part = parts.get(id);
  if (!part) throw new Error("No such upload or download.");
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  await part.handle.write(bytes);
  part.hash.update(bytes);
  part.size += bytes.length;
  return part.size;
});
// Moves finished content into the store under its hash; content that doesn't match `expected` is thrown away.
// `existed`: the store already had it (then the part is dropped).
ipcMain.handle("content:part-finish", async (_event, id, expected) => {
  const part = parts.get(id);
  if (!part) throw new Error("No such upload or download.");
  parts.delete(id);
  await part.handle.close();
  const hash = part.hash.digest("hex");
  if (expected && hash !== expected) {
    await fs.rm(part.file, { force: true });
    throw new Error("Content does not match its hash.");
  }
  const file = path.join(contentDir(part.workspaceId), hash);
  await fs.mkdir(path.dirname(file), { recursive: true });
  // Also when it is only in a readable folder: a second copy in the store would never go.
  const existed = !!(await findContent(hash));
  if (existed) await fs.rm(part.file, { force: true });
  else {
    await fs.rename(part.file, file);
    remember(hash, file);
  }
  return { hash, existed };
});
ipcMain.handle("content:part-close", (_event, id, discard) => closePart(id, discard));
// Removes the content from every store: nothing on this computer wants it any more. A download still writing the
// part has it open: close that first. Content a video still streams can't be deleted on Windows yet; it goes to
// the trash list and is removed at the next start.
ipcMain.handle("content:delete", async (_event, hash) => {
  checkHash(hash);
  for (const [id, part] of parts) if (path.basename(part.file) === `${hash}.part`) await closePart(id, false);
  const files = [...allContentDirs().map((dir) => path.join(dir, hash)), ...allPartialDirs().map((dir) => path.join(dir, `${hash}.part`))];
  for (const file of files) await removeOrDefer(file, { rm: fs.rm, later: trashLater });
  // Readable copies too, unless someone changed them.
  await removePlaced(hash);
  forget(hash);
});
// Only the shared store's copy: after a server moved its content into its own folder.
ipcMain.handle("content:delete-shared", async (_event, hash) => {
  await removeOrDefer(path.join(sharedContentDir(), checkHash(hash)), { rm: fs.rm, later: trashLater });
  forget(hash);
});

const trashFile = () => path.join(localDir(), "content-trash.json");
async function readTrash() {
  try {
    return JSON.parse(await fs.readFile(trashFile(), "utf8"));
  } catch {
    return [];
  }
}
async function trashLater(file) {
  const trash = await readTrash();
  if (!trash.includes(file)) await fs.writeFile(trashFile(), JSON.stringify([...trash, file]));
}
// At start nothing has the files open any more.
async function emptyTrash() {
  const left = [];
  for (const file of await readTrash()) await fs.rm(file, { force: true }).catch(() => left.push(file));
  if (left.length) await fs.writeFile(trashFile(), JSON.stringify(left));
  else await fs.rm(trashFile(), { force: true });
}

async function closePart(id, discard) {
  const part = parts.get(id);
  if (!part) return;
  parts.delete(id);
  await part.handle.close().catch(() => {});
  if (discard || !part.keep)
    await removeOrDefer(part.file, { rm: fs.rm, later: trashLater });
}

// Parts a page left open when it reloaded or closed.
function closePartsOf(contentsId) {
  for (const [id, part] of parts) if (part.owner === contentsId) void closePart(id, false);
}

function serveContent() {
  // Content has no type, and browsers sniff every image type but SVG, which only shows as image/svg+xml. By hash, so
  // the answer never changes.
  const svgStart = /^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i;
  const svgByHash = new Map();
  const isSvg = async (hash, file) => {
    if (!svgByHash.has(hash)) {
      const handle = await fs.open(file);
      try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024), 0, 1024, 0);
        svgByHash.set(hash, svgStart.test(buffer.subarray(0, bytesRead).toString("utf8")));
      } finally {
        await handle.close();
      }
    }
    return svgByHash.get(hash);
  };
  protocol.handle("mwc", async (request) => {
    const { hostname, pathname, search } = new URL(request.url);
    const name = pathname.slice(1);
    // mwc://converted/<name>: video converted with the computer's ffmpeg (videoTools.js).
    if (hostname === "converted") {
      if (!videoTools.isConvertedName(name)) return new Response("Not found", { status: 404 });
      const file = path.join(convertedDir(), name);
      const size = await fs.stat(file).then((stat) => stat.size, () => null);
      if (size === null) return new Response("Not found", { status: 404 });
      const type = name.endsWith(".m4a") ? "audio/mp4" : "video/mp4";
      return serveFile(request, file, size, { "Access-Control-Allow-Origin": appOrigin, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "Content-Type": type });
    }
    // mwc://stream/<hash>?t=<seconds>: a content file's video, converted by the computer's ffmpeg as it plays.
    if (hostname === "stream") {
      if (!/^[0-9a-f]{64}$/.test(name)) return new Response("Not found", { status: 404 });
      const input = await findContent(name);
      if (!input) return new Response("Not found", { status: 404 });
      const { stream, stop } = await videoTools.streamVideo(input, Number(new URL(request.url).searchParams.get("t")) || 0);
      request.signal?.addEventListener("abort", stop);
      return new Response(Readable.toWeb(stream), {
        status: 200, headers: { "Access-Control-Allow-Origin": appOrigin, "Cache-Control": "no-store", "Content-Type": "video/mp4" },
      });
    }
    // mwc://sound/<hash>?t=<seconds>: a content file's sound, decoded by the computer's ffmpeg as it plays.
    if (hostname === "sound") {
      if (!/^[0-9a-f]{64}$/.test(name)) return new Response("Not found", { status: 404 });
      const input = await findContent(name);
      if (!input) return new Response("Not found", { status: 404 });
      const { stream, stop } = await videoTools.streamSound(input, Number(new URL(request.url).searchParams.get("t")) || 0);
      request.signal?.addEventListener("abort", stop);
      return new Response(Readable.toWeb(stream), {
        status: 200, headers: { "Access-Control-Allow-Origin": appOrigin, "Cache-Control": "no-store", "Content-Type": "audio/aac" },
      });
    }
    const hash = name;
    if (hostname !== "content" || !/^[0-9a-f]{64}$/.test(hash)) return new Response("Not found", { status: 404 });
    let size;
    let file;
    try {
      file = (search === "?scanned" && await scannedImage(hash)) || await requireContent(hash);
      size = (await fs.stat(file)).size;
    } catch {
      return new Response("Not found", { status: 404 });
    }
    const headers = { "Access-Control-Allow-Origin": appOrigin, "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
    // An SVG opened on its own must not run its scripts.
    if (await isSvg(hash, file).catch(() => false))
      Object.assign(headers, { "Content-Type": "image/svg+xml", "Content-Security-Policy": "script-src 'none'" });
    return serveFile(request, file, size, headers);
  });
}

// A file from disk, in ranges when asked (video and audio seek with them).
function serveFile(request, file, size, headers) {
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (range && size > 0 && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    const body = Readable.toWeb(createReadStream(file, { start, end }));
    return new Response(body, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
  }
  const body = Readable.toWeb(createReadStream(file));
  return new Response(body, { status: 200, headers: { ...headers, "Content-Length": String(size) } });
}

// Video the page's player can't decode, converted with the computer's ffmpeg (videoTools.js), kept in local/converted.
const convertedDir = () => path.join(localDir(), "converted");
const conversions = new Map();
ipcMain.handle("video:has-ffmpeg", async () => !!(await videoTools.findFfmpeg()));
ipcMain.handle("video:probe", async (_event, hash) => videoTools.probeMedia(await requireContent(checkHash(hash))));
ipcMain.handle("video:probe-sound", async (_event, hash) => videoTools.probeSound(await requireContent(checkHash(hash))));
ipcMain.handle("video:cached", (_event, hash, kind) => videoTools.cachedConversion(convertedDir(), checkHash(hash), kind === "sound" ? "sound" : "video"));
// Resolves with the result's name or "none"; progress goes to the page as "video:progress" (id, 0..1).
ipcMain.handle("video:convert", async (event, id, hash, kind) => {
  const controller = new AbortController();
  conversions.set(id, controller);
  try {
    return await videoTools.convert({
      dir: convertedDir(), hash: checkHash(hash), kind: kind === "sound" ? "sound" : "video", input: await requireContent(checkHash(hash)),
      signal: controller.signal, onProgress: (value) => !event.sender.isDestroyed() && event.sender.send("video:progress", id, value),
    });
  } finally {
    conversions.delete(id);
  }
});
ipcMain.on("video:cancel", (_event, id) => conversions.get(id)?.abort());

ipcMain.handle("mirror:apply", (_event, key, workspaceName, entries) => applyMirror(key, workspaceName, entries));
ipcMain.handle("mirror:scan", (_event, key) => scanMirror(key));
ipcMain.handle("mirror:adopt", (_event, key, relative, stats, moveTo) => adoptMirrorFile(key, relative, stats, moveTo));

// Saving files and folders to the computer. The user picks a folder (or a file name) in a dialog; the page then
// writes content there through a token, never to paths of its own choosing. Inside a picked folder nothing is
// overwritten: a taken name becomes "name (2)". MAKEWORK_TEST_SAVE_DIR replaces the dialog in automated checks.
const saveTargets = new Map();

// Files the page makes itself (exports) come as downloads.
function saveDownload(_event, item) {
  const testDir = testEnv("MAKEWORK_TEST_SAVE_DIR");
  const name = safeSegment(item.getFilename());
  if (!testDir) return item.setSaveDialogOptions({ defaultPath: path.join(app.getPath("downloads"), name) });
  const { name: stem, ext } = path.parse(name);
  let file = path.join(testDir, name);
  for (let n = 2; existsSync(file); n++) file = path.join(testDir, `${stem} (${n})${ext}`);
  item.setSavePath(file);
}
// The page's own file picker opens a system dialog too; without it exports come as downloads.
app.on("web-contents-created", (_event, contents) => {
  if (testEnv("MAKEWORK_TEST_SAVE_DIR")) contents.on("dom-ready", () => void contents.executeJavaScript("window.showSaveFilePicker = undefined").catch(() => {}));
});

ipcMain.handle("save:choose", async (event, kind, suggestedName) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const testDir = testEnv("MAKEWORK_TEST_SAVE_DIR");
  let dir;
  let file = null;
  if (testDir) {
    dir = testDir;
    if (kind === "file") file = await freePath(path.join(dir, safeSegment(suggestedName)));
  } else if (kind === "folder") {
    const picked = await dialog.showOpenDialog(win, { title: "Save to folder", properties: ["openDirectory", "createDirectory"] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    dir = picked.filePaths[0];
  } else {
    const picked = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath("downloads"), safeSegment(suggestedName)) });
    if (picked.canceled || !picked.filePath) return null;
    file = picked.filePath;
    dir = path.dirname(file);
  }
  // Dialogs can hand back "/home/me/Downloads/"; normalized, so paths built from it compare cleanly.
  dir = path.resolve(dir);
  const id = randomBytes(8).toString("hex");
  saveTargets.set(id, { dir, file });
  return { id, where: file ?? dir };
});

// A folder under the picked one; with `free`, its last name is made free first. Returns the names it got.
ipcMain.handle("save:mkdir", async (_event, id, segments, free) => {
  const target = saveTargets.get(id);
  if (!target) throw new Error("Choose where to save first.");
  let folder = inside(target.dir, segments);
  if (free) folder = await freePath(folder);
  await fs.mkdir(folder, { recursive: true });
  return path.relative(target.dir, folder).split(path.sep);
});

// Copies content to `segments` under the picked folder, or to the picked file (the dialog already asked about
// replacing it).
ipcMain.handle("save:write", async (_event, id, segments, hash) => {
  const target = saveTargets.get(id);
  if (!target) throw new Error("Choose where to save first.");
  const file = target.file ?? await freePath(inside(target.dir, segments));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.copyFile(await requireContent(hash), file, fsConstants.COPYFILE_FICLONE);
  return file;
});
ipcMain.handle("save:done", (_event, id) => void saveTargets.delete(id));

// Local git repositories for version control channels. Only folders the user picked in the dialog (remembered
// in <userData>/git-folders.json) can be read; git runs without a shell and never asks for credentials.
const gitFoldersFile = () => path.join(app.getPath("userData"), "git-folders.json");
const readGitFolders = async () => {
  try {
    return new Set(JSON.parse(await fs.readFile(gitFoldersFile(), "utf8")));
  } catch {
    return new Set();
  }
};

function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: 30_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout, stderr) => {
        // Git comes with Linux development setups, not with Windows.
        if (error?.code === "ENOENT") reject(new Error("Git isn't installed. Install it from git-scm.com and try again."));
        else if (error) reject(new Error((stderr || error.message).trim()));
        else resolve(stdout);
      });
  });
}

const isFolder = async (folder) => (await fs.stat(folder).catch(() => null))?.isDirectory() ?? false;
const goneMessage = (folder) => `${folder} isn't there any more: it was moved or deleted, or its drive isn't connected.`;

async function pickedFolder(folder) {
  if (!(await readGitFolders()).has(folder)) throw new Error("Pick the folder again: it isn't one this app may read.");
  // Git would say it isn't installed: a missing working folder fails the same way as a missing program.
  if (!(await isFolder(folder))) throw new Error(goneMessage(folder));
  return folder;
}

// One at a time: each reads the list and writes it back whole.
let gitFoldersSaved = Promise.resolve();
const allowGitFolders = (added) => (gitFoldersSaved = gitFoldersSaved.catch(() => {}).then(async () => {
  const folders = await readGitFolders();
  const fresh = added.filter((folder) => !folders.has(folder));
  if (fresh.length === 0) return;
  for (const folder of fresh) folders.add(folder);
  await fs.writeFile(gitFoldersFile(), JSON.stringify([...folders]));
}));

// MAKEWORK_TEST_GIT_FOLDER replaces the dialog in automated checks.
ipcMain.handle("git:pick-folder", async (event) => {
  const testFolder = testEnv("MAKEWORK_TEST_GIT_FOLDER");
  const picked = testFolder ? { canceled: false, filePaths: [testFolder] }
    : await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: "Choose a git repository", properties: ["openDirectory"] });
  if (picked.canceled || !picked.filePaths[0]) return null;
  let root;
  try {
    root = (await runGit(picked.filePaths[0], ["rev-parse", "--show-toplevel"])).trim();
  } catch (e) {
    throw new Error(String(e.message).startsWith("Git isn't installed") ? e.message : "That folder isn't a git repository.");
  }
  const origin = (await runGit(root, ["remote", "get-url", "origin"]).catch(() => "")).trim();
  await allowGitFolders([root]);
  return { path: root, name: path.basename(root), origin };
});

ipcMain.handle("git:branches", async (_event, folder) => {
  const cwd = await pickedFolder(folder);
  const out = await runGit(cwd, ["for-each-ref", "--format=%(refname:short)%09%(objectname)", "refs/heads"]);
  const branches = out.split("\n").filter(Boolean).map((line) => {
    const [name, head] = line.split("\t");
    return { name, head };
  });
  const current = (await runGit(cwd, ["symbolic-ref", "--short", "HEAD"]).catch(() => "")).trim() || branches[0]?.name || "";
  return { current, branches };
});

// Commits reachable from `from`, newest first. Fields split by unit separators, commits by record separators.
ipcMain.handle("git:log", async (_event, folder, from, skip, max) => {
  const cwd = await pickedFolder(folder);
  if (!/^[\w./-]+$/.test(from) || from.startsWith("-")) throw new Error("Not a branch or commit.");
  const out = await runGit(cwd, ["log", `--skip=${Number(skip) || 0}`, `--max-count=${Number(max) || 100}`,
    "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%B%x1e", from, "--"]);
  return out.split("\x1e").map((record) => record.replace(/^\n/, "")).filter(Boolean).map((record) => {
    const [sha, parents, author_name, author_email, authored_at, message] = record.split("\x1f");
    return { sha, parents: parents.split(" ").filter(Boolean), author_name, author_email, authored_at, message: trimEnd(message.replace(/\r\n?/g, "\n"), "\n") };
  });
});

// Reading and changing a picked repository: one handler per operation, all in gitOps.js with its safety checks (no
// forcing or history rewriting anywhere). The page never gets a general way to run git.
const gitRunner = gitOps.createGit();
// Changes to one folder (commits, branches, fetch, push, merge) run one after another, never interleaved.
const gitQueues = new Map();
const gitSerial = (folder, action) => {
  const next = (gitQueues.get(folder) ?? Promise.resolve()).then(action, action);
  gitQueues.set(folder, next.catch(() => {}));
  return next;
};
const gitRead = (channel, fn) => ipcMain.handle(channel, async (_event, folder, ...args) => fn(await pickedFolder(folder), ...args));
const gitWrite = (channel, fn) => ipcMain.handle(channel, async (_event, folder, ...args) => {
  const cwd = await pickedFolder(folder);
  return gitSerial(cwd, () => fn(cwd, ...args));
});
// The signed-in MakeWork account, whose host connections (kept as the secrets "<account>:<host>" and
// "<account>:<host>#<id>", as core/secrets.ts names them) are the only credentials fetch, pull and push get for those
// hosts, and which connection each working copy's channel uses (`credentials`: folder -> key, "" for none; see
// plugins/builtin/git/connections.ts). The tokens stay here.
const accountPattern = /^[\w-]{1,128}$/;
const connectionPattern = /^$|^[a-z0-9.-]+(#[a-z0-9]+)?$/;
let gitAccount = null;
let gitCredentials = new Map();
ipcMain.handle("git:account", (_event, id, credentials) => {
  gitAccount = typeof id === "string" && accountPattern.test(id) ? id : null;
  gitCredentials = new Map(Object.entries(credentials && typeof credentials === "object" ? credentials : {})
    .filter(([folder, key]) => typeof folder === "string" && typeof key === "string" && connectionPattern.test(key)));
});
const gitNetwork = (channel, fn) => ipcMain.handle(channel, async (_event, folder, ...args) => {
  const account = gitAccount;
  const cwd = await pickedFolder(folder);
  return gitSerial(cwd, () => fn(signedInGit(account, folder), cwd, ...args));
});
// The runner whose network commands sign in with the connection the page gave the first of `folders` it has one for.
function signedInGit(account, ...folders) {
  return gitAs(account, folders.map((f) => gitCredentials.get(f)).find((c) => c !== undefined));
}
// The runner whose network commands sign in with the connection `chosen` (a key, "" for none, undefined for the
// host's own slot).
function gitAs(account, chosen) {
  return gitOps.withCredentials(gitRunner, (host) => {
    const name = gitOps.credentialName(host, chosen);
    return account && name ? currentToken(`${account}:${name}`) : null;
  });
}
// A picked repository's submodules. The ones checked out become folders the page may ask about too: main finds them
// from the picked folder's own last commit and never takes such a path from the page.
gitRead("git:submodules", async (cwd) => {
  const found = await gitOps.submodules(gitRunner, cwd);
  await allowGitFolders(found.flatMap((s) => (s.folder ? [s.folder] : [])));
  return { origin: (await runGit(cwd, ["remote", "get-url", "origin"]).catch(() => "")).trim(), submodules: found };
});
// The same after cloning the missing ones and putting each on its branch (gitOps.js prepareSubmodules). The page's
// own git work in a submodule's folder waits while its branch is changed. Each clone signs in with the connection the
// page gave the folder it goes into, else the repository's.
gitNetwork("git:prepare-submodules", async (git, cwd) => {
  const account = gitAccount;
  const prepared = await gitOps.prepareSubmodules(git, cwd, { serial: gitSerial, gitFor: (folder) => signedInGit(account, folder, cwd) });
  await allowGitFolders(prepared.flatMap((s) => (s.folder ? [s.folder] : [])));
  return { origin: (await runGit(cwd, ["remote", "get-url", "origin"]).catch(() => "")).trim(), submodules: prepared };
});
// Cloning a repository from a link into a new working copy: by default a folder under ~/MakeWork/Repositories, or
// under a parent the user picked in the dialog. The page names the folder, so only those parents are accepted.
const cloneRoot = () => path.join(mirrorRoot(), "Repositories");
const projectFolders = createProjectFolders(cloneRoot);
const cloneParents = new Set();
const allowedCloneParent = (parent) => parent === cloneRoot() || cloneParents.has(parent);
const emptyOrMissing = async (dir) => {
  const there = await fs.lstat(dir).catch(() => null);
  return !there || (there.isDirectory() && !there.isSymbolicLink() && (await fs.readdir(dir)).length === 0);
};
// A free folder for the repository `name`: "<parent>/name", else "name 2", "name 3"...
ipcMain.handle("git:clone-location", async (_event, name, parent) => {
  const base = typeof parent === "string" && allowedCloneParent(parent) ? parent : cloneRoot();
  const segment = safeSegment(typeof name === "string" && name.trim() ? name : "repository");
  for (let n = 1; ; n++) {
    const folder = path.join(base, n === 1 ? segment : `${segment} ${n}`);
    if (await emptyOrMissing(folder)) return folder;
  }
});
// Copies of repositories already on this computer, for a channel without a working copy here (decision 0057): the
// folders picked before and the plain folders directly in the clone folder. `linked`: the channel's folder here, which
// is "present", "gone" (missing) or "unreadable" (not one this app may read); nothing is looked for while it is
// present. A copy joins the folders the page may read only once the user chooses it (`git:use-copy`).
const cloneRootFolders = async () => {
  const root = cloneRoot();
  return (await fs.readdir(root, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name));
};
// A path as people know it: under the home folder (reached through a link or not) as "~/...", except on Windows.
async function shownPath(folder) {
  if (process.platform === "win32") return folder;
  const home = app.getPath("home");
  for (const base of new Set([home, await fs.realpath(home).catch(() => home)])) {
    if (folder === base || folder.startsWith(base + path.sep)) return `~${folder.slice(base.length)}`;
  }
  return folder;
}
ipcMain.handle("git:local-copies", async (_event, linked) => {
  const allowed = await readGitFolders();
  let state = null;
  if (typeof linked === "string") {
    state = !(await isFolder(linked)) ? "gone" : allowed.has(linked) ? "present" : "unreadable";
    if (state === "present") return { linked: state, copies: [] };
  }
  const found = await gitOps.findCopies(gitRunner, [...(await cloneRootFolders()), ...allowed]);
  return { linked: state, copies: await Promise.all(found.map(async (copy) => ({ ...copy, shown: await shownPath(copy.path) }))) };
});
// The copy the user chose: one git:local-copies can find (a picked folder, or a plain folder directly in the clone
// folder) that is still a repository's top folder with an origin. Comes back like git:pick-folder.
ipcMain.handle("git:use-copy", async (_event, folder) => {
  if (typeof folder !== "string" || !path.isAbsolute(folder) || path.resolve(folder) !== folder) throw new Error("Not a folder on this computer.");
  const inCloneRoot = path.dirname(folder) === cloneRoot() && !!(await fs.lstat(folder).catch(() => null))?.isDirectory();
  if (!inCloneRoot && !(await readGitFolders()).has(folder)) throw new Error("That folder isn't one MakeWork may use.");
  if (!(await isFolder(folder))) throw new Error(goneMessage(folder));
  const [copy] = await gitOps.findCopies(gitRunner, [folder]);
  if (!copy) throw new Error("That folder isn't a repository with an origin any more.");
  await allowGitFolders([folder]);
  return { path: folder, name: path.basename(folder), origin: copy.origin };
});
// A folder an agent asks to link to a channel. Asked here, where script in the page can't answer, since it lets the app
// read the folder and can share its history; not in a workspace whose agents may go on without asking (terminalTrust).
ipcMain.handle("git:approve-folder", async (event, folder, about) => {
  if (typeof folder !== "string" || !path.isAbsolute(folder)) throw new Error("Give the folder's whole path.");
  const wanted = path.resolve(folder);
  if (!(await isFolder(wanted))) throw new Error(goneMessage(wanted));
  const line = (text) => commandText(text).replace(/\n/g, " ");
  const trusted = (await terminalTrust.level(String(about?.workspaceId))) !== "ask";
  const agreed = trusted || await askPerson({
    event, message: "Link this folder to a version control channel?", confirm: "Link",
    detail: [`${line(about?.asker ?? "An agent")} asks to link it to #${line(about?.channel ?? "")}:`, line(await shownPath(wanted)),
      about?.imports === true ? "Its branches and whole commit history are imported for everyone in the workspace."
        : "MakeWork and the agents here can then commit, pull and switch branches in it."].join("\n\n"),
  });
  if (!agreed) throw new Error("Not linked: the member said no. Don't ask again unless they want it.");
  const top = (await runGit(wanted, ["rev-parse", "--show-toplevel"]).catch(() => { throw new Error("That folder isn't a git repository."); })).trim();
  if ((await fs.realpath(top)) !== (await fs.realpath(wanted))) throw new Error(`Give the repository's top folder: ${top}`);
  await allowGitFolders([top]);
  const origin = (await runGit(top, ["remote", "get-url", "origin"]).catch(() => "")).trim();
  return { path: top, name: path.basename(top), origin };
});
// MAKEWORK_TEST_CLONE_PARENT replaces the dialog in automated checks.
ipcMain.handle("git:pick-clone-parent", async (event) => {
  const testParent = testEnv("MAKEWORK_TEST_CLONE_PARENT");
  const picked = testParent ? { canceled: false, filePaths: [testParent] }
    : await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: "Choose where to save the repository",
      properties: ["openDirectory", "createDirectory"] });
  if (picked.canceled || !picked.filePaths[0]) return null;
  cloneParents.add(picked.filePaths[0]);
  return picked.filePaths[0];
});
// `auth`: a host connection's key ("" for none), or a token typed for this import and not kept.
const cloneRunner = (auth) => {
  if (typeof auth?.token === "string" && auth.token) return gitOps.withCredentials(gitRunner, () => auth.token);
  return gitAs(gitAccount, typeof auth?.connection === "string" && connectionPattern.test(auth.connection) ? auth.connection : "");
};
ipcMain.handle("git:clone", async (_event, url, target, auth) => {
  if (typeof target !== "string" || !path.isAbsolute(target) || !allowedCloneParent(path.dirname(target)))
    throw new Error("Choose where to save the repository again.");
  await gitOps.cloneRepo(cloneRunner(auth), url, target);
  await allowGitFolders([target]);
  const origin = (await runGit(target, ["remote", "get-url", "origin"]).catch(() => "")).trim();
  return { path: target, name: path.basename(target), origin };
});
gitRead("git:status", async (cwd) => {
  const files = await gitOps.status(gitRunner, cwd);
  return { ...(await gitOps.repoState(gitRunner, cwd)), files, blocking: gitOps.blockingPaths(files) };
});
gitRead("git:working-diff", (cwd, file) => gitOps.workingDiff(gitRunner, cwd, file));
gitRead("git:show", (cwd, sha) => gitOps.showCommit(gitRunner, cwd, sha));
gitRead("git:files", (cwd, rev) => gitOps.listFiles(gitRunner, cwd, rev));
gitRead("git:file-bytes", (cwd, rev, file) => gitOps.fileBytes(gitRunner, cwd, rev, file));
gitRead("git:file-text", (cwd, rev, file) => gitOps.fileText(gitRunner, cwd, rev, file));
gitRead("git:blame", (cwd, rev, file) => gitOps.blame(gitRunner, cwd, rev, file));
gitRead("git:branch-list", (cwd) => gitOps.branches(gitRunner, cwd));
gitRead("git:graph", (cwd, options) => gitOps.graph(gitRunner, cwd, { max: options?.max, skip: options?.skip }));
gitRead("git:remote-heads", (cwd) => gitOps.remoteHeads(gitRunner, cwd));
gitWrite("git:branch-create", (cwd, name, from) => gitOps.createBranch(gitRunner, cwd, name, from));
gitWrite("git:branch-delete", (cwd, name, protectedNames) =>
  gitOps.deleteBranch(gitRunner, cwd, name, Array.isArray(protectedNames) ? protectedNames.filter((n) => typeof n === "string") : []));
gitWrite("git:switch", (cwd, name) => gitOps.switchBranch(gitRunner, cwd, name));
gitWrite("git:commit", (cwd, options) => gitOps.commit(gitRunner, cwd, {
  paths: options?.paths, message: options?.message, allowMassDelete: options?.allowMassDelete === true,
}));
gitNetwork("git:fetch", (git, cwd) => gitOps.fetchRemote(git, cwd));
gitNetwork("git:push-check", (git, cwd, branch) => gitOps.pushCheck(git, cwd, typeof branch === "string" ? branch : null));
gitNetwork("git:push", (git, cwd, options) => gitOps.push(git, cwd, {
  allowMassDelete: options?.allowMassDelete === true, branch: typeof options?.branch === "string" ? options.branch : null,
}));
// Pull: the remote's new commits on the current branch, merged only when clean.
gitNetwork("git:merge", (git, cwd) => gitOps.mergeRemote(git, cwd));

// Signing in to GitHub for repositories with the device flow: the user enters a code on github.com in their browser,
// this polls until they approved, and the token goes straight into the secrets file for "<account>:github.com".
// From here because github.com's OAuth endpoints don't answer pages (no CORS). Scopes: repo (private repositories,
// pushing, releases) and workflow (pushes that touch .github/workflows are refused without it).
const deviceFlows = new Map();
const githubForm = (url, body) => net.fetch(url, {
  method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "MakeWork" }, body: JSON.stringify(body),
}).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// GitHub App user tokens run out after eight hours; the refresh token that comes with them (six months, a new one with
// each renewal) is kept beside the token as "<key>:renewal" and used when the token is about to run out, so a sign-in
// lasts while the app is used at least every six months. Device flow tokens renew without the app's client secret.
const renewalSuffix = ":renewal";
const renewEarlyMs = 10 * 60_000;
const renewing = new Map();

async function keepGithubToken(key, clientId, answer) {
  await writeSecret(key, answer.access_token);
  const expiresIn = Number(answer.expires_in);
  if (answer.refresh_token && expiresIn > 0) {
    await writeSecret(key + renewalSuffix, JSON.stringify({ clientId, token: answer.access_token, refreshToken: answer.refresh_token, expiresAt: Date.now() + expiresIn * 1000 }));
  } else await deleteSecret(key + renewalSuffix);
}

// The token kept for `key`, renewed first when it is a GitHub sign-in about to run out. A token pasted over it since
// isn't the one the renewal belongs to, so it is left as it is.
async function currentToken(key) {
  const token = await readSecret(key);
  const renewal = JSON.parse((await readSecret(key + renewalSuffix)) ?? "null");
  if (!token || !renewal || renewal.token !== token || Date.now() < renewal.expiresAt - renewEarlyMs) return token;
  // A refresh token works once, so renewals of one key wait for each other.
  if (!renewing.has(key)) renewing.set(key, renewGithubToken(key, renewal).finally(() => renewing.delete(key)));
  return renewing.get(key);
}

async function renewGithubToken(key, renewal) {
  const { body } = await githubForm("https://github.com/login/oauth/access_token", {
    client_id: renewal.clientId, grant_type: "refresh_token", refresh_token: renewal.refreshToken,
  }).catch(() => ({ body: {} }));
  if (!body.access_token) return readSecret(key);
  await keepGithubToken(key, renewal.clientId, body);
  return body.access_token;
}

async function pollDeviceFlow(clientId, code, key, flow) {
  let interval = Math.max(5, Number(code.interval) || 5);
  const deadline = Date.now() + (Number(code.expires_in) || 900) * 1000;
  while (!flow.cancelled && Date.now() < deadline) {
    await pause(interval * 1000);
    if (flow.cancelled) break;
    let answer;
    try {
      answer = (await githubForm("https://github.com/login/oauth/access_token", {
        client_id: clientId, device_code: code.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      })).body;
    } catch {
      continue; // Offline for a moment: ask again at the next interval.
    }
    if (answer.access_token) {
      await keepGithubToken(key, clientId, answer);
      const user = await net.fetch("https://api.github.com/user", {
        headers: { Authorization: `Bearer ${answer.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "MakeWork" },
      }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
      return { ok: true, login: typeof user.login === "string" ? user.login : null };
    }
    if (answer.error === "slow_down") interval = Number(answer.interval) || interval + 5;
    else if (answer.error === "access_denied") return { ok: false, reason: "denied" };
    else if (answer.error === "expired_token") return { ok: false, reason: "expired" };
    else if (answer.error !== "authorization_pending") return { ok: false, reason: "failed", message: answer.error_description ?? answer.error ?? "no answer" };
  }
  return { ok: false, reason: flow.cancelled ? "cancelled" : "expired" };
}

ipcMain.handle("github:device-start", async (_event, clientId, account) => {
  if (typeof clientId !== "string" || !/^[\w.-]{8,64}$/.test(clientId)) throw new Error("No GitHub app is set up for MakeWork on this user server.");
  if (typeof account !== "string" || !accountPattern.test(account)) throw new Error("Sign in to MakeWork first.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This system has no keychain to keep the GitHub sign-in encrypted.");
  const { status, body: code } = await githubForm("https://github.com/login/device/code", { client_id: clientId, scope: "repo workflow" });
  if (!code.device_code) {
    throw new Error(code.error === "device_flow_disabled"
      ? "MakeWork's GitHub app doesn't allow this sign-in yet: tick \"Enable Device Flow\" in its settings on GitHub."
      : `GitHub refused the sign-in: ${code.error_description ?? code.error ?? `HTTP ${status}`}`);
  }
  const handle = randomBytes(8).toString("hex");
  const flow = { cancelled: false };
  flow.result = pollDeviceFlow(clientId, code, `${account}:github.com`, flow)
    .catch((e) => ({ ok: false, reason: "failed", message: e.message }))
    .finally(() => setTimeout(() => deviceFlows.delete(handle), 60_000));
  deviceFlows.set(handle, flow);
  // Only GitHub's own page, whatever the answer named.
  const verificationUri = "https://github.com/login/device";
  openInBrowser(verificationUri);
  return { handle, userCode: String(code.user_code ?? ""), verificationUri, expiresIn: Number(code.expires_in) || 900 };
});
ipcMain.handle("github:device-wait", (_event, handle) => deviceFlows.get(handle)?.result ?? { ok: false, reason: "expired" });
ipcMain.handle("github:device-cancel", (_event, handle) => {
  const flow = deviceFlows.get(handle);
  if (flow) flow.cancelled = true;
});
ipcMain.handle("github:open-device-page", () => openInBrowser("https://github.com/login/device"));
// Web lookups for agents, bookmarks and saved sites (electron/webLookup.js): public sites only.
// Through a configured proxy only Chromium's connection gets out, and the proxy picks the address anyway.
const readPage = async (url, init) =>
  ((await session.defaultSession.resolveProxy(url)) === "DIRECT" ? connectPublic(url, init) : net.fetch(url, init));
const webLookup = createLookup({ fetch: readPage, searchFetch: (url, init) => net.fetch(url, init) });
// AI Nodes and model servers on the local network (electron/aiNode.js).
// The AI Node the app runs itself (Settings > AI > Run AI on this computer).
const sendToAll = (channel, ...args) => {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(channel, ...args);
};
const nodeFolders = createNodeFolders(path.join(app.getPath("userData"), "node-folders.json"));
const nodeFolder = (kind) => async () => ({ dir: (await nodeFolders.get(kind)).dir, here: await nodeFolders.here(kind) });
const ownAiNode = async () => localAiNode((await nodeFolders.get("ai")).dir);
const aiNodeScript = nodeScript(path.join(here, ".."), "dist-ainode", "makework-ai.mjs");
const aiNodeHost = createAiNodeHost({
  script: aiNodeScript, ready: /Pairing code:/,
  missing: "This build of the app has no AI Node (run `npm run build:ainode`).",
  elsewhere: async () => !!await ownAiNode(), folder: nodeFolder("ai"),
  env: async () => (await nodeFolders.noted("aiOutside") ? outsideEnv : {}),
  onChange: (status) => sendToAll("ai-node:host-status", status),
});
// Web search on this computer for search plugins, without an AI Node (electron/searchHost.js).
const searchHost = createSearchHost({
  dir: path.join(app.getPath("userData"), "search"), script: aiNodeScript, sandboxed: !!process.env.FLATPAK_ID,
  ask: (event, question) => askPerson({ ...question, event }),
  onChange: (status) => sendToAll("search-server:status", status),
});
ipcMain.handle("search-server:status", () => searchHost.status());
ipcMain.handle("search-server:set-on", (event, plugin, name, on) => searchHost.setOn(event, String(plugin), String(name), !!on));
ipcMain.handle("search-server:start", (_event, plugin) => searchHost.start(String(plugin)));
ipcMain.handle("search-server:address", (_event, plugin) => searchHost.address(String(plugin)));
ipcMain.handle("search-server:update", (_event, plugin) => searchHost.update(String(plugin)));
ipcMain.handle("search-server:again", (_event, plugin) => searchHost.again(String(plugin)));
ipcMain.handle("search-server:remove", (event) => searchHost.remove(event));
ipcMain.handle("search-server:drop", (event, plugin) => searchHost.drop(event, String(plugin)));
// The workspace node the app runs itself (Workspace settings > Nodes > Run a node on this computer), from the app's
// start while that is on (docs/nodes.md, From the desktop app).
const callWorker = path.join(installed ? path.join(process.resourcesPath, "call-worker") : path.join(here, "..", "node_modules", "mediasoup", "worker", "out", "Release"),
  process.platform === "win32" ? "mediasoup-worker.exe" : "mediasoup-worker");
const workspaceNode = createNodeHost({
  script: nodeScript(path.join(here, ".."), "dist-node-app", "makework-node.mjs"), ready: /Node code/,
  missing: "This build of the app has no node (run `npm run build:node-app`).",
  folder: nodeFolder("node"), env: async () => ({ MEDIASOUP_WORKER_BIN: callWorker }),
  elsewhere: async () => {
    const status = await fs.readFile(path.join((await nodeFolders.get("node")).dir, "status.json"), "utf8").then((t) => JSON.parse(t), () => null);
    return nodeRuns(status);
  },
  // A few ports to open for calls instead of mediasoup's 50,000, unless it has its own.
  args: async (dir) => {
    const saved = await fs.readFile(path.join(dir, "node.json"), "utf8").then((t) => JSON.parse(t), () => ({}));
    return saved.rtcMinPort ? [] : ["--rtc-ports", "40000-40100"];
  },
  onChange: (status) => sendToAll("node:host-status", status),
});
void app.whenReady().then(async () => {
  if (await nodeFolders.noted("runNode")) void workspaceNode.start();
});
ipcMain.handle("node:host", async (_event, on) => {
  await nodeFolders.note("runNode", !!on);
  return on ? workspaceNode.start() : workspaceNode.stop();
});
ipcMain.handle("node:host-status", async () => ({ ...workspaceNode.status(), wanted: !!await nodeFolders.noted("runNode") }));

// Which drive each kind of node keeps its data on. The page names drives from the list or asks for the dialog; it
// never gives a path of its own.
const hostOfKind = (kind) => {
  if (!Object.hasOwn(nodeKinds, kind)) throw new Error("No such kind of node.");
  return kind === "ai" ? aiNodeHost : workspaceNode;
};
let movingNode = false;
ipcMain.handle("node-folders:get", async (_event, kind) => {
  hostOfKind(kind);
  const { dir, chosen } = await nodeFolders.get(kind);
  return { dir, chosen, here: await nodeFolders.here(kind), drives: await listDrives() };
});
ipcMain.handle("node-folders:move", async (event, kind, to) => {
  const host = hostOfKind(kind);
  if (movingNode) throw new Error("A node's data is being moved already.");
  let parent = null;
  if (to === "pick") {
    const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: "Choose where to keep the node's data", properties: ["openDirectory", "createDirectory"],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    parent = path.resolve(picked.filePaths[0]);
  } else if (to !== "usual") {
    if (!(await listDrives()).some((d) => d.path === to)) throw new Error("That drive isn't connected.");
    parent = to;
  }
  if (host.status().external) throw new Error("This node was started separately. Stop it first, then move its data.");
  movingNode = true;
  const running = host.wanted();
  try {
    await host.stop();
    let sent = 0;
    return await nodeFolders.moveTo(kind, parent, (done, total) => {
      if (done !== total && Date.now() - sent < 200) return;
      sent = Date.now();
      sendToAll("node-folders:progress", { kind, done, total });
    });
  } finally {
    movingNode = false;
    if (running) void host.start();
  }
});
app.on("will-quit", () => {
  void aiNodeHost.stop();
  void workspaceNode.stop();
  void searchHost.stop();
});
ipcMain.handle("ai-node:host", (_event, on, lan) => aiNodeHost.setHosting(!!on, typeof lan === "boolean" ? lan : undefined));
ipcMain.handle("ai-node:host-status", () => aiNodeHost.status());
// Whether its web search may run containers outside the Flatpak's sandbox. Without one there is nothing to allow.
ipcMain.handle("ai-node:allow-outside", async (event, allowed) => {
  if (!process.env.FLATPAK_ID) return !!allowed;
  const had = !!await nodeFolders.noted("aiOutside");
  if (allowed && !had && !await askPerson({ ...outsideQuestion("the AI Node's web search"), event })) return false;
  await nodeFolders.note("aiOutside", !!allowed);
  aiNodeHost.tell({ outside: !!allowed });
  return !!allowed;
});
ipcMain.handle("ai-node:local", () => ownAiNode());
ipcMain.handle("ai-node:open-models", async () => {
  if (!await nodeFolders.here("ai")) return "The drive with the models isn't connected.";
  return openPath(await aiModelsFolder((await nodeFolders.get("ai")).dir));
});
ipcMain.handle("ai-node:find", () => findAiNodes());
ipcMain.handle("local-fetch:send", (_event, id, address, init) => localFetch(String(id), String(address), init));
ipcMain.handle("local-fetch:stop", (_event, id) => stopLocalFetch(String(id)));
// MCP servers for agents (electron/mcp.js). A local one runs only after this computer's user approved its command.
const mcpPrograms = createMcpPrograms({ spawn, send: (target, channel, ...args) => { if (!target.isDestroyed()) target.send(channel, ...args); } });
app.on("will-quit", () => mcpPrograms.stopAll());
ipcMain.handle("mcp:start", async (event, id, workspaceId, name, command, env) => {
  await approvalFor(event).require(["mcp server", String(workspaceId), String(name), String(command), Object.keys(env ?? {}).sort()], {
    message: `Start the MCP server ${name} for this workspace's agents?`, confirm: "Start",
    detail: `${commandText(command)}\n\nIt runs on your computer as you, whenever an agent you host uses its tools. Start it only if you trust the members who manage bots in this workspace.`,
  });
  mcpPrograms.start(event.sender, String(id), String(command), Object.fromEntries(Object.entries(env ?? {}).map(([k, v]) => [String(k), String(v)])));
});
ipcMain.on("mcp:write", (_event, id, line) => { try { mcpPrograms.write(String(id), String(line)); } catch { /* the exit event tells the page */ } });
ipcMain.on("mcp:stop", (_event, id) => mcpPrograms.stop(String(id)));
ipcMain.handle("mcp:fetch", (_event, id, address, init) => mcpFetch((url, options) => net.fetch(url, options), String(id), String(address), init));
// Outside services for MakeWork's own plugins (electron/services.js).
let serviceFlow = null;
ipcMain.handle("services:request", (_event, address, init) => serviceRequest({ fetch, publicUrl }, String(address), init));
ipcMain.handle("services:sign-in", async (_event, address, state) => {
  serviceFlow?.cancel();
  const flow = serviceSignIn({ loopbackOnce, openInBrowser }, String(address), String(state));
  serviceFlow = flow;
  try {
    return (await flow.promise).href;
  } finally {
    if (serviceFlow === flow) serviceFlow = null;
  }
});
ipcMain.handle("mcp:fetch-stop", (_event, id) => stopMcpFetch(String(id)));
ipcMain.handle("web:read", (_event, address, long) => webLookup.read(String(address), { long: long === true }));
ipcMain.handle("web:search", (_event, query) => webLookup.search(String(query)));
ipcMain.handle("web:page", (_event, address) => webLookup.page(String(address)));
ipcMain.handle("web:render", (_event, address) => renderPage(String(address)));
// Images a site refuses to plain requests come through the reader's session, which may have passed the site's check.
ipcMain.handle("web:image", (_event, address) =>
  webLookup.image(String(address)).catch((e) => readerImage(String(address), 8_000_000).catch(() => { throw e; })));
ipcMain.handle("web:font", (_event, address) => webLookup.font(String(address)));
ipcMain.handle("web:open-page", (event, address) => openPage(String(address), BrowserWindow.fromWebContents(event.sender)));
ipcMain.handle("web:page-open", (_event, token) => isPageOpen(String(token)));
ipcMain.handle("web:take-page", (_event, token) => takePage(String(token)));
ipcMain.handle("web:close-page", (_event, token) => closePage(String(token)));
// Media for the media bot (electron/mediaSource.js): yt-dlp finds the streams, mwmedia://stream/<token> hands them to the page.
const mediaSource = createMediaSource({
  spawn, fetch: (url, init) => net.fetch(url, init), toolDir: path.join(app.getPath("userData"), "tools"),
  // yt-dlp runs this app's own binary as Node for YouTube's scripts.
  runtime: { path: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } },
});
ipcMain.handle("media:resolve", (_event, address, audioOnly) => mediaSource.resolve(String(address), audioOnly === true));
ipcMain.handle("media:list", (_event, address) => mediaSource.list(String(address)));
ipcMain.handle("media:release", (_event, session) => mediaSource.release(String(session)));

// Code channels: run folders, language servers and terminals (electron/codeTools.js). node-pty is a native module;
// without it there are no terminals, the rest still works.
let ptyModule;
const loadPty = () => (ptyModule ??= import("@lydell/node-pty").then((m) => m.default ?? m, (e) => { console.warn("No terminals:", e.message); return null; }));
// Asks the person whether something may run on this computer.
async function askPerson({ event, message, detail, confirm, remember }) {
  const buttons = remember ? [`${confirm} once`, remember, "Cancel"] : [confirm, "Cancel"];
  const cancelId = buttons.length - 1;
  const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
    type: "warning", buttons, defaultId: cancelId, cancelId, noLink: true, message, detail,
  });
  if (remember && response === 0) return "once";
  return response === cancelId - 1;
}
const commandApproval = createCommandApproval({ file: path.join(app.getPath("userData"), "approved-commands.json"), ask: askPerson });
const terminalTrust = createTerminalTrust({ file: path.join(app.getPath("userData"), "trusted-terminals.json"), ask: askPerson });
const approvalFor = (event) => ({ require: (what, question) => commandApproval.require(what, { ...question, event }) });
// Folders and files of this computer opened in code channels. Git only lists files here, and no program the
// repository's own settings name runs for that.
const codeFolders = createCodeFolders({
  file: path.join(app.getPath("userData"), "code-folders.json"), draftsDir: path.join(app.getPath("userData"), "code-drafts"),
  git: (cwd, args) => runGit(cwd, ["-c", "core.fsmonitor=false", ...args]), shown: (at) => shownPath(at),
  async trash(file) {
    try {
      await shell.trashItem(file);
    } catch (e) {
      if (process.platform !== "linux") throw e;
      await homeTrash(file);
    }
  },
  refuse: (picked) => refuseToOpen(picked),
});
// The Flatpak sees folders outside the home folder only through the picker's portal, at a path of its own that
// terminals and language servers, which run on the computer itself, can't use.
function refuseToOpen(picked) {
  return process.env.FLATPAK_ID && /^\/run\/(user\/\d+|flatpak)\/doc\//.test(picked)
    ? "The app can only open folders and files in your home folder: it runs in Flatpak, which keeps the rest of the computer from it." : null;
}
const sameChannel = (a, b) => a?.workspaceId === b.workspaceId && a.channelId === b.channelId;
// How long a page gets to write down the unsaved texts of a channel that leaves it.
const letGoWaitMs = 2000;
// A channel that goes to a code editor's window leaves the others, as a popped-out tab does: the main window's tab
// closes, and so do view windows of the channel, whose terminals go along.
async function letGoOfChannel(place, editorId) {
  const views = [...popouts].filter(([, shown]) => sameChannel(shown, place)).map(([win]) => win);
  await Promise.all([mainWindowOf(), ...views].map((win) => askPage(win, "window:let-go", letGoWaitMs, place)));
  const editor = webContents.fromId(editorId);
  if (!editor) return;
  for (const win of views.filter((each) => !each.isDestroyed())) {
    codeTools.handTerminals(win.webContents, editor);
    win.close();
  }
}
const codeEditors = createCodeEditors({
  folders: codeFolders, openWindow: createEditorWindow, home: app.getPath("home"), refuse: refuseToOpen, shown: (at) => shownPath(at), letGo: letGoOfChannel,
});
ipcMain.handle("code:editor-state", (event) => codeEditors.state(event.sender.id));
ipcMain.handle("code:editor-connect", (event, workspaceId, channelId) => codeEditors.connect(event.sender.id, workspaceId, channelId));
ipcMain.handle("code:editor-main", () => openMain());
ipcMain.handle("code:editor-places", () => codeEditors.places());
ipcMain.handle("code:take-waiting", async (event, workspaceId, channelId) => ({
  ...(await codeEditors.take(event.sender.id, workspaceId, channelId)), terminals: codeTools.handedTerminals(event.sender),
}));
// What other programs run to open the code editor, for the setup texts in the code plugin's settings.
function editorCommand() {
  if (process.env.FLATPAK_ID) return { program: "flatpak", args: ["run", process.env.FLATPAK_ID, codeArg] };
  if (installed) return { program: process.env.APPIMAGE || process.execPath, args: [codeArg] };
  return { program: process.execPath, args: [app.getAppPath(), codeArg] };
}
ipcMain.handle("code:editor-command", () => ({ ...editorCommand(), kdeRule: needsKdeRule() }));
const codeTools = createCodeTools({
  folders: codeFolders,
  baseDir: path.join(app.getPath("userData"), "code"), serversDir: path.join(app.getPath("userData"), "language-servers"),
  librariesFile: path.join(app.getPath("userData"), "code-libraries.json"),
  findContent, spawn, loadPty, fetch: (url, init) => net.fetch(url, init),
  host: process.env.FLATPAK_ID ? createHostTerminals() : null,
  terminalEnv: (workspaceId) => connector.terminalEnv(workspaceId),
});
ipcMain.handle("code:sync", (_event, workspaceId, channelId, entries) => codeTools.sync(workspaceId, channelId, entries));
ipcMain.handle("code:folder", (_event, workspaceId, channelId) => codeTools.folder(workspaceId, channelId));
ipcMain.handle("code:project-of", (_event, file, levels) => projectFolders.ofImported(file, levels));
ipcMain.handle("code:search", (_event, workspaceId, channelId, query) => codeTools.search(workspaceId, channelId, query));
ipcMain.handle("code:load", (_event, workspaceId, channelId, request) => codeTools.load(workspaceId, channelId, request));
ipcMain.handle("code:watch", (event, workspaceId, channelId) => codeTools.watchRun(event.sender, workspaceId, channelId));
ipcMain.on("code:unwatch", (_event, id) => codeTools.unwatchRun(id));
// MAKEWORK_TEST_CODE_FOLDER and MAKEWORK_TEST_CODE_FILE replace the dialog in automated checks.
const pickToOpen = async (event, title, property, test) => {
  const testPath = testEnv(test);
  if (testPath) return testPath;
  const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title, properties: [property] });
  return picked.canceled ? null : picked.filePaths[0] ?? null;
};
// An editor window keeps its folder: another one opens in a window of its own.
const openPickedFolder = (event, workspaceId, channelId, picked) => (codeEditors.has(event.sender.id)
  ? codeEditors.pickedFolder(event.sender.id, picked) : codeFolders.openFolder(workspaceId, channelId, picked));
ipcMain.handle("code:opened", (_event, workspaceId, channelId) => codeFolders.opened(workspaceId, channelId));
ipcMain.handle("code:pick-folder", async (event, workspaceId, channelId) => {
  const picked = await pickToOpen(event, "Open a folder", "openDirectory", "MAKEWORK_TEST_CODE_FOLDER");
  if (picked) await openPickedFolder(event, workspaceId, channelId, picked);
  return !!picked;
});
ipcMain.handle("code:pick-file", async (event, workspaceId, channelId) => {
  const picked = await pickToOpen(event, "Open a file", "openFile", "MAKEWORK_TEST_CODE_FILE");
  return picked ? codeFolders.openFile(workspaceId, channelId, picked) : null;
});
// `file`: the path of something dropped on the page, which the preload script reads from the drop itself.
ipcMain.handle("code:open-dropped", async (event, workspaceId, channelId, file) => {
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error("Only files and folders of this computer can be opened.");
  if (!(await isFolder(file))) return codeFolders.openFile(workspaceId, channelId, file);
  await openPickedFolder(event, workspaceId, channelId, file);
  return null;
});
ipcMain.handle("code:disk-close-folder", async (event, workspaceId, channelId) => {
  await codeFolders.closeFolder(workspaceId, channelId);
  codeEditors.closedFolder(event.sender.id);
});
for (const [name, call] of Object.entries({
  "close-file": codeFolders.closeFile, list: codeFolders.list, files: codeFolders.files,
  "read-text": codeFolders.readText, "read-bytes": codeFolders.readBytes, "write-text": codeFolders.writeText, create: codeFolders.create,
  move: codeFolders.move, copy: codeFolders.copy, trash: codeFolders.trash, drafts: codeFolders.drafts, "save-draft": codeFolders.saveDraft, "drop-draft": codeFolders.dropDraft,
})) ipcMain.handle(`code:disk-${name}`, (_event, ...args) => call(...args));
ipcMain.handle("code:open-folder", async (_event, workspaceId, channelId) => {
  const folder = codeTools.folder(workspaceId, channelId);
  if (!codeFolders.folder(workspaceId, channelId)) await fs.mkdir(folder, { recursive: true });
  return openPath(folder);
});
setExtensionConfirm((event, partition, extension) => approvalFor(event).require(["browser extension", partition, extension.id], {
  message: `Turn on the extension ${extension.name} in this browser channel?`, confirm: "Turn on",
  detail: "A member of this workspace chose it. Extensions can see and change every page opened in the channel, including where you are signed in.",
}));
ipcMain.handle("lsp:start", async (event, serverId, workspaceId, channelId, override) => {
  const opened = codeFolders.folder(workspaceId, channelId);
  const where = opened && await shownPath(opened);
  return codeTools.startServer(event.sender, String(serverId), workspaceId, channelId, override, ({ label, program }) =>
    approvalFor(event).require(["language server", workspaceId, channelId, String(serverId), program, ...(opened ? [opened] : [])], {
      message: opened ? `Start the ${label} language server in this folder?` : `Start the ${label} language server for this channel?`, confirm: "Start",
      detail: opened ? `${program}\n\nIn ${where}\n\nLanguage servers read the folder's files, and some run code from them (build scripts, project files). Start it only if you trust what is in this folder.`
        : `${program}\n\nLanguage servers read the channel's files, and some run code from them (build scripts, project files). Start it only if you trust everyone who can edit this channel.`,
    }));
});
// Every window's code views start the servers that are told of these libraries again, which then find them as they are now.
function librariesChanged(language) {
  for (const serverId of codeTools.librariesUsedBy(language)) {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("lsp:libraries-changed", serverId);
  }
}
const ofStandardLibrary = (serverId) => String(serverId) === headersId;
ipcMain.handle("lsp:install", async (_event, serverId) => {
  await codeTools.installServer(String(serverId));
  if (ofStandardLibrary(serverId)) librariesChanged("c");
});
// The person picks the file, so the page never names one. Resolves with whether one was picked.
ipcMain.handle("lsp:import", async (event, serverId) => {
  const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: "Choose the language server you downloaded", properties: ["openFile"] });
  if (picked.canceled || !picked.filePaths[0]) return false;
  await codeTools.importServer(String(serverId), picked.filePaths[0]);
  return true;
});
ipcMain.handle("lsp:installed", () => codeTools.installedServers());
ipcMain.handle("lsp:uninstall", async (_event, serverId) => {
  await codeTools.uninstallServer(String(serverId));
  if (ofStandardLibrary(serverId)) librariesChanged("c");
});
ipcMain.handle("lsp:libraries", async (_event, serverId) => {
  const { standard, linked } = await codeTools.linkedLibraries(String(serverId));
  return { standard, linked: await Promise.all(linked.map(async (library) => ({ ...library, shown: await shownPath(library.path) }))) };
});
// Tools run code from the libraries they are told of (CMake's files, Python's modules), so a path from the page counts only
// once the person agreed to it here.
ipcMain.handle("lsp:link", async (event, serverId, typed) => {
  const linked = await codeTools.linkLibrary(String(serverId), typed, async (folder) => askPerson({
    event, message: "Link this library?", confirm: "Link",
    detail: `${await shownPath(folder)}\n\nThe editor then finds it in every code channel, and so do programs and builds in their terminals. Link only libraries you trust: code in them can run when you build or start something.`,
  }));
  if (linked) librariesChanged(String(serverId));
  return linked;
});
// MAKEWORK_TEST_CODE_LIBRARY replaces the dialog in automated checks.
ipcMain.handle("lsp:link-picked", async (event, serverId) => {
  const picked = await pickToOpen(event, "Choose the folder of a library", "openDirectory", "MAKEWORK_TEST_CODE_LIBRARY");
  if (!picked) return false;
  if (refuseToOpen(picked)) throw new Error("This folder is outside your home folder, where the app can't pick it in Flatpak. Type its path instead.");
  await codeTools.linkLibrary(String(serverId), picked);
  librariesChanged(String(serverId));
  return true;
});
ipcMain.handle("lsp:unlink", async (_event, serverId, folder) => {
  await codeTools.unlinkLibrary(String(serverId), folder);
  librariesChanged(String(serverId));
});
ipcMain.on("lsp:send", (_event, id, text) => codeTools.sendServer(id, text));
ipcMain.on("lsp:stop", (_event, id) => codeTools.stopServer(id));
async function approveTerminal(event, options, inWorkspace) {
  if ((await terminalTrust.level(String(options.workspaceId))) !== "ask") return;
  const { what, question } = terminalApproval(options, { inWorkspace, shown: options.project ? await shownPath(options.folder) : "" });
  return approvalFor(event).require(what, question);
}

// Where a terminal starts: a console in its workspace's folder, one of a channel with a folder open in that folder, one
// of a channel whose files came from a project in that project's folder, any other in the channel's run folder (also once
// the project is gone). Approval is kept per project (its name) and per open folder (its path).
ipcMain.handle("term:start", async (event, options) => {
  const { workspaceId, workspaceName } = options;
  const inWorkspace = typeof workspaceName === "string";
  const opened = inWorkspace ? null : codeFolders.folder(workspaceId, options.channelId);
  if (opened && !(await isFolder(opened))) throw new Error(goneMessage(opened));
  let folder = inWorkspace ? null : opened ?? await projectFolders.folderOf(options.project);
  const start = { ...options, folder: folder ?? undefined, project: opened ?? (folder ? options.project : undefined) };
  await approveTerminal(event, start, inWorkspace);
  if (inWorkspace) {
    folder = await mirrorBase(workspaceId, workspaceName);
    await fs.mkdir(folder, { recursive: true });
  }
  return codeTools.startTerminal(event.sender, { ...start, folder: folder ?? undefined });
});
ipcMain.handle("term:trust", (_event, workspaceId) => terminalTrust.level(String(workspaceId)));
ipcMain.handle("term:set-trust", (event, workspaceId, level) => terminalTrust.set(String(workspaceId), level, { event }));
ipcMain.handle("term:shells", () => codeTools.terminalShells());
ipcMain.handle("term:sandboxed", () => codeTools.terminalsSandboxed());
ipcMain.handle("term:available", async () => !!(await loadPty()));
ipcMain.on("term:write", (_event, id, data) => codeTools.writeTerminal(id, data));
ipcMain.on("term:resize", (_event, id, cols, rows) => codeTools.resizeTerminal(id, cols, rows));
ipcMain.on("term:kill", (_event, id) => codeTools.killTerminal(id));
ipcMain.handle("term:restart", (event, id) => codeTools.restartTerminal(Number(id),
  (options) => approveTerminal(event, options, !!options.folder && !options.project)));
// Closing a terminal for good also closes its window, if it has one.
ipcMain.on("term:close", (_event, id) => {
  codeTools.closeTerminal(Number(id));
  terminalWindows.get(Number(id))?.destroy();
});
// Pops a terminal out (at a screen point, else the cursor), or brings its window forward if it has one.
ipcMain.handle("term:popout", (_event, id, at) => {
  id = Number(id);
  if (!codeTools.terminalOwner(id)) throw new Error("That terminal has ended.");
  const open = terminalWindows.get(id);
  if (open && !open.isDestroyed()) return showPopoutWindow(open);
  const point = Number.isFinite(at?.x) && Number.isFinite(at?.y) ? { x: Math.round(at.x), y: Math.round(at.y) } : undefined;
  createTerminalWindow(id, point);
});
const agentUsage = createAgentUsage();
// Tokens spent by the agents in these terminals ({ id, agent, session? }), by terminal id, with the session read.
ipcMain.handle("term:usage", (_event, list) => agentUsage.usage((Array.isArray(list) ? list : []).flatMap(({ id, agent, session }) => {
  const info = codeTools.terminalInfo(Number(id));
  const known = typeof session === "string" && /^[\w.-]{1,128}$/.test(session) ? session : undefined;
  return info && usageAgents.includes(agent) ? [{ id: Number(id), agent, session: known, ...info }] : [];
})));
ipcMain.handle("term:save-temp", (_event, id, name, bytes) => codeTools.saveTempFile(Number(id), String(name), bytes));
ipcMain.handle("term:temp-size", async (_event, workspaceId, workspaceName) => tempSize(await mirrorBase(String(workspaceId), String(workspaceName))));
ipcMain.handle("term:temp-clear", async (_event, workspaceId, workspaceName) => clearTemp(await mirrorBase(String(workspaceId), String(workspaceName))));
ipcMain.handle("term:read-file", (_event, id, name) => codeTools.readTerminalFile(Number(id), String(name)));
ipcMain.handle("term:adopt", (event, id) => codeTools.adoptTerminal(event.sender, Number(id)));
// Returns a popped-out terminal to its panel: closing its window does that (codeTools hands it back).
ipcMain.on("term:return", (_event, id) => terminalWindows.get(Number(id))?.close());
gitWrite("git:merge-branch", (cwd, source) => gitOps.mergeBranch(gitRunner, cwd, source));
gitWrite("git:merge-into", (cwd, target) => gitOps.mergeCurrentInto(gitRunner, cwd, target));
// Resolving a merge that would conflict: reading it (nothing is touched), then the merge with the user's choices.
const mergeTarget = (t) => (t?.kind === "pull" ? { kind: "pull" }
  : t?.kind === "branch" && typeof t.source === "string" ? { kind: "branch", source: t.source }
    : t?.kind === "into" && typeof t.target === "string" ? { kind: "into", target: t.target } : null);
const fileVersion = (v) => (typeof v?.oid === "string" && typeof v?.mode === "string" ? { oid: v.oid, mode: v.mode } : null);
const resolution = (f) => (typeof f?.path !== "string" ? null
  : typeof f.content === "string" ? { path: f.path, content: f.content }
    : f.side === "receiving" || f.side === "incoming" ? { path: f.path, side: f.side }
      : f.delete === true ? { path: f.path, delete: true } : null);
gitRead("git:merge-conflicts", (cwd, target) => gitOps.mergeConflicts(gitRunner, cwd, mergeTarget(target)));
gitRead("git:merge-file", (cwd, versions) => gitOps.mergeFile(gitRunner, cwd,
  { base: fileVersion(versions?.base), receiving: fileVersion(versions?.receiving), incoming: fileVersion(versions?.incoming) }));
gitRead("git:merge-diff", (cwd, receiving, tree, file) => gitOps.mergeDiff(gitRunner, cwd, receiving, tree, file));
gitWrite("git:merge-resolved", (cwd, options) => gitOps.mergeResolved(gitRunner, cwd, {
  target: mergeTarget(options?.target), receiving: options?.receiving, incoming: options?.incoming,
  message: typeof options?.message === "string" ? options.message : "",
  files: Array.isArray(options?.files) ? options.files.map(resolution) : [],
}));
gitRead("git:stash-list", (cwd) => gitOps.stashList(gitRunner, cwd));
gitWrite("git:stash-push", (cwd, options) => gitOps.stashPush(gitRunner, cwd, {
  paths: Array.isArray(options?.paths) ? options.paths.filter((p) => typeof p === "string") : [],
  message: typeof options?.message === "string" ? options.message : "", includeUntracked: options?.includeUntracked !== false,
}));
gitWrite("git:stash-restore", (cwd, sha) => gitOps.stashRestore(gitRunner, cwd, sha));
// A restore that would conflict: its conflicts (nothing is touched), then the restore with the user's choices.
gitRead("git:stash-conflicts", (cwd, sha) => gitOps.stashConflicts(gitRunner, cwd, sha));
gitWrite("git:stash-resolved", (cwd, options) => gitOps.stashResolved(gitRunner, cwd, {
  sha: options?.sha, receiving: options?.receiving, files: Array.isArray(options?.files) ? options.files.map(resolution) : [],
}));
gitWrite("git:stash-delete", (cwd, sha) => gitOps.stashDelete(gitRunner, cwd, sha));
gitWrite("git:discard", (cwd, options) => gitOps.discardFiles(gitRunner, cwd, {
  paths: Array.isArray(options?.paths) ? options.paths.filter((p) => typeof p === "string") : [],
  includeUntracked: options?.includeUntracked !== false,
}));
gitWrite("git:apply-patch", (cwd, patch, reverse) => gitOps.applyPatch(gitRunner, cwd, {
  patch: typeof patch === "string" ? patch : patch instanceof Uint8Array ? Buffer.from(patch) : "", reverse: reverse === true,
}));
gitWrite("git:revert-to", (cwd, sha, options) => gitOps.restoreCommit(gitRunner, cwd, sha, { allowMassDelete: options?.allowMassDelete === true }));

// Releases: building a picked folder's project (its chosen branch, in a temporary worktree) and uploading files to a
// GitHub release. Only files the build produced or the user picked in the dialog can be uploaded.
const uploadable = new Set();
let building = null;

// Wine lets Linux build the Windows installer too.
const hasWine = () => new Promise((resolve) => execFile("wine", ["--version"], { timeout: 5000 }, (error) => resolve(!error)));
const buildHost = async () => ({ platform: process.platform, wine: process.platform !== "win32" && await hasWine() });
// Whether a command a build needs can be found. Only a warning on the page: a build may set up its own PATH.
const hasTool = (name) => new Promise((resolve) => process.platform === "win32"
  ? execFile("where", [name], { timeout: 5000, windowsHide: true }, (error) => resolve(!error))
  : execFile("sh", ["-c", 'command -v "$1"', "sh", name], { timeout: 5000 }, (error) => resolve(!error)));

// The usual build of the project in a picked folder (its working copy), and the tools for it this computer lacks.
ipcMain.handle("release:inspect", async (_event, folder) => {
  const found = await detectBuild(await pickedFolder(folder), await buildHost());
  if (!found) return null;
  const missing = [];
  for (const tool of found.tools) if (!(await hasTool(tool))) missing.push(tool);
  return { label: found.label, note: found.note, plan: found.plan, missing };
});

// `plan` is a build configuration, or null for the usual build of the project the branch holds.
ipcMain.handle("release:build", async (event, folder, branch, plan) => {
  await pickedFolder(folder);
  // The branch name comes from server data: never let it look like an option.
  if (!/^[\w./-]+$/.test(branch) || branch.startsWith("-")) throw new Error("Not a branch name.");
  const checked = plan === null ? null : checkPlan(plan);
  if (building) throw new Error("A build is already running.");
  await approvalFor(event).require(["build", folder, branch, checked], {
    message: `Build ${path.basename(folder)} (${branch}) on your computer?`, confirm: "Build",
    detail: checked ? commandText(checked.steps.join("\n")) : "This runs the project's usual build, which runs the project's own code.",
  });
  if (building) throw new Error("A build is already running.");
  building = new AbortController();
  try {
    const files = await buildRelease({
      folder, branch, plan, host: await buildHost(), signal: building.signal, git: runGit,
      onLog: (line) => !event.sender.isDestroyed() && event.sender.send("release:log", line),
    });
    files.forEach((f) => uploadable.add(f.path));
    return files;
  } finally {
    building = null;
  }
});
ipcMain.on("release:stop", () => building?.abort());

// MAKEWORK_TEST_PICK_FILES (paths split by the path delimiter) replaces the dialog in automated checks.
ipcMain.handle("release:pick-files", async (event) => {
  const testFiles = testEnv("MAKEWORK_TEST_PICK_FILES");
  const picked = testFiles ? { canceled: false, filePaths: testFiles.split(path.delimiter) }
    : await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: "Add files to the release", properties: ["openFile", "multiSelections"] });
  if (picked.canceled) return [];
  return Promise.all(picked.filePaths.map(async (file) => {
    uploadable.add(file);
    return { path: file, name: path.basename(file), size: (await fs.stat(file)).size };
  }));
});

// `target` is where the release host wants the file: { method, url, headers } (an https URL, text headers).
ipcMain.handle("release:upload", async (event, target, file, name) => {
  if (!uploadable.has(file)) throw new Error("Add the file again: it isn't one this app may upload.");
  const headers = target?.headers;
  if (!["POST", "PUT"].includes(target?.method) || !String(target?.url).startsWith("https://")
    || typeof headers !== "object" || !Object.values(headers ?? {}).every((v) => typeof v === "string")) throw new Error("Not an upload this app makes.");
  return uploadAsset({
    target: { method: target.method, url: String(target.url), headers }, file, name, base: testEnv("MAKEWORK_TEST_GITHUB_UPLOADS"),
    onProgress: (done) => !event.sender.isDestroyed() && event.sender.send("release:progress", file, done),
  });
});

// Secrets (personal access tokens) on this device, encrypted with the system keychain. Never sent anywhere.
const secretsFile = () => path.join(app.getPath("userData"), "secrets.json");
const readSecrets = async () => {
  try {
    return JSON.parse(await fs.readFile(secretsFile(), "utf8"));
  } catch {
    return {};
  }
};
const readSecret = async (key) => {
  const stored = (await readSecrets())[key];
  if (!stored || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return safeStorage.decryptString(Buffer.from(stored, "base64"));
  } catch {
    return null;
  }
};
const writeSecret = async (key, value) => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This system has no keychain to keep it encrypted.");
  const secrets = await readSecrets();
  secrets[key] = safeStorage.encryptString(String(value)).toString("base64");
  await fs.writeFile(secretsFile(), JSON.stringify(secrets), { mode: 0o600 });
};
ipcMain.handle("secret:available", () => safeStorage.isEncryptionAvailable());
ipcMain.handle("secret:get", (_event, key) => readSecret(key));
ipcMain.handle("secret:set", (_event, key, value) => writeSecret(key, value));
const deleteSecret = async (key) => {
  const secrets = await readSecrets();
  if (!(key in secrets)) return;
  delete secrets[key];
  await fs.writeFile(secretsFile(), JSON.stringify(secrets), { mode: 0o600 });
};
// Signing out of GitHub forgets the renewal with the token.
ipcMain.handle("secret:delete", async (_event, key) => {
  await deleteSecret(key);
  await deleteSecret(key + renewalSuffix);
});

function inside(dir, segments) {
  const file = path.join(dir, ...segments.map(safeSegment));
  if (!isInside(dir, file)) throw new Error("Not inside the chosen folder.");
  return file;
}

// "a.txt" -> "a (2).txt" while the name is taken.
async function freePath(file) {
  if (!(await exists(file))) return file;
  const ext = path.extname(file);
  const base = file.slice(0, file.length - ext.length);
  for (let n = 2; ; n++) if (!(await exists(`${base} (${n})${ext}`))) return `${base} (${n})${ext}`;
}
// `inner` (segments from the readable folder, e.g. a channel's folder) opens that folder, made when the app hasn't
// written anything there yet (files put there join the channel).
ipcMain.handle("mirror:open", async (_event, key, workspaceName, inner) => {
  const base = await mirrorBase(key, workspaceName);
  const segments = Array.isArray(inner) ? inner.filter((s) => typeof s === "string" && s).map(safeSegment) : [];
  let folder = path.join(base, ...segments);
  if (!isInside(base, folder)) folder = base;
  await fs.mkdir(folder, { recursive: true });
  return openPath(folder);
});

// The workspace connector (electron/connector.js): requests go to the page whose coding agent bot serves the
// workspace, and come back with its answer.
const connectorRequests = new Map();
let nextConnectorRequest = 1;
const connector = createConnector({
  tokensFile: path.join(app.getPath("userData"), "connector-tokens.json"),
  port: installed ? 47615 : 47616,
  version: app.getVersion(),
  terminalOf: (token) => codeTools.terminalByToken(token),
  call: (target, workspaceId, kind, payload) => new Promise((resolve, reject) => {
    if (target.isDestroyed()) return reject(new Error("MakeWork's window is closed."));
    const id = nextConnectorRequest++;
    connectorRequests.set(id, { target, resolve, reject });
    target.send("connector:request", id, workspaceId, kind, payload);
  }),
});
const watchedConnectorPages = new WeakSet();
ipcMain.handle("connector:serve", async (event, workspaceId, workspaceName, instructions, coders) => {
  const page = event.sender;
  if (!watchedConnectorPages.has(page)) {
    watchedConnectorPages.add(page);
    page.once("destroyed", () => {
      connector.dropTarget(page);
      for (const [id, request] of connectorRequests) {
        if (request.target !== page) continue;
        connectorRequests.delete(id);
        request.reject(new Error("MakeWork's window closed."));
      }
    });
  }
  await connector.serve(page, String(workspaceId), await mirrorBase(String(workspaceId), String(workspaceName)), instructions, coders);
});
ipcMain.handle("connector:refresh", (event, workspaceId, instructions, byCoder) =>
  connector.refresh(event.sender, String(workspaceId), instructions, byCoder));
ipcMain.handle("connector:use-coder", (event, workspaceId, terminalId, coderId) => {
  connector.useCoder(event.sender, String(workspaceId), Number(terminalId), Number(coderId));
  codeTools.setTerminalCoder(event.sender, Number(terminalId), String(workspaceId), Number(coderId));
});
ipcMain.handle("connector:stop", async (event, workspaceId, workspaceName) =>
  connector.stop(event.sender, String(workspaceId), await mirrorBase(String(workspaceId), String(workspaceName))));
ipcMain.on("connector:answer", (event, id, result, error) => {
  const request = connectorRequests.get(id);
  if (!request || request.target !== event.sender) return;
  connectorRequests.delete(id);
  if (error) request.reject(new Error(String(error)));
  else request.resolve(result);
});

// Other programs using the models (electron/programModels.js): the main window's page answers.
const programRequests = new Map();
let programPage = null;
let nextProgramRequest = 1;
const programModels = createProgramModels({
  file: path.join(app.getPath("userData"), "program-models.json"),
  port: installed ? 47617 : 47618,
  ask: (request) => new Promise((resolve, reject) => {
    if (!programPage || programPage.isDestroyed()) return reject(new Error("MakeWork's window is closed."));
    const id = nextProgramRequest++;
    programRequests.set(id, { resolve, reject });
    programPage.send("programs:request", id, request);
  }),
});
ipcMain.handle("programs:serve", (event) => {
  const page = event.sender;
  // A page that closed or loaded again never answers what it was asked before.
  const drop = () => {
    for (const [id, { reject }] of programRequests) {
      programRequests.delete(id);
      reject(new Error("MakeWork's window closed."));
    }
  };
  drop();
  if (programPage !== page) page.once("destroyed", () => programPage === page && drop());
  programPage = page;
  return programModels.resume();
});
ipcMain.handle("programs:allow", (_event, on) => programModels.allow(on === true));
ipcMain.on("programs:answer", (event, id, result, error) => {
  const request = programRequests.get(id);
  if (!request || event.sender !== programPage) return;
  programRequests.delete(id);
  if (error) request.reject(new Error(String(error)));
  else request.resolve(result);
});

// A git working copy picked in the dialog before.
ipcMain.handle("git:open-folder", async (_event, folder) => openPath(await pickedFolder(folder)));

// Where serverless servers are kept (electron/storage.js). A folder only becomes a server's after the user picked
// it in the dialog here (`storage:pick` hands out a token); the page never names paths itself.
// MAKEWORK_TEST_STORAGE_DIR replaces the dialog in automated checks (a new subfolder of it per pick).
const pickedStorage = new Map();
const saveRegistry = async () => {
  await writeRegistry(registryFile(), locations);
  await loadPlacements();
};

// Picks a folder for a server. `workspaceId` is known for moves and joins (then a folder that is already this
// server's is accepted); a new server has no id yet. Returns { token, folder } or null.
ipcMain.handle("storage:pick", async (event, workspaceId) => {
  const folder = await chooseStorageFolder(event, "Choose a folder for the workspace");
  if (!folder) return null;
  await checkFolder(folder, workspaceId);
  return { token: handOut(folder), folder };
});

// Picks a folder that already holds a server (one left with its data kept, or a copy from elsewhere), to import it.
// Returns { token, folder, id, name, secret } (secret only when the folder has it) or null.
ipcMain.handle("storage:pick-existing", async (event) => {
  const folder = await chooseStorageFolder(event, "Choose a workspace's folder");
  if (!folder) return null;
  const marker = await readServerFile(folder);
  if (!marker) throw new Error("That folder doesn't hold a MakeWork workspace (no .makework folder in it).");
  checkServerId(marker.id);
  await checkFolder(folder, marker.id);
  return { token: handOut(folder), folder, id: marker.id, name: marker.name ?? "", secret: marker.secret ?? null, v: marker.v === 3 ? 3 : 2 };
});

async function chooseStorageFolder(event, title) {
  const testDir = testEnv("MAKEWORK_TEST_STORAGE_DIR");
  if (testDir) return path.resolve(testDir, testEnv("MAKEWORK_TEST_STORAGE_NAME") ?? `server-${randomBytes(3).toString("hex")}`);
  const picked = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title, properties: ["openDirectory", "createDirectory"],
  });
  return picked.canceled || !picked.filePaths[0] ? null : path.resolve(picked.filePaths[0]);
}

function handOut(folder) {
  const token = randomBytes(8).toString("hex");
  pickedStorage.set(token, folder);
  return token;
}

async function checkFolder(folder, workspaceId) {
  if (Object.entries(locations).some(([id, f]) => f === folder && id !== workspaceId)) throw new Error("Another workspace is already stored in that folder.");
  const state = await folderState(folder, workspaceId);
  if (state === "other") throw new Error("That folder already holds another workspace. Choose an empty folder.");
  if (state === "used") throw new Error("That folder isn't empty. Choose an empty folder or make a new one.");
  return state;
}

// Makes a picked folder the server's, before the server writes anything there. `fields`: { name, secret }.
ipcMain.handle("storage:assign", async (_event, token, workspaceId, fields) => {
  const folder = pickedStorage.get(token);
  if (!folder) throw new Error("Choose a folder first.");
  checkServerId(workspaceId);
  await checkFolder(folder, workspaceId);
  pickedStorage.delete(token);
  await prepareFolder(folder, workspaceId, fields);
  locations[workspaceId] = folder;
  await saveRegistry();
  return folder;
});

// The server's folder, or null when it is in the app's storage.
ipcMain.handle("storage:location", (_event, workspaceId) => locations[workspaceId] ?? null);
ipcMain.handle("storage:locations", () => ({ ...locations }));

// Keeps server.json current ({ name, secret }), so the folder can be imported again on its own.
ipcMain.handle("storage:describe", async (_event, workspaceId, fields) => {
  const folder = locations[workspaceId];
  if (folder) await describeFolder(folder, workspaceId, fields);
});

ipcMain.handle("storage:commits-load", async (_event, workspaceId) => {
  const folder = locations[workspaceId];
  if (!folder) throw new Error("This workspace isn't stored in a folder.");
  return loadCommits(folder);
});

// History and checkpoints are written in order per workspace.
const commitWrites = new Map();
const queueCommitWrite = (workspaceId, write) => {
  const next = (commitWrites.get(workspaceId) ?? Promise.resolve()).catch(() => {}).then(write);
  commitWrites.set(workspaceId, next);
  return next;
};
ipcMain.handle("storage:commits-add", (_event, workspaceId, commits) => {
  const folder = locations[workspaceId];
  if (!folder) throw new Error("This workspace isn't stored in a folder.");
  return queueCommitWrite(workspaceId, () => appendCommits(folder, commits));
});
ipcMain.handle("storage:commits-compact", (_event, workspaceId, hashes) => {
  const folder = locations[workspaceId];
  if (!folder) throw new Error("This workspace isn't stored in a folder.");
  return queueCommitWrite(workspaceId, () => compactCommits(folder, hashes));
});

ipcMain.handle("storage:checkpoint-load", async (_event, workspaceId) => {
  const folder = locations[workspaceId];
  if (!folder) throw new Error("This workspace isn't stored in a folder.");
  return loadCheckpoint(folder);
});
ipcMain.handle("storage:checkpoint-save", (_event, workspaceId, checkpoint) => {
  const folder = locations[workspaceId];
  if (!folder) throw new Error("This workspace isn't stored in a folder.");
  return queueCommitWrite(workspaceId, () => saveCheckpoint(folder, checkpoint));
});
ipcMain.handle("storage:checkpoint-delete", (_event, workspaceId) => {
  const folder = locations[workspaceId];
  if (!folder) throw new Error("This workspace isn't stored in a folder.");
  return queueCommitWrite(workspaceId, () => deleteCheckpoint(folder));
});

// Moves a closed server to a picked folder. From app storage the page sends its commits and the hashes it uses;
// from a folder the data folder is copied. The copy is checked, then the registry switched; only then is the old
// place cleared (old data folder, readable files nobody changed). Progress goes to the page as
// "storage:move-progress" { workspaceId, stage, done, total }.
ipcMain.handle("storage:move", async (event, workspaceId, token, { name, secret, v, commits, hashes } = {}) => {
  const to = pickedStorage.get(token);
  if (!to) throw new Error("Choose a folder first.");
  checkServerId(workspaceId);
  const from = locations[workspaceId] ?? null;
  if (from === to) throw new Error("The workspace is already stored there.");
  const state = await checkFolder(to, workspaceId);
  const progress = (stage, done, total) => event.sender.send("storage:move-progress", { workspaceId, stage, done, total });
  await (commitWrites.get(workspaceId) ?? Promise.resolve()).catch(() => {});
  try {
    if (from) {
      progress("copying", 0, 1);
      await copyData(from, to);
      // Content kept only in the readable folder goes into the new folder's store; the app places it again there.
      const placed = Object.entries((await readManifest(workspaceId)).files).filter(([, record]) => !isText(record));
      for (let i = 0; i < placed.length; i++) {
        progress("copying", i, placed.length);
        const [relative, record] = placed[i];
        const source = path.join(from, ...relative.split("/"));
        const target = path.join(contentDirOf(to), checkHash(record.hash));
        if (!(await unchanged(source, record)) || await exists(target)) continue;
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(source, target, fsConstants.COPYFILE_FICLONE);
        if ((await fs.stat(target)).size !== record.size) throw new Error("A file wasn't copied fully; nothing was changed.");
      }
    } else {
      // A folder that is already this server's (a copy brought back) may hold commits: the ledger skips repeats.
      await prepareFolder(to, workspaceId, { name, secret, v });
      const before = (await loadCommits(to)).length;
      await appendCommits(to, commits ?? []);
      if ((await loadCommits(to)).length !== before + (commits ?? []).length) throw new Error("The copied history doesn't match; nothing was changed.");
      const list = hashes ?? [];
      for (let i = 0; i < list.length; i++) {
        progress("copying", i, list.length);
        const source = await findContent(list[i]);
        if (!source) continue;
        const target = path.join(contentDirOf(to), checkHash(list[i]));
        await fs.copyFile(source, target, fsConstants.COPYFILE_FICLONE);
        if ((await fs.stat(target)).size !== (await fs.stat(source)).size) throw new Error("A file wasn't copied fully; nothing was changed.");
      }
    }
  } catch (e) {
    pickedStorage.delete(token);
    // Only what this move wrote: a folder that was already this server's keeps its data.
    if (state === "empty") await fs.rm(dataDir(to), { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  pickedStorage.delete(token);
  const oldManifestFile = manifestPath(workspaceId);
  const oldManifest = await readManifest(workspaceId);
  const oldBase = await mirrorBase(workspaceId, name ?? "");
  locations[workspaceId] = to;
  unwatchMirror(workspaceId);
  await saveRegistry();
  forget();
  progress("cleaning", 0, 1);
  // The readable files are written again in the new folder by the app; the old ones nobody changed go.
  await removeMirrorFiles(oldBase, oldManifest);
  if (from) {
    await fs.rm(dataDir(from), { recursive: true, force: true }).catch(() => {});
    await fs.rmdir(from).catch(() => {});
  } else await fs.rm(oldManifestFile, { force: true }).catch(() => {});
  await loadPlacements();
  return to;
});

ipcMain.handle("storage:show", async (_event, workspaceId) => {
  const folder = locations[workspaceId];
  if (!folder) throw new Error("This workspace is in the app's storage.");
  return openPath(folder);
});

// After leaving a server kept in a folder: its data and the readable files nobody changed go, the folder is
// forgotten. Files the user changed or added stay.
ipcMain.handle("storage:forget", async (_event, workspaceId) => {
  const folder = locations[workspaceId];
  if (!folder) return;
  unwatchMirror(workspaceId);
  await removeMirrorFiles(folder, await readManifest(workspaceId));
  await fs.rm(dataDir(folder), { recursive: true, force: true }).catch(() => {});
  await fs.rmdir(folder).catch(() => {});
  delete locations[workspaceId];
  await saveRegistry();
  forget();
});

// After leaving a server but keeping its data: the folder and everything in it stay, only this app stops using it.
ipcMain.handle("storage:release", async (_event, workspaceId) => {
  if (!locations[workspaceId]) return;
  unwatchMirror(workspaceId);
  await (commitWrites.get(workspaceId) ?? Promise.resolve()).catch(() => {});
  delete locations[workspaceId];
  await saveRegistry();
  forget();
});

// Windows shows notifications only for an app with an id (the appId in package.json; dev runs have their own).
if (process.platform === "win32") app.setAppUserModelId(appUserModelId);

// One running copy per profile (the lock is per userData folder): a second start (common on Windows: taskbar and
// start menu) would fail to open IndexedDB. It hands over to the running one instead. Dev and installed copies have
// different profiles, so they don't block each other; neither do test instances with their own --user-data-dir.
// What a start asks the code editor to open goes along as data: Chromium reorders the command line it hands over.
const codeAsked = codeRequest(process.argv, process.cwd());
// The program that asked starts this one in its project's folder, and Windows lets no folder be moved or deleted while
// a program is in it.
if (installed && codeAsked) process.chdir(app.getPath("home"));
const primary = app.requestSingleInstanceLock({ code: codeAsked });
if (!primary) app.quit();
// Requests that come while the app starts wait for it.
let started;
const starting = new Promise((resolve) => (started = resolve));
const openCode = (request) => starting.then(() => codeEditors.open(request)).catch((e) => {
  logLine("[editor] not opened:", e?.stack ?? e);
  dialog.showErrorBox("MakeWork couldn't open that", String(e?.message ?? e));
  quitWhenUnused();
});
app.on("second-instance", (_event, argv, _folder, data) => {
  if (data?.code) return void openCode(data.code);
  const link = linkIn(argv);
  if (link) receiveLink(link);
  openMain();
});

// makework:// links opened anywhere on the system come to this app: on Windows and Linux in the command line of a
// new start (handed over above), on macOS as open-url. They wait here until the page takes them (core/openLinks.ts).
// Only installed copies register, so a dev run never takes links from the installed app.
const linkScheme = "makework";
const waitingLinks = [];
const linkIn = (argv) => argv.find((arg) => typeof arg === "string" && arg.startsWith(`${linkScheme}://`));
function receiveLink(url) {
  if (waitingLinks.length >= 20) waitingLinks.shift();
  waitingLinks.push(url);
  const win = mainWindowOf();
  if (!win) return;
  win.webContents.send("app:open-links");
  showWindow(win);
}
if (installed && primary) app.setAsDefaultProtocolClient(linkScheme);
app.on("open-url", (event, url) => {
  event.preventDefault();
  if (url.startsWith(`${linkScheme}://`)) receiveLink(url);
});
{
  const link = primary && linkIn(process.argv);
  if (link) waitingLinks.push(link);
}
ipcMain.handle("app:take-open-links", (event) => (event.sender === mainWindowOf()?.webContents ? waitingLinks.splice(0) : []));

app.whenReady().then(async () => {
  if (!primary) return;
  // Automated checks in containers have no keychain; secrets are then kept without encryption (never set otherwise).
  if (testEnv("MAKEWORK_TEST_PLAIN_SECRETS") && process.platform === "linux") safeStorage.setUsePlainTextEncryption(true);
  if (!devUrl) serveDist();
  serveContent();
  protocol.handle("mwmedia", (request) => mediaSource.proxy(request));
  serveBrowserProxy();
  await fs.rm(tempDir(), { recursive: true, force: true }).catch(() => {});
  await emptyTrash().catch(() => {});
  void removeStaleDevShortcut().catch(() => {});
  locations = Object.assign(Object.create(null), await readRegistry(registryFile()));
  await loadPlacements();
  setUpSession();
  setUpBackground({ getWindow: mainWindowOf, openWindow: openMain, iconPath, restart: () => void restartApp() });
  started();
  if (codeAsked) void openCode(codeAsked);
  else createWindow();
  app.on("activate", openMain);
}).catch((e) => {
  // Left running without a window, the process would keep the single-instance lock and the app couldn't be started
  // again until it was killed.
  console.error("Startup failed:", e);
  logLine("[main] startup failed:", e?.stack ?? e);
  dialog.showErrorBox("MakeWork couldn't start", String(e?.message ?? e));
  app.exit(1);
});

ipcMain.handle("share-audio:start", () => startShareAudio());
ipcMain.handle("share-audio:stop", () => stopShareAudio());
app.on("will-quit", () => stopShareAudio());

const playableName = /\.(mp4|m4v|mkv|mov|webm|avi|wmv|flv|mpg|mpeg|ogv|3gp|mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;

// Plays a file from the content store in the system's own player (formats Chromium can't decode here, like HEVC
// on Linux without VA-API). The player gets a copy with the file's name, since players go by the extension.
ipcMain.handle("content:open-external", async (_event, hash, name) => {
  // The name is another member's choice, and the system would run a program or script as readily as it plays a video.
  if (!playableName.test(String(name))) return "This file type can't be opened in a player.";
  const file = await findContent(hash);
  if (!file) return "Not on this computer yet.";
  const dir = path.join(app.getPath("temp"), "makework-open", hash.slice(0, 16));
  await fs.mkdir(dir, { recursive: true });
  const copy = path.join(dir, safeSegment(name));
  if (!(await exists(copy))) await fs.copyFile(file, copy);
  return openPath(copy);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
