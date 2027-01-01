// Several terminals in one place (a code channel, or a workspace's console): each has its own process and screen.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalState } from "../../../../src/core/desktop";
import type { BotContext } from "../../../../src/plugins/types";

type TerminalEvent = { data?: string; exit?: number; closes?: boolean; program?: string | null; returned?: TerminalState };
const started: { title: string; command?: string; spareCore?: boolean }[] = [];
const closed: number[] = [];
let send: (process: number, event: TerminalEvent) => void = () => {};

vi.mock("../../../../src/core/desktop", () => ({
  desktopError: (e: unknown) => e,
  desktop: {
    code: {
      startTerminal: async (options: { title: string; command?: string }) => started.push(options),
      closeTerminal: (process: number) => closed.push(process),
      resizeTerminal: () => {},
      writeTerminal: () => {},
      onTerminal: (handler: typeof send) => { send = handler; },
    },
  },
}));
vi.mock("../../../../src/core/storage", () => ({ readJson: (_key: string, fallback: unknown) => fallback, writeJson: () => {} }));
vi.mock("../../../../src/agents/helpers", () => ({
  helperNamed: async () => ({ user_id: 42 }),
  readyHelper: async () => 42,
  removeHelper: vi.fn(async () => {}),
}));
vi.mock("../../../../src/core/attention", () => ({ needsAnswer: vi.fn() }));
vi.mock("../../../../src/core/files", () => ({ openFile: () => {} }));
vi.mock("../../../../src/ui/contextMenu", () => ({ openContextMenu: () => {} }));
vi.mock("../../../../src/ui/clipboard", () => ({ copyToClipboard: () => {} }));
vi.mock("../../../../src/plugins/builtin/code/editor", () => ({ themeColors: () => ({}) }));
const settings: Record<string, unknown> = {};
vi.mock("../../../../src/plugins/builtin/code/storedSettings", () => ({ codeSetting: (key: string) => settings[key] }));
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

  it("leaves a processor core to the app unless that is turned off", async () => {
    const { openTerminal } = await load();
    await openTerminal(place, options, "Console", null);
    settings["terminal.spareCore"] = false;
    await openTerminal(place, options, "Console", null);
    delete settings["terminal.spareCore"];
    expect(started.map((s) => s.spareCore)).toEqual([true, false]);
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

describe("an agent that went quiet while the member was elsewhere", () => {
  it("is told of after an Enter or long work, not when coming and going only made it draw", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { ...document, hasFocus: () => false });
    try {
      const { openTerminal, processOfTerminal, typeInto } = await load();
      const { needsAnswer } = await import("../../../../src/core/attention");
      vi.mocked(needsAnswer).mockClear();
      const key = await openTerminal(place, options, "Console", null);
      const process = processOfTerminal(key)!;
      send(process, { program: "claude" });
      const draw = async (seconds: number) => {
        for (let i = 0; i <= seconds; i++) {
          send(process, { data: "." });
          await vi.advanceTimersByTimeAsync(1000);
        }
        await vi.advanceTimersByTimeAsync(3000);
      };
      await draw(3);
      expect(needsAnswer).not.toHaveBeenCalled();
      typeInto(key, "\r");
      await draw(3);
      expect(needsAnswer).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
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

describe("sub agent approval", () => {
  it.each(["approve", "deny", "fail", "close"])("answers before approval and tracks the outcome (%s)", async (outcome) => {
    const { openTerminal, closeTerminal, childTerminals } = await load();
    const { sessionTools, setCoderCheck } = await import("../../../../src/agents/sessionTools");
    const { desktop } = await import("../../../../src/core/desktop");
    const { removeHelper } = await import("../../../../src/agents/helpers");
    const terminal = { place, key: await openTerminal(place, options, "Console", null) };
    const context = { bot: { nickname: "Coder", id: 7 }, granted: (p: string) => p === "spawn" } as unknown as BotContext;
    const run = (name: string, agent = "Tests") => sessionTools.find((t) => t.name === name)!.run(context,
      { agent, role: "Tests", task: "Check this", cli: "codex", model: "", text: "Hello" }, terminal);
    setCoderCheck((id) => id === 42);
    let approve!: (id: number) => void;
    let reject!: (error: Error) => void;
    const approval = new Promise<number>((resolve, fail) => { approve = resolve; reject = fail; });
    const start = vi.spyOn(desktop!.code!, "startTerminal").mockReturnValueOnce(approval);
    expect(await run("agent_start")).toContain("waiting for approval");
    expect(await run("agent_status")).toContain("waiting for approval");
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(await run("agent_status", "")).toMatch(/^- Tests .*waiting for approval$/);
    await expect(run("agent_send")).rejects.toThrow(/waiting for approval.*Don't retry/);
    expect(await run("agent_start")).toContain("waiting for approval");
    expect(start).toHaveBeenCalledOnce();
    if (outcome === "close") closeTerminal(place, terminal.key);
    if (outcome === "deny") reject(new Error("Not run: you cancelled it."));
    else if (outcome === "fail") reject(new Error("No shell"));
    else approve(23);
    if (outcome === "close") {
      await vi.waitFor(() => expect(closed).toContain(23));
      expect(await run("agent_status")).toBe("No sub agents.");
    } else {
      const state = outcome === "approve" ? "started, working" : outcome === "deny" ? "denied" : "failed to start: No shell";
      await vi.waitFor(async () => expect(await run("agent_status")).toContain(state));
      expect(await run("agent_status", "")).toContain(state);
      if (outcome === "approve") closeTerminal(place, terminal.key);
    }
    expect(childTerminals(place, terminal.key)).toHaveLength(0);
    expect(removeHelper).toHaveBeenCalledWith(context, 42);
    start.mockRestore();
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
