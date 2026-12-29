// Terminals on the host from inside Flatpak (electron/hostTerminal.js): flatpak-spawn's arguments, the host's shells,
// and a program on a terminal of its own, run here in place of the host.
import { spawn as spawnNode } from "node:child_process";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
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

  it.skipIf(process.platform === "win32")("finds the host's programs, also in extra folders, without rustup's stand-ins", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mw-host-"));
    const program = (name: string, script: string) => {
      writeFileSync(path.join(dir, name), `#!/bin/sh\n${script}\n`);
      chmodSync(path.join(dir, name), 0o755);
      return path.join(dir, name);
    };
    program("rustup", '[ "$2" = mw-cargo ]');
    const cargo = program("mw-cargo", "");
    program("mw-analyzer", "");
    // What flatpak-spawn would run on the host runs here.
    const hosts = createHostTerminals({
      execFile: ((_file: string, args: string[], options: object, done: never) => execFile("sh", args.slice(args.indexOf("sh") + 1), options, done)) as never,
    });
    const there = await hosts.programs(["mw-cargo", "mw-analyzer", "mw-missing", cargo], dir);
    rmSync(dir, { recursive: true });
    expect(there?.found).toEqual({ "mw-cargo": cargo, [cargo]: cargo });
    expect(there?.path.endsWith(`:${dir}`)).toBe(true);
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
