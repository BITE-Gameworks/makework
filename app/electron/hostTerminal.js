// Terminals on the computer itself when the app runs in Flatpak (docs/desktop.md, Linux; decision 0092). The sandbox
// has only its runtime's bash and sh, so consoles, code terminals and Runs start on the host through flatpak-spawn,
// which needs the app's `--talk-name=org.freedesktop.Flatpak` permission.
import { execFile as execFileNode, spawn as spawnNode } from "node:child_process";
import { closeSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import tty from "node:tty";

const require = createRequire(import.meta.url);

// How long the output may still drain after the program ended, before the terminal reports its end anyway.
const drainMs = 1000;

// flatpak-spawn's arguments to run a program on the host in `cwd`. The host program gets the host's own environment
// with `env` added; the sandbox's PATH and the rest stay behind. `--watch-bus` ends it if the app goes.
export function hostCommand(program, args, cwd, env = {}) {
  return ["--host", "--watch-bus", `--directory=${cwd}`, ...Object.entries(env).map(([key, value]) => `--env=${key}=${value}`), program, ...args];
}

// The host's answer to `shellsScript`: its user's login shell and the shells on its PATH.
export function parseHostShells(output) {
  const lines = String(output).split("\n").map((line) => line.trim());
  const login = lines.find((line) => line.startsWith("login:"))?.slice("login:".length) ?? "";
  const shells = lines.filter((line) => line.startsWith("shell:")).map((line) => line.slice("shell:".length)).filter(Boolean);
  return { login: login || null, shells: [...new Set(shells)] };
}

// Names are from a fixed list, never from a page. It ends with success, whatever the last shell's check found, so a
// failure means the host couldn't be asked.
const shellsScript = (names) =>
  `printf 'login:%s\\n' "$(getent passwd "$(id -un)" | cut -d: -f7)"; for s in ${names.join(" ")}; do command -v "$s" >/dev/null 2>&1 && echo "shell:$s"; done; exit 0`;

// Where the host has each program in `names` (or path), looked up on `path` after its own PATH, and that whole PATH.
// rustup's stand-ins for tools it hasn't installed don't count.
const findScript = `PATH="$PATH:$1"; shift; echo "path:$PATH"
for s in "$@"; do
  f=$(command -v -- "$s") || continue
  r="$(dirname -- "$f")/rustup"
  if [ -x "$r" ] && [ "$f" != "$r" ] && ! "$r" which "$(basename -- "$f")" >/dev/null 2>&1; then continue; fi
  printf 'found:%s\\t%s\\n' "$s" "$f"
done; exit 0`;

export function parseHostPrograms(output) {
  const lines = String(output).split("\n");
  const found = lines.filter((line) => line.startsWith("found:")).map((line) => line.slice("found:".length).split("\t"));
  return { path: lines.find((line) => line.startsWith("path:"))?.slice("path:".length) ?? "", found: Object.fromEntries(found) };
}

export function createHostTerminals({ spawn = spawnNode, execFile = execFileNode, loadNative } = {}) {
  // node-pty's own binding: `open` gives a terminal without starting a program on it.
  const native = () => (loadNative ?? (() => require(`@lydell/node-pty-${process.platform}-${process.arch}/pty.node`)))();

  return {
    // The host's shells and its user's login shell; null when the app may not run programs on the host (the
    // permission was taken away with `flatpak override`).
    shells(names) {
      return new Promise((resolve) => {
        execFile("flatpak-spawn", hostCommand("sh", ["-c", shellsScript(names)], os.homedir()), { timeout: 10_000 },
          (error, stdout) => resolve(error ? null : parseHostShells(stdout)));
      });
    },

    // Null when the app may not run programs on the host.
    programs(names, extraPath = "") {
      return new Promise((resolve) => {
        execFile("flatpak-spawn", hostCommand("sh", ["-c", findScript, "sh", extraPath, ...names], os.homedir()), { timeout: 20_000 },
          (error, stdout) => resolve(error ? null : parseHostPrograms(stdout)));
      });
    },

    // A program on the host in a terminal, with what codeTools uses of a node-pty terminal. The program gets a terminal
    // that nothing in the sandbox has taken as its controlling terminal, so the host makes it the program's: on node-pty's
    // own terminal it would have none, and with that no job control, no Ctrl+C and no /dev/tty (sudo's prompt).
    terminal({ program, args, cwd, env, cols, rows }) {
      const binding = native();
      const { master, slave } = binding.open(cols, rows);
      let child;
      try {
        // A new session: flatpak-spawn must not take the terminal as its own either.
        child = spawn("flatpak-spawn", hostCommand(program, args, cwd, env), { stdio: [slave, slave, slave], detached: true });
      } finally {
        closeSync(slave);
      }
      const socket = new tty.ReadStream(master);
      socket.setEncoding("utf8");
      const outputs = [];
      const exits = [];
      let exitCode = null;
      let exitSignal = null;
      let drained = false;
      let ended = false;
      const end = () => {
        if (ended || exitCode === null || !drained) return;
        ended = true;
        socket.destroy();
        exits.forEach((listener) => listener({ exitCode, signal: exitSignal }));
      };
      socket.on("data", (data) => outputs.forEach((listener) => listener(data)));
      // Reading fails with EIO once the program's side of the terminal is closed: its output is all read.
      socket.on("error", () => {});
      socket.on("close", () => {
        drained = true;
        end();
      });
      const finish = (code, signal = null) => {
        if (exitCode !== null) return;
        exitCode = code;
        exitSignal = signal;
        setTimeout(() => {
          drained = true;
          end();
        }, drainMs);
        end();
      };
      child.on("exit", (code, signal) => finish(code ?? 1, signal));
      child.on("error", (error) => {
        outputs.forEach((listener) => listener(`${error.message}\r\n`));
        finish(1);
      });
      return {
        onData: (listener) => void outputs.push(listener),
        onExit: (listener) => void exits.push(listener),
        write: (data) => {
          if (!ended) socket.write(data);
        },
        resize: (newCols, newRows) => {
          if (!ended) binding.resize(master, newCols, newRows);
        },
        // flatpak-spawn passes the hangup on to the host program, as closing a terminal does.
        kill: (signal = "SIGHUP") => {
          if (child.exitCode === null && child.signalCode === null) child.kill(signal);
        },
      };
    },
  };
}
