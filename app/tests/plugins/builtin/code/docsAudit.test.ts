// Whether documentation that was found helps with a topic (code/docsAudit.ts): asked once for each passage.
import { beforeEach, expect, it, vi } from "vitest";
import { answerKey, audit, knownAnswers } from "../../../../src/plugins/builtin/code/docsAudit";
import { clearBuffer } from "../../../../src/plugins/builtin/code/docsBuffer";
import type { Passage } from "../../../../src/plugins/builtin/code/docsPassages";

const ai = vi.hoisted(() => ({ json: vi.fn() }));
vi.mock("../../../../src/plugins/builtin/code/settings", () => ({ codeSetting: () => undefined }));
vi.mock("../../../../src/core/ai", async (original) => ({ ...await original<object>(), aiJson: ai.json }));

const passages = Array.from({ length: 10 }, (_, i): Passage => ({ key: `p${i + 1}`, from: `Page ${i + 1}`, text: `Text ${i + 1}. ${"x".repeat(2000)}`, tokens: 500 }));
const button = { key: "button", name: "Fl_Button", language: "cpp", names: ["Fl_Window", "Fl_Box"] };
const says = (...yes: number[]) => ai.json.mockResolvedValueOnce({ value: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i + 1, yes.includes(i + 1) ? "yes" : "no"])) });
const ask = (given = passages, topic = button, signal?: AbortSignal) => audit("w", "w:1", topic, given, signal);
const kept = (answers: Readonly<Record<string, boolean>>, given = passages) => given.filter((passage) => answers[answerKey(passage)]).map(({ key }) => key);

beforeEach(async () => {
  ai.json.mockReset();
  await clearBuffer();
});

it("asks yes or no about the start of each of a few passages, and what they are for", async () => {
  says(1, 3);
  const answers = await ask();
  expect(kept(answers)).toEqual(["p1", "p3"]);
  expect(Object.values(answers).filter((yes) => !yes)).toHaveLength(6);
  const [target, messages, schema, options] = ai.json.mock.calls[0];
  expect(target).toMatchObject({ workspaceId: "w", role: "code" });
  expect(options).toMatchObject({ temperature: 0, think: false });
  expect(schema.required).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
  expect(messages[1].content).toMatch(/^They look for: Fl_Button\nIn: cpp, code that uses Fl_Window, Fl_Box\n/);
  expect(messages[1].content).toContain("8. Page 8");
  expect(messages[1].content).not.toContain("9. Page 9");
  // It fits into the context of a small model.
  expect(messages[1].content.length).toBeLessThan(8000);
});

it("asks once for the same passages, and only about the new ones when some changed", async () => {
  says(2);
  await ask();
  expect(kept(await ask())).toEqual(["p2"]);
  expect(ai.json).toHaveBeenCalledTimes(1);
  const written = [passages[1], { ...passages[0], text: "new" }];
  says(1);
  expect(kept(await ask(written), written)).toEqual(["p2", "p1"]);
  expect(ai.json.mock.calls[1][2].required).toEqual(["1"]);
  expect(kept(await knownAnswers("w:1", "button"))).toEqual(["p2"]);
  // What helps with one topic may not help with another, nor in another channel.
  expect([await knownAnswers("w:1", "box"), await knownAnswers("w:2", "button")]).toEqual([{}, {}]);
});

it("lets pass what the model doesn't answer for", async () => {
  ai.json.mockResolvedValueOnce({ value: { 1: "no", 2: "maybe", 99: "no" } });
  expect(kept(await ask()).slice(0, 2)).toEqual(["p2", "p3"]);
});

it("keeps nothing when no model answers, and asks again next time", async () => {
  ai.json.mockRejectedValueOnce(new Error("The model is away."));
  await expect(ask()).rejects.toThrow("The model is away.");
  expect(await knownAnswers("w:1", "button")).toEqual({});
  says(4);
  expect(kept(await ask())).toEqual(["p4"]);
});

it("asks nothing about nothing", async () => {
  expect(await ask([])).toEqual({});
  expect(ai.json).not.toHaveBeenCalled();
});
