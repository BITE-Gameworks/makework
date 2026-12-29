// Terminals of code channels in the main process (electron/codeTools.js), with a fake pty and fake windows: a
// terminal popped out into a terminal window keeps running, its output follows it, and closing that window returns it
// to the page it came from (2026-10-30).
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { cmdArg, createCodeTools } from "../../electron/codeTools.js";

type Sent = [string, ...unknown[]];

// A window's page as the main process sees it: what was sent to it, and its end.
function page() {
  const sent: Sent[] = [];
  const ends: (() => void)[] = [];
  let destroyed = false;
  return {
    sent,
    send: (...message: Sent) => void sent.push(message),
    isDestroyed: () => destroyed,
    once: (event: string, handler: () => void) => void (event === "destroyed" && ends.push(handler)),
    destroy() {
      destroyed = true;
      ends.splice(0).forEach((end) => end());
    },
  };
}

// A pty module whose processes are driven by the test.
function fakePty() {
  const spawned: { args: string[]; data: (text: string) => void; exit: (code: number, signal?: number) => void; killed: boolean }[] = [];
  return {
    spawned,
    module: {
      spawn(_program: string, args: string[]) {
        const listeners = { data: [] as ((text: string) => void)[], exit: [] as ((e: { exitCode: number; signal?: number }) => void)[] };
        const proc = {
          args, killed: false,
          data: (text: string) => listeners.data.forEach((l) => l(text)),
          exit: (code: number, signal?: number) => listeners.exit.forEach((l) => l({ exitCode: code, signal })),
        };
        spawned.push(proc);
        return {
          onData: (l: (text: string) => void) => void listeners.data.push(l),
          onExit: (l: (e: { exitCode: number; signal?: number }) => void) => void listeners.exit.push(l),
          write() {},
          resize() {},
          kill() {
            proc.killed = true;
            proc.exit(1);
          },
        };
      },
    },
  };
}

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// `host`: as inside Flatpak, the host's shells (null: the app may not run programs there) and its terminals.
function tools(host: { shells: { login: string | null; shells: string[] } | null } | null = null) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mw-code-"));
  dirs.push(dir);
  const pty = fakePty();
  const onHost: { program: string; args: string[]; cwd: string; env: Record<string, string> }[] = [];
  const hostTerminals = host && {
    shells: async () => host.shells,
    terminal(options: { program: string; args: string[]; cwd: string; env: Record<string, string> }) {
      onHost.push(options);
      return pty.module.spawn(options.program, options.args);
    },
  };
  const code = createCodeTools({ baseDir: dir, serversDir: dir, findContent: () => null, spawn: () => null, loadPty: async () => pty.module, host: hostTerminals });
  return { code, pty, onHost };
}

const options = { workspaceId: "w1", channelId: 5, title: "Terminal", cols: 80, rows: 24 };

it("offers installed shells for workspace consoles", async () => {
  const { code } = tools();
  const shells = await code.terminalShells();
  expect(shells).toContain(process.platform === "win32" ? "cmd" : "sh");
  expect(new Set(shells).size).toBe(shells.length);
  expect(await code.terminalsSandboxed()).toBe(false);
});

describe("terminals inside Flatpak", () => {
  it("run on the host, with its shells and its user's login shell by default", async () => {
    const { code, pty, onHost } = tools({ shells: { login: "/usr/bin/fish", shells: ["bash", "fish"] } });
    expect(await code.terminalShells()).toEqual(["bash", "fish"]);
    await code.startTerminal(page(), options);
    await code.startTerminal(page(), { ...options, shell: "bash", command: "make" });
    expect(onHost.map((t) => [t.program, ...t.args])).toEqual([["/usr/bin/fish"], ["bash", "-c", "make"]]);
    // The host keeps its own environment: only the terminal's variables go along.
    expect(onHost[0].env).toEqual({ TERM: "xterm-256color", COLORTERM: "truecolor", MAKEWORK_TERMINAL: expect.any(String) });
    expect(pty.spawned).toHaveLength(2);
    expect(await code.terminalsSandboxed()).toBe(false);
  });

  it("stay in the sandbox when the app may not run programs on the host", async () => {
    const { code, pty, onHost } = tools({ shells: null });
    await code.startTerminal(page(), options);
    expect(onHost).toHaveLength(0);
    expect(pty.spawned).toHaveLength(1);
    expect(await code.terminalsSandboxed()).toBe(true);
  });
});

