// The line under a model picker when the picked model isn't responding (ui/modelAway.ts).
import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({ choice: "both", host: vi.fn(async (_place: string): Promise<string | null> => "gwim, in Studio") }));
vi.mock("../../src/core/ai", () => ({ aiChoice: () => ai.choice, aiPlaceName: ai.host }));
import { awayText, createAwayText, type PickedModel } from "../../src/ui/modelAway";

it("says that the model is unavailable and where it is hosted", () => {
  const pick = { model: "qwen", place: "w/node:7" };
  expect(awayText(pick, "gwim, in Studio")).toBe("qwen is unavailable. Hosted on gwim, in Studio.");
  expect(awayText(pick, "gwim, in Studio", true)).toBe("qwen is unavailable here. Hosted on gwim, in Studio.");
  expect(awayText(pick, undefined)).toBe("qwen is unavailable.");
  expect(awayText(pick, null)).toBe("qwen is unavailable. The AI source it was picked at was removed.");
  expect(awayText({ model: "qwen" }, undefined)).toBe("qwen is unavailable. No AI source that responds has it.");
});

describe("for a pick", () => {
  const textOf = async (pick: PickedModel | null, workspaceId?: string) => createRoot(async (dispose) => {
    const text = createAwayText(() => pick, workspaceId);
    await vi.waitFor(() => expect(ai.host).toHaveBeenCalledTimes(pick?.place ? 1 : 0));
    await Promise.resolve();
    const now = text();
    dispose();
    return now;
  });
  beforeEach(() => void (ai.choice = "both"));
  afterEach(() => void ai.host.mockClear());

  it("looks its host up, and says nothing without one", async () => {
    expect(await textOf(null)).toBe("");
    expect(await textOf({ model: "qwen", place: "w/node:7" })).toBe("qwen is unavailable. Hosted on gwim, in Studio.");
  });

  it("adds why a workspace doesn't use a host that may well respond", async () => {
    ai.choice = "workspace";
    expect(await textOf({ model: "qwen", place: "own:a" }, "w")).toMatch(/unavailable here\. Hosted on .*\. This workspace uses only its own AI \(Settings > AI\)\.$/);
    ai.host.mockClear();
    expect(await textOf({ model: "qwen", place: "w/node:7" }, "w")).toBe("qwen is unavailable here. Hosted on gwim, in Studio.");
    ai.host.mockClear();
    ai.choice = "own";
    expect(await textOf({ model: "qwen", place: "w/node:7" }, "w")).toMatch(/This workspace uses only your own AI \(Settings > AI\)\.$/);
  });
});
