// The code plugin's choice of a model for suggestions, shared by its settings and the status bar.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setAiEnabled } from "../../../../src/core/ai";
// Their components need a page.
vi.mock("../../../../src/plugins/builtin/code/InstalledServers", () => ({ default: () => null }));
vi.mock("../../../../src/plugins/builtin/code/CodeModel", () => ({ default: () => null }));
vi.mock("../../../../src/plugins/builtin/code/EditorSetup", () => ({ default: () => null }));
import { codeSetting, pickSuggestionModel, suggestionsOn } from "../../../../src/plugins/builtin/code/settings";

const kept = () => [suggestionsOn(), codeSetting("ai.model"), codeSetting("ai.place")];

beforeEach(() => setAiEnabled(true));
afterEach(() => {
  pickSuggestionModel({ model: "" });
  pickSuggestionModel(null);
  setAiEnabled(false);
});

it("turns suggestions on with a model, and off without forgetting it", () => {
  expect(suggestionsOn()).toBe(false);
  pickSuggestionModel({ model: "small", place: "own:a" });
  expect(kept()).toEqual([true, "small", "own:a"]);
  pickSuggestionModel(null);
  expect(kept()).toEqual([false, "small", "own:a"]);
});

it("goes back to the Code role's model", () => {
  pickSuggestionModel({ model: "small", place: "own:a" });
  pickSuggestionModel({ model: "", place: "own:a" });
  expect(kept()).toEqual([true, undefined, undefined]);
});

it("suggests nothing while language models are off on the device", () => {
  pickSuggestionModel({ model: "small" });
  setAiEnabled(false);
  expect(suggestionsOn()).toBe(false);
});
