import { expect, it } from "vitest";
import { groupCredits, isNonCommercial } from "../../../../src/core/credits";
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
  expect(isNonCommercial(credit.license)).toBe(true);
  const unknown = takeCredit({ model: "RVC", voice: { ...voice, author: "", license: "" } });
  expect(groupCredits([unknown]).check.map((g) => g.title)).toEqual(["License not stated"]);
  expect(takeCredit({ model: "ACE-Step" })).toEqual({ made: "Made with ACE-Step" });
});
