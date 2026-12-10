// The AI Node run by the desktop app itself (docs/ai.md, "Run AI on this computer"): the same program as the separate
// download, on the app's own Node.js (Electron as Node), while the app runs. It keeps its data where the separate one
// does, so both see the same models and llama.cpp.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { localAiNode } from "./aiNode.js";

const keptLines = 30;

/**
 * `script`: dist-ainode/makework-ai.mjs, outside the app's asar archive. `onChange` hears every change of state.
 */
export function createAiNodeHost({ script, onChange }) {
  let child = null;
  let state = { running: false, starting: false, error: null, external: false };
  const log = [];

  const set = (next) => {
    state = { ...state, ...next };
    onChange?.(status());
  };
  const status = () => ({ ...state, log: log.slice(-keptLines) });

  async function start() {
    if (child || state.starting) return status();
    set({ starting: true, error: null, external: false });
    // One started by hand (or by another copy of the app) already has the port.
    if (await localAiNode()) {
      set({ starting: false, external: true });
      return status();
    }
    if (!existsSync(script)) {
      set({ starting: false, error: "This build of the app has no AI Node (run `npm run build:ainode`)." });
      return status();
    }
    child = spawn(process.execPath, [script, "start"], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    const keep = (chunk) => {
      log.push(...String(chunk).split("\n").filter(Boolean));
      log.splice(0, Math.max(0, log.length - keptLines));
      if (state.starting && /Pairing code:/.test(String(chunk))) set({ starting: false, running: true });
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", (e) => set({ starting: false, running: false, error: e.message }));
    child.on("exit", (code) => {
      child = null;
      set({ starting: false, running: false, error: code ? log.slice(-2).join(" ") || `It stopped (${code}).` : null });
    });
    return status();
  }

  // Asked to stop, it stops the models it runs too; a kill would leave them running on Windows.
  function stop() {
    const running = child;
    if (!running) return Promise.resolve(status());
    return new Promise((resolve) => {
      const force = setTimeout(() => running.kill(), 5000);
      running.once("exit", () => {
        clearTimeout(force);
        resolve(status());
      });
      try {
        running.send("stop");
      } catch {
        running.kill();
      }
    });
  }

  return { start, stop, status };
}

/** Where the packaged app keeps the AI Node: unpacked beside app.asar, since Node.js can't run it from inside. */
export function aiNodeScript(appPath) {
  return path.join(appPath.replace(/app\.asar$/, "app.asar.unpacked"), "dist-ainode", "makework-ai.mjs");
}