describe("language servers inside Flatpak", () => {
  const page = { id: 1, send: () => {}, isDestroyed: () => false, once: () => {} };
  function onHost(found: Record<string, string> | null) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mw-lsp-host-"));
    dirs.push(dir);
    const started: string[][] = [];
    const spawn = (file: string, args: string[]) => {
      started.push([file, ...args]);
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: new EventEmitter() });
      setTimeout(() => child.emit("exit", 0));
      return child;
    };
    const host = { shells: async () => null, terminal: () => null, programs: async () => (found ? { path: "/usr/bin:/home/me/go/bin", found } : null) };
    return { started, code: createCodeTools({ baseDir: dir, serversDir: dir, findContent: () => null, spawn, loadPty: async () => null, host }) };
  }

  it("install with the host's tools", async () => {
    const { code, started } = onHost({ npm: "/usr/bin/npm" });
    await code.installServer("shell");
    expect(started[0].slice(0, 2)).toEqual(["flatpak-spawn", "--host"]);
    expect(started[0]).toContain("--env=PATH=/usr/bin:/home/me/go/bin");
    expect(started[0]).toEqual(expect.arrayContaining(["/usr/bin/npm", "install", "bash-language-server"]));
  });

  it("start on the host when it has them", async () => {
    const { code, started } = onHost({ clangd: "/usr/bin/clangd" });
    expect(await code.startServer(page, "c", "w1", 5, undefined, async () => {})).toMatchObject({ ok: true, command: "/usr/bin/clangd" });
    expect(started[0][0]).toBe("flatpak-spawn");
    expect(started[0].at(-1)).toBe("/usr/bin/clangd");
  });
});

describe("where a terminal starts", () => {
  const folder = () => {
    const made = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-folder-")));
    dirs.push(made);
    return made;
  };
  const bytes = new Uint8Array([1]);

  it("is the project's folder for a channel imported from one, and the run folder otherwise", async () => {
    const { code, onHost } = tools({ shells: { login: "/bin/bash", shells: ["bash"] } });
    const { folder: runFolder } = await code.sync("w1", 5, []);
    const project = folder();
    await code.startTerminal(page(), { ...options, folder: project, project: "game" });
    await code.startTerminal(page(), options);
    expect(onHost.map((t) => t.cwd)).toEqual([project, runFolder]);
  });

  it("keeps the project when the terminal moves and when it runs again", async () => {
    const { code } = tools();
    const id = await code.startTerminal(page(), { ...options, folder: folder(), project: "game" });
    expect(code.adoptTerminal(page(), id).project).toBe("game");
    await code.restartTerminal(id, async (again) => { expect(again.project).toBe("game"); });
    expect(code.adoptTerminal(page(), await code.startTerminal(page(), options)).project).toBeNull();
  });

  it("gets pasted pictures as files in a workspace's console, never in a project", async () => {
    const { code } = tools();
    const [workspace, project] = [folder(), folder()];
    const inConsole = await code.startTerminal(page(), { ...options, folder: workspace });
    const inProject = await code.startTerminal(page(), { ...options, folder: project, project: "game" });
    const saved = await code.saveTempFile(inConsole, "pasted-1.png", bytes);
    expect(existsSync(path.join(workspace, saved!))).toBe(true);
    expect(await code.saveTempFile(inProject, "pasted-1.png", bytes)).toBeNull();
    expect(existsSync(path.join(project, ".makework"))).toBe(false);
  });
});

