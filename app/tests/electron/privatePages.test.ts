// The rules for private pages (ChannelContext.showPage in the desktop app), with Electron played by the test.
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  handlers: new Map<string, (...args: never[]) => unknown>(),
  sessions: new Map<string, ReturnType<typeof newSession>>(),
  pages: [] as ReturnType<typeof newPage>[],
  systemProxy: "DIRECT",
}));

const clears = ["clearStorageData", "clearCache", "clearAuthCache", "clearHostResolverCache", "clearCodeCaches", "clearSharedDictionaryCache", "closeAllConnections"] as const;

function newSession() {
  return Object.assign(new EventEmitter(), {
    webRequest: { onBeforeRequest: vi.fn(), onCompleted: vi.fn() },
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), registerPreloadScript: vi.fn(),
    getUserAgent: () => "Mozilla/5.0 makework/1.1.6 Chrome/152.0.0.0 Electron/44.0.0 Safari/537.36", setUserAgent: vi.fn(),
    setProxy: vi.fn(async (_config: object) => {}), resolveProxy: vi.fn(async () => fake.systemProxy),
    ...Object.fromEntries(clears.map((name) => [name, vi.fn(async () => {})])) as Record<typeof clears[number], ReturnType<typeof vi.fn>>,
  });
}

let nextId = 1;
// A page's or a window's webContents.
function newPage({ session = null as ReturnType<typeof newSession> | null, host = null as unknown } = {}) {
  let gone = false;
  let onWindow: (details: object) => { action: string } = () => ({ action: "none" });
  const page = Object.assign(new EventEmitter(), {
    id: nextId++, session, hostWebContents: host, send: vi.fn(), getType: () => (host ? "webview" : "window"), isDestroyed: () => gone,
    close: vi.fn(() => { gone = true; page.emit("destroyed"); }),
    loadURL: vi.fn(async () => {}), reload: vi.fn(), setAudioMuted: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn(),
    setWindowOpenHandler: (handler: typeof onWindow) => (onWindow = handler), openWindow: (details: object) => onWindow(details),
    mainFrame: { framesInSubtree: [{ executeJavaScript: vi.fn(async () => {}) }] },
  });
  fake.pages.push(page);
  return page;
}
type Page = ReturnType<typeof newPage>;

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp" }, net: {}, protocol: {},
  ipcMain: { handle: (name: string, handler: never) => fake.handlers.set(name, handler), on: (name: string, handler: never) => fake.handlers.set(name, handler) },
  session: { fromPartition: (name: string) => fake.sessions.get(name) ?? fake.sessions.set(name, newSession()).get(name) },
  webContents: { getAllWebContents: () => fake.pages.filter((p) => !p.isDestroyed()), fromId: (id: number) => fake.pages.find((p) => p.id === id) },
}));
const adBlocker = vi.hoisted(() => ({ answer: {} as object }));
vi.mock("../../electron/adblock.js", () => ({ answerFrames: () => {}, startAdblock: async () => {}, checkRequest: (_details: object, callback: (answer: object) => void) => callback(adBlocker.answer) }));

const { allowSharedBrowser, checkPrivateRequest, pressOf } = await import("../../electron/sharedBrowser.js");

const call = (name: string, sender: Page, ...args: unknown[]) => fake.handlers.get(name)!({ sender } as never, ...args as never[]);
const open = (window: Page) => call("private-pages:open", window) as Promise<string>;
const newWindow = () => {
  const window = newPage();
  allowSharedBrowser(window);
  return window;
};
function attach(window: Page, partition: string, src = "https://example.com/") {
  const event = { preventDefault: vi.fn() };
  const preferences: Record<string, unknown> = { preload: "evil.js", nodeIntegration: true, sandbox: false };
  window.emit("will-attach-webview", event, preferences, { partition, src });
  return { refused: event.preventDefault.mock.calls.length > 0, preferences };
}
async function newGuest(window = newWindow()) {
  const partition = await open(window);
  const guest = newPage({ session: fake.sessions.get(partition)!, host: window });
  window.emit("did-attach-webview", {}, guest);
  guest.emit("did-navigate");
  return { window, partition, guest };
}

beforeEach(() => {
  adBlocker.answer = {};
  fake.systemProxy = "DIRECT";
});

