// Several terminals in one place (a code channel, or a workspace's console): each has its own process and screen.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalState } from "../../../../src/core/desktop";

type TerminalEvent = { data?: string; exit?: number; closes?: boolean; program?: string | null; returned?: TerminalState };
const started: { title: string; command?: string }[] = [];
const closed: number[] = [];
let send: (process: number, event: TerminalEvent) => void = () => {};

vi.mock("../../../../src/core/desktop", () => ({
  desktopError: (e: unknown) => e,
  desktop: {
    code: {
      startTerminal: async (options: { title: string; command?: string }) => started.push(options),
      closeTerminal: (process: number) => closed.push(process),
      resizeTerminal: () => {},
      onTerminal: (handler: typeof send) => { send = handler; },
    },
  },
}));
vi.mock("../../../../src/core/storage", () => ({ readJson: (_key: string, fallback: unknown) => fallback, writeJson: () => {} }));
vi.mock("../../../../src/core/files", () => ({ openFile: () => {} }));
vi.mock("../../../../src/ui/contextMenu", () => ({ openContextMenu: () => {} }));
vi.mock("../../../../src/ui/clipboard", () => ({ copyToClipboard: () => {} }));
vi.mock("../../../../src/plugins/builtin/code/editor", () => ({ themeColors: () => ({}) }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-image", () => ({ ImageAddon: class {} }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    text = "";
    write(data: string) { this.text += data; }
    reset() { this.text = ""; }
    get buffer() {
      const lines = this.text.split("\n");
      return { active: { length: lines.length, viewportY: 0, getLine: (y: number) => (y < lines.length ? { translateToString: () => lines[y] } : undefined) } };
    }
    loadAddon() {}
    registerLinkProvider() {}
    onData() {}
    onResize() {}
    onTitleChange() {}
    attachCustomKeyEventHandler() {}
    dispose() {}
  },
}));

vi.stubGlobal("MutationObserver", class { observe() {} });
vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
vi.stubGlobal("document", { documentElement: {}, createElement: () => ({ addEventListener: () => {} }) });

const load = () => import("../../../../src/plugins/builtin/code/terminals");
const place = "w1:0";
const options = { workspaceId: "w1", channelId: 0 };

beforeEach(() => {
  vi.resetModules();
  started.length = 0;
  closed.length = 0;
});

describe("terminals in one place", () => {
  it("numbers shells with the lowest number free, also when two open at once", async () => {
    const { openTerminal, closeTerminal, tabTerminals } = await load();
    const titles = () => tabTerminals(place).map((t) => t.title);
    const [first, second] = await Promise.all([1, 2].map(() => openTerminal(place, options, "Console", null)));
    await openTerminal(place, options, "Console", null);
    expect(titles()).toEqual(["Console", "Console 2", "Console 3"]);
    expect(started.map((s) => s.title)).toEqual(["Console", "Console 2", "Console 3"]);
    closeTerminal(place, second);
    closeTerminal(place, first);
    await openTerminal(place, options, "Console", null);
    await openTerminal(place, options, "Console", null);
    expect(titles()).toEqual(["Console 3", "Console", "Console 2"]);
  });

  it("numbers each place on its own and leaves the names of Runs and sub agents alone", async () => {
    const { openTerminal, tabTerminals, terminals } = await load();
    await openTerminal("w1:5", options, "Terminal", null);
    const key = await openTerminal(place, options, "Terminal", null);
    await openTerminal(place, options, "main.py", "python3 main.py");
    await openTerminal(place, options, "main.py", "python3 main.py");
    await openTerminal(place, options, "Terminal", "claude", { parent: key, role: "Tests" });
    expect(tabTerminals("w1:5").map((t) => t.title)).toEqual(["Terminal"]);
    expect(tabTerminals(place).map((t) => t.title)).toEqual(["Terminal", "main.py", "main.py"]);
    expect(terminals[place].at(-1)!.title).toBe("Terminal");
  });

  it("keeps their output and their end apart", async () => {
    const { closeTerminal, openTerminal, processOfTerminal, tabTerminals, terminalOutput } = await load();
    const first = await openTerminal(place, options, "Console", null);
    const second = await openTerminal(place, options, "Console", null);
    send(processOfTerminal(first)!, { data: "one" });
    send(processOfTerminal(second)!, { data: "two" });
    expect([terminalOutput(first, 100), terminalOutput(second, 100)]).toEqual(["one", "two"]);
    const process = processOfTerminal(first)!;
    closeTerminal(place, first);
    expect(closed).toEqual([process]);
    expect(tabTerminals(place)).toMatchObject([{ key: second, running: true }]);
    send(processOfTerminal(second)!, { data: " more" });
    expect(terminalOutput(second, 100)).toBe("two more");
  });
});

