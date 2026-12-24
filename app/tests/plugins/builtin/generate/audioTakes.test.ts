import { expect, it } from "vitest";
import { nonCommercial } from "../../../../src/plugins/builtin/sound/model";
import { takeCredit, takeName } from "../../../../src/plugins/builtin/generate/audioTakes";

it("names sounds by their prompt, or by what they were made from", () => {
  expect(takeName({ action: "make", prompt: "heavy  rain" })).toBe("heavy rain");
  expect(takeName({ action: "make", prompt: "word ".repeat(30) }).length).toBeLessThan(50);
  expect(takeName({ action: "layer", prompt: "x", layer: "drums" }, "Song.wav")).toBe("Song drums");
  expect(takeName({ action: "split", prompt: "" }, "Song.wav")).toBe("Song stems");
});

it("credits the voice a sound is said in, with its license", () => {
  const voice = { name: "Sailor", kind: "rvc" as const, author: "Ann", license: "CC BY-NC 4.0 (not for commercial use)", source: "" };
  const credit = takeCredit({ model: "RVC", voice });
  expect(credit).toMatchObject({ author: "Ann", license: voice.license });
  expect(credit.text).toContain("by Ann");
  expect(nonCommercial(credit.license!)).toBe(true);
  expect(takeCredit({ model: "RVC", voice: { ...voice, license: "" } }).text).toContain("license not stated");
  expect(takeCredit({ model: "ACE-Step" })).toEqual({ text: "Made with ACE-Step" });
});
