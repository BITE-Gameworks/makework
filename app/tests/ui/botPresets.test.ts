import { expect, it } from "vitest";
import { botPresets, chosenFace, faceByName, plainFace, presetFace, presetFor } from "../../src/ui/botPresets";

it("gives a coding agent bot the face of the program in its name", () => {
  expect(presetFor("", "Claude")).toBe(botPresets.claude);
  expect(presetFor("gen:k3j2x9", "Codex Tests")).toBe(botPresets.codex);
  expect(presetFor("", "Open Code")).toBe(botPresets.opencode);
  expect(presetFor("", "Claudette")).toBeUndefined();
});

it("puts a picked face before the name", () => {
  expect(presetFor(presetFace("copilot"), "Claude")).toBe(botPresets.copilot);
  expect(presetFor(plainFace("k3j2x9"), "Claude")).toBeUndefined();
  expect(presetFor(faceByName, "Claude")).toBe(botPresets.claude);
  expect([presetFace("codex"), plainFace("x"), faceByName, ""].map(chosenFace)).toEqual(["codex", "plain", "", ""]);
});
