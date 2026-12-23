// "New console" from the channel list and the quick switcher: one more console, or only the page when that opens
// the first itself.
import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();
const opened: { place: string; shell?: string; title: string }[] = [];
const toasts: string[] = [];
let pageShown = false;
let running: unknown[] = [];
let refuse = false;

vi.mock("../../src/core/content", () => ({ contentSync: () => ({ folderName: () => "Team" }) }));
vi.mock("../../src/core/desktop", () => ({
  desktop: { code: { terminalShells: async () => ["bash", "fish"] } },
  desktopError: (e: unknown) => e,
}));
vi.mock("../../src/core/navigation", () => ({ pageOpen: () => pageShown, togglePage: () => { pageShown = !pageShown; } }));
vi.mock("../../src/core/notices", () => ({ showToast: (text: string) => toasts.push(text) }));
vi.mock("../../src/core/storage", () => ({
  readJson: (key: string, fallback: unknown) => stored.get(key) ?? fallback,
  writeJson: (key: string, value: unknown) => stored.set(key, value),
}));
vi.mock("../../src/core/ui", () => ({ closeOverlays: () => {} }));
vi.mock("../../src/core/workspaces", () => ({ workspaces: { byId: {} } }));
vi.mock("../../src/plugins/builtin/code/terminals", () => ({
  tabTerminals: () => running,
  openTerminal: async (place: string, options: { shell?: string }, title: string) => {
    if (refuse) throw new Error("Not run: you cancelled it.");
    opened.push({ place, shell: options.shell, title });
  },
}));

const { consoleOptions, newConsole, rememberShell } = await import("../../src/shell/consoles");

beforeEach(() => {
  stored.clear();
  opened.length = 0;
  toasts.length = 0;
  pageShown = false;
  running = [];
  refuse = false;
});

describe("a new console from outside the page", () => {
  it("only shows the page when none is open, since the page opens the first", async () => {
    await newConsole("w1");
    expect(pageShown).toBe(true);
    expect(opened).toEqual([]);
  });

  it("opens one more beside those running, and keeps a shown page shown", async () => {
    running = [{}];
    await newConsole("w1");
    await newConsole("w1");
    expect(pageShown).toBe(true);
    expect(opened).toEqual([1, 2].map(() => ({ place: "w1:0", shell: undefined, title: "Console" })));
  });

  it("opens one on a shown page whose consoles were all closed", async () => {
    pageShown = true;
    await newConsole("w1");
    expect(opened).toHaveLength(1);
  });

  it("says why when it was refused", async () => {
    running = [{}];
    refuse = true;
    await newConsole("w1");
    expect(toasts).toEqual(["Not run: you cancelled it."]);
  });
});

describe("a workspace's shell", () => {
  it("is used while it is installed, else the system default", async () => {
    rememberShell("w1", "fish");
    expect(await consoleOptions("w1")).toEqual({ workspaceId: "w1", channelId: 0, shell: "fish", workspaceName: "Team" });
    rememberShell("w1", "zsh");
    expect((await consoleOptions("w1")).shell).toBeUndefined();
    expect((await consoleOptions("w2")).shell).toBeUndefined();
  });
});
