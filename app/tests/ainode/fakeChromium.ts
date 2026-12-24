// A browser for the AI Node's pages: it answers over the DevTools protocol as Chromium does, one page after another.
import { connect } from "node:net";
import type { Duplex } from "node:stream";

export interface Said { method: string; params: Record<string, unknown>; session?: string }
type Params = Record<string, unknown>;

export class FakeChromium {
  readonly said: Said[] = [];
  // Overrides an answer; what it returns is sent back, and nothing at all for "silence".
  readonly answers: Record<string, (params: Params, session?: string) => object | Error | "silence"> = {};
  private made = 0;
  private frames = 0;
  private rest = "";

  constructor(private readonly stream: Duplex) {
    stream.on("data", (chunk: Buffer) => {
      const parts = (this.rest + chunk.toString("utf8")).split("\0");
      this.rest = parts.pop()!;
      for (const part of parts) this.take(JSON.parse(part));
    });
    stream.on("error", () => {});
  }

  static at(socket: string): FakeChromium {
    return new FakeChromium(connect(socket));
  }

  emit(method: string, params: object = {}, session?: string): void {
    this.write({ method, params, ...(session ? { sessionId: session } : {}) });
  }

  count = (method: string) => this.said.filter((s) => s.method === method).length;
  last = (method: string) => this.said.findLast((s) => s.method === method);

  // A page of its own, as window.open and "open in a new tab" make them.
  openTab(url = "about:blank"): string {
    const at = ++this.made;
    this.emit("Target.attachedToTarget", { sessionId: `s${at}`, targetInfo: { targetId: `t${at}`, type: "page", url }, waitingForDebugger: true });
    return `s${at}`;
  }

  // The page in `session` goes to an address, or fails to for a `reason`.
  arrive(session: string, url: string, reason?: string): void {
    const id = session.replace("s", "t");
    const loaderId = `l${url}`;
    this.emit("Page.frameStartedLoading", { frameId: id }, session);
    if (reason) this.emit("Network.loadingFailed", { requestId: loaderId, type: "Document", errorText: reason }, session);
    this.emit("Page.frameNavigated", { frame: { id, loaderId, url: reason ? "chrome-error://chromewebdata/" : url, ...(reason ? { unreachableUrl: url } : {}) } }, session);
    this.emit("Page.frameStoppedLoading", { frameId: id }, session);
  }

  picture(data: string, session: string): number {
    this.emit("Page.screencastFrame", { data, metadata: {}, sessionId: ++this.frames }, session);
    return this.frames;
  }

  end(): void {
    this.stream.destroy();
  }

  private take({ id, method, params, sessionId }: { id: number; method: string; params: Params; sessionId?: string }): void {
    this.said.push({ method, params, session: sessionId });
    const answer = this.answers[method]?.(params, sessionId) ?? this.usual(method, params, sessionId);
    if (answer === "silence") return;
    this.write(answer instanceof Error ? { id, error: { message: answer.message } } : { id, result: answer, ...(sessionId ? { sessionId } : {}) });
  }

  private usual(method: string, params: Params, session?: string): object {
    if (method === "Target.getTargets") return { targetInfos: [{ targetId: "own", type: "page", url: "about:blank" }] };
    if (method === "Target.createTarget") return { targetId: this.openTab(String(params.url)).replace("s", "t") };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Page.getNavigationHistory") return { currentIndex: 0, entries: [{ id: 1, url: "https://example.com/", title: "Example" }] };
    if (method === "Page.navigate" && session) queueMicrotask(() => this.arrive(session, String(params.url)));
    if (method === "Runtime.evaluate") return { result: { value: "" } };
    return {};
  }

  private write(message: object): void {
    this.stream.write(`${JSON.stringify(message)}\0`);
  }
}