describe("a terminal of a project", () => {
  it("hands its project on to its sub agents, also after it came back to a page that was reloaded", async () => {
    const { openTerminal, terminalOptions, terminals } = await load();
    const key = await openTerminal("w1:5", { workspaceId: "w1", channelId: 5, project: "game" }, "Terminal", null);
    expect(started[0]).toMatchObject({ project: "game" });
    expect(terminalOptions(key)).toMatchObject({ project: "game" });

    const state = { workspaceId: "w1", channelId: 6, title: "Terminal", command: null, running: true, exitCode: null, backlog: "" };
    send(90, { returned: { ...state, project: "site" } });
    await vi.waitFor(() => expect(terminals["w1:6"]?.[0]?.running).toBe(true));
    expect(terminalOptions(terminals["w1:6"][0].key)).toMatchObject({ project: "site" });
  });
});

describe("a terminal whose program ended", () => {
  it("closes like its X does when its shell was left, with its sub agents", async () => {
    const { activeTerminal, onTerminalClosed, openTerminal, panelShown, processOfTerminal, terminals } = await load();
    const gone: string[] = [];
    onTerminalClosed((_place, item) => gone.push(item.title));
    const first = await openTerminal(place, options, "Console", null);
    const second = await openTerminal(place, options, "Console", null);
    await openTerminal(place, options, "Tests", "claude", { parent: second, role: "Tests" });
    const [firstProcess, secondProcess] = [processOfTerminal(first)!, processOfTerminal(second)!];
    send(secondProcess, { exit: 130, closes: true });
    expect(gone).toEqual(["Tests", "Console 2"]);
    expect(closed).toContain(secondProcess);
    expect(activeTerminal(place)).toBe(first);
    expect(panelShown(place)).toBe(true);
    send(firstProcess, { exit: 0, closes: true });
    expect(terminals[place]).toEqual([]);
    expect(panelShown(place)).toBe(false);
  });

  it("stays with its exit code otherwise", async () => {
    const { openTerminal, processOfTerminal, tabTerminals, terminalOutput } = await load();
    const key = await openTerminal(place, options, "main.py", "python3 main.py");
    send(processOfTerminal(key)!, { exit: 1, closes: false });
    expect(tabTerminals(place)).toMatchObject([{ key, running: false, exitCode: 1 }]);
    expect(terminalOutput(key, 200)).toContain("Exited with code 1");
    expect(closed).toEqual([]);
  });
});

describe("a tab's names", () => {
  it("gives a taken title the lowest free number", async () => {
    const { freeTitle } = await load();
    expect(freeTitle("Console 2", ["Console"])).toBe("Console 2");
    expect(freeTitle("Console 2", ["Console 2"])).toBe("Console");
    expect(freeTitle("Console 2", ["Console", "Console 2"])).toBe("Console 3");
  });

  it("says in the tooltip which tab runs a program and whether it is away", async () => {
    const { tabHint } = await load();
    const tab = { key: 1, title: "Console 2", command: null, running: true, exitCode: null, away: false };
    expect(tabHint(tab)).toBe("Console 2");
    expect(tabHint({ ...tab, label: "Claude Code" })).toBe("Claude Code (Console 2)");
    expect(tabHint({ ...tab, away: true })).toBe("Console 2 (in its own window)");
    expect(tabHint({ ...tab, label: "Claude Code", away: true })).toBe("Claude Code (Console 2, in its own window)");
  });
});
