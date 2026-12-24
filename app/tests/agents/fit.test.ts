import { describe, expect, it } from "vitest";
import { fitMessages, tokensOf, type TaskMessages } from "../../src/agents/fit";
import type { LlmMessage } from "../../src/core/llm";

const user = (content: string): LlmMessage => ({ role: "user", content });
const text = (tokens: number, letter = "a") => letter.repeat(tokens * 4);
const task = (change: Partial<TaskMessages>): TaskMessages =>
  ({ system: { role: "system", content: text(1000) }, history: [], request: user("What is new?"), work: [], ...change });

describe("fitting a task into the model's context", () => {
  it("changes nothing while everything fits, or when the context is not known", () => {
    const given = task({ history: [user("hi")], work: [user(text(3000)), user(text(2000))] });
    const everything = [given.system, ...given.history, given.request, ...given.work];
    expect(fitMessages(given, 6500)).toEqual(everything);
    expect(fitMessages(given, Infinity)).toEqual(everything);
  });

  it("cuts a long page and leaves the short results whole", () => {
    const found = user(text(900, "s")), page = user(`(from the web) ${text(5000, "p")}`);
    const sent = fitMessages(task({ work: [found, user("read it"), page] }), 4000);
    expect(tokensOf(sent)).toBeLessThan(4050);
    expect(sent.slice(0, 4)).toEqual([sent[0], sent[1], found, user("read it")]);
    expect(sent.at(-1)!.content).toMatch(/^\(from the web\) p+\n\[cut: \d+ more characters]$/);
  });

  it("keeps at least half of the room for the newest result, and cuts the longest of the others", () => {
    const work = [user(text(2000, "a")), user(text(300, "b")), user(text(2000, "c")), user(text(5000, "d"))];
    const [, , a, b, c, d] = fitMessages(task({ work }), 4000).map((m) => tokensOf([m]));
    expect(b).toBe(300);
    expect(Math.round(a)).toBe(Math.round(c));
    expect(d).toBeGreaterThan(1450);
    expect(a + b + c + d).toBeLessThan(3050);
  });

  it("leaves out the oldest chat first, but not all of it for a long result", () => {
    const history = [user(text(600, "x")), user(text(600, "y")), user(text(100, "z"))];
    expect(fitMessages(task({ history }), 2000)).toHaveLength(4);
    const sent = fitMessages(task({ history, work: [user(text(9000))] }), 4000);
    expect(sent.slice(1, -2)).toEqual(history.slice(1));
  });

  it("never cuts the request, and counts other scripts and pictures too", () => {
    const request = user(text(9000));
    expect(fitMessages(task({ request, work: [user(text(500))] }), 4000)[1]).toBe(request);
    expect(tokensOf([user("天気".repeat(100))])).toBe(150);
    expect(tokensOf([{ role: "user", content: [{ type: "text", text: text(10) }, { type: "image_url", image_url: { url: `data:image/png;base64,${text(9000)}` } }] }])).toBe(410);
  });
});
