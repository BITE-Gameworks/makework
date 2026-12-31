// What the app draws with when it starts (electron/background.js), with Electron and the session played by the test.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ folder: "", withoutCard: vi.fn() }));

vi.mock("electron", () => ({
  app: { getPath: () => fake.folder, disableHardwareAcceleration: fake.withoutCard },
  BrowserWindow: {}, dialog: {}, ipcMain: {}, Menu: {}, nativeImage: {}, Notification: {}, powerMonitor: {}, Tray: {},
}));

const platform = process.platform;
type Session = "wayland" | "wayland without XWayland" | "x11" | "windows" | "mac";
const systems: Record<Session, NodeJS.Platform> = { wayland: "linux", "wayland without XWayland": "linux", x11: "linux", windows: "win32", mac: "darwin" };

// Starts with the settings as saved, in a session of the kind given.
async function start(saved: object, session: Session = "wayland", switches: Record<string, string> = {}) {
  writeFileSync(path.join(fake.folder, "desktop-settings.json"), JSON.stringify(saved));
  Object.defineProperty(process, "platform", { value: systems[session] });
  vi.stubEnv("XDG_SESSION_TYPE", session.startsWith("wayland") ? "wayland" : "x11");
  vi.stubEnv("WAYLAND_DISPLAY", session.startsWith("wayland") ? "wayland-0" : "");
  vi.stubEnv("DISPLAY", session === "wayland" || session === "x11" ? ":0" : "");
  vi.resetModules();
  const background = await import("../../electron/background.js");
  background.applyGpuChoice({ hasSwitch: (name) => name in switches, getSwitchValue: (name) => switches[name] ?? "", appendSwitch: () => {} });
  return { withCard: !fake.withoutCard.mock.calls.length, throughXWayland: background.needsXWayland(), seeThrough: background.windowsSeeThrough() };
}

// As `start`, on a desktop of the kind given: whether bringing an open window to the front takes a window rule.
async function takesRule(desktop: string, session: Session = "wayland", switches: Record<string, string> = {}) {
  vi.stubEnv("XDG_CURRENT_DESKTOP", desktop);
  await start({}, session, switches);
  return (await import("../../electron/background.js")).needsKdeRule();
}

beforeEach(() => {
  fake.folder = mkdtempSync(path.join(tmpdir(), "background-"));
  fake.withoutCard.mockClear();
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  vi.unstubAllEnvs();
  rmSync(fake.folder, { recursive: true, force: true });
});

describe("the graphics card and AI on this computer", () => {
  const usual = { withCard: true, throughXWayland: false, seeThrough: false };

  it.each<Session>(["wayland", "wayland without XWayland", "x11", "windows", "mac"])("draws with the card on %s, whatever an earlier version saved", async (session) => {
    expect(await start({ aiGraphics: "auto", hostsAi: true }, session)).toEqual(usual);
    expect(await start({ aiGraphics: "normal" }, session)).toEqual(usual);
    expect(await start({}, session)).toEqual(usual);
  });

  it.each<Session>(["x11", "windows", "mac"])("leaves the card to models on %s when asked to", async (session) => {
    expect(await start({ aiGraphics: "none" }, session)).toEqual({ ...usual, withCard: false });
  });

  it("leaves the card to models on Wayland through XWayland", async () => {
    expect(await start({ aiGraphics: "none" })).toEqual({ ...usual, throughXWayland: true });
    expect(await start({ aiGraphics: "none" }, "wayland", { "ozone-platform": "x11" })).toEqual({ ...usual, withCard: false });
  });

  it("keeps the card where there is no XWayland, or Wayland was chosen", async () => {
    expect(await start({ aiGraphics: "none" }, "wayland without XWayland")).toEqual(usual);
    expect(await start({ aiGraphics: "none", displayServer: "wayland" })).toEqual(usual);
  });

  it("has see-through windows with local AI on, but not without the card", async () => {
    expect((await start({ aiGraphics: "auto", hostsAi: true, seeThrough: true })).seeThrough).toBe(true);
    expect((await start({ aiGraphics: "none", seeThrough: true })).seeThrough).toBe(false);
  });
});

describe("bringing an open window to the front for another program", () => {
  it("takes a window rule on KDE's Wayland only", async () => {
    expect(await takesRule("KDE")).toBe(true);
    expect(await takesRule("KDE", "wayland", { "ozone-platform": "x11" })).toBe(false);
    expect(await takesRule("KDE", "x11")).toBe(false);
    expect(await takesRule("GNOME")).toBe(false);
    expect(await takesRule("", "windows")).toBe(false);
  });
});

describe("the tray menu", () => {
  const status = { inCall: false, muted: false, update: null as string | null, updateProgress: null as number | null };

  async function menu(changes: Partial<typeof status> = {}) {
    const { trayMenu } = await import("../../electron/background.js");
    const actions = { open: vi.fn(), restart: vi.fn(), quit: vi.fn(), act: vi.fn() };
    const items = trayMenu({ ...status, ...changes }, [], actions);
    const item = (label: string) => items.find((i) => i.label === label);
    return { actions, item, labels: items.flatMap((i) => i.label ?? []) };
  }

  it("restarts from above Quit, and offers no update when there is none", async () => {
    const { actions, item, labels } = await menu();
    expect(labels).toEqual(["Open MakeWork", "Restart MakeWork", "Quit MakeWork"]);
    item("Restart MakeWork")!.click!();
    expect(actions.restart).toHaveBeenCalledOnce();
    expect(actions.quit).not.toHaveBeenCalled();
  });

  it("updates and restarts when it can, and says how far it is instead of starting twice", async () => {
    const { actions, item, labels } = await menu({ update: "9.1.0" });
    expect(labels).toEqual(["Open MakeWork", "Update to 9.1.0 and restart", "Restart MakeWork", "Quit MakeWork"]);
    item("Update to 9.1.0 and restart")!.click!();
    expect(actions.act).toHaveBeenCalledWith("update");
    expect((await menu({ update: "9.1.0", updateProgress: 0.42 })).item("Updating to 9.1.0 (42%)")!.enabled).toBe(false);
  });
});
