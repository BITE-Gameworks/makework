// Reading the ticked docs ahead (code/readAhead.ts): when a model is asked to, and how long it is kept loaded for it.
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReadAhead, ReadAheadOptions } from "../../../../src/core/ai";
import type { LlmReply } from "../../../../src/core/llm";
import type { DocsKey } from "../../../../src/plugins/builtin/code/ai";
import { createReadAhead } from "../../../../src/plugins/builtin/code/readAhead";

const second = 1000, minute = 60_000;
const reply = (heldTokens?: number): LlmReply => ({ text: "", promptTokens: 9, heldTokens, completionTokens: 1, tokensPerSecond: null, ms: 1 });
const read = vi.fn<(options: ReadAheadOptions & { signal: AbortSignal }) => Promise<ReadAhead | null>>();
const [docs, setKey] = createSignal<DocsKey | null>(null);
// Other docs are ticked; and somebody writes in one that is.
const setDocs = (picked: string | null) => setKey(picked === null ? null : { picked, text: "" });
const write = (text: string) => setKey((now) => now && { ...now, text });
let ahead: ReturnType<typeof createReadAhead>;
let dispose: () => void;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
// How often the model was asked, those times included that only keep it loaded.
const asked = () => read.mock.calls.map(([{ ifLoaded }]) => (ifLoaded ? "keep" : "read"));
// A model that takes so long to read, and is kept loaded for `kept` minutes.
const reading = (ms: number, kept: number | null = 15) => read.mockImplementation(({ onStart, signal }) => new Promise((resolve, reject) => {
  onStart?.();
  setTimeout(() => resolve({ reply: reply(0), keptMs: kept && kept * minute }), ms);
  signal.addEventListener("abort", () => reject(signal.reason));
}));

