import { describe, expect, it } from "vitest";
import type { PageAct } from "../../src/core/pageStream";
import { keyAct, typedActs, WaitingActs } from "../../src/plugins/pageInput";

const key = (key: string, more: Partial<KeyboardEvent> & { altGraph?: boolean } = {}) => ({
  key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
  getModifierState: (name: string) => name === "AltGraph" && !!more.altGraph, ...more,
}) as KeyboardEvent;

describe("keys for a page on an AI Node", () => {
  it("types letters, and leaves shortcuts without text", () => {
    expect(keyAct(key("a"), "down", false)).toEqual({ type: "key", what: "down", key: "a", code: "KeyA", number: 65, held: 0, text: "a" });
    expect(keyAct(key("a"), "up", false)).not.toHaveProperty("text");
    expect(keyAct(key("A", { shiftKey: true }), "down", false)).toMatchObject({ held: 8, text: "A" });
    expect(keyAct(key("a", { ctrlKey: true }), "down", false)).toEqual({ type: "key", what: "down", key: "a", code: "KeyA", number: 65, held: 2 });
    expect(keyAct(key("Enter", { code: "Enter", keyCode: 13 }), "down", false)).toMatchObject({ text: "\r" });
    expect(keyAct(key("Tab", { code: "Tab", keyCode: 9 }), "down", false)).not.toHaveProperty("text");
  });

  it("types what AltGr makes, which Windows tells as Ctrl and Alt", () => {
    expect(keyAct(key("€", { altGraph: true, ctrlKey: true, altKey: true }), "down", false)).toMatchObject({ held: 0, text: "€" });
    expect(keyAct(key("å", { altKey: true }), "down", true)).toMatchObject({ held: 0, text: "å" });
    expect(keyAct(key("f", { altKey: true }), "down", false)).toEqual({ type: "key", what: "down", key: "f", code: "KeyF", number: 70, held: 1 });
  });

  it("takes a Mac's Cmd for Ctrl", () => {
    expect(keyAct(key("a", { metaKey: true }), "down", true)).toMatchObject({ held: 2 });
    expect(keyAct(key("Meta", { metaKey: true }), "down", true)).toMatchObject({ key: "Control", held: 2 });
    expect(keyAct(key("a", { metaKey: true }), "down", false)).toMatchObject({ held: 4 });
  });
});

describe("a phone's keyboard", () => {
  const said = (acts: PageAct[]) => acts.flatMap((a) => (a.type === "text" ? [a.text] : a.type === "key" && a.what === "down" ? [`<${a.key}>`] : [])).join("");

  it("turns changes at the end of a text into typing and deleting", () => {
    expect(said(typedActs("__", "__hel"))).toBe("hel");
    expect(said(typedActs("__helo", "__hello "))).toBe("<Backspace>lo ");
    expect(said(typedActs("__hello", "__hel"))).toBe("<Backspace><Backspace>");
    expect(said(typedActs("__a", "__a\nb"))).toBe("<Enter>b");
    expect(said(typedActs("__👋🏽", "__"))).toBe("<Backspace><Backspace>");
    expect(typedActs("__", "__")).toEqual([]);
  });
});

describe("acts waiting to be sent", () => {
  const move = (x: number): PageAct => ({ type: "mouse", what: "move", x, y: 0, button: 0, clicks: 0, held: 0 });
  const down = (x: number): PageAct => ({ type: "mouse", what: "down", x, y: 0, button: 0, clicks: 1, held: 0 });
  const wheel = (dy: number, held = 0): PageAct => ({ type: "wheel", x: 0, y: 0, dx: 1, dy, held });
  const touch = (...points: [number, number][]): PageAct => ({ type: "touch", points: points.map(([id, x]) => ({ id, x, y: 0 })) });
  const waiting = (...acts: PageAct[]) => {
    const list = new WaitingActs();
    acts.forEach((act) => list.add(act));
    return list.take();
  };

  it("keeps only where the pointer ended up, and every press", () => {
    expect(waiting(move(1), move(2), down(2), move(3), move(4))).toEqual([move(2), down(2), move(4)]);
  });

  it("adds up turns of the wheel", () => {
    expect(waiting(wheel(10), wheel(5), wheel(1, 8))).toEqual([{ ...wheel(15), dx: 2 }, wheel(1, 8)]);
  });

  it("keeps where a finger came down, also across what was sent", () => {
    expect(waiting(touch([1, 0]), touch([1, 5]), touch([1, 9]), touch())).toEqual([touch([1, 0]), touch([1, 9]), touch()]);
    const list = new WaitingActs();
    list.add(touch([1, 0]));
    list.take();
    [touch([1, 5]), touch([1, 9]), touch([1, 9], [2, 0]), touch([1, 9], [2, 4])].forEach((act) => list.add(act));
    expect(list.take()).toEqual([touch([1, 9]), touch([1, 9], [2, 0]), touch([1, 9], [2, 4])]);
    expect(list.take()).toEqual([]);
  });
});
