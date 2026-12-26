// The nodes run by the desktop app itself: an AI Node (docs/ai.md, "Run AI on this computer"), a workspace node
// (docs/nodes.md, From the desktop app) and web search alone (searchHost.js). Each is the same program as the separate
// download, on the app's own Node.js (Electron as Node), while the app runs. The nodes' data is where nodeFolders.js says;
// when that is on a drive that isn't connected, the node waits for it.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const keptLines = 30;
const lookEveryMs = 3000;

/**
 * `script`: the node's program, outside the app's asar archive, and the `command` it is started with. `ready`: what it
 * prints once it is up. `elsewhere()`: whether one the app didn't start runs already. `folder()`: its data folder and
 * whether it is there. `args(dir)` and `env()`: more to start it with. `onChange` hears every change of state.
 */
export function createNodeHost({ script, command = "start", ready, missing, elsewhere = async () => false, folder, args = async () => [], env = async () => ({}), onChange }) {
  let child = null;
  let wanted = false;
  let waiting = null;
  let state = { running: false, starting: false, error: null, external: false, unreachable: false, info: null };
  const log = [];

  const set = (next) => {
    state = { ...state, ...next };
    onChange?.(status());
  };
  const status = () => ({ ...state, log: log.slice(-keptLines) });

  // Looks for the drive until it is back, then starts.
  function waitForDrive() {
    if (!state.unreachable) set({ starting: false, running: false, error: null, unreachable: true });
    waiting ??= setInterval(async () => {
      if (!(await folder()).here || !waiting) return;
      stopWaiting();
      if (wanted) void start();
    }, lookEveryMs);
  }
  function stopWaiting() {
    clearInterval(waiting);
    waiting = null;
    if (state.unreachable) set({ unreachable: false });
  }

  async function start() {
    wanted = true;
    if (child || state.starting || waiting) return status();
    set({ starting: true, error: null, external: false, info: null });
    // One started by hand (or by another copy of the app) already has the port.
    if (await elsewhere()) {
      set({ starting: false, external: true });
      return status();
    }
    if (!existsSync(script)) {
      set({ starting: false, error: missing });
      return status();
    }
    const { dir, here } = await folder();
    if (!here) {
      waitForDrive();
      return status();
    }
    const more = await args(dir);
    const own = await env();
    if (!wanted) {
      set({ starting: false });
      return status();
    }
    const started = child = spawn(process.execPath, [script, command, "--data", dir, ...more], {
      env: { ...process.env, ...own, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    const keep = (chunk) => {
      log.push(...String(chunk).split("\n").filter(Boolean));
      log.splice(0, Math.max(0, log.length - keptLines));
      if (state.starting && ready.test(String(chunk))) set({ starting: false, running: true });
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    // What the node tells the app about itself; `unreachable` while its drive is away and it waits for it.
    child.on("message", ({ unreachable, ...info }) => {
      set({ ...(typeof unreachable === "boolean" ? { unreachable } : {}), info: { ...state.info, ...info } });
    });
    child.on("error", (e) => {
      if (child === started) child = null;
      set({ starting: false, running: false, error: e.message });
    });
    child.on("exit", async (code) => {
      child = null;
      const gone = wanted && !(await folder()).here;
      if (gone) return waitForDrive();
      if (child) return;
      set({ starting: false, running: false, unreachable: false, error: code ? log.slice(-2).join(" ") || `It stopped (${code}).` : null });
    });
    return status();
  }

  // Asked to stop, it stops the programs it runs too; a kill would leave them running on Windows.
  function stop() {
    wanted = false;
    stopWaiting();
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

  // Tells the running program something of its own. It takes "stop" itself.
  const tell = (message) => void child?.send(message, () => {});

  return { start, stop, status, tell, wanted: () => wanted };
}

export function createAiNodeHost(options) {
  // Undefined: the setting kept with its data, from its command or an older app.
  let lan;
  const host = createNodeHost({ ...options, args: async () => lan === undefined ? [] : [lan ? "--lan" : "--no-lan"] });
  // A new listener must wait for the old one to release the port.
  let queue = Promise.resolve();
  function setHosting(on, network) {
    queue = queue.catch(() => {}).then(async () => {
      if (!on) return host.stop();
      if (network !== lan && host.wanted() && !host.status().external) await host.stop();
      lan = network;
      return host.start();
    });
    return queue;
  }
  return { ...host, setHosting };
}

/** Where the packaged app keeps a node's program: unpacked beside app.asar, since Node.js can't run it from inside. */
export function nodeScript(appPath, ...file) {
  return path.join(appPath.replace(/app\.asar$/, "app.asar.unpacked"), ...file);
}
