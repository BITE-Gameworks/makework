// One private window of the AI Node's browser (docs/ai.md, Web pages), driven over Chromium's DevTools protocol: it opens
// pages, plays what a person does on them, and gives pictures and news of the page on top.
import { maxPageText, pageWaitMs, type PageAct, type PageAnswer, type PageNews, type PageSize, type PageTrouble } from "../core/pageStream";
import type { DevTools, DevToolsEvent } from "./devtools";
import { binding, pageScript, world } from "./pageScript";

// Light pictures while a page moves (JPEG quality, and the most pixels), sharp ones to read it by.
const casts = { moving: { quality: 50, pixels: 1_300_000 }, still: { quality: 85, pixels: 4_200_000 } };
// More pictures than this aren't seen over a network, and each one is work for this computer.
const betweenPicturesMs = 60;
// A page moves once it changes this often within the time, and is still once it hasn't changed for as long.
const movesMs = 500;
const movesCount = 4;
const stillMs = 250;
// A browser that can't open even an empty page by then hangs.
const emptyPageMs = 5000;
// A busy page doesn't say what is selected on it.
const copyMs = 1000;
const maxTabs = 6;
const maxFrames = 60;
const blank = "about:blank";

type TabNews = Omit<PageNews, "number" | "files">;

// A page. Those a page opened in a new window lie on top of it, and Back leads to it again.
interface Tab {
  target: string;
  session: string;
  news: TabNews;
  // Whether there is a page in it yet, and not only the empty one it begins with.
  begun: boolean;
  // How many addresses it was sent to from here.
  sent: number;
  // Chromium's reason for the last page that didn't load, by request.
  failed: Map<string, string>;
  // Where the page script runs: its context's number and the session it belongs to.
  scripts: { context: number; session: string }[];
  // The list the person opened, and where.
  list: { context: number; session: string } | null;
}

const emptyNews = (): TabNews => ({ url: "", title: "", loading: false, canGoBack: false, canGoForward: false, cursor: "default", typing: false });

// The browser starts with the scale of the person's screen, as far as its pictures stay a size to send.
export const screenScale = ({ width, height, scale }: PageSize) =>
  Math.round(Math.max(1, Math.min(scale, 2, Math.sqrt(casts.still.pixels / (width * height)))) * 100) / 100;

// `isRefused`: whether a host can't be reached because it isn't on the public web. `agent`: how the browser introduces
// itself, for Emulation.setUserAgentOverride; null for its own way.
export interface PageWindowOptions { isRefused(host: string): boolean; agent: object | null }

const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).hostname : "");

export class PageWindow {
  private readonly tabs: Tab[] = [];
  private readonly sessions = new Map<string, Tab>();
  // The pages Chromium began with: an empty one, without which it ends, and those of its own parts.
  private readonly own = new Set<string>();
  // The next page to attach is one this window asked for.
  private expected: ((tab: Tab) => void) | null = null;
  private newsNumber = 1;
  private files = 0;
  private picture: PageAnswer["picture"] | null = null;
  private pictures = 0;
  private taken = 0;
  private lastFrame = "";
  // Chromium's numbers of the frames it waits to hear about before it draws more.
  private readonly unseen: { frame: number; session: string }[] = [];
  private lastSeen = 0;
  private casting = "";
  private pace: keyof typeof casts = "moving";
  private changes: number[] = [];
  private watched = false;
  private stillTimer: ReturnType<typeof setTimeout> | undefined;
  private seenTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly waiting = new Set<() => void>();
  private fingers: { id: number; x: number; y: number }[] = [];
  private pressed = 0;
  // A page's process died. The browser may not open another page well after that.
  private crashed = false;
  private closed = false;

  constructor(private readonly devtools: DevTools, private size: PageSize, private readonly options: PageWindowOptions) {
    devtools.onEvent = (event) => this.onEvent(event);
  }