describe("terminals that move between windows", () => {
  it("sends the output to the terminal window that took the terminal, and returns it when that window closes", async () => {
    const { code, pty } = tools();
    const origin = page();
    const id = await code.startTerminal(origin, options);
    pty.spawned[0].data("before ");

    const away = page();
    const taken = code.adoptTerminal(away, id);
    expect(taken).toMatchObject({ workspaceId: "w1", channelId: 5, title: "Terminal", running: true, backlog: "before " });
    pty.spawned[0].data("while away");
    expect(away.sent).toContainEqual(["term:data", id, "while away"]);
    expect(origin.sent.filter(([channel]) => channel === "term:data")).toEqual([["term:data", id, "before "]]);

    away.destroy();
    expect(pty.spawned[0].killed).toBe(false);
    expect(origin.sent).toContainEqual(["term:returned", id, expect.objectContaining({ backlog: "before while away", running: true })]);
    pty.spawned[0].data("back");
    expect(origin.sent).toContainEqual(["term:data", id, "back"]);
  });

  it("keeps a popped-out terminal running when its origin goes, and ends it when its window closes then", async () => {
    const { code, pty } = tools();
    const origin = page();
    const id = await code.startTerminal(origin, options);
    const away = page();
    code.adoptTerminal(away, id);

    origin.destroy();
    expect(pty.spawned[0].killed).toBe(false);
    away.destroy();
    expect(pty.spawned[0].killed).toBe(true);
    expect(() => code.adoptTerminal(page(), id)).toThrow("That terminal has ended.");
  });

  it("ends a terminal with the page that started it", async () => {
    const { code, pty } = tools();
    const origin = page();
    await code.startTerminal(origin, options);
    origin.destroy();
    expect(pty.spawned[0].killed).toBe(true);
  });

  it("keeps only the last 256 KB of output for a page taking the terminal over", async () => {
    const { code, pty } = tools();
    const id = await code.startTerminal(page(), options);
    pty.spawned[0].data("x".repeat(300 * 1024));
    pty.spawned[0].data("end");
    const { backlog } = code.adoptTerminal(page(), id);
    expect(backlog).toHaveLength(256 * 1024);
    expect(backlog.endsWith("end")).toBe(true);
  });

  it("runs a Run again under the same terminal, and reports a stop as an exit", async () => {
    const { code, pty } = tools();
    const origin = page();
    const id = await code.startTerminal(origin, { ...options, command: "npm test" });
    code.killTerminal(id);
    expect(origin.sent).toContainEqual(["term:exit", id, 1, false]);

    await expect(code.restartTerminal(id, async () => { throw new Error("Cancelled"); })).rejects.toThrow("Cancelled");
    expect(pty.spawned).toHaveLength(1);
    await code.restartTerminal(id, async (options) => { expect(options.command).toBe("npm test"); });
    expect(pty.spawned).toHaveLength(2);
    expect(pty.spawned[1].args.at(-1)).toBe("npm test");
    pty.spawned[1].data("again");
    expect(origin.sent).toContainEqual(["term:data", id, "again"]);
    expect(code.adoptTerminal(page(), id)).toMatchObject({ running: true, backlog: "again" });
  });
});

