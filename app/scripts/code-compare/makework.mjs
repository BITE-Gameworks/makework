// MakeWork's side: the development desktop app in a throwaway profile, driven over the Chrome DevTools Protocol.
// Each project is imported into a code channel of the Explore workspace; once its run folder is written, the setup
// steps run there and the code view's development probe (src/plugins/builtin/code/probe.ts) answers the questions.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";
import { canMeasure, electronUnder, settle, startSampling, summarize } from "./measure.mjs";
import probing from "./probing.cjs";
import { onPath, setUp } from "./projects.mjs";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { sleep, probeFile, decodeTokens, measureUse, measuring } = probing;

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.on("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

async function openPage(port, prefix, log) {
  let target;
  for (let i = 0; i < 480 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((each) => each.type === "page" && each.url.startsWith(prefix));
    } catch {
      // Not listening yet.
    }
    if (!target) await sleep(250);
  }
  if (!target) throw new Error("MakeWork's page never came up.");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    } else if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
      log(`page ${message.params.type}: ${message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ").slice(0, 400)}`);
    } else if (message.method === "Runtime.exceptionThrown") {
      log(`page exception: ${message.params.exceptionDetails.exception?.description?.slice(0, 400) ?? message.params.exceptionDetails.text}`);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "Page script failed");
    return result.result.value;
  };
  await send("Runtime.enable");
  // The page as a PNG, in base64.
  const screenshot = async () => (await send("Page.captureScreenshot", { format: "png" })).data;
  return { evaluate, screenshot, close: () => ws.close() };
}

async function waitFor(page, expression, timeoutMs, what) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await page.evaluate(expression).catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const clickText = (text) => `(() => {
  const el = [...document.querySelectorAll("a,button,li")].find((e) => e.textContent.trim() === ${JSON.stringify(text)});
  el?.click();
  return !!el;
})()`;

// The development desktop app, or with `web` the web app served by Vite in a plain window (web-window.cjs), each in
// a throwaway profile, signed out and with the Explore workspace.
export async function startMakework({ cache, env, log, web = false }) {
  const name = web ? "MakeWork on the web" : "MakeWork";
  const profile = path.join(cache, web ? "makework-web" : "makework", "profile");
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  // One download of each language server for every run, and for VS Code's servers profile.
  mkdirSync(path.join(cache, "language-servers"), { recursive: true });
  symlinkSync(path.join(cache, "language-servers"), path.join(profile, "language-servers"));
  const devPort = await freePort();
  const cdpPort = await freePort();
  const logFile = path.join(cache, "work", web ? "makework-web.log" : "makework-app.log");
  mkdirSync(path.dirname(logFile), { recursive: true });
  writeFileSync(logFile, "");
  const children = [];
  const start = (command, args, extra = {}) => {
    const child = spawn(command, args, { cwd: appDir, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => appendFileSync(logFile, chunk));
    children.push(child);
    return child;
  };
  let app;
  if (web) {
    start(process.execPath, [path.join(appDir, "node_modules", "vite", "bin", "vite.js"), "--port", String(devPort), "--strictPort"]);
    // The window shows an error page for good if it opens before Vite listens.
    for (let i = 0; i < 240; i++) {
      if (await fetch(`http://localhost:${devPort}/`).then((response) => response.ok, () => false)) break;
      await sleep(250);
    }
    app = start(electron, [path.join(appDir, "scripts", "code-compare", "web-window.cjs"), `--user-data-dir=${profile}`, `--remote-debugging-port=${cdpPort}`, "--mute-audio"], {
      CODE_COMPARE_URL: `http://localhost:${devPort}/`,
    });
  } else {
    app = start(process.execPath, ["electron/dev.js", `--user-data-dir=${profile}`, `--remote-debugging-port=${cdpPort}`, "--mute-audio"], {
      MAKEWORK_DEV_PORT: String(devPort),
    });
  }
  const stop = async () => {
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      for (const child of children) {
        try {
          process.kill(-child.pid, signal);
        } catch {
          // Gone already.
        }
      }
      if (signal === "SIGTERM") await sleep(2000);
    }
  };
  try {
    const page = await openPage(cdpPort, `http://localhost:${devPort}`, (text) => appendFileSync(logFile, `${text}\n`));
    await waitFor(page, `[...document.querySelectorAll("a,button")].some((e) => /use MakeWork offline/.test(e.textContent))`, 120_000, "the sign-in page");
    await page.evaluate(clickText("Skip, use MakeWork offline"));
    await waitFor(page, clickText("Make it").replace("el?.click();", ""), 60_000, "the Explore workspace offer");
    await page.evaluate(clickText("Make it"));
    await waitFor(page, `document.querySelectorAll(".channel-row").length > 5`, 120_000, "the Explore workspace");
    log(`${name}: started in a throwaway profile`);
    return { page, profile, pid: app.pid, web, stop: async () => { page.close(); await stop(); } };
  } catch (e) {
    await stop();
    throw new Error(`${e.message} The app's output is in ${logFile}.`);
  }
}

