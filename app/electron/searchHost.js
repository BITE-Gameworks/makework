// Web search on this computer for search plugins (docs/ai.md, On one computer): SearXNG in a container, run by the AI
// Node's program (src/ainode/main.ts, `search`) while it is used. Which plugins have it on is kept here, out of the page's
// reach: in a Flatpak that is also the person's permission to run it outside the sandbox. No Electron imports, so tests
// can load this.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createNodeHost } from "./nodeHost.js";

const missing = "This build of the app can't run web search (run `npm run build:ainode`).";
// Less than a search waits for one way of searching (src/core/webSearch.ts).
const addressMs = 25_000;
// The program's environment once the person allowed containers outside a Flatpak's sandbox (src/ainode/engine.ts).
export const outsideEnv = { MAKEWORK_OUTSIDE: "1" };

/** What a Flatpak asks before containers run outside its sandbox. `what`: what would run, as the person knows it. */
export const outsideQuestion = (what) => ({
  message: `Allow ${what} to run on this computer, outside the sandbox?`, confirm: "Allow",
  detail: "MakeWork is installed as a Flatpak, which keeps it apart from this computer's programs. This needs Podman or Docker there: they run "
    + "SearXNG in a locked-down container that only this computer reaches. Turning it off takes this permission back.",
});

/**
 * `dir`: where its state is kept. `script`: the AI Node's program. `sandboxed`: whether the app runs in a Flatpak, which
 * `ask(event, question)` asks the person about. `onChange` hears every change of `status()`. It stops once nobody used it
 * for `unusedMs`, looked at every `lookMs`; a search waits `waitMs` for it to start.
 */
export function createSearchHost({ dir, script, sandboxed, ask, onChange, unusedMs = 15 * 60_000, lookMs = 60_000, waitMs = addressMs }) {
  const file = path.join(dir, "search.json");
  // `on`: the plugins that have it on. `kept`: those it was downloaded for, until the download is deleted.
  let saved = null;
  const load = async () => {
    const read = saved ? null : await readFile(file, "utf8").then((text) => JSON.parse(text)).catch(() => null);
    const ids = (list) => (Array.isArray(list) ? list.filter((id) => typeof id === "string") : []);
    return (saved ??= { on: ids(read?.on), kept: ids(read?.kept) });
  };
  let writing = Promise.resolve();
  const save = (next) => {
    saved = { ...saved, ...next };
    writing = writing.catch(() => {}).then(async () => {
      await mkdir(dir, { recursive: true });
      await writeFile(file, JSON.stringify(saved));
    });
    return writing;
  };

  const env = () => (sandboxed ? outsideEnv : {});
  const listeners = new Set();
  const changed = () => {
    onChange?.(state());
    for (const listener of [...listeners]) listener();
  };
  const host = createNodeHost({
    script, command: "search", ready: /Web search started/, missing,
    folder: async () => ({ dir, here: true }), env: async () => env(),
    onChange: ({ info }) => {
      const fresh = info?.version && saved ? saved.on.filter((id) => !saved.kept.includes(id)) : [];
      if (fresh.length) void save({ kept: [...saved.kept, ...fresh] });
      changed();
    },
  });

  // "resting": it isn't running, and the next search starts it. `error` then says why it ended, when it wasn't told to.
  function state() {
    const { running, starting, error, info } = host.status();
    const up = running || starting;
    const told = up ? info ?? {} : {};
    return {
      on: saved.on, kept: saved.kept,
      state: up ? told.state ?? "starting" : "resting",
      address: told.address ?? null, version: told.version ?? null, progress: told.progress ?? null,
      error: up ? told.error ?? null : error, problem: told.problem ?? null, get: told.get ?? [], command: told.command ?? null,
    };
  }

  let usedAt = 0;
  let looking = null;
  let stopping = null;
  function stop() {
    clearInterval(looking);
    looking = null;
    return (stopping ??= host.stop().finally(() => (stopping = null)));
  }
  const onItsWay = () => {
    const { state: now, progress } = state();
    return now === "getting" || now === "starting" || (!!progress && !progress.error);
  };
  // Starts it when it isn't up, and keeps it up for a while.
  async function use() {
    usedAt = Date.now();
    looking ??= setInterval(() => {
      // Nobody can use it before it is up, and a download may take longer than `unusedMs`.
      if (onItsWay()) usedAt = Date.now();
      else if (Date.now() - usedAt >= unusedMs) void stop();
    }, lookMs);
    looking.unref?.();
    await stopping;
    if (saved.on.length) await host.start();
  }
  async function useFor(plugin) {
    if (!(await load()).on.includes(plugin)) throw new Error("Web search on this computer is off.");
    await use();
  }

  const deleteDownload = async () => {
    await stop();
    await new Promise((resolve, reject) => {
      execFile(process.execPath, [script, "search", "--data", dir, "--remove"], { env: { ...process.env, ...env(), ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true },
        (error, _stdout, stderr) => (error ? reject(new Error(stderr.trim().split("\n").at(-1) || error.message)) : resolve()));
    });
    await save({ kept: [] });
    changed();
  };

  return {
    status: async () => {
      await load();
      return state();
    },

    /** Turns it on or off for a plugin, `name` as the person knows it. The person may say no: `on` stays without it then. */
    async setOn(event, plugin, name, on) {
      const had = (await load()).on.includes(plugin);
      if (on && !had && sandboxed && !(await ask(event, outsideQuestion(name)))) return state();
      if (on !== had) await save({ on: [...saved.on.filter((id) => id !== plugin), ...(on ? [plugin] : [])] });
      if (on) await use();
      else if (!saved.on.length) await stop();
      changed();
      return state();
    },

    /** Starts it ahead of a search. */
    start: useFor,

    /** Where it answers, once it does. Throws when that takes longer than a start: it is being downloaded, or can't run. */
    async address(plugin) {
      await useFor(plugin);
      const until = Date.now() + waitMs;
      for (;;) {
        const now = state();
        if (now.state === "ready" && now.address) return now.address;
        if (now.state === "getting") throw new Error("SearXNG is still being downloaded on this computer.");
        if (now.state === "failed" || now.state === "resting") throw new Error(now.error ?? now.problem ?? "SearXNG didn't start on this computer.");
        if (Date.now() >= until) throw new Error("SearXNG is still starting on this computer. Try again in a moment.");
        await new Promise((resolve) => {
          const go = () => {
            listeners.delete(go);
            clearTimeout(late);
            resolve();
          };
          const late = setTimeout(go, until - Date.now());
          listeners.add(go);
        });
      }
    },

    async update(plugin) {
      await useFor(plugin);
      host.tell({ search: "update" });
    },

    /** Tries again at once, after it failed. */
    async again(plugin) {
      await useFor(plugin);
      host.tell({ search: "again" });
    },

    /** Deletes the download, while no plugin has it on. */
    async remove(event) {
      if ((await load()).on.length) throw new Error("Turn it off first.");
      const question = { message: "Delete SearXNG from this computer, outside the sandbox?", detail: "It is downloaded again when you turn it on.", confirm: "Delete" };
      if (!sandboxed || await ask(event, question)) await deleteDownload();
    },

    /** The plugin is gone from this device: what was downloaded for it goes too. */
    async drop(event, plugin) {
      const { on, kept } = await load();
      if (!on.includes(plugin) && !kept.includes(plugin)) return;
      await save({ on: on.filter((id) => id !== plugin), kept: kept.filter((id) => id !== plugin) });
      if (saved.on.length || saved.kept.length) return changed();
      if (on.includes(plugin)) await deleteDownload();
      else await this.remove(event);
    },

    stop,
  };
}
