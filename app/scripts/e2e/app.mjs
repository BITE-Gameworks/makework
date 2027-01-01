// Runs the built desktop app and plays a person in it: real mouse and key events over the Chrome DevTools Protocol, only
// on what is on screen and not covered. Collects what a person would call a bug: errors, and freezes of the window.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Notes errors and long tasks from the first line of the page on.
const watchPage = `(() => {
  if (window.__seen) return;
  window.__seen = { tasks: [] };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__seen.tasks.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) });
  }).observe({ type: "longtask", buffered: true });
})()`;

const keyCodes = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
const modifiers = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

export async function startApp({ dir, app = appDir, port = 9400 + Math.floor(Math.random() * 500), args = [] }) {
  mkdirSync(path.join(dir, "home"), { recursive: true });
  const env = { ...process.env, HOME: path.join(dir, "home"), MAKEWORK_LOG: "1" };
  delete env.MAKEWORK_DEV_URL;
  const { default: electron } = await import("electron");
  const command = [app, "--no-sandbox", `--user-data-dir=${path.join(dir, "profile")}`, `--remote-debugging-port=${port}`,
    "--mute-audio", ...args];
  const output = [];
  const launch = (extra = []) => {
    const started = spawn(electron, [...command, ...extra], { stdio: ["ignore", "pipe", "pipe"], env });
    for (const stream of [started.stdout, started.stderr]) stream.on("data", (d) => output.push(String(d)));
    // main.js asks to start again through XWayland when its graphics settings need it.
    started.on("exit", (code) => code === 75 && (child = launch(["--ozone-platform=x11"])));
    return started;
  };
  let child = launch();
  const page = await connect(port);
  return {
    ...page, port, output,
    // Closes as the system does at sign-out, so what a quit saves is saved.
    async quit() {
      page.close();
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      if (await Promise.race([gone.then(() => true), sleep(10_000)]) !== true) {
        child.kill("SIGKILL");
        throw new Error("The app didn't quit within 10 seconds.");
      }
    },
    kill: () => child.kill("SIGKILL"),
  };
}

export async function connect(port) {
  for (let i = 0; i < 240; i++) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    const target = list.find((t) => t.type === "page" && t.url.startsWith("app://"));
    if (target) return openPage(target.webSocketDebuggerUrl);
    await sleep(250);
  }
  throw new Error("The app's page never came up.");
}