describe("what a private page may load", () => {
  const ask = async (url: string, more: object = {}) => {
    let answer: object = {};
    await checkPrivateRequest({ url, ...more }, (given) => (answer = given));
    return answer;
  };

  it("is the public web, past the ad blocker, and what is in the browser itself", async () => {
    for (const url of ["https://8.8.8.8/", "wss://8.8.8.8/live", "data:text/html,x", "blob:https://a.org/1", "chrome-extension://pdf/index.html"]) expect(await ask(url), url).toEqual({});
    adBlocker.answer = { cancel: true };
    expect(await ask("https://8.8.8.8/ad.js")).toEqual({ cancel: true });
    expect(await ask("data:text/html,x")).toEqual({});
  });

  it("isn't this computer, its network or its files", async () => {
    for (const url of ["http://127.0.0.1:8080/", "http://192.168.1.1/", "ws://10.0.0.2/", "http://[::1]/", "https://[::ffff:127.0.0.1]/", "file:///etc/passwd", "ftp://8.8.8.8/", "mwc://x", "not an address"])
      expect(await ask(url), url).toEqual({ cancel: true });
  });

  it("tells the window when a whole page is refused, not when a part of one is", async () => {
    const { window, guest } = await newGuest();
    await ask("http://192.168.1.1/a.png", { resourceType: "image", webContents: guest });
    expect(window.send).not.toHaveBeenCalled();
    await ask("http://192.168.1.1/", { resourceType: "mainFrame", webContents: guest });
    expect(window.send).toHaveBeenCalledWith("private-pages:no-page", guest.id, "http://192.168.1.1/", "refused");
  });
});

describe("a private session", () => {
  it("shows pages only in the window it was made for, with safe settings", async () => {
    const [mine, other] = [newWindow(), newWindow()];
    const partition = await open(mine);
    expect(attach(other, partition).refused).toBe(true);
    expect(attach(mine, "mw-private-999").refused).toBe(true);
    expect(attach(mine, partition, "file:///etc/passwd").refused).toBe(true);
    const { refused, preferences } = attach(mine, partition);
    expect(refused).toBe(false);
    expect(preferences).toMatchObject({ nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true });
    expect(preferences).not.toHaveProperty("preload");
  });

  it("connects through the proxy that checks addresses, unless the person has a proxy of their own", async () => {
    const window = newWindow();
    const direct = fake.sessions.get(await open(window))!;
    expect(direct.setProxy).toHaveBeenLastCalledWith({ proxyRules: expect.stringMatching(/^socks5:\/\/127\.0\.0\.1:\d+$/), proxyBypassRules: "<-loopback>" });
    fake.systemProxy = "PROXY proxy.example:3128";
    const behind = fake.sessions.get(await open(window))!;
    expect(behind.setProxy.mock.calls).toEqual([[{ mode: "system" }]]);
  });

  it("is wiped after its pages closed, and only then used again", async () => {
    const { window, partition, guest } = await newGuest();
    const session = fake.sessions.get(partition)!;
    session.clearStorageData.mockImplementation(async () => expect(guest.isDestroyed()).toBe(true));
    await call("private-pages:close", newWindow(), partition);
    expect(guest.isDestroyed()).toBe(false);
    await call("private-pages:close", window, partition);
    for (const clear of clears) expect(session[clear], clear).toHaveBeenCalledTimes(1);
    expect(attach(window, partition).refused).toBe(true);
    expect(await open(window)).toBe(partition);
    session.clearCache.mockRejectedValue(new Error("busy"));
    await call("private-pages:close", window, partition);
    expect(await open(window)).not.toBe(partition);
  });

  it("ends with its window, also when that only loads again", async () => {
    const { window, partition, guest } = await newGuest();
    window.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(guest.isDestroyed()).toBe(false);
    window.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(guest.isDestroyed()).toBe(true);
    await vi.waitFor(() => expect(fake.sessions.get(partition)!.clearStorageData).toHaveBeenCalled());
  });
});

