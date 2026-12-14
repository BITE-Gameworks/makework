import { describe, expect, it } from "vitest";
import { usualChatModel } from "../../../src/core/ai/settings";

describe("the chat model taken when nobody picked one", () => {
  it.each([
    [["qwen3-embedding-0.6b", "qwen3-8b", "qwen2.5-7b-instruct"], "qwen2.5-7b-instruct"],
    [["nomic-embed-text", "gemma-3-12b-it-Q4_K_M"], "gemma-3-12b-it-Q4_K_M"],
    [["embed", "mistral-base"], "mistral-base"],
    [["qwen3-embedding-0.6b"], null],
    [[], null],
  ])("of %j is %s", (models, expected) => expect(usualChatModel(models)).toBe(expected));
});