// A code channel holding the project's files, as an import would make it.
export async function addProject(page, project) {
  const files = project.sources.map((file) => ({ path: file, text: readFileSync(path.join(project.source, file), "utf8") }));
  return page.evaluate(`(async () => {
    const ws = await import("/src/core/workspaces.ts");
    const code = await import("/src/plugins/builtin/code/data.ts");
    const workspaceId = Object.keys(ws.workspaces.byId)[0];
    const workspace = ws.workspaces.byId[workspaceId];
    const category = workspace.categories.find((c) => /code/i.test(c.name)) ?? workspace.categories[0];
    const channelId = await ws.addChannel(workspaceId, category.id, ${JSON.stringify(`compare-${project.id}`)}, "code");
    const api = ws.workspaceApi(workspaceId).plugin("code");
    const folders = new Map();
    for (const file of ${JSON.stringify(files)}) {
      const parts = file.path.split("/");
      const name = parts.pop();
      let parent = null;
      let at = "";
      for (const part of parts) {
        at = at ? at + "/" + part : part;
        if (!folders.has(at)) {
          const args = { channel_id: channelId, name: part, ...(parent === null ? {} : { parent_id: parent }) };
          folders.set(at, (await api.call("add-folder", args)).id);
        }
        parent = folders.get(at);
      }
      const { hash, size } = await code.storeText(name, file.text, workspaceId);
      await api.call("add-file", { channel_id: channelId, name, hash, size, ...(parent === null ? {} : { parent_id: parent }) });
    }
    return { workspaceId, channelId };
  })()`);
}

const serverCommands = {
  python: ["pyright-langserver", "basedpyright-langserver", "pylsp"], rust: ["rust-analyzer"], go: ["gopls"], c: ["clangd"],
  java: ["jdtls"], csharp: ["csharp-ls"], shell: ["bash-language-server"],
};

// Language servers ask before they start (a native dialog). The throwaway profile approves them beforehand, for the
// programs the app would pick: one on PATH, else the one it downloaded (Node servers run on its own Electron).
export function approveServers(profile, channels) {
  const serversDir = path.join(profile, "language-servers");
  const programs = (id) => {
    const found = serverCommands[id].map(onPath).filter(Boolean);
    try {
      const server = JSON.parse(readFileSync(path.join(serversDir, id, "server.json"), "utf8"));
      found.push(server.node ? electron : path.join(serversDir, id, server.file));
    } catch {
      // Not downloaded.
    }
    return found;
  };
  const keys = channels.flatMap(({ workspaceId, channelId, serverId }) => programs(serverId)
    .map((program) => createHash("sha256").update(JSON.stringify(["language server", workspaceId, channelId, serverId, program])).digest("hex")));
  writeFileSync(path.join(profile, "approved-commands.json"), JSON.stringify(keys), { mode: 0o600 });
}

export async function probeInMakework({ page, pid, web, project, channel, env, options, log }) {
  const probe = `window.__makeworkCodeProbe?.get(${channel.channelId})`;
  const call = (method, ...args) => page.evaluate(`${probe}.${method}(${args.map((arg) => JSON.stringify(arg ?? null)).join(", ")})`);
  await page.evaluate(`import("/src/core/navigation.ts").then((nav) => nav.openChannel(${JSON.stringify(channel.workspaceId)}, ${channel.channelId}))`);
  // The web app has no run folder: its code view reads the channel's own files, and nothing is installed beside them.
  if (web) await waitFor(page, `!!${probe}`, 120_000, `${project.id}'s code view`);
  else await waitFor(page, `!!${probe} && ${probe}.state().synced && !!${probe}.state().folder`, 120_000, `${project.id}'s run folder`);
  const { folder, root } = await call("state");
  if (!web) setUp(project, folder, env);
  const api = {
    diagnostics: () => call("diagnostics"),
    definition: (position) => call("definition", position),
    hover: (position) => call("hover", position),
    completion: (position, trigger) => call("completion", position, trigger),
    fixes: async (position) => (await call("fixes", position)).map((fix) => fix.title),
    symbols: () => call("symbols"),
    tokens: async () => {
      const raw = await call("tokens");
      return raw ? decodeTokens(raw.data, raw.legend) : null;
    },
    failed: () => call("failed"),
    end: () => call("end"),
    append: (text) => call("append", text),
    truncate: (from) => call("truncate", from),
  };
  const opened = async (file) => {
    if (!(await call("open", file))) throw new Error(`${file} isn't in the channel.`);
    await waitFor(page, `(() => { const s = ${probe}.state(); return s.path === ${JSON.stringify(file)} && !!s.uri && !s.loading; })()`, 60_000, `${file} to open`);
  };
  const files = [];
  for (const file of project.files) {
    await opened(file.path);
    files.push(await probeFile(api, file, { ...options, log: (text) => log(`MakeWork ${project.id}: ${text}`) }));
  }
  let resources;
  if (options.measure && canMeasure && !web) {
    await opened(project.files[0].path);
    resources = await measureMakework(pid, project, api, call, options.measure.seconds, log);
  }
  return { editor: web ? "MakeWork on the web (development)" : "MakeWork (development)", root: web ? root : folder, files, resources };
}

// Measured as VS Code is (probing.cjs, measureUse), then once more with the channel's language features switched off,
// which is also what stopping them when idle does.
async function measureMakework(pid, project, api, call, seconds, log) {
  const app = electronUnder(pid);
  if (!app) {
    log(`MakeWork ${project.id}: its Electron process wasn't found, so nothing was measured`);
    return undefined;
  }
  if (!(await settle(app))) log(`MakeWork ${project.id}: still busy after two minutes, measured anyway`);
  const sampler = startSampling(app);
  let samples;
  try {
    const phases = await measureUse(api, seconds);
    await call("features", false);
    await sleep(measuring.settle);
    const from = Date.now();
    await sleep(seconds * 1000);
    phases.push({ name: "off", from, to: Date.now() });
    samples = sampler.stop();
    return Object.fromEntries(phases.map((phase) => [phase.name, summarize(samples, phase.from, phase.to)]));
  } finally {
    if (!samples) sampler.stop();
    await call("features", true);
  }
}