beforeEach(() => {
  vi.useFakeTimers();
  setDocs(null);
  createRoot((stop) => {
    dispose = stop;
    ahead = createReadAhead(docs, read);
  });
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("reads once ticking rests, and says so when it takes longer", async () => {
  reading(5 * second);
  ahead.note();
  setDocs("a");
  await pass(600);
  setDocs("b");
  await pass(900);
  expect(asked()).toEqual([]);
  await pass(200);
  expect(asked()).toEqual(["read"]);
  expect(ahead.state()).toBeNull();
  await pass(500);
  expect(ahead.state()).toBe("reading");
  await pass(5 * second);
  expect(ahead.state()).toBe("ready");
  setDocs(null);
  expect(ahead.state()).toBeNull();
});

it("doesn't flicker when the model held them already", async () => {
  reading(200);
  ahead.note();
  setDocs("a");
  const seen = new Set<string | null>();
  for (let i = 0; i < 20; i++) {
    await pass(100);
    seen.add(ahead.state());
  }
  expect([...seen]).toEqual([null, "ready"]);
});

it("waits for someone to work in the view, and then reads at once", async () => {
  reading(second);
  setDocs("a");
  await pass(5 * minute);
  expect(asked()).toEqual([]);
  ahead.note();
  expect(asked()).toEqual(["read"]);
  await pass(2 * second);
  // Another member changes a page while nobody is at work here.
  await pass(2 * minute);
  setDocs("b");
  await pass(minute);
  expect(asked()).toEqual(["read"]);
  ahead.note();
  ahead.note();
  expect(asked()).toEqual(["read", "read"]);
});

it("reads a page that someone is writing once they rest, and sees them write also while nobody is at work here", async () => {
  reading(5 * second);
  ahead.note();
  setDocs("a");
  await pass(7 * second);
  expect(asked()).toEqual(["read"]);
  for (let i = 0; i < 40; i++) {
    write(`word ${i}`);
    await pass(3 * second);
    ahead.note();
  }
  expect(asked()).toEqual(["read"]);
  expect(ahead.state()).toBeNull();
  await pass(28 * second);
  expect(asked()).toEqual(["read", "read"]);
  await pass(2 * minute);
  write("more");
  await pass(minute);
  expect(asked()).toHaveLength(2);
  ahead.note();
  expect(asked()).toHaveLength(3);
});

it("stops reading what is no longer ticked", async () => {
  reading(5 * second);
  ahead.note();
  setDocs("a");
  await pass(2 * second);
  const [[{ signal }]] = read.mock.calls;
  expect(signal.aborted).toBe(false);
  setDocs("b");
  expect(signal.aborted).toBe(true);
  await pass(4 * second);
  expect(ahead.state()).toBe("reading");
  await pass(3 * second);
  expect(ahead.state()).toBe("ready");
  dispose();
  expect(read.mock.calls.every(([options]) => options.signal.aborted === (options.signal === signal))).toBe(true);
});

it("stops reading when the view closes", async () => {
  reading(5 * second);
  ahead.note();
  setDocs("a");
  await pass(2 * second);
  dispose();
  expect(read.mock.calls.map(([{ signal }]) => signal.aborted)).toEqual([true]);
  await pass(20 * minute);
  expect(asked()).toEqual(["read"]);
});

it("keeps the model loaded until ten minutes after the last key or click", async () => {
  reading(second, 5);
  ahead.note();
  setDocs("a");
  await pass(minute);
  expect(asked()).toEqual(["read"]);
  // Asked again after four of the five minutes, and not shown as reading, however long it takes.
  reading(5 * second, 5);
  await pass(3 * minute + 5 * second);
  expect(asked()).toEqual(["read", "keep"]);
  for (let i = 0; i < 25; i++) {
    expect(ahead.state()).toBe("ready");
    await pass(second);
  }
  reading(second, 5);
  ahead.note();
  await pass(9 * minute);
  expect(asked()).toEqual(["read", "keep", "keep", "keep"]);
  await pass(5 * minute);
  expect(ahead.state()).toBeNull();
  await pass(60 * minute);
  expect(asked()).toHaveLength(4);
  ahead.note();
  expect(asked().slice(4)).toEqual(["read"]);
});

it("reads again after a longer pause, also while the model is still loaded", async () => {
  reading(second, 60);
  ahead.note();
  setDocs("a");
  await pass(9 * minute);
  ahead.note();
  await pass(minute);
  expect(asked()).toEqual(["read"]);
  await pass(11 * minute);
  expect(ahead.state()).toBe("ready");
  ahead.note();
  expect(asked()).toEqual(["read", "read"]);
});

it("doesn't load a model again that something else took the memory of", async () => {
  reading(second, 5);
  ahead.note();
  setDocs("a");
  await pass(minute);
  read.mockResolvedValue(null);
  await pass(4 * minute);
  expect(asked()).toEqual(["read", "keep"]);
  expect(ahead.state()).toBeNull();
  ahead.note();
  await pass(9 * minute);
  expect(asked()).toHaveLength(2);
  // The next suggestion loaded it.
  ahead.note();
  ahead.answered(reply(0));
  expect(ahead.state()).toBe("ready");
  reading(second, 5);
  await pass(4.5 * minute);
  expect(asked()).toEqual(["read", "keep", "keep"]);
});

it("doesn't keep a model loaded that others look after, nor says for long what it holds", async () => {
  reading(second, null);
  ahead.note();
  setDocs("a");
  await pass(9 * minute);
  ahead.note();
  expect(ahead.state()).toBe("ready");
  await pass(2 * minute);
  expect(ahead.state()).toBeNull();
  ahead.note();
  await pass(minute);
  expect(asked()).toEqual(["read"]);
  // Coming back after a break doesn't load it either: the next suggestion does.
  await pass(30 * minute);
  ahead.note();
  await pass(minute);
  expect(asked()).toEqual(["read"]);
  ahead.answered(reply(0));
  expect(ahead.state()).toBe("ready");
});

it("tries a source that couldn't be reached again after a while, with the next key or click", async () => {
  read.mockRejectedValue(new Error("away"));
  ahead.note();
  setDocs("a");
  await pass(2 * second);
  expect(asked()).toEqual(["read"]);
  ahead.note();
  await pass(5 * second);
  ahead.note();
  expect(asked()).toEqual(["read"]);
  await pass(15 * second);
  expect(asked()).toEqual(["read"]);
  reading(second);
  ahead.note();
  await pass(2 * second);
  expect(asked()).toEqual(["read", "read"]);
  expect(ahead.state()).toBe("ready");
});

it("tries a source that stays away ever more seldom, and at once with other docs", async () => {
  read.mockRejectedValue(new Error("away"));
  ahead.note();
  setDocs("a");
  for (let i = 0; i < 10 * 60; i++) {
    await pass(second);
    ahead.note();
  }
  expect(asked().length).toBeGreaterThan(4);
  expect(asked().length).toBeLessThan(8);
  read.mockClear();
  setDocs("b");
  await pass(17 * second);
  ahead.note();
  expect(asked()).toEqual(["read", "read"]);
  for (let i = 0; i < 5; i++) {
    await pass(5 * minute);
    ahead.note();
  }
  read.mockClear();
  await pass(minute);
  setDocs("c");
  ahead.note();
  expect(asked()).toEqual(["read"]);
});

it("still learns how long the model is kept when a suggestion is answered before the source could be asked", async () => {
  read.mockRejectedValueOnce(new Error("starting"));
  ahead.note();
  setDocs("a");
  await pass(2 * second);
  ahead.answered(reply(0));
  expect(ahead.state()).toBeNull();
  reading(second, 5);
  await pass(20 * second);
  ahead.note();
  await pass(5 * minute);
  expect(asked()).toEqual(["read", "read", "keep"]);
  // An answer to a request with docs that are no longer ticked.
  setDocs(null);
  ahead.answered(reply(0));
  expect(ahead.state()).toBeNull();
});

it("shows nothing and asks no more where docs aren't read ahead", async () => {
  read.mockResolvedValue(null);
  ahead.note();
  setDocs("a");
  await pass(2 * second);
  ahead.note();
  await pass(5 * minute);
  ahead.note();
  await pass(minute);
  expect(asked()).toEqual(["read"]);
  expect(ahead.state()).toBeNull();
  // A server that doesn't say what it holds.
  ahead.answered(reply());
  expect(ahead.state()).toBeNull();
});

it("goes by a suggestion's answer too, but not while other docs are about to be read", async () => {
  reading(5 * second);
  ahead.note();
  setDocs("a");
  ahead.answered(reply(5));
  expect(ahead.state()).toBeNull();
  await pass(2 * second);
  ahead.answered(reply(5));
  expect(ahead.state()).toBe("reading");
  await pass(5 * second);
  expect(ahead.state()).toBe("ready");
  // Each one gives the model its full time again.
  await pass(8 * minute);
  ahead.note();
  ahead.answered(reply(5));
  await pass(8 * minute);
  expect(asked()).toEqual(["read"]);
  ahead.note();
  await pass(5 * minute);
  expect(asked()).toEqual(["read", "keep"]);
});
