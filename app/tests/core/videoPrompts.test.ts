import { describe, expect, it } from "vitest";
import { addShot, forgeMessages, promptOutline, promptProblems, withFrameLine, writtenPrompt } from "../../src/core/videoPrompts";
import { videoFrames, videoSize } from "../../src/core/videoSpec";

const plan = { mode: "text" as const, seconds: 6, references: 0 };
const directed = writtenPrompt({ shots: [{ at: 0, text: "[Shot 1] A fox runs." }, { at: 3, text: "The camera cuts to snow." }], soundscape: "Wind.", music: "" }, plan);

describe("director's prompts", () => {
  it("puts what was written under the names the model knows", () => {
    expect(directed).toBe("integrated_multimodal_description: [Shot 1] A fox runs. [Shot 2] At 00:03.000, the camera cuts to snow.\n\noverall_soundscape: Wind.\n\nnon_diegetic_music: N/A");
    expect(writtenPrompt({ shots: [{ at: 0, text: "A fox. It is still. It is still. It is still" }, { at: 9, text: "Snow at 2.5 m." }] }, plan))
      .toContain("[Shot 1] A fox. It is still. [Shot 2] At 00:03.000, the camera cuts to: Snow at 2.5 m.\n");
    expect(writtenPrompt({ shots: [{ at: 0, text: "A fox runs." }] }, { ...plan, mode: "references" })).toContain("detailed_description: [Shot 1] A fox runs.");
    expect(promptProblems(directed, plan)).toEqual([]);
  });

  it("ties frames to their moments, once", () => {
    const both = withFrameLine(directed, { ...plan, mode: "both" });
    expect(both).toContain("Picture 2 (from Shot 2) aligns with the 6.00-second mark");
    expect(withFrameLine(withFrameLine(directed, { ...plan, mode: "both" }), { ...plan, mode: "first" })).toBe(withFrameLine(directed, { ...plan, mode: "first" }));
    expect(withFrameLine(both, plan)).toBe(directed);
    expect(withFrameLine(directed, { ...plan, mode: "continue" })).toMatch(/^For the target video, at 0\.00 seconds/);
    expect(withFrameLine("a fox", { ...plan, mode: "first" })).toBe("a fox");
  });

  it("outlines plain words and adds shots before the sound", () => {
    const outline = promptOutline(plan, "a fox runs");
    expect(outline).toContain("[Shot 1] a fox runs");
    expect(promptOutline(plan, outline)).toBe(outline);
    const more = addShot(outline, plan);
    expect(more).toMatch(/\[Shot 1\] a fox runs \[Shot 2\] At 00:03\.000, the camera cuts to .*\n\noverall_soundscape/);
    expect(addShot(more, plan)).toContain("[Shot 3] At 00:04.500");
  });

  it("finds what is wrong without a language model", () => {
    expect(promptProblems("a fox", plan)).toHaveLength(1);
    expect(promptProblems(directed, { ...plan, seconds: 3 }).join()).toContain("after the video ends");
    expect(promptProblems(directed.replace(/\n\nnon_diegetic.*/, ""), plan)).toEqual(["The non_diegetic_music part is missing."]);
    expect(promptProblems(promptOutline({ mode: "references", seconds: 5, references: 1 }, "x"), { mode: "references", seconds: 5, references: 2 }).join()).toContain("<Picture 2> is never mentioned");
  });

  it("gives the writer the earlier prompt and the pictures", () => {
    const [, asked] = forgeMessages({ plan: { ...plan, mode: "continue" }, wish: "it sleeps", before: directed, pictures: [{ url: "data:,x", label: "the first frame" }] });
    expect(JSON.stringify(asked!.content)).toContain("What should happen next: it sleeps");
    expect(asked!.content).toHaveLength(2);
  });
});

describe("video lengths and sizes", () => {
  it("makes at least the length asked for, in the model's steps", () => {
    const h3 = { fps: 24, frameStep: 17, frameOffset: 5 };
    expect([1, 5, 5.16, 15].map((s) => videoFrames(h3, s))).toEqual([39, 124, 124, 362]);
    expect(videoFrames({ fps: 24, frameStep: 8, frameOffset: 1 }, 1)).toBe(25);
    expect(videoSize(1920, 1080, "768p", 32)).toEqual({ width: 1344, height: 768 });
    expect(videoSize(1080, 1920, "480p", 32)).toEqual({ width: 480, height: 864 });
  });
});
