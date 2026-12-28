// AI suggestions in the code editor (plugins/builtin/code/ai.ts): the text that goes in, and what the status bar says
// while a model is asked, starts, has nothing to add or can't answer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmReply } from "../../../../src/core/llm";

const ai = vi.hoisted(() => ({ complete: vi.fn(), loading: vi.fn(async (): Promise<boolean | null> => null) }));
vi.mock("../../../../src/plugins/builtin/code/settings", () => ({ codeSetting: (key: string) => (key === "ai.model" ? " qwen " : undefined) }));
vi.mock("../../../../src/core/ai", () => ({ aiComplete: ai.complete, aiLoading: ai.loading }));
import { cleanSuggestion, createSuggestions } from "../../../../src/plugins/builtin/code/ai";
import { codeKeymap } from "../../../../src/plugins/builtin/code/keys";

const reply = (text: string, cut?: LlmReply["cut"]): LlmReply => ({ text, cut, promptTokens: 1, completionTokens: 1, tokensPerSecond: null, ms: 1 });

describe("the text of a suggestion", () => {
  it.each([
    ["the word the caret is in", "    std::co", "cout << x;", "ut << x;"],
    ["the line so far", "    std::co", "std::cout << x;", "ut << x;"],
    ["the line with its indentation", "    return n", "    return number;", "umber;"],
    ["one letter", "for (int i = 0; i", "i < n; i++)", " < n; i++)"],
    ["the operator before the caret", "    std::cout<<", '<< "Total: " << total;', ' "Total: " << total;'],
    ["an operator and its space", "    std::cout << ", '<< "Total: " << total;', '"Total: " << total;'],
    ["fences", "x = ", "```cpp\nfoo();\n```", "foo();"],
  ])("leaves out %s", (_what, before, given, inserted) => expect(cleanSuggestion(given, `int a;\n${before}`)).toBe(inserted));

  it.each([
    ["the rest of a word", "    std::co", "ut << x;"],
    ["a word that only ends alike", "database", "se_name"],
    ["the same number again", "int a[] = {0, 0, ", "0, 0};"],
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

describe("asking for a suggestion", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });
  const start = () => {
    const suggestions = createSuggestions("w");
    const ask = (signal = new AbortController().signal) => suggestions.ask("main.cpp", "cpp", "int a = ", ";", signal);
    return { ...suggestions, ask };
  };
  // An answer that comes when the test says so, or never once it was stopped.
  const later = () => {
    let answer!: (reply: LlmReply) => void;
    ai.complete.mockImplementationOnce((_target, _messages, { signal }: { signal: AbortSignal }) => new Promise((resolve, reject) => {
      answer = resolve;
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    return (given: LlmReply) => answer(given);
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
    stop.abort();
    expect(await stopped).toBe("");
    expect(state()).toEqual({ status: "ready" });

    later();
    const older = new AbortController();
    const first = ask(older.signal);
    const answer = later();
    const second = ask();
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

it("has a shortcut to ask for one now", () => {
  const press = { code: "Backslash", key: "\\", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent;
  expect(codeKeymap.find(press)).toBe("suggest");
});