describe("a private page", () => {
  const press = { type: "keyDown", key: "k", code: "KeyK", isAutoRepeat: false, control: true, meta: false, alt: false, shift: false };

  it("opens windows in place, and only soon after a click or key", async () => {
    const { guest } = await newGuest();
    const link = { url: "https://example.org/a", referrer: { url: "https://example.com/", policy: "origin" } };
    expect(guest.openWindow(link)).toEqual({ action: "deny" });
    expect(guest.loadURL).not.toHaveBeenCalled();
    guest.emit("before-mouse-event", {}, { type: "mouseMove" });
    guest.openWindow(link);
    expect(guest.loadURL).not.toHaveBeenCalled();
    guest.emit("before-mouse-event", {}, { type: "mouseDown" });
    expect(guest.openWindow({ url: "file:///etc/passwd" })).toEqual({ action: "deny" });
    expect(guest.loadURL).not.toHaveBeenCalled();
    guest.openWindow(link);
    expect(guest.loadURL).toHaveBeenCalledWith(link.url, { httpReferrer: link.referrer });
    guest.emit("did-navigate");
    guest.openWindow(link);
    expect(guest.loadURL).toHaveBeenCalledTimes(1);
  });

  it("saves only what a person clicked or opened", async () => {
    const { window, partition, guest } = await newGuest();
    const save = ({ clicked = false, url = "https://example.com/file.zip" } = {}) => {
      const event = { preventDefault: vi.fn() };
      const item = Object.assign(new EventEmitter(), { hasUserGesture: () => clicked, getURL: () => url, getURLChain: () => [url], getFilename: () => "file.zip" });
      fake.sessions.get(partition)!.emit("will-download", event, item, guest);
      return { item, refused: event.preventDefault.mock.calls.length > 0 };
    };
    expect(save().refused).toBe(true);
    const { item, refused } = save({ clicked: true });
    expect(refused).toBe(false);
    item.emit("done", {}, "completed");
    expect(window.send).toHaveBeenCalledWith("private-pages:saved", "file.zip", true);
    guest.emit("before-input-event", { preventDefault() {} }, { ...press, control: false, key: "Enter", code: "Enter" });
    expect(save().refused).toBe(false);
  });

  it("gives the app its own keys, keeps the rest, and reloads with a browser's", async () => {
    const { window, guest } = await newGuest();
    call("private-pages:keys", window, ["mod+k", "alt+arrowleft"], null);
    const type = (input: object) => {
      const event = { preventDefault: vi.fn() };
      guest.emit("before-input-event", event, { ...press, ...input });
      return event.preventDefault.mock.calls.length > 0;
    };
    expect(type({})).toBe(true);
    expect(window.send).toHaveBeenLastCalledWith("private-pages:key", { type: "keydown", key: "k", code: "KeyK", repeat: false, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
    window.send.mockClear();
    expect([type({ key: "c", code: "KeyC" }), type({ control: false })]).toEqual([false, false]);
    expect(window.send).not.toHaveBeenCalled();
    expect([type({ key: "F5", code: "F5", control: false }), type({ key: "r", code: "KeyR" })]).toEqual([true, true]);
    expect(guest.reload).toHaveBeenCalledTimes(2);
  });

  it("tells the app of the push-to-talk key being held and let go, also when the window is left", async () => {
    const { window, guest } = await newGuest();
    call("private-pages:keys", window, [], { code: "KeyV", ctrl: false, alt: false, shift: false, meta: false });
    const told = () => window.send.mock.calls.splice(0).map(([, sent]) => (sent as { type: string }).type);
    const talk = { ...press, key: "v", code: "KeyV", control: false };
    const event = { preventDefault: vi.fn() };
    guest.emit("before-input-event", event, talk);
    guest.emit("before-input-event", event, { ...talk, isAutoRepeat: true });
    guest.emit("before-input-event", event, { ...talk, type: "keyUp" });
    expect(told()).toEqual(["keydown", "keyup"]);
    guest.emit("before-input-event", event, talk);
    window.emit("blur");
    expect(told()).toEqual(["keydown", "keyup"]);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("is silent and pauses while its view is hidden", async () => {
    const { window, guest } = await newGuest();
    await call("private-pages:rest", window, guest.id, true);
    expect(guest.setAudioMuted).toHaveBeenLastCalledWith(true);
    expect(guest.mainFrame.framesInSubtree[0].executeJavaScript).toHaveBeenCalledWith(expect.stringContaining("pause()"));
    await call("private-pages:rest", window, guest.id, false);
    expect(guest.setAudioMuted).toHaveBeenLastCalledWith(false);
    await call("private-pages:rest", newWindow(), guest.id, true);
    expect(guest.setAudioMuted).toHaveBeenCalledTimes(2);
  });
});

it("writes a key press as the app's shortcuts do", () => {
  const keys = { control: false, meta: false, alt: false, shift: false };
  expect(pressOf({ ...keys, control: true, shift: true, key: "T" })).toBe("mod+shift+t");
  expect(pressOf({ ...keys, meta: true, key: "k" })).toBe("mod+k");
  expect(pressOf({ ...keys, alt: true, key: "ArrowLeft" })).toBe("alt+arrowleft");
});
