// AI suggestions in the code editor (plugins/builtin/code/ai.ts): the text that goes in, and what the status bar says
// while a model is asked, starts, has nothing to add or can't answer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmMessage, LlmReply } from "../../../../src/core/llm";

const ai = vi.hoisted(() => ({
  complete: vi.fn(), readAhead: vi.fn(), choice: "first", context: vi.fn(async (): Promise<number | null> => null), loading: vi.fn(async (): Promise<boolean | null> => null),
}));
vi.mock("../../../../src/plugins/builtin/code/settings", () => ({ codeSetting: (key: string) => (key === "ai.model" ? " qwen " : undefined) }));
vi.mock("../../../../src/core/ai", () => ({ aiComplete: ai.complete, aiReadAhead: ai.readAhead, aiContextSize: ai.context, aiLoading: ai.loading, roleChoiceKey: () => ai.choice }));
import { cleanSuggestion, createSuggestions, docsKey, docsRoom, sameDocs, type SuggestionDocs } from "../../../../src/plugins/builtin/code/ai";
import type { Passage } from "../../../../src/plugins/builtin/code/docsPassages";
import { codeKeymap } from "../../../../src/plugins/builtin/code/keys";
import { suggestionRequest } from "../../../../src/plugins/builtin/code/suggestionRequest";

const reply = (text: string, cut?: LlmReply["cut"]): LlmReply => ({ text, cut, promptTokens: 1, completionTokens: 1, tokensPerSecond: null, ms: 1 });

describe("the text of a suggestion", () => {
  it.each([
    ["the word the caret is in", "    std::co", "cout << x;", "ut << x;"],
    ["the line so far", "    std::co", "std::cout << x;", "ut << x;"],
    ["the line with its indentation", "    return n", "    return number;", "umber;"],
    ["one letter", "for (int i = 0; i", "i < n; i++)", " < n; i++)"],
    ["the number the caret is in", "int a[] = {0, 10", "10, 20};", ", 20};"],
    ["a line that begins with a bracket", "    } else ", "} else if (b) {", "if (b) {"],
    ["the operator before the caret", "    std::cout<<", '<< "Total: " << total;', ' "Total: " << total;'],
    ["an operator and its space", "    std::cout << ", '<< "Total: " << total;', '"Total: " << total;'],
    ["fences", "x = ", "```cpp\nfoo();\n```", "foo();"],
    ["a property's name", "const user = { name: ", 'name: "Ada", age: 36', '"Ada", age: 36'],
    ["a property before the caret", 'const user = { name: "Ada", ', 'name: "Ada", age: 36', "age: 36"],
    ["the call the caret is in", "const width = Number(", "Number(a.width)", "a.width)"],
    ["what a property is of", "a.b = Math.", "Math.max(1, 2)", "max(1, 2)"],
    ["a word and its space", "const sheets = await ", "await read(a)", "read(a)"],
    ["a line that goes on below", "if (a) { ", "if (a) {\n  b();\n}", "\n  b();\n}"],
    ["everything, when nothing is new", "import { on, notify, ", "notify,", ""],
    ["the object the caret is in", "const user = { name: ", '{ name: "Ada" }', '"Ada" }'],
    ["the quote that begins a string", 'import a from "', '"react";', 'react";'],
  ])("leaves out %s", (_what, before, given, inserted) => expect(cleanSuggestion(given, `int a;\n${before}`)).toBe(inserted));

  it.each([
    ["the rest of a word", "    std::co", "ut << x;"],
    ["a word that only ends alike", "database", "se_name"],
    ["the same number again", "int a[] = {0, 0, ", "0, 0};"],
    ["the same decimal again", "vec3 a = {1.0f, ", "1.0f, 0.0f};"],
    ["a factor again", "return x * ", "x * x;"],
    ["numbers beside each other", "1 0 0 ", "0 1 0"],
    ["the same text again", 'const names = ["Ada", ', '"Ada", "Bob"];'],
    ["the quote that ends a string", 'const name = "', '";'],
    ["a bracket in a bracket", "names.map(", "(name) => name.length)"],
    ["another word that begins alike", "let ", "letter = 5;"],
    ["another operator", "a = b", "== c;"],
    ["a word from an earlier line", "", "int b;"],
  ])("keeps %s", (_what, before, given) => expect(cleanSuggestion(given, `int a;\n${before}`)).toBe(given));
});

