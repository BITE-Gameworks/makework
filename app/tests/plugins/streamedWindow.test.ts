import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PageAnswer, PageAsk, PageNews } from "../../src/core/pageStream";
import { StreamedWindow } from "../../src/plugins/streamedWindow";

const size = { width: 800, height: 600, scale: 1, touch: false };
const news = (number: number, url = "https://example.com/"): PageNews =>
  ({ number, url, title: "", loading: false, canGoBack: false, canGoForward: false, cursor: "default", typing: false, files: 0 });
const click = { type: "mouse", what: "down", x: 1, y: 1, button: 0, clicks: 1, held: 0 } as const;

// An AI Node that opens windows named w1, w2, ... `next` waits until the test says something.
function setUp() {
  const asked: PageAsk[] = [];
  let opened = 0;
  let tell: ((answer: PageAnswer) => void) | null = null;
  let refuse: ((why: Error) => void) | null = null;
  const node = { gone: false, closed: new Set<string>(), slow: 0 };
  const source = {
    name: "Box",
    ask: vi.fn(async (ask: PageAsk, signal?: AbortSignal): Promise<PageAnswer> => {
      asked.push(ask);
      if (node.gone) throw new Error("Failed to fetch");
      if (node.slow) await new Promise((resolve) => setTimeout(resolve, node.slow));
      if (ask.do === "open") return { id: `w${++opened}` };
      if (node.closed.has(ask.id)) return { closed: true };
      if (ask.do === "copy") return { text: "copied" };
      if (ask.do !== "next") return {};
      return new Promise((resolve, reject) => {
        [tell, refuse] = [resolve, reject];
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    }),
  };
  const events = { onPicture: vi.fn(async () => {}), onNews: vi.fn(), onLost: vi.fn() };
  const window = new StreamedWindow(source, size, "en", events);
  const said = () => asked.filter((a) => a.do !== "next").map((a) => (a.do === "go" ? `go ${a.id} ${a.url}` : a.do === "act" ? `act ${a.acts.length}` : "id" in a ? `${a.do} ${a.id}` : a.do));
  const waiting = () => asked.filter((a) => a.do === "next").length;
  return { window, node, events, asked, said, waiting, answer: (a: PageAnswer) => tell!(a), fail: (e: Error) => refuse!(e) };
}
const settle = (ms = 50) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a window on an AI Node", () => {
  it("opens a page and asks for more than it has seen", async () => {
    const { window, events, asked, said, answer } = setUp();
    await window.open();
    await window.go("https://example.com/");
    await settle();
    expect(asked[0]).toEqual({ do: "open", size, language: "en" });
    expect(said()).toEqual(["open", "go w1 https://example.com/"]);
    answer({ news: news(3), picture: { number: 7, type: "image/jpeg", data: "A" } });
    await settle();
    expect(events.onNews).toHaveBeenCalledWith(news(3));
    expect(events.onPicture).toHaveBeenCalledOnce();
    expect(asked.at(-1)).toEqual({ do: "next", id: "w1", picture: 7, news: 3 });
    expect(await window.copy()).toBe("copied");
  });

  it("sends everything in order, and what was done meanwhile together", async () => {
    const { window, node, said } = setUp();
    await window.open();
    await window.go("https://example.com/");
    node.slow = 100;
    window.act(click);
    await settle(10);
    window.act(click);
    window.act(click);
    window.leave();
    void window.go("https://example.net/");
    window.act(click);
    await settle(1000);
    expect(said().slice(2)).toEqual(["act 1", "act 3", "leave w1", "go w1 https://example.net/"]);
  });

  it("rests while hidden and goes on when shown", async () => {
    const { window, said, waiting } = setUp();
    await window.open();
    await window.go("https://example.com/");
    await settle();
    expect(waiting()).toBe(1);
    window.rest(true);
    window.rest(true);
    await settle(60_000);
    expect(said().at(-1)).toBe("rest w1");
    expect(waiting()).toBe(1);
    window.rest(false);
    await settle();
    expect(waiting()).toBe(2);
  });

  it("opens the page it was at again when its window was closed for resting long", async () => {
    const { window, node, events, said, answer } = setUp();
    await window.open();
    await window.go("https://example.com/");
    await settle();
    answer({ news: news(1, "https://example.com/deeper") });
    await settle();
    window.rest(true);
    await settle();
    node.closed.add("w1");
    window.rest(false);
    await settle();
    expect(said().slice(-3)).toEqual(["go w1 https://example.com/deeper", "open", "go w2 https://example.com/deeper"]);
    // One that closes again at once isn't opened forever.
    node.closed.add("w2");
    answer({ closed: true });
    await settle(10_000);
    expect(events.onLost).toHaveBeenCalledOnce();
    expect(said().filter((s) => s === "open")).toHaveLength(2);
  });

  it("tries again before it says the AI Node is gone, and starts anew when asked", async () => {
    const { window, node, events, fail, said } = setUp();
    await window.open();
    await window.go("https://example.com/");
    await settle();
    fail(new Error("Failed to fetch"));
    await settle(1500);
    expect(events.onLost).not.toHaveBeenCalled();
    node.gone = true;
    fail(new Error("Failed to fetch"));
    await settle(10_000);
    expect(events.onLost).toHaveBeenCalledOnce();
    node.gone = false;
    await window.go("https://example.com/");
    expect(said().at(-1)).toBe("go w1 https://example.com/");
  });

  it("closes a window that was still opening", async () => {
    const { window, node, said } = setUp();
    node.slow = 500;
    const opened = window.open();
    window.close();
    await settle(2000);
    await opened;
    expect(said()).toEqual(["open", "close w1"]);
  });
});
