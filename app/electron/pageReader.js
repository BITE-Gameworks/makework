// Reads a page the way a browser shows it, for reader views of bookmarks: loaded in a hidden window, or in one the
// user opens to get past a site's check, with its own in-memory session (no cookies or logins of the user's), its
// scripts run, and the finished HTML handed back. Every request must go to a public address (webLookup.js), and the
// page gets no permissions, popups or downloads. One hidden page at a time.
// Otherwise the session acts like a plain browser, so sites' bot checks pass: no ad blocking (its lists stop the checks'
// own scripts) and permission checks answered as usual.
import { randomUUID } from "node:crypto";
import { BrowserWindow, session } from "electron";
import { followPublic, isPublicSite, publicUrl } from "./webLookup.js";

const partition = "mw-page-reader";
const loadTimeoutMs = 20_000;
// After loading, the page's text is read again until it stops growing (scripts filling it in), up to this long.
const settleMs = 8000;
const pollMs = 500;
// Text that stayed the same this many times is finished, even while the page still asks for something (a page that
// never stops asking).
const enoughSame = 4;
const maxChars = 3_000_000;

let readerSession = null;
// Requests on their way that may still bring text, by the page that asked.
const textRequests = new Set(["script", "xhr"]);
const pending = new Map();

function sessionForReading() {
  if (readerSession) return readerSession;
  const ses = session.fromPartition(partition);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|makework)\/\S+/gi, ""));
  ses.on("will-download", (event) => event.preventDefault());
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (/^(data|blob):/i.test(details.url)) return callback({});
    if (!/^https?:/i.test(details.url)) return callback({ cancel: true });
    if (textRequests.has(details.resourceType)) pending.set(details.id, details.webContentsId);
    void isPublicSite(details.url).then((ok) => callback(ok ? {} : { cancel: true }));
  });
  const answered = (details) => void pending.delete(details.id);
  ses.webRequest.onCompleted(answered);
  ses.webRequest.onErrorOccurred(answered);
  readerSession = ses;
  return ses;
}

// The page's HTML as it is now. Styles that its scripts keep as rules only (styled-components) aren't in it, so they are
// written out first.
const finishedHtml = `(() => {
  const written = (sheet) => { try { return [...sheet.cssRules].map((rule) => rule.cssText).join("\\n"); } catch { return ""; } };
  for (const sheet of [...document.styleSheets]) {
    const node = sheet.ownerNode;
    if (node?.tagName === "STYLE" && !node.textContent.trim()) node.textContent = written(sheet);
  }
  const adopted = document.adoptedStyleSheets.map(written).join("\\n");
  if (adopted) document.head.append(Object.assign(document.createElement("style"), { textContent: adopted }));
  return document.documentElement.outerHTML;
})()`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function render(address) {
  if (!(await publicUrl(address))) throw new Error("That address is not a public website.");
  const win = new BrowserWindow({
    show: false, width: 1280, height: 900,
    webPreferences: {
      session: sessionForReading(), sandbox: true, contextIsolation: true, nodeIntegration: false, images: false, webgl: false,
      autoplayPolicy: "user-gesture-required", backgroundThrottling: false, spellcheck: false,
    },
  });
  const contents = win.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  let status = 0;
  contents.on("did-navigate", (_event, _url, code) => {
    status = code;
  });
  try {
    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), loadTimeoutMs);
    });
    const loaded = await Promise.race([contents.loadURL(address).then(() => "loaded", (e) => e), timedOut]);
    clearTimeout(timer);
    if (loaded === "timeout") contents.stop();
    else if (loaded instanceof Error && !contents.getURL().startsWith("http")) throw new Error("The page didn't load.");
    if (status >= 400) throw new Error(`The site answered ${status}.`);
    let length = -1;
    let same = 0;
    for (let waited = 0; waited < settleMs; waited += pollMs) {
      await wait(pollMs);
      const now = await contents.executeJavaScript("document.body ? document.body.innerText.length : 0", true);
      same = now === length ? same + 1 : 0;
      length = now;
      const asking = [...pending.values()].includes(contents.id);
      if (now > 0 && same >= (asking ? enoughSame : 1)) break;
    }
    const html = await contents.executeJavaScript(finishedHtml, true);
    return { url: contents.getURL(), type: "text/html", html: String(html).slice(0, maxChars) };
  } finally {
    for (const [request, from] of pending) if (from === contents.id) pending.delete(request);
    win.destroy();
  }
}

let queue = Promise.resolve();

export function renderPage(address) {
  const result = queue.then(() => render(String(address)));
  queue = result.catch(() => {});
  return result;
}

// ---- pages the user opens themselves, to get past a site's check (a click, a captcha) before the app reads them

const opened = new Map();

export async function openPage(address, parent) {
  if (!(await publicUrl(address))) throw new Error("That address is not a public website.");
  const win = new BrowserWindow({
    parent: parent ?? undefined, width: 1100, height: 850, autoHideMenuBar: true,
    webPreferences: { session: sessionForReading(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.setMenu(null);
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const token = randomUUID();
  opened.set(token, win);
  win.on("closed", () => opened.delete(token));
  win.loadURL(address).catch(() => {});
  return token;
}

export const isPageOpen = (token) => opened.has(token);

// The opened page as it is now; its window closes.
export async function takePage(token) {
  const win = opened.get(token);
  if (!win || win.isDestroyed()) throw new Error("The page's window was closed.");
  try {
    const html = await win.webContents.executeJavaScript(finishedHtml, true);
    return { url: win.webContents.getURL(), type: "text/html", html: String(html).slice(0, maxChars) };
  } finally {
    win.destroy();
  }
}

export function closePage(token) {
  const win = opened.get(token);
  if (win && !win.isDestroyed()) win.destroy();
}

// An image through the reader's session, which keeps what a site's check gave (its cookie) until the app quits.
export async function readerImage(address, maxBytes) {
  const response = await followPublic((url, init) => sessionForReading().fetch(url, init), address, { headers: { Accept: "image/*" } });
  if (!response.ok) throw new Error(`The site answered ${response.status}.`);
  const type = (response.headers.get("content-type") ?? "").split(";")[0];
  if (!/^image\//i.test(type)) throw new Error("That is not an image.");
  if (Number(response.headers.get("content-length")) > maxBytes) throw new Error(`That is more than ${Math.round(maxBytes / 1e6)} MB.`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new Error(`That is more than ${Math.round(maxBytes / 1e6)} MB.`);
  return { url: response.url || address, type, bytes };
}