it("puts a space after a word that needs one, unless the reply finishes that word", () => {
  expect(cleanSuggestion("number % 2 == 0;", "    return")).toBe(" number % 2 == 0;");
  expect(cleanSuggestion("return number;", "    return")).toBe(" number;");
  expect(cleanSuggestion("urn number;", "    ret")).toBe("urn number;");
  expect(cleanSuggestion("0;", "    return ")).toBe("0;");
  expect(cleanSuggestion("();", "    myreturn")).toBe("();");
});

it("leaves out what already follows on the next lines, but not a bracket that closes its own block", () => {
  const after = "\n\n    return 0;\n}\n";
  expect(cleanSuggestion("4;\n    return 0;", "    int n = ", after)).toBe("4;");
  expect(cleanSuggestion("4;\n\n    return 0;\n}", "    int n = ", after)).toBe("4;");
  expect(cleanSuggestion("4; return 0;", "    int n = ", after)).toBe("4;");
  expect(cleanSuggestion("4;\n    return 1;", "    int n = ", after)).toBe("4;\n    return 1;");
  expect(cleanSuggestion("return 0;", "    ", after)).toBe("return 0;");
  expect(cleanSuggestion("{\n    b();\n}", "if (a) ", "\n}\n")).toBe("{\n    b();\n}");
});

it.each([
  ["a call's bracket", "foo(", "a, b)", ");", "a, b"],
  ["what comes after the bracket", "const add = (a", ", b) => {", ")", ", b"],
  ["the bracket it opened itself, but not the one around it", "ids.push(", "first(list))", ")", "first(list)"],
  ["a block, whose closing line stays apart", "if (a) {", "\n  b();\n}", "}", "\n  b();\n"],
  ["a string", 'import x from "', 'tiny-router";', '"', "tiny-router"],
  ["a string the reply begins again", 'import x from "', '"tiny-router";', '"', "tiny-router"],
  ["a string with quotes in it", 'say("', 'a \\"b\\"")', '")', 'a \\"b\\"'],
  ["a bracket after others in strings", "if (", "line.startsWith(')') && line.endsWith(\"(\")) {", ") {", "line.startsWith(')') && line.endsWith(\"(\")"],
])("doesn't close %s again", (_what, before, given, after, inserted) => expect(cleanSuggestion(given, before, `${after}\n`)).toBe(inserted));

it("closes what nothing right of the caret closes yet", () => {
  expect(cleanSuggestion("a, b);", "foo(", "\n")).toBe("a, b);");
  expect(cleanSuggestion("a, b);", "foo(", "]\n")).toBe("a, b);");
  expect(cleanSuggestion('"a", ', "const list = [", '"b"]\n')).toBe('"a",');
});

it("takes nothing from a reply that only shows the marker in its place, and what is new before it", () => {
  expect(cleanSuggestion("[<CURSOR>]", "const users = [", "]\n")).toBe("");
  expect(cleanSuggestion("<CURSOR>", "const users = [", "]\n")).toBe("");
  expect(cleanSuggestion("const users = [first<CURSOR>];", "const users = [", "]\n")).toBe("first");
});

