// `npm run test:perf`: builds the app, runs it in a throwaway profile (offline, the Explore workspace) and measures
// start time, channel switching, RAM, VRAM, CPU and the JavaScript heap; the report goes to app/perf (report.mjs).
// One report per commit, labelled with its version tag when it has one; a run with uncommitted changes writes the
// development report instead. Options: --no-build (use the dist/ there is), --rounds=N (rounds through every channel,
// 5), --out=<folder>.
// RAM and CPU are read from /proc (Linux), VRAM from nvidia-smi when there is one; elsewhere those stay empty.
// Keep the window in front while it runs: a window the system doesn't draw gets no frames, and the shown-window
// numbers are then marked `drawn: false`.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";
import { isMain } from "../isMain.mjs";
import { reportName, saveReport, versionTag } from "./report.mjs";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- The page, over the Chrome DevTools Protocol ---

async function connect(port) {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.url.startsWith("app://"));
      if (page) return openSocket(page.webSocketDebuggerUrl);
    } catch { /* not listening yet */ }
    await sleep(250);
  }
  throw new Error("The app's page never came up.");
}

async function openSocket(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "Page script failed");
    return r.result.value;
  };
  return { send, evaluate, close: () => ws.close() };
}

async function waitFor(page, expression, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await page.evaluate(expression).catch(() => false)) return Date.now() - start;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${expression}`);
}

const clickText = (text) => `(() => {
  const el = [...document.querySelectorAll("a,button,li")].find((e) => e.textContent.trim() === ${JSON.stringify(text)});
  el?.click();
  return !!el;
})()`;

// --- The app's processes (Linux /proc) ---

function processTree(root) {
  const pids = [root];
  for (let i = 0; i < pids.length; i++) {
    const children = spawnSync("pgrep", ["-P", String(pids[i])], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    pids.push(...children.map(Number));
  }
  return pids;
}

const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

function kindOf(pid) {
  // Chromium rewrites its children's command lines with spaces between the arguments.
  const args = read(`/proc/${pid}/cmdline`).split(/[\0 ]/);
  const type = args.find((a) => a.startsWith("--type="))?.slice(7);
  return type ?? "main";
}

// PSS in MB by process kind: shared pages are split between the processes that share them, so the sum is fair.
function memory(root) {
  if (process.platform !== "linux") return null;
  const by = {};
  let total = 0;
  for (const pid of processTree(root)) {
    const kb = Number(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0);
    const kind = kindOf(pid);
    by[kind] = (by[kind] ?? 0) + kb / 1024;
    total += kb / 1024;
  }
  return { total: Math.round(total), by };
}

function cpuTicks(root) {
  const ticks = new Map();
  for (const pid of processTree(root)) {
    const fields = read(`/proc/${pid}/stat`).split(") ")[1]?.split(" ");
    if (fields) ticks.set(pid, Number(fields[11]) + Number(fields[12]));
  }
  return ticks;
}

// CPU of the whole app over `ms`, in percent of one core.
async function cpu(root, ms) {
  if (process.platform !== "linux") return null;
  const hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
  const before = cpuTicks(root);
  await sleep(ms);
  let used = 0;
  for (const [pid, t] of cpuTicks(root)) used += t - (before.get(pid) ?? t);
  return Math.round((used / hz / (ms / 1000)) * 1000) / 10;
}

function vram(root) {
  const gpu = processTree(root).find((pid) => kindOf(pid) === "gpu-process");
  if (!gpu) return null;
  const out = spawnSync("nvidia-smi", ["-q", "-d", "PIDS"], { encoding: "utf8" });
  if (out.status !== 0) return null;
  let pid = 0;
  for (const line of out.stdout.split("\n")) {
    const p = /Process ID\s*:\s*(\d+)/.exec(line);
    if (p) pid = Number(p[1]);
    const m = /Used GPU Memory\s*:\s*(\d+)/.exec(line);
    if (m && pid === gpu) return Number(m[1]);
  }
  return null;
}

function machine() {
  const gpu = spawnSync("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"], { encoding: "utf8" });
  return {
    platform: `${process.platform} ${os.release()}`,
    cpu: os.cpus()[0]?.model ?? "",
    cores: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 2 ** 30),
    gpu: gpu.status === 0 ? gpu.stdout.trim() : null,
    session: process.env.XDG_SESSION_TYPE ?? null,
  };
}

// --- One run ---

async function frames(page) {
  return page.evaluate(`new Promise((resolve) => {
    let n = 0;
    const start = performance.now();
    const step = () => { n++; if (performance.now() - start < 1000) requestAnimationFrame(step); };
    requestAnimationFrame(step);
    setTimeout(() => resolve(n), 1200);
  })`);
}

async function heapAfterGc(page) {
  await page.send("HeapProfiler.collectGarbage");
  await page.send("HeapProfiler.collectGarbage");
  return (await page.send("Runtime.getHeapUsage")).usedSize / 2 ** 20;
}

// Opens a channel and waits until its view has no loading placeholders left.
async function openChannel(page, name) {
  const start = Date.now();
  if (!(await page.evaluate(clickText(name)))) return null;
  await waitFor(page, `(() => {
    const shown = document.querySelector(".kept-view:not(.hidden)");
    return !!shown && !shown.querySelector(".skeleton");
  })()`, 15_000).catch(() => {});
  return Date.now() - start;
}

async function detachedViews(page) {
  try {
    const { detachedNodes } = await page.send("DOM.getDetachedDomNodes");
    return detachedNodes.filter((n) => /kept-view/.test(n.treeNode?.attributes?.join(" ") ?? "")).length;
  } catch {
    return null;
  }
}

const slope = (values) => {
  const n = values.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = values.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  values.forEach((v, i) => {
    num += (i - mx) * (v - my);
    den += (i - mx) ** 2;
  });
  return num / den;
};

function startApp(dir, port, extra = []) {
  const args = [appDir, ...(process.platform === "linux" ? ["--no-sandbox"] : []), `--user-data-dir=${dir}/profile`,
    `--remote-debugging-port=${port}`, "--mute-audio", ...extra];
  const env = { ...process.env, HOME: `${dir}/home` };
  delete env.MAKEWORK_DEV_URL;
  return spawn(electron, args, { stdio: "ignore", env });
}

export async function measure({ rounds = 5, log = console.log } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "makework-perf-"));
  mkdirSync(`${dir}/home`);
  const port = 9400 + Math.floor(Math.random() * 500);
  const warnings = [];
  const m = {};
  const started = Date.now();
  let child = startApp(dir, port);
  // main.js asks to start again through XWayland (exit code 75) when its graphics settings need it.
  child.on("exit", (code) => {
    if (code === 75) child = startApp(dir, port, ["--ozone-platform=x11"]);
  });
  let page;
  try {
    page = await connect(port);
    await page.send("HeapProfiler.enable");
    await page.send("DOM.enable");
    await waitFor(page, `[...document.querySelectorAll("a,button")].some((e) => /use MakeWork offline/.test(e.textContent))`, 60_000);
    m.startupMs = Date.now() - started;
    log(`started in ${m.startupMs} ms`);

    await page.evaluate(clickText("Skip, use MakeWork offline"));
    await waitFor(page, clickText("Make it").replace("el?.click();", ""), 30_000);
    await sleep(4000);
    m.ramStartMB = memory(child.pid)?.total ?? null;

    await page.evaluate(clickText("Make it"));
    await waitFor(page, `document.querySelectorAll(".channel-row").length > 5`, 60_000);
    const channels = await page.evaluate(`[...document.querySelectorAll(".channel-row")].map((r) => r.textContent.trim()).filter(Boolean)`);
    log(`${channels.length} channels`);

    const drawnFrames = await frames(page);
    const drawn = drawnFrames > 10;
    if (!drawn) warnings.push("The window got no frames (behind other windows?): shown-window numbers are not reliable.");

    const switches = [];
    const heaps = [];
    for (let round = 0; round < rounds; round++) {
      for (const name of channels) {
        const ms = await openChannel(page, name);
        if (ms !== null && round > 0) switches.push(ms);
        await sleep(200);
      }
      heaps.push(await heapAfterGc(page));
      log(`round ${round + 1}: heap ${heaps.at(-1).toFixed(1)} MB`);
    }
    m.channelSwitchMs = switches.length ? Math.round(switches.reduce((s, v) => s + v, 0) / switches.length) : null;
    m.heapMB = Math.round(heaps.at(-1) * 10) / 10;
    // The first round fills caches; growth is what the later rounds keep adding.
    m.heapGrowthKBPerRound = Math.round(slope(heaps.slice(1)) * 1024);
    m.detachedViews = await detachedViews(page);

    await openChannel(page, channels[0]);
    await sleep(5000);
    const workspace = memory(child.pid);
    m.ramWorkspaceMB = workspace?.total ?? null;
    m.mainMB = workspace ? Math.round(workspace.by.main ?? 0) : null;
    m.rendererMB = workspace ? Math.round(workspace.by.renderer ?? 0) : null;
    m.gpuProcessMB = workspace ? Math.round(workspace.by["gpu-process"] ?? 0) : null;
    m.vramMB = drawn ? vram(child.pid) : null;
    m.cpuVisiblePct = drawn ? await cpu(child.pid, 20_000) : null;

    await page.evaluate("window.makeworkDesktop.close(), true");
    await sleep(10_000);
    m.cpuHiddenPct = await cpu(child.pid, 20_000);
    m.ramHiddenMB = memory(child.pid)?.total ?? null;
    return { metrics: m, drawn, warnings, window: await page.evaluate("({ width: innerWidth, height: innerHeight, scale: devicePixelRatio })").catch(() => null) };
  } finally {
    page?.close();
    for (const pid of processTree(child.pid).reverse()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch { /* gone already */ }
    }
    await sleep(1000);
    rmSync(dir, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
  if (!process.argv.includes("--no-build")) {
    const built = spawnSync("npx", ["vite", "build", "--logLevel", "warn"], { cwd: appDir, stdio: "inherit" });
    if (built.status !== 0) process.exit(built.status ?? 1);
  }
  if (!existsSync(path.join(appDir, "dist", "index.html"))) throw new Error("No dist/ to run: build first.");
  const git = (...args) => spawnSync("git", args, { cwd: appDir, encoding: "utf8" }).stdout.trim();
  const commit = git("rev-parse", "--short", "HEAD");
  const changed = git("status", "--porcelain", "--untracked-files=no") !== "";
  const tag = changed ? null : versionTag(git("tag", "--points-at", "HEAD").split("\n"));
  const name = reportName(commit, changed);
  // package.json on Dev keeps the version it had when Dev last took main's bumps, so the tags tell the version: the
  // commit's own, else the newest release and the commit.
  const newest = versionTag(git("tag", "--sort=-v:refname").split("\n"));
  const version = tag ?? (newest ? `${newest}+${commit}` : commit);
  const result = await measure({ rounds: Number(arg("rounds") ?? 5) });
  const out = path.resolve(arg("out") ?? path.join(appDir, "perf"));
  mkdirSync(out, { recursive: true });
  const report = {
    name, tag, version, date: new Date().toISOString(), commit,
    commitDate: git("log", "-1", "--format=%cI", "HEAD"),
    drawn: result.drawn, machine: { ...machine(), window: result.window }, metrics: result.metrics, warnings: result.warnings,
  };
  saveReport(out, report);
  console.log(`Saved ${path.join(out, `${name}.json`)}`);
  for (const w of result.warnings) console.warn(`Warning: ${w}`);
}