  async start(): Promise<void> {
    const { targetInfos } = await this.devtools.send<{ targetInfos: { targetId: string; type: string }[] }>("Target.getTargets");
    for (const { targetId } of targetInfos) this.own.add(targetId);
    await Promise.all([
      this.devtools.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true }),
      this.devtools.send("Target.setDiscoverTargets", { discover: true }),
      this.autoAttach(),
    ]);
  }

  // Opens an address in a page of its own, in place of what was open. Its cookies stay. Fails when it takes a new browser.
  async go(url: string): Promise<void> {
    if (this.crashed) throw new Error("A page of this browser crashed.");
    this.leave();
    const came = new Promise<Tab>((resolve) => (this.expected = resolve));
    const hangs = setTimeout(() => this.devtools.end(), emptyPageMs);
    try {
      await this.devtools.send("Target.createTarget", { url: blank });
      this.send(await came, url);
    } finally {
      clearTimeout(hangs);
    }
  }

  // Not waited for: a slow page would keep the next request waiting too.
  private send(tab: Tab, url: string): void {
    const number = ++tab.sent;
    this.tell(tab, { url, loading: true, trouble: undefined });
    this.devtools.send<{ errorText?: string; isDownload?: boolean }>("Page.navigate", { url }, tab.session).then(({ errorText, isDownload }) => {
      // Aborted: it is a file, unless the page was sent elsewhere meanwhile.
      if (number === tab.sent && (isDownload || errorText === "net::ERR_ABORTED")) this.tell(tab, { loading: false, trouble: "file" });
    }, () => {});
  }

  resize(size: PageSize): void {
    this.size = size;
    for (const tab of this.tabs) this.fit(tab.session);
    this.recast();
  }

  // Closes what is open and keeps the window, with its cookies.
  leave(): void {
    for (const tab of [...this.tabs]) this.shut(tab);
    this.changed();
  }

  // Nobody looks at it: the page stops until someone does again.
  rest(): void {
    if (!this.watched) return;
    this.watched = false;
    this.stopCast();
    if (this.top) this.quietly("Page.setWebLifecycleState", { state: "frozen" }, this.top.session);
  }

  end(): void {
    this.closed = true;
    clearTimeout(this.stillTimer);
    clearTimeout(this.seenTimer);
    this.changed();
    this.devtools.end();
  }

  // Waits for something newer than the asker has; an empty answer when nothing came for a while.
  async next(picture: number, news: number, signal?: AbortSignal): Promise<PageAnswer> {
    this.watch();
    const until = Date.now() + pageWaitMs;
    for (;;) {
      if (this.closed) return { closed: true };
      const answer: PageAnswer = {
        ...(this.picture && this.picture.number > picture ? { picture: this.picture } : {}),
        ...(this.newsNumber > news ? { news: this.news() } : {}),
      };
      if (answer.picture) {
        this.taken = answer.picture.number;
        this.saySeen();
      }
      const left = until - Date.now();
      if (answer.picture || answer.news || left <= 0 || signal?.aborted) return answer;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          this.waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, left);
        signal?.addEventListener("abort", done, { once: true });
        this.waiting.add(done);
      });
    }
  }

  act(acts: PageAct[]): void {
    for (const act of acts) if (this.top) this.play(act, this.top);
  }

  // What is selected on the page, in whichever of its frames.
  async copy(): Promise<string> {
    const found = await Promise.race([
      Promise.all((this.top?.scripts ?? []).map((script) => this.run(script, "makeworkSelected()").catch(() => ""))),
      new Promise<string[]>((resolve) => setTimeout(resolve, copyMs, [])),
    ]);
    return String(found.find(Boolean) ?? "").slice(0, maxPageText);
  }

  private get top(): Tab | undefined {
    return this.tabs.at(-1);
  }

  private news(): PageNews {
    return { ...this.top?.news ?? emptyNews(), number: this.newsNumber, files: this.files };
  }

  private changed(): void {
    for (const wake of [...this.waiting]) wake();
  }

  private tell(tab: Tab, change: Partial<TabNews>): void {
    Object.assign(tab.news, change);
    if (tab !== this.top) return;
    this.newsNumber++;
    this.changed();
  }

  // For what needs no answer: a page that goes away meanwhile is no failure.
  private quietly(method: string, params: object, session?: string): void {
    this.devtools.send(method, params, session).catch(() => {});
  }

  private async run({ context, session }: { context: number; session: string }, expression: string): Promise<unknown> {
    const { result } = await this.devtools.send<{ result: { value?: unknown } }>("Runtime.evaluate", { expression, contextId: context, returnByValue: true }, session);
    return result.value;
  }

  // ---- pages and their frames

  private autoAttach(session?: string): Promise<unknown> {
    return this.devtools.send("Target.setAutoAttach",
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }, { type: "iframe" }] }, session);
  }

  // A new page or frame, which waits to be set up before it loads anything.
  private attached(session: string, target: { targetId: string; type: string; url: string }, parent: string): void {
    if (target.type === "iframe") {
      const tab = this.sessions.get(parent);
      if (tab) {
        this.sessions.set(session, tab);
        this.setUp(session);
      }
    } else if (!this.own.has(target.targetId) && !target.url.startsWith("chrome")) this.addTab(session, target.targetId);
    this.quietly("Runtime.runIfWaitingForDebugger", {}, session);
  }

  private addTab(session: string, target: string): void {
    const opened = this.expected;
    this.expected = null;
    if (!opened && this.tabs.length >= maxTabs) return this.quietly("Target.closeTarget", { targetId: target });
    const tab: Tab = { target, session, news: emptyNews(), begun: !opened, sent: 0, failed: new Map(), scripts: [], list: null };
    this.sessions.set(session, tab);
    this.setUp(session);
    this.fit(session);
    for (const [method, params] of [
      ["Emulation.setFocusEmulationEnabled", { enabled: true }],
      ["Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }],
      ["Page.setInterceptFileChooserDialog", { enabled: true }],
    ] as const) this.quietly(method, params, session);
    this.tabs.push(tab);
    this.tell(tab, { canGoBack: this.tabs.length > 1 });
    this.recast();
    if (!opened) void this.enter(tab, session, target).catch(() => {});
    opened?.(tab);
  }

  private setUp(session: string): void {
    if (this.options.agent) this.quietly("Emulation.setUserAgentOverride", this.options.agent, session);
    for (const [method, params] of [
      ["Page.enable", {}],
      ["Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 }],
      // Without a network of its own, the browser would tell pages it is offline.
      ["Network.overrideNetworkState", { offline: false, latency: 1, downloadThroughput: -1, uploadThroughput: -1 }],
    ] as const) this.quietly(method, params, session);
    this.autoAttach(session).catch(() => {});
  }

  // Puts the page script into a frame. Not as a script for each new page: those can tell something only while DevTools'
  // Runtime events are on, which pages can notice.
  private async enter(tab: Tab, session: string, frameId: string): Promise<void> {
    const { executionContextId: context } = await this.devtools.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId, worldName: world }, session);
    tab.scripts.push({ context, session });
    if (tab.scripts.length > maxFrames) tab.scripts.shift();
    this.quietly("Runtime.addBinding", { name: binding, executionContextId: context }, session);
    this.quietly("Runtime.evaluate", { expression: pageScript, contextId: context }, session);
  }

  private troubleOf(url: string, reason: string): PageTrouble {
    if (/CERT|SSL/.test(reason)) return "certificate";
    // Blocked: an address the browser's policy forbids.
    return /BLOCKED/.test(reason) || this.options.isRefused(hostOf(url)) ? "refused" : "unreachable";
  }

  private shut(tab: Tab): void {
    this.quietly("Target.closeTarget", { targetId: tab.target });
    this.drop(tab);
  }

  private drop(tab: Tab): void {
    const at = this.tabs.indexOf(tab);
    if (at < 0) return;
    const wasTop = tab === this.top;
    this.tabs.splice(at, 1);
    for (const [session, of] of this.sessions) if (of === tab) this.sessions.delete(session);
    if (!wasTop) return;
    this.picture = null;
    this.recast();
    if (this.top) this.tell(this.top, {});
  }

  private async noteHistory(tab: Tab): Promise<void> {
    const { entries, currentIndex } = await this.history(tab);
    const first = entries.findIndex((entry) => entry.url !== blank);
    const { title = "" } = entries[currentIndex] ?? {};
    this.tell(tab, {
      canGoBack: this.tabs.indexOf(tab) > 0 || (first >= 0 && currentIndex > first), canGoForward: currentIndex < entries.length - 1,
      ...(title ? { title } : {}),
    });
  }

  private history(tab: Tab): Promise<{ currentIndex: number; entries: { id: number; url: string; title: string }[] }> {
    return this.devtools.send("Page.getNavigationHistory", {}, tab.session);
  }

  private async move(tab: Tab, by: -1 | 1): Promise<void> {
    const { entries, currentIndex } = await this.history(tab);
    const to = entries[currentIndex + by];
    if (to && to.url !== blank) this.quietly("Page.navigateToHistoryEntry", { entryId: to.id }, tab.session);
    else if (by < 0 && this.tabs.indexOf(tab) > 0) this.shut(tab);
  }

  // ---- pictures

  private fit(session: string): void {
    const { width, height, touch } = this.size;
    // 0: the browser's own scale. Another one here would show in pages, but not in their pictures.
    this.quietly("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: touch }, session);
    this.quietly("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: touch ? 5 : 1 }, session);
  }

  private watch(): void {
    if (this.watched) return;
    this.watched = true;
    if (this.top) this.quietly("Page.setWebLifecycleState", { state: "active" }, this.top.session);
    this.recast();
  }

  private stopCast(): void {
    clearTimeout(this.stillTimer);
    if (this.casting) this.quietly("Page.stopScreencast", {}, this.casting);
    this.casting = "";
    this.unseen.length = 0;
  }

  private recast(pace: keyof typeof casts = "moving"): void {
    this.stopCast();
    if (!this.watched || !this.top) return;
    this.pace = pace;
    this.changes = [];
    this.lastFrame = "";
    this.casting = this.top.session;
    const { width, height, scale } = this.size;
    const { quality, pixels } = casts[pace];
    const by = Math.min(Math.max(scale, 1), 2, Math.sqrt(pixels / (width * height)));
    this.quietly("Page.startScreencast", { format: "jpeg", quality, maxWidth: Math.round(width * by), maxHeight: Math.round(height * by) }, this.casting);
    if (pace === "moving") this.waitForStill();
  }

  private waitForStill(): void {
    clearTimeout(this.stillTimer);
    this.stillTimer = setTimeout(() => this.recast("still"), stillMs);
  }

  private onFrame(data: string, frame: number, session: string): void {
    if (session !== this.casting) return;
    this.unseen.push({ frame, session });
    // Chromium also sends a picture when nothing changed.
    if (data !== this.lastFrame && this.top?.begun) {
      this.lastFrame = data;
      this.picture = { number: ++this.pictures, type: "image/jpeg", data };
      this.changed();
      this.followPace();
    }
    this.saySeen();
  }

  private followPace(): void {
    if (this.pace === "moving") return this.waitForStill();
    const now = Date.now();
    this.changes = [...this.changes.filter((at) => now - at < movesMs), now];
    if (this.changes.length >= movesCount) this.recast();
  }

  // Lets Chromium draw the next frame, once the last picture was taken and not too soon after the one before. It keeps a
  // few on their way, so they are answered one by one.
  private saySeen(): void {
    clearTimeout(this.seenTimer);
    if (!this.unseen.length || (this.picture && this.picture.number > this.taken)) return;
    const wait = this.lastSeen + betweenPicturesMs - Date.now();
    if (wait <= 0) {
      this.lastSeen = Date.now();
      const { frame, session } = this.unseen.shift()!;
      this.quietly("Page.screencastFrameAck", { sessionId: frame }, session);
    }
    if (this.unseen.length) this.seenTimer = setTimeout(() => this.saySeen(), wait > 0 ? wait : betweenPicturesMs);
  }

  // ---- what the person does

  private play(act: PageAct, tab: Tab): void {
    const { session } = tab;
    // Scrolling: no need to wait for the page to be seen moving.
    if (this.pace === "still" && (act.type === "wheel" || (act.type === "touch" && this.fingers.length && act.points.length))) this.recast();
    switch (act.type) {
      case "mouse": {
        const { what, x, y, button, clicks, held } = act;
        const bit = [1, 4, 2][button];
        if (what === "down") this.pressed |= bit;
        if (what === "up") this.pressed &= ~bit;
        const name = ["left", "middle", "right"][button];
        return this.quietly("Input.dispatchMouseEvent", {
          type: { move: "mouseMoved", down: "mousePressed", up: "mouseReleased" }[what], x, y, modifiers: held, buttons: this.pressed,
          button: what === "move" && !this.pressed ? "none" : name, clickCount: what === "move" ? 0 : clicks,
        }, session);
      }
      case "wheel": return this.quietly("Input.dispatchMouseEvent", { type: "mouseWheel", x: act.x, y: act.y, deltaX: act.dx, deltaY: act.dy, modifiers: act.held }, session);
      case "touch": {
        const were = new Set(this.fingers.map((f) => f.id));
        const type = !act.points.length ? "touchEnd" : act.points.some((p) => !were.has(p.id)) ? "touchStart" : "touchMove";
        if (type === "touchEnd" && !were.size) return;
        this.fingers = act.points;
        return this.quietly("Input.dispatchTouchEvent", { type, touchPoints: act.points }, session);
      }
      case "key": return this.quietly("Input.dispatchKeyEvent", {
        type: act.what === "up" ? "keyUp" : act.text ? "keyDown" : "rawKeyDown", key: act.key, code: act.code, windowsVirtualKeyCode: act.number, modifiers: act.held,
        ...(act.text && act.what === "down" ? { text: act.text, unmodifiedText: act.text } : {}),
      }, session);
      case "text": return this.quietly("Input.insertText", { text: act.text }, session);
      case "go":
        if (act.way === "reload") {
          if (tab.begun) return this.quietly("Page.reload", {}, session);
          // Chromium takes no address again while it still waits for it.
          this.quietly("Page.stopLoading", {}, session);
          return this.send(tab, tab.news.url);
        }
        return void this.move(tab, act.way === "back" ? -1 : 1).catch(() => {});
      case "pick": {
        const { list } = tab;
        tab.list = null;
        this.tell(tab, { list: undefined });
        if (list && act.option !== null) void this.run(list, `makeworkPick(${Math.trunc(act.option)})`).catch(() => {});
        return;
      }
      case "answer": {
        if (!tab.news.question) return;
        this.tell(tab, { question: undefined });
        return this.quietly("Page.handleJavaScriptDialog", { accept: act.yes, promptText: act.text ?? "" }, session);
      }
    }
  }

  // ---- what the browser says

  private onEvent({ method, params, sessionId = "" }: DevToolsEvent): void {
    if (method === "Target.attachedToTarget") return this.attached(params.sessionId, params.targetInfo, sessionId);
    if (method === "Target.detachedFromTarget") {
      const tab = this.sessions.get(params.sessionId);
      this.sessions.delete(params.sessionId);
      if (tab?.session === params.sessionId) this.drop(tab!);
      return;
    }
    if (method === "Browser.downloadWillBegin") return this.noFile();
    if (method === "Target.targetCrashed") {
      this.crashed = true;
      const tab = this.tabs.find((t) => t.target === params.targetId);
      return tab && this.tell(tab, { loading: false, trouble: "crashed" });
    }
    const tab = this.sessions.get(sessionId);
    if (tab) this.onPageEvent(tab, method, params, sessionId);
  }

  private onPageEvent(tab: Tab, method: string, params: DevToolsEvent["params"], session: string): void {
    // A page's main frame goes by the same id as the page.
    const ofPage = session === tab.session && (params.frameId ?? params.frame?.id) === tab.target;
    switch (method) {
      case "Page.screencastFrame": return this.onFrame(params.data, params.sessionId, session);
      case "Page.frameStartedLoading": return ofPage ? this.tell(tab, { loading: true }) : undefined;
      case "Page.frameStoppedLoading":
        if (!ofPage) return;
        this.tell(tab, { loading: false });
        return void this.noteHistory(tab).catch(() => {});
      case "Page.navigatedWithinDocument":
        if (!ofPage) return;
        this.tell(tab, { url: params.url });
        return void this.noteHistory(tab).catch(() => {});
      case "Page.frameNavigated": {
        void this.enter(tab, session, params.frame.id).catch(() => {});
        if (!ofPage) return;
        const { url, unreachableUrl, loaderId } = params.frame;
        const reason = unreachableUrl ? tab.failed.get(loaderId) ?? tab.failed.get("") ?? "" : "";
        tab.failed.clear();
        if (url === blank && !unreachableUrl) return;
        if (!tab.begun) {
          tab.begun = true;
          this.recast();
        }
        tab.list = null;
        this.tell(tab, { url: unreachableUrl || url, title: "", list: undefined, trouble: unreachableUrl ? this.troubleOf(unreachableUrl, reason) : undefined, typing: false, cursor: "default" });
        return void this.noteHistory(tab).catch(() => {});
      }
      case "Network.loadingFailed":
        if (params.type !== "Document") return;
        tab.failed.set(params.requestId, params.errorText);
        return void tab.failed.set("", params.errorText);
      case "Page.javascriptDialogOpening":
        if (params.type === "beforeunload") return this.quietly("Page.handleJavaScriptDialog", { accept: true }, session);
        return this.tell(tab, { question: { kind: params.type, text: String(params.message).slice(0, 2000), filled: String(params.defaultPrompt ?? "").slice(0, 2000) } });
      case "Page.javascriptDialogClosed": return this.tell(tab, { question: undefined });
      case "Page.fileChooserOpened": return this.noFile();
      case "Runtime.bindingCalled": return this.onScript(tab, params, session);
    }
  }

  private noFile(): void {
    this.files++;
    if (this.top) this.tell(this.top, {});
  }

  private onScript(tab: Tab, params: { payload: string; executionContextId: number }, session: string): void {
    const script = { context: params.executionContextId, session };
    let said: { title?: string; cursor?: string; typing?: boolean; list?: { options: { label: string; off: boolean }[]; picked: number } };
    try {
      said = JSON.parse(params.payload);
    } catch {
      return;
    }
    if (typeof said.title === "string") this.tell(tab, { title: said.title });
    if (typeof said.cursor === "string") this.tell(tab, { cursor: said.cursor });
    if (typeof said.typing === "boolean") this.tell(tab, { typing: said.typing });
    if (said.list) {
      tab.list = script;
      this.tell(tab, { list: { picked: said.list.picked, options: said.list.options.map(({ label, off }) => ({ label, ...(off ? { off: true as const } : {}) })) } });
    }
  }
}