async function openPage(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", reject);
  });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener("message", (event) => {
    const m = JSON.parse(event.data);
    if (m.id) {
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown") {
      const { exceptionDetails: d } = m.params;
      errors.push(`uncaught: ${d.exception?.description ?? d.text}`);
    } else if (m.method === "Runtime.consoleAPICalled" && (m.params.type === "error" || m.params.type === "warning")) {
      errors.push(`${m.params.type}: ${m.params.args.map((a) => a.description ?? a.value ?? a.type).join(" ")}`);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: watchPage });
  // A window nobody looks at has no focus, and the app holds things back then.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });

  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "Page script failed");
    return r.result.value;
  };
  await evaluate(watchPage);

  // Where a person would point at: the first match that is on screen and not covered. A string is exact text or a
  // label; { css, text, starts, has, nth } narrows it.
  const find = (what) => evaluate(`(() => {
    const want = ${JSON.stringify(typeof what === "string" ? { text: what } : what)};
    const css = want.css ?? "button,a,li,label,summary,[role],input,textarea,[contenteditable],[title],[aria-label],span,div";
    const label = (e) => [e.textContent, e.getAttribute("aria-label"), e.getAttribute("title"), e.getAttribute("placeholder"), e.getAttribute("data-tip")].map((t) => t?.trim());
    const hits = [];
    let covered = null;
    for (const e of document.querySelectorAll(css)) {
      if (want.text !== undefined && !label(e).includes(want.text)) continue;
      if (want.starts !== undefined && !label(e).some((t) => t?.startsWith(want.starts))) continue;
      if (want.has !== undefined && !label(e).some((t) => t?.includes(want.has))) continue;
      e.scrollIntoViewIfNeeded?.();
      const r = e.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (r.width < 1 || r.height < 1 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      const top = document.elementFromPoint(x, y);
      if (e.disabled || !top || !(e.contains(top) || top.contains(e))) { covered = e.disabled ? "disabled" : "covered by " + (top?.className || top?.tagName); continue; }
      hits.push({ x, y });
      if (hits.length > (want.nth ?? 0)) return hits[want.nth ?? 0];
    }
    return { covered };
  })()`);
  const seek = async (what, timeoutMs = 10_000) => {
    let at;
    let last;
    // Dialogs and menus slide in, and a person waits for them to stand still.
    for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(80)) {
      last = at;
      at = await find(what);
      if (at.x !== undefined && at.x === last?.x && at.y === last.y) return at;
    }
    throw new Error(`Nothing to point at for ${JSON.stringify(what)}${at?.covered ? ` (${at.covered})` : ""}`);
  };
  const mouse = (type, { x, y }, button = "none", clickCount = 0) =>
    send("Input.dispatchMouseEvent", { type, x, y, button, buttons: { left: 1, right: 2, none: 0 }[button], clickCount });
  const press = async (chord) => {
    const parts = chord.split("+");
    const key = parts.pop();
    const mods = parts.reduce((n, m) => n | modifiers[m], 0);
    const code = keyCodes[key] ?? key.toUpperCase().charCodeAt(0);
    const event = { key, code: keyCodes[key] ? key : `Key${key.toUpperCase()}`, windowsVirtualKeyCode: code, modifiers: mods };
    const text = key === "Enter" ? "\r" : !mods && key.length === 1 ? key : undefined;
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text && { text }) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  };
  const page = {
    send, evaluate, errors, press, sleep, find,
    close: () => ws.close(),
    async addChannel(type, name) {
      await page.click({ css: "button", text: "Add channel" });
      await page.type(name);
      await page.click({ css: "button", starts: type });
      await page.click({ css: "button", text: "Add channel" });
      await page.openChannel(name);
    },
    async openChannel(name) {
      await page.click({ css: ".channel-row", text: name });
      await page.waitFor(`(() => { const v = document.querySelector(".kept-view:not(.hidden)"); return !!v && !v.querySelector(".skeleton"); })()`);
      await sleep(300);
    },
    async click(what, { button = "left", count = 1, timeoutMs } = {}) {
      const at = await seek(what, timeoutMs);
      await mouse("mouseMoved", at);
      for (let n = 1; n <= count; n++) {
        await mouse("mousePressed", at, button, n);
        await mouse("mouseReleased", at, button, n);
      }
      await sleep(120);
    },
    // Points at one thing and, once `then` is true, moves on to what came up, as a slow hand does: a pixel at a time.
    async hover(from, then, to) {
      const a = await seek(from);
      await mouse("mouseMoved", a);
      await page.waitFor(then);
      const b = await seek(to);
      const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y));
      for (let i = 1; i <= steps; i++) {
        await mouse("mouseMoved", { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps });
        await sleep(8);
      }
    },
    async drag(from, to, steps = 12) {
      const a = from.x === undefined ? await seek(from) : from;
      const b = to.x === undefined ? await seek(to) : to;
      await mouse("mouseMoved", a);
      await mouse("mousePressed", a, "left", 1);
      for (let i = 1; i <= steps; i++) {
        await mouse("mouseMoved", { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }, "left");
        await sleep(16);
      }
      await mouse("mouseReleased", b, "left", 1);
      await sleep(120);
    },
    async type(text) {
      for (const char of text) {
        if (char === "\n") await press("Enter");
        else await send("Input.dispatchKeyEvent", { type: "keyDown", key: char, text: char, unmodifiedText: char })
          .then(() => send("Input.dispatchKeyEvent", { type: "keyUp", key: char }));
      }
      await sleep(60);
    },
    async waitFor(expression, timeoutMs = 15_000) {
      for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(100))
        if (await evaluate(expression).catch(() => false)) return;
      throw new Error(`Timed out waiting for ${expression}`);
    },
    sees: (text) => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`),
    // The part of the window that shows the channel, as text.
    shown: () => evaluate(`document.querySelector(".kept-view:not(.hidden)")?.innerText ?? ""`),
    longTasks: (overMs = 0) => evaluate(`window.__seen.tasks.filter((t) => t.ms > ${overMs})`),
    async shot(file) {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(file, Buffer.from(data, "base64"));
    },
  };
  return page;
}
