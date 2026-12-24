import { duplexPair } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DevTools } from "../../src/ainode/devtools";
import { PageWindow, screenScale } from "../../src/ainode/pageWindow";
import type { PageAct, PageAnswer } from "../../src/core/pageStream";
import { FakeChromium } from "./fakeChromium";

const size = { width: 1000, height: 800, scale: 1, touch: false };
const open: PageWindow[] = [];
afterEach(() => void open.splice(0).forEach((w) => w.end()));

async function setUp({ agent = null as object | null } = {}) {
  const [ours, theirs] = duplexPair();
  const chromium = new FakeChromium(theirs);
  const window = new PageWindow(new DevTools(ours), size, { isRefused: (host) => host === "secret.example", agent });
  open.push(window);
  await window.start();
  const seen = { picture: 0, news: 0 };
  // The next answer, as the app asks for it.
  const next = async (): Promise<PageAnswer> => {
    const answer = await window.next(seen.picture, seen.news);
    seen.picture = answer.picture?.number ?? seen.picture;
    seen.news = answer.news?.number ?? seen.news;
    return answer;
  };
  const until = async (ready: (answer: PageAnswer) => boolean): Promise<PageAnswer> => {
    for (;;) {
      const answer = await next();
      if (answer.closed || ready(answer)) return answer;
    }
  };
  // Keeps asking, as an app does while its view is shown.
  const watch = () => void until(() => false);
  // Lets what is on its way arrive.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const act = (...acts: PageAct[]) => window.act(acts);
  return { chromium, window, next, until, watch, settle, act };
}

