import { describe, expect, it } from "vitest";
import { PageAnswers } from "../../../../src/plugins/builtin/browser/pageAnswers";

describe("what a shared page is asked", () => {
  it("gets the page's answer, and null when it fails", async () => {
    const answers = new PageAnswers();
    expect(await answers.wait(Promise.resolve(5))).toBe(5);
    expect(await answers.wait(Promise.reject(new Error("no")))).toBeNull();
  });

  it("is answered with null when the page goes before it answers", async () => {
    const answers = new PageAnswers();
    let late = (_: unknown) => {};
    const asked = answers.wait(new Promise((resolve) => { late = resolve; }));
    answers.leave();
    late(5);
    expect(await asked).toBeNull();
  });
});
