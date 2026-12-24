import { describe, expect, it } from "vitest";
import { checkPageAsk, readPageAnswer } from "../../src/core/pageStream";

const size = { width: 1280, height: 800, scale: 2, touch: false };

describe("asking an AI Node to show a page", () => {
  it("takes what the app sends", () => {
    for (const ask of [
      { do: "open", size }, { do: "open", size, language: "pt-BR" }, { do: "go", id: "w", url: "https://example.com/a?b=c" }, { do: "size", id: "w", size },
      { do: "next", id: "w", picture: 3, news: 4 }, { do: "copy", id: "w" }, { do: "rest", id: "w" }, { do: "leave", id: "w" }, { do: "close", id: "w" },
      { do: "act", id: "w", acts: [
        { type: "mouse", what: "down", x: 1, y: 2, button: 2, clicks: 1, held: 8 }, { type: "wheel", x: 1, y: 2, dx: 0, dy: 40, held: 0 }, { type: "touch", points: [{ id: 1, x: 1, y: 2 }] },
        { type: "key", what: "down", key: "a", code: "KeyA", number: 65, held: 0, text: "a" }, { type: "text", text: "words" }, { type: "go", way: "back" },
        { type: "pick", option: null }, { type: "answer", yes: true, text: "Ann" },
      ] },
    ]) expect(checkPageAsk(ask)).toEqual(ask);
  });

  it("refuses what isn't a request", () => {
    for (const ask of [
      null, {}, { do: "open" }, { do: "go", id: "w", url: "file:///etc/passwd" }, { do: "go", url: "https://example.com" }, { do: "next", id: "w" }, { do: "run", id: "w" },
      { do: "act", id: "w", acts: [{ type: "mouse", what: "down", x: "1", y: 2, button: 0, clicks: 1, held: 0 }] },
      { do: "act", id: "w", acts: [{ type: "mouse", what: "down", x: 1, y: 2, button: 7, clicks: 1, held: 0 }] },
      { do: "act", id: "w", acts: [{ type: "go", way: "to the settings" }] }, { do: "act", id: "w", acts: Array(201).fill({ type: "go", way: "back" }) },
    ]) expect(typeof checkPageAsk(ask)).toBe("string");
  });

  it("keeps a view's size within what a browser can draw, and drops a language that is none", () => {
    expect(checkPageAsk({ do: "open", size: { width: 1, height: 99999, scale: 12 }, language: "en'; rm -rf" }))
      .toEqual({ do: "open", size: { width: 100, height: 4000, scale: 3, touch: false } });
  });
});

describe("what an AI Node answers", () => {
  const news = { number: 2, url: "https://example.com/", title: "Example", loading: false, canGoBack: true, canGoForward: false, cursor: "pointer", typing: false, files: 0 };

  it("reads pictures and news", () => {
    const answer = { picture: { number: 1, type: "image/jpeg", data: "AAAA" }, news: { ...news, list: { options: [{ label: "One" }, { label: "Two", off: true }], picked: 0 } } };
    expect(readPageAnswer(answer)).toEqual(answer);
    expect(readPageAnswer({ closed: true })).toEqual({ closed: true });
  });

  it("leaves out what isn't well formed", () => {
    expect(readPageAnswer({ picture: { number: 1, type: "text/html", data: "<script>" }, news: { url: "x" }, id: 5 })).toEqual({});
    expect(readPageAnswer({ news: { ...news, cursor: "url(https://example.com/x), auto", trouble: "other", question: { kind: "other" } } })).toEqual({ news: { ...news, cursor: "default" } });
  });
});