describe("a terminal whose program ended", () => {
  // Starts a terminal, sends it `input`, and ends its program; returns whether its page is told to close it.
  async function closesAfter(input: string[], code: number, { signal, command }: { signal?: number; command?: string } = {}) {
    const { code: codeTools, pty } = tools();
    const origin = page();
    const id = await codeTools.startTerminal(origin, { ...options, command });
    for (const data of input) codeTools.writeTerminal(id, data);
    pty.spawned[0].exit(code, signal);
    const [, , exitCode, closes] = origin.sent.find(([channel, sentId]) => channel === "term:exit" && sentId === id)!;
    expect(exitCode).toBe(code);
    return closes;
  }

  it("closes when its shell was left, also after a command that failed", async () => {
    expect(await closesAfter(["exit", "\r"], 0)).toBe(true);
    expect(await closesAfter(["nope\r", "exit\r"], 127)).toBe(true);
    expect(await closesAfter(["\x03", "\x04"], 130)).toBe(true);
  });

  it("stays when the shell failed before it was used, or was killed, and after a Run", async () => {
    const answer = "\x1b[?1;2c";
    expect(await closesAfter([], 127)).toBe(false);
    expect(await closesAfter([answer], 1)).toBe(false);
    expect(await closesAfter(["ls\r"], 0, { signal: 9 })).toBe(false);
    expect(await closesAfter(["y\r"], 0, { command: "npm test" })).toBe(false);
  });

  it("tells the terminal window and the page it came from, while that is there", async () => {
    const { code, pty } = tools();
    const [origin, away, lonelyOrigin, lonelyAway] = [page(), page(), page(), page()];
    const id = await code.startTerminal(origin, options);
    code.adoptTerminal(away, id);
    pty.spawned[0].exit(0);
    expect(away.sent).toContainEqual(["term:exit", id, 0, true]);
    expect(origin.sent).toContainEqual(["term:exit", id, 0, true]);

    const lonely = await code.startTerminal(lonelyOrigin, options);
    code.adoptTerminal(lonelyAway, lonely);
    lonelyOrigin.destroy();
    pty.spawned[1].exit(0);
    expect(lonelyAway.sent).toContainEqual(["term:exit", lonely, 0, true]);
    expect(lonelyOrigin.sent).toEqual([]);
  });

  it("tells only the terminal window when a popped-out Run ends", async () => {
    const { code, pty } = tools();
    const [origin, away] = [page(), page()];
    const id = await code.startTerminal(origin, { ...options, command: "npm test" });
    code.adoptTerminal(away, id);
    pty.spawned[0].exit(1);
    expect(away.sent).toContainEqual(["term:exit", id, 1, false]);
    expect(origin.sent).toEqual([]);
  });
});

describe("cmdArg", () => {
  it("quotes what cmd.exe would split or read as its own", () => {
    expect(cmdArg("install")).toBe("install");
    expect(cmdArg("C:\\Users\\John Smith\\AppData")).toBe('"C:\\Users\\John Smith\\AppData"');
    expect(cmdArg("a&b")).toBe('"a&b"');
    expect(cmdArg("")).toBe('""');
    expect(() => cmdArg("50%")).toThrow();
  });
});

// Find in files reads the run folder in the main process instead of every file's content in the page.
describe("find in files", () => {
  function searchable() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mw-code-"));
    dirs.push(dir);
    const binary = path.join(dir, "content.bin");
    writeFileSync(binary, Buffer.concat([Buffer.from("needle"), Buffer.from([0])]));
    const code = createCodeTools({ baseDir: path.join(dir, "code"), serversDir: dir, findContent: async (hash: string) => (hash === "bin" ? binary : null), spawn: () => null, loadPty: async () => null });
    return code;
  }

  it("searches the channel's files in the run folder, ignoring case, and skips binary files", async () => {
    const code = searchable();
    const { folder } = await code.sync("w1", 5, [
      { path: ["src", "main.ts"], text: "\uFEFFconst Needle = 1;\nneedle();\n" },
      { path: ["data.bin"], hash: "bin" },
      { path: ["notes.md"], text: "nothing here" },
    ]);
    // Build output: in the folder, but not one of the channel's files.
    writeFileSync(path.join(folder, "build.js"), "needle");
    expect(await code.search("w1", 5, "NEEDLE")).toEqual([
      { path: ["src", "main.ts"], offset: 6, length: 6, line: 1, before: "const ", match: "Needle", after: " = 1;" },
      { path: ["src", "main.ts"], offset: 18, length: 6, line: 2, before: "", match: "needle", after: "();" },
    ]);
    expect(await code.search("w2", 5, "needle")).toEqual([]);
  });

  it("ends an older search of the same folder", async () => {
    const code = searchable();
    await code.sync("w1", 5, [{ path: ["a.txt"], text: "needle" }]);
    const older = code.search("w1", 5, "need");
    const newer = code.search("w1", 5, "needle");
    expect(await older).toBeNull();
    expect(await newer).toHaveLength(1);
  });
});