describe("a private window on the AI Node", () => {
  it("opens a page and tells about it", async () => {
    const { chromium, window, until } = await setUp();
    await window.go("https://example.com/");
    const { news } = await until((a) => !!a.news?.title);
    expect(news).toMatchObject({ url: "https://example.com/", loading: false, title: "Example", canGoBack: false, canGoForward: false, files: 0 });
    expect(news!.trouble).toBeUndefined();
    // Nothing is saved, and the page isn't told that nobody has it in front.
    expect(chromium.last("Browser.setDownloadBehavior")!.params).toMatchObject({ behavior: "deny" });
    expect(chromium.last("Emulation.setFocusEmulationEnabled")!.params).toEqual({ enabled: true });
    expect(chromium.count("Emulation.setUserAgentOverride")).toBe(0);
  });

  it("introduces itself as told, in every page and frame", async () => {
    const { chromium, window, settle } = await setUp({ agent: { userAgent: "Phone" } });
    await window.go("https://example.com/");
    chromium.emit("Target.attachedToTarget", { sessionId: "f1", targetInfo: { targetId: "frame", type: "iframe", url: "https://ads.example/" }, waitingForDebugger: true }, "s1");
    await settle();
    expect(chromium.said.filter((s) => s.method === "Emulation.setUserAgentOverride").map((s) => s.session)).toEqual(["s1", "f1"]);
  });

  it("draws no more pictures than are taken", async () => {
    const { chromium, window, next, until, settle } = await setUp();
    await window.go("https://example.com/");
    await until((a) => a.news?.loading === false);
    chromium.picture("AA", "s1");
    const { picture } = await until((a) => !!a.picture);
    expect(picture).toMatchObject({ type: "image/jpeg", data: "AA" });
    const told = chromium.count("Page.screencastFrameAck");
    chromium.picture("BB", "s1");
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(chromium.count("Page.screencastFrameAck")).toBe(told);
    expect((await until((a) => !!a.picture)).picture!.data).toBe("BB");
    await vi.waitFor(() => expect(chromium.count("Page.screencastFrameAck")).toBe(told + 1));
    // The same picture again isn't sent.
    chromium.picture("BB", "s1");
    const waited = next();
    await settle();
    chromium.picture("CC", "s1");
    expect((await waited).picture!.data).toBe("CC");
  });

  it("asks for sharp pictures once a page is still, and for light ones when it scrolls", async () => {
    const { chromium, window, watch, act, settle } = await setUp();
    await window.go("https://example.com/");
    watch();
    await vi.waitFor(() => expect(chromium.last("Page.startScreencast")!.params).toMatchObject({ quality: 85 }));
    act({ type: "wheel", x: 1, y: 1, dx: 0, dy: 100, held: 0 });
    await settle();
    expect(chromium.last("Page.startScreencast")!.params).toMatchObject({ quality: 50 });
    expect(chromium.last("Input.dispatchMouseEvent")!.params).toMatchObject({ type: "mouseWheel", deltaY: 100 });
  });

  it("stops the page while nobody looks at it", async () => {
    const { chromium, window, until, watch, settle } = await setUp();
    await window.go("https://example.com/");
    await until((a) => a.news?.loading === false);
    window.rest();
    await settle();
    expect(chromium.last("Page.setWebLifecycleState")!.params).toEqual({ state: "frozen" });
    expect(chromium.said.findLastIndex((s) => s.method === "Page.stopScreencast")).toBeGreaterThan(chromium.said.findLastIndex((s) => s.method === "Page.startScreencast"));
    watch();
    await settle();
    expect(chromium.last("Page.setWebLifecycleState")!.params).toEqual({ state: "active" });
  });

  it("puts what opens in a new tab on top, and Back leads out of it", async () => {
    const { chromium, window, until, act } = await setUp();
    await window.go("https://example.com/");
    await until((a) => a.news?.loading === false);
    const session = chromium.openTab();
    chromium.arrive(session, "https://example.net/new");
    chromium.answers["Page.getNavigationHistory"] = (_, at) => ({ currentIndex: 0, entries: [{ id: 1, url: at === session ? "https://example.net/new" : "https://example.com/", title: "" }] });
    expect((await until((a) => a.news?.loading === false && a.news.canGoBack)).news).toMatchObject({ url: "https://example.net/new" });
    act({ type: "go", way: "back" });
    expect((await until((a) => a.news?.url === "https://example.com/")).news).toMatchObject({ canGoBack: false });
    expect(chromium.last("Target.closeTarget")!.params).toEqual({ targetId: "t2" });
  });

  it("closes tabs a page keeps opening", async () => {
    const { chromium, window, settle } = await setUp();
    await window.go("https://example.com/");
    for (let i = 0; i < 8; i++) chromium.openTab();
    await settle();
    expect(chromium.count("Target.closeTarget")).toBe(3);
  });

  it("leaves the browser's own pages alone", async () => {
    const { chromium, window, settle } = await setUp();
    await window.go("https://example.com/");
    chromium.openTab("chrome://omnibox-popup.top-chrome/");
    await settle();
    expect(chromium.said.filter((s) => s.method === "Page.enable").map((s) => s.session)).toEqual(["s1"]);
  });

  it("says why there is no page", async () => {
    const { chromium, window, until } = await setUp();
    const troubleAt = async (url: string, reason: string) => {
      chromium.answers["Page.navigate"] = (_, session) => {
        queueMicrotask(() => chromium.arrive(session!, url, reason));
        return { errorText: reason };
      };
      await window.go(url);
      return (await until((a) => !!a.news?.trouble)).news!;
    };
    expect(await troubleAt("https://dead.example/", "net::ERR_SOCKS_CONNECTION_FAILED")).toMatchObject({ url: "https://dead.example/", trouble: "unreachable" });
    expect((await troubleAt("https://secret.example/", "net::ERR_SOCKS_CONNECTION_FAILED")).trouble).toBe("refused");
    expect((await troubleAt("https://old.example/", "net::ERR_CERT_DATE_INVALID")).trouble).toBe("certificate");
    expect((await troubleAt("https://policy.example/", "net::ERR_BLOCKED_BY_ADMINISTRATOR")).trouble).toBe("refused");
    chromium.answers["Page.navigate"] = () => ({ errorText: "net::ERR_ABORTED" });
    await window.go("https://example.com/file.zip");
    expect((await until((a) => !!a.news?.trouble)).news).toMatchObject({ url: "https://example.com/file.zip", trouble: "file", loading: false });
    chromium.emit("Target.targetCrashed", { targetId: "t5" });
    expect((await until((a) => a.news?.trouble === "crashed")).news!.loading).toBe(false);
    // The next one takes a new browser.
    await expect(window.go("https://example.com/")).rejects.toThrow("crashed");
  });

  it("doesn't wait for a slow page", async () => {
    const { chromium, window, until, act, settle } = await setUp();
    let abort = () => {};
    chromium.answers["Page.navigate"] = () => "silence";
    await window.go("https://slow.example/");
    expect((await until((a) => a.news?.loading === true)).news).toMatchObject({ url: "https://slow.example/" });
    // Reloading asks for it again, and the first request's end is no trouble.
    chromium.answers["Page.navigate"] = (_, session) => {
      abort = () => chromium.arrive(session!, "https://slow.example/");
      return { errorText: undefined };
    };
    act({ type: "go", way: "reload" });
    await settle();
    expect(chromium.said.filter((s) => /navigate|reload|stopLoading/.test(s.method)).map((s) => s.method)).toEqual(["Page.navigate", "Page.stopLoading", "Page.navigate"]);
    abort();
    expect((await until((a) => a.news?.loading === false)).news!.trouble).toBeUndefined();
    // Neither does copying from one that is busy.
    chromium.answers["Runtime.evaluate"] = () => "silence";
    expect(await window.copy()).toBe("");
  });

  it("shows the page's questions and passes on the answer", async () => {
    const { chromium, window, until, act, settle } = await setUp();
    await window.go("https://example.com/");
    await until((a) => a.news?.loading === false);
    chromium.emit("Page.javascriptDialogOpening", { type: "prompt", message: "Name?", defaultPrompt: "Ann" }, "s1");
    expect((await until((a) => !!a.news?.question)).news!.question).toEqual({ kind: "prompt", text: "Name?", filled: "Ann" });
    act({ type: "answer", yes: true, text: "Bob" });
    expect((await until((a) => !!a.news && !a.news.question)).news).not.toHaveProperty("question.kind");
    expect(chromium.last("Page.handleJavaScriptDialog")!.params).toEqual({ accept: true, promptText: "Bob" });
    // Leaving isn't up to the page.
    chromium.emit("Page.javascriptDialogOpening", { type: "beforeunload", message: "" }, "s1");
    await settle();
    expect(chromium.last("Page.handleJavaScriptDialog")!.params).toEqual({ accept: true });
  });

  it("shows a list of the page and picks from it", async () => {
    const { chromium, window, until, act, settle } = await setUp();
    await window.go("https://example.com/");
    await until((a) => a.news?.loading === false);
    const say = (what: object) => chromium.emit("Runtime.bindingCalled", { name: "makeworkTell", payload: JSON.stringify(what), executionContextId: 1 }, "s1");
    say({ typing: true, cursor: "text" });
    expect((await until((a) => !!a.news?.typing)).news!.cursor).toBe("text");
    say({ list: { options: [{ label: "One", off: false }, { label: "Two", off: true }], picked: 0 } });
    expect((await until((a) => !!a.news?.list)).news!.list).toEqual({ options: [{ label: "One" }, { label: "Two", off: true }], picked: 0 });
    act({ type: "pick", option: 1 });
    await settle();
    expect(chromium.last("Runtime.evaluate")!.params).toMatchObject({ expression: "makeworkPick(1)", contextId: 1 });
    // What a page could send in its place is no reason to stop.
    chromium.emit("Runtime.bindingCalled", { name: "makeworkTell", payload: "{", executionContextId: 1 }, "s1");
    await settle();
  });

  it("counts files a page wants to save or take", async () => {
    const { chromium, window, until } = await setUp();
    await window.go("https://example.com/");
    chromium.emit("Browser.downloadWillBegin", { url: "https://example.com/x.zip" });
    chromium.emit("Page.fileChooserOpened", { mode: "selectSingle" }, "s1");
    expect((await until((a) => a.news?.files === 2)).news!.trouble).toBeUndefined();
  });

  it("plays presses, keys and fingers", async () => {
    const { chromium, window, act, settle } = await setUp();
    await window.go("https://example.com/");
    await settle();
    act(
      { type: "mouse", what: "down", x: 5, y: 6, button: 2, clicks: 1, held: 8 }, { type: "mouse", what: "move", x: 7, y: 6, button: 0, clicks: 0, held: 0 },
      { type: "mouse", what: "up", x: 7, y: 6, button: 2, clicks: 1, held: 0 },
      { type: "key", what: "down", key: "a", code: "KeyA", number: 65, held: 0, text: "a" }, { type: "key", what: "down", key: "a", code: "KeyA", number: 65, held: 2 },
      { type: "touch", points: [{ id: 1, x: 1, y: 1 }] }, { type: "touch", points: [{ id: 1, x: 1, y: 9 }] }, { type: "touch", points: [] }, { type: "touch", points: [] },
      { type: "text", text: "żółw" }, { type: "go", way: "reload" },
    );
    await settle();
    const did = (method: string) => chromium.said.filter((s) => s.method === method).map((s) => s.params);
    expect(did("Input.dispatchMouseEvent")).toMatchObject([
      { type: "mousePressed", button: "right", buttons: 2, modifiers: 8, clickCount: 1 }, { type: "mouseMoved", buttons: 2, x: 7 }, { type: "mouseReleased", button: "right", buttons: 0 },
    ]);
    expect(did("Input.dispatchKeyEvent")).toMatchObject([{ type: "keyDown", text: "a", windowsVirtualKeyCode: 65 }, { type: "rawKeyDown", modifiers: 2 }]);
    expect(did("Input.dispatchTouchEvent").map((p) => p.type)).toEqual(["touchStart", "touchMove", "touchEnd"]);
    expect(did("Input.insertText")).toEqual([{ text: "żółw" }]);
    expect(did("Page.reload")).toHaveLength(1);
  });

  it("keeps nothing open once it is left", async () => {
    const { chromium, window, settle } = await setUp();
    await window.go("https://example.com/");
    chromium.openTab();
    await settle();
    window.leave();
    await settle();
    expect(chromium.count("Target.closeTarget")).toBe(2);
    await window.go("https://example.net/");
    expect((await window.next(0, 0)).news).toMatchObject({ url: "https://example.net/", canGoBack: false });
  });
});

describe("a screen's scale", () => {
  it("is the person's, up to twice, and less on a large one", () => {
    expect(screenScale(size)).toBe(1);
    expect(screenScale({ width: 390, height: 700, scale: 3, touch: true })).toBe(2);
    expect(screenScale({ width: 1280, height: 800, scale: 2, touch: false })).toBe(2);
    expect(screenScale({ width: 2560, height: 1440, scale: 2, touch: false })).toBeCloseTo(1.07, 1);
  });
});
