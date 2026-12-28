// Terminals on the host from inside Flatpak (electron/hostTerminal.js): flatpak-spawn's arguments, the host's shells,
// and a program on a terminal of its own, run here in place of the host.
import { execFile as execFileNode, spawn as spawnNode } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHostTerminals, hostCommand, parseHostShells } from "../../electron/hostTerminal.js";

describe("host terminals", () => {
  it("runs a program on the host in its folder, with only the variables given", () => {
    expect(hostCommand("fish", ["-c", "make"], "/home/me/code", { TERM: "xterm-256color" })).toEqual([
      "--host", "--watch-bus", "--directory=/home/me/code", "--env=TERM=xterm-256color", "fish", "-c", "make",
    ]);
  });

  it("reads the host's login shell and the shells on its PATH", () => {
    expect(parseHostShells("login:/usr/bin/fish\nshell:bash\nshell:fish\nshell:bash\n")).toEqual({ login: "/usr/bin/fish", shells: ["bash", "fish"] });
    expect(parseHostShells("login:\nshell:sh\n")).toEqual({ login: null, shells: ["sh"] });
  });

  it("asks the host through flatpak-spawn, and gives null when the app may not", async () => {
    const asked: string[][] = [];
    const answering = (error: Error | null, stdout: string) => createHostTerminals({
      execFile: ((file: string, args: string[], _options: unknown, done: (e: Error | null, out: string) => void) => {
        asked.push([file, ...args]);
        done(error, stdout);
      }) as never,
    });
    expect(await answering(null, "login:/bin/bash\nshell:bash\nshell:zsh\n").shells(["bash", "zsh"])).toEqual({ login: "/bin/bash", shells: ["bash", "zsh"] });
    expect(asked[0].slice(0, 2)).toEqual(["flatpak-spawn", "--host"]);
    expect(asked[0].at(-1)).toContain("for s in bash zsh;");
    expect(await answering(new Error("Portal call failed"), "").shells(["bash"])).toBeNull();
  });

  it("gives the program a terminal of its own, sized and resizable, and reports its output and end", async () => {
    const started: string[][] = [];
    // The program runs here in place of the host: the terminal handling is the same.
    const hosts = createHostTerminals({
      spawn: ((file: string, args: string[], options: object) => {
        started.push([file, ...args]);
        return spawnNode("sh", ["-c", "read line; stty size; echo \"got $line\"; exit 3"], options);
      }) as never,
    });
    const terminal = hosts.terminal({ program: "bash", args: [], cwd: "/tmp", env: { TERM: "xterm-256color" }, cols: 100, rows: 30 });
    let output = "";
    terminal.onData((data) => (output += data));
    const ended = new Promise<object>((resolve) => terminal.onExit(resolve));
    terminal.resize(120, 40);
    terminal.write("hello\r");
    expect(await ended).toEqual({ exitCode: 3, signal: null });
    expect(output).toContain("40 120");
    expect(output).toContain("got hello");
    expect(started[0]).toEqual(["flatpak-spawn", "--host", "--watch-bus", "--directory=/tmp", "--env=TERM=xterm-256color", "bash"]);
  });

  it("hangs up the program when the terminal is closed", async () => {
    const hosts = createHostTerminals({ spawn: ((_file: string, _args: string[], options: object) => spawnNode("sleep", ["30"], options)) as never });
    const terminal = hosts.terminal({ program: "bash", args: [], cwd: "/tmp", env: {}, cols: 80, rows: 24 });
    const ended = new Promise<object>((resolve) => terminal.onExit(resolve));
    terminal.kill();
    expect(await ended).toEqual({ exitCode: 1, signal: "SIGHUP" });
  });
});

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe.skipIf(process.platform === "win32")("host programs", () => {
  // The scripts run here in place of the host: what follows flatpak-spawn's own options.
  const command = (args: string[]) => args.slice(args.findIndex((arg) => !arg.startsWith("--")));
  const hosts = createHostTerminals({
    execFile: ((_file: string, args: string[], options: object, done: never) => execFileNode(command(args)[0], command(args).slice(1), options, done)) as never,
    spawn: ((_file: string, args: string[], options: object) => spawnNode(command(args)[0], command(args).slice(1), options)) as never,
  });
  function folder(programs: Record<string, string>) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mw host "));
    dirs.push(dir);
    for (const [name, script] of Object.entries(programs)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`);
      chmodSync(path.join(dir, name), 0o700);
    }
    return dir;
  }

  it("finds programs on the host's PATH, in the folders given and by their file", async () => {
    const dir = folder({ "mw-tool": "", "other/mw-server": "" });
    const file = path.join(dir, "other/mw-server");
    expect(await hosts.programs(["mw-none", "mw-tool", file, "sh"], [dir])).toEqual({ "mw-tool": path.join(dir, "mw-tool"), [file]: file, sh: expect.stringMatching(/^\/.*\/sh$/) });
  });

  it("never runs a name as a command", async () => {
    const dir = folder({});
    expect(await hosts.programs([`$(touch "${dir}/made")`, `; touch "${dir}/made"`], [dir])).toEqual({});
    expect(await hosts.programs(["made"], [dir])).toEqual({});
  });

  it("passes over rustup's proxy for a rust-analyzer that isn't installed", async () => {
    const without = folder({ "rust-analyzer": "", rustup: "exit 1" });
    const withIt = folder({ "rust-analyzer": "", rustup: "exit 0" });
    const found = async (dir: string) => (await hosts.programs([path.join(dir, "rust-analyzer")], []))?.[path.join(dir, "rust-analyzer")];
    expect(await found(without)).toBeUndefined();
    expect(await found(withIt)).toBe(path.join(withIt, "rust-analyzer"));
  });

  it("runs a program with its arguments, those folders on its PATH, and pipes", async () => {
    const dir = folder({ "mw-main": 'read line; echo "$1 $line"; mw-helper', "mw-helper": "echo helped" });
    const child = hosts.start({ program: path.join(dir, "mw-main"), args: ["it's here"], cwd: "/", folders: [dir], stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    child.stdout!.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stdin!.end("hello\n");
    expect(await new Promise((resolve) => child.on("exit", resolve))).toBe(0);
    expect(output).toBe("it's here hello\nhelped\n");
  });

  it("gives null when the app may not ask", async () => {
    const closed = createHostTerminals({ execFile: ((_f: string, _a: string[], _o: object, done: (e: Error) => void) => done(new Error("Portal call failed"))) as never });
    expect(await closed.programs(["sh"])).toBeNull();
  });
});
