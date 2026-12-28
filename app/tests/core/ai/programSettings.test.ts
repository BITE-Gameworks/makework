import { describe, expect, it } from "vitest";
import { openCodeSettings } from "../../../src/core/ai/programSettings";

describe("settings for other programs", () => {
  it("lists an AI Node's models for OpenCode with room for an answer in each context", () => {
    const text = openCodeSettings({ name: "Box", url: "http://127.0.0.1:41434/v1", token: "secret" }, [{ id: "small", context: 8000 }, { id: "large", context: 131072 }]);
    const { makework } = JSON.parse(text).provider;
    expect(makework).toMatchObject({ npm: "@ai-sdk/openai-compatible", name: "Box", options: { baseURL: "http://127.0.0.1:41434/v1", apiKey: "secret" } });
    expect(makework.models).toEqual({
      small: { name: "small", limit: { context: 8000, output: 2000 } },
      large: { name: "large", limit: { context: 131072, output: 8192 } },
    });
  });

  it("names where a model is, and leaves out a context nobody knows", () => {
    const text = openCodeSettings({ name: "MakeWork", url: "http://127.0.0.1:47617/v1", token: "secret" }, [{ id: "m@w/node:7", name: "m (gwim, in Studio)", context: null }]);
    expect(JSON.parse(text).provider.makework.models).toEqual({ "m@w/node:7": { name: "m (gwim, in Studio)" } });
  });
});