describe("asking for a suggestion", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });
  const start = (docs?: () => SuggestionDocs) => {
    const suggestions = createSuggestions("w", docs);
    const ask = (signal = new AbortController().signal) => suggestions.ask({ file: "main.cpp", language: "cpp", before: "int a = ", after: ";" }, signal);
    return { ...suggestions, ask };
  };
  const sent = () => vi.advanceTimersByTimeAsync(0);
  // An answer that comes when the test says so, or never once it was stopped.
  const later = () => {
    let answer!: (reply: LlmReply) => void;
    const given = new Promise<LlmReply>((resolve) => (answer = resolve));
    ai.complete.mockImplementationOnce((_target, _messages, { signal }: { signal: AbortSignal }) => new Promise((resolve, reject) => {
      void given.then(resolve);
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    return answer;
  };

  it("goes to the picked model or the Code role's, and says when it is ready or has nothing to add", async () => {
    const { state, ask } = start();
    expect(state()).toEqual({ status: "idle" });
    ai.complete.mockResolvedValueOnce(reply("42"));
    expect(await ask()).toBe("42");
    expect(ai.complete.mock.calls[0][0]).toEqual({ workspaceId: "w", model: "qwen", role: "code" });
    expect(state()).toEqual({ status: "ready" });
    ai.complete.mockResolvedValueOnce(reply(""));
    expect(await ask()).toBe("");
    expect(state()).toEqual({ status: "none" });
  });

  it("says so when the model used its room without writing code", async () => {
    const { state, ask } = start();
    ai.complete.mockResolvedValueOnce(reply("", "limit"));
    expect(await ask()).toBe("");
    expect(state()).toMatchObject({ status: "failed", message: expect.stringMatching(/thinking first\. Pick one that answers at once/) });
    ai.complete.mockResolvedValueOnce(reply("", "context"));
    await ask();
    expect(state()).toMatchObject({ status: "failed", message: expect.stringMatching(/nearly fills the model's context/) });
    // A suggestion cut short is still one.
    ai.complete.mockResolvedValueOnce(reply("foo(", "limit"));
    expect(await ask()).toBe("foo(");
    expect(state()).toEqual({ status: "ready" });
  });

  it("shows why no answer came", async () => {
    const { state, ask } = start();
    ai.complete.mockRejectedValueOnce(new Error("No AI source offers qwen."));
    expect(await ask()).toBe("");
    expect(state()).toEqual({ status: "failed", message: "No AI source offers qwen." });
  });

  it("says that the model is starting when an answer takes long", async () => {
    const { state, ask } = start();
    const answer = later();
    ai.loading.mockResolvedValue(true);
    const asked = ask();
    expect(state()).toEqual({ status: "asking" });
    await vi.advanceTimersByTimeAsync(1900);
    expect(ai.loading).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(state()).toEqual({ status: "loading" });
    answer(reply("1"));
    await asked;
    expect(state()).toEqual({ status: "ready" });
  });

  it("keeps the last result when the next key stops a request, and follows only the newest one", async () => {
    const { state, ask } = start();
    ai.complete.mockResolvedValueOnce(reply("1"));
    await ask();
    later();
    const stop = new AbortController();
    const stopped = ask(stop.signal);
    expect(state()).toEqual({ status: "asking" });
    await sent();
    stop.abort();
    expect(await stopped).toBe("");
    expect(state()).toEqual({ status: "ready" });
    // Stopped before it was sent.
    ai.complete.mockClear();
    const early = new AbortController();
    const never = ask(early.signal);
    early.abort();
    expect(await never).toBe("");
    expect(ai.complete).not.toHaveBeenCalled();

    later();
    const older = new AbortController();
    const first = ask(older.signal);
    await sent();
    const answer = later();
    const second = ask();
    await sent();
    older.abort();
    await first;
    expect(state()).toEqual({ status: "asking" });
    answer(reply(""));
    await second;
    expect(state()).toEqual({ status: "none" });
  });

  it("forgets a failure and a request on its way when the model changes", async () => {
    const { state, ask, reset } = start();
    ai.complete.mockRejectedValueOnce(new Error("broken"));
    await ask();
    expect(state().status).toBe("failed");
    reset();
    expect(state()).toEqual({ status: "idle" });
    const answer = later();
    const asked = ask();
    reset();
    answer(reply("1"));
    await asked;
    expect(state()).toEqual({ status: "idle" });
  });
});

describe("documentation in a suggestion's request", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });
  const passage = (from: string, tokens: number): Passage =>
    ({ key: from, from, tokens, text: `About ${from}.`, tick: { channel: 1, item: from, section: null, title: from } });
  const passages = [passage("useState", 900), passage("useEffect", 5000), passage("useRef", 50)];
  const place = { file: "main.tsx", language: "typescript", before: "const [a] = ", after: ";" };
  // Each workspace is another model to ask for its room, which is remembered for a while.
  let workspace = 0;
  const suggesting = (docs?: SuggestionDocs) => createSuggestions(`docs${++workspace}`, docs && (() => docs));
  // The messages a suggestion is asked with.
  const ask = async (docs?: SuggestionDocs): Promise<LlmMessage[]> => {
    ai.complete.mockResolvedValueOnce(reply("1"));
    await suggesting(docs).ask(place, new AbortController().signal);
    return ai.complete.mock.lastCall![1];
  };
  const sent = async (docs: SuggestionDocs) => [...JSON.stringify(await ask(docs)).matchAll(/<passage from=\\"([^"]+)\\">/g)].map((m) => m[1]);

  it("comes before the file, and without any the request is the plain one", async () => {
    const plain = await ask();
    expect(plain).toEqual(suggestionRequest("", place));
    expect(await ask({ passages: [passages[0]], limit: null }))
      .toEqual(suggestionRequest('<documentation>\n<passage from="useState">\nAbout useState.\n</passage>\n</documentation>', place));
    expect(await ask({ passages: [], limit: 10 })).toEqual(plain);
    expect(await ask({ passages: [passages[1]], limit: 10 })).toEqual(plain);
  });

  it("takes the room the model has left, or all of it when its server doesn't say", async () => {
    ai.context.mockResolvedValueOnce(4096);
    expect(await sent({ passages, limit: null })).toEqual(["useState", "useRef"]);
    ai.context.mockResolvedValueOnce(null);
    expect(await sent({ passages, limit: null })).toEqual(["useState", "useEffect", "useRef"]);
    ai.context.mockResolvedValueOnce(2048);
    expect(await sent({ passages, limit: null })).toEqual([]);
  });

  it("goes by the member's own limit, whatever the model's room", async () => {
    expect(await sent({ passages, limit: 100_000 })).toEqual(["useState", "useEffect", "useRef"]);
    expect(await sent({ passages, limit: 60 })).toEqual(["useRef"]);
    expect(ai.context).not.toHaveBeenCalled();
  });

  it("is read ahead with what a suggestion there would be asked with", async () => {
    const given = { passages: [passages[0]], limit: null };
    const asked = await ask(given);
    const options = { ifLoaded: true, signal: new AbortController().signal };
    ai.readAhead.mockResolvedValue({ reply: reply(""), keptMs: 5 });
    expect(await suggesting(given).readAhead(place, options)).toEqual({ reply: reply(""), keptMs: 5 });
    expect(ai.readAhead).toHaveBeenLastCalledWith(expect.objectContaining({ role: "code" }), asked, options);
    // Without a file only what comes before one can be read.
    await suggesting(given).readAhead(null, options);
    expect(ai.readAhead.mock.lastCall![1].slice(0, -1)).toEqual(asked.slice(0, -1));
    ai.readAhead.mockClear();
    expect(await suggesting({ passages: [], limit: null }).readAhead(place, options)).toBeNull();
    expect(ai.readAhead).not.toHaveBeenCalled();
  });

  it("goes to the line it was found for, and is read ahead only there", async () => {
    const given = { passages: [passages[0]], limit: null, found: true };
    const asked = await ask(given);
    expect(asked).toEqual(suggestionRequest('<documentation>\n<passage from="useState">\nAbout useState.\n</passage>\n</documentation>', place, true));
    ai.readAhead.mockClear().mockResolvedValue(null);
    const options = { signal: new AbortController().signal };
    expect(await suggesting(given).readAhead(null, options)).toBeNull();
    expect(ai.readAhead).not.toHaveBeenCalled();
    await suggesting(given).readAhead(place, options);
    expect(ai.readAhead.mock.lastCall![1]).toEqual(asked);
  });

  it("is read by one request at a time, which others wait for", async () => {
    let done!: (value: null) => void;
    ai.readAhead.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    ai.complete.mockResolvedValue(reply("1"));
    const onDocsRead = vi.fn();
    const suggestions = createSuggestions(`docs${++workspace}`, () => ({ passages, limit: 1000 }), onDocsRead);
    const reading = suggestions.readAhead(place, { signal: new AbortController().signal });
    const stop = new AbortController();
    const first = suggestions.ask(place, stop.signal);
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    expect(await first).toBe("");
    const second = suggestions.ask(place, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(100);
    expect(ai.complete).not.toHaveBeenCalled();
    expect(suggestions.state()).toEqual({ status: "asking" });
    done(null);
    expect([await reading, await second]).toEqual([null, "1"]);
    expect(ai.complete).toHaveBeenCalledTimes(1);
    expect(onDocsRead).toHaveBeenCalledExactlyOnceWith(reply("1"));
  });

  it("is what there is when a request's turn comes, and nothing waits without any", async () => {
    let done!: (value: null) => void;
    ai.readAhead.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
    ai.complete.mockResolvedValue(reply("1"));
    let given: SuggestionDocs = { passages: [passage("before", 10)], limit: 1000 };
    const suggestions = createSuggestions(`docs${++workspace}`, () => given);
    const signal = new AbortController().signal;
    const reading = suggestions.readAhead(place, { signal });
    const waiting = suggestions.ask(place, signal);
    given = { passages: [passage("after", 10)], limit: 1000 };
    await vi.advanceTimersByTimeAsync(100);
    expect(ai.complete).not.toHaveBeenCalled();
    done(null);
    await Promise.all([reading, waiting]);
    expect(JSON.stringify(ai.complete.mock.lastCall![1])).toMatch(/About after\./);

    ai.readAhead.mockReturnValueOnce(new Promise(() => {}));
    void suggestions.readAhead(place, { signal });
    await vi.advanceTimersByTimeAsync(100);
    expect(ai.readAhead).toHaveBeenCalledTimes(2);
    given = { passages: [], limit: null };
    expect(await suggestions.ask(place, signal)).toBe("1");
  });

  it("isn't held up by a stopped request whose source is still looked for", async () => {
    ai.complete.mockReturnValueOnce(new Promise(() => {}));
    const suggestions = createSuggestions(`docs${++workspace}`, () => ({ passages, limit: 1000 }));
    const stop = new AbortController();
    const first = suggestions.ask(place, stop.signal);
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    expect(await first).toBe("");
    ai.complete.mockResolvedValueOnce(reply("2"));
    expect(await suggestions.ask(place, new AbortController().signal)).toBe("2");
  });

  it("is new for a model when other passages, another limit or another model is picked, or when its text changes", () => {
    const key = (given: SuggestionDocs) => docsKey("keyed", given);
    const first = key({ passages, limit: null })!;
    expect(sameDocs(first, key({ passages: [...passages], limit: null }))).toBe(true);
    // Not there yet, or gone.
    const away: Passage = { ...passage("away", 0), text: "", missing: "away" };
    expect(sameDocs(first, key({ passages: [...passages, away], limit: null }))).toBe(true);
    expect(key({ passages: [away], limit: null })).toBeNull();
    const written = key({ passages: [{ ...passages[0], text: "More about useState." }, ...passages.slice(1)], limit: null })!;
    expect(sameDocs(first, written)).toBe(false);
    expect(written.picked).toBe(first.picked);
    expect(key({ passages, limit: 10 })!.picked).not.toBe(first.picked);
    expect(key({ passages, limit: null, found: true })!.picked).not.toBe(first.picked);
    expect(key({ passages: passages.slice(1), limit: null })!.picked).not.toBe(first.picked);
    ai.choice = "another";
    expect(key({ passages, limit: null })!.picked).not.toBe(first.picked);
  });

  it("asks a model's server for its context once in a while, not at every key", async () => {
    ai.context.mockResolvedValue(8192);
    const room = await docsRoom("often");
    expect(room).toBeGreaterThan(4000);
    expect(room).toBeLessThan(8192 - 2700);
    expect(await docsRoom("often")).toBe(room);
    expect(ai.context.mock.calls).toEqual([[{ workspaceId: "often", model: "qwen", place: undefined, role: "code" }]]);
    await vi.advanceTimersByTimeAsync(31_000);
    ai.context.mockRejectedValueOnce(new Error("away"));
    expect(await docsRoom("often")).toBeNull();
    expect(ai.context).toHaveBeenCalledTimes(2);
    // The source is there now.
    expect(await docsRoom("often")).toBe(room);
    // Another model may answer from here on.
    ai.choice = "second";
    ai.context.mockResolvedValue(4096);
    expect(await docsRoom("often")).toBeLessThan(room!);
  });

  it("is named as something to cut down when the request was too long", async () => {
    const failing = async (docs?: SuggestionDocs) => {
      ai.complete.mockRejectedValueOnce(new Error("The request (9000 tokens) is longer than the model's context (8192 tokens). Raise it."));
      const { state, ask } = suggesting(docs);
      await ask(place, new AbortController().signal);
      return state();
    };
    expect(await failing({ passages, limit: 9000 })).toMatchObject({ status: "failed", message: expect.stringMatching(/Raise it\. Or send fewer docs/) });
    expect(await failing()).toMatchObject({ message: expect.not.stringMatching(/docs/) });
  });
});

it("has a shortcut to ask for one now", () => {
  const press = { code: "Backslash", key: "\\", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent;
  expect(codeKeymap.find(press)).toBe("suggest");
});
