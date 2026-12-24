import { describe, expect, it } from "vitest";
import { readWindow, repeats, ruleOut, speechFeatures, speechLanguages, speechTokens, textReader } from "../../src/core/speech";
import { speechCaptions } from "../../src/plugins/builtin/media/video/captions";

const tokens = speechTokens(51_865);
const time = (seconds: number) => tokens.times + Math.round(seconds / 0.02);

describe("speech tokens", () => {
  it("knows where they are in both vocabularies", () => {
    expect(tokens).toMatchObject({ languages: 99, transcribe: 50_359, noTimes: 50_363, times: 50_364 });
    expect(speechTokens(51_866)).toMatchObject({ languages: 100, transcribe: 50_360, noTimes: 50_364, times: 50_365 });
    expect(speechLanguages).toHaveLength(100);
  });

  it("reads letters of more than one byte", () => {
    expect(textReader({ "Ġh": 1, "Ã©": 2 })([1, 2])).toBe(" hé");
  });
});

describe("decoding", () => {
  const allowed = (written: number[], likely: number) => {
    const logits = new Float32Array(51_865).fill(-20);
    logits[likely] = 5;
    ruleOut(logits, written, tokens);
    return (t: number) => logits[t] !== -Infinity;
  };
  it("starts with a time in the first second", () => {
    const may = allowed([], 100);
    expect([may(100), may(time(0)), may(time(1)), may(time(2))]).toEqual([false, true, true, false]);
  });
  it("follows a start with text, and an end with the next start or the end", () => {
    const text = allowed([time(0)], 100);
    expect([text(100), text(time(1))]).toEqual([true, false]);
    const pair = allowed([time(0), 100, time(2)], time(2));
    expect([pair(100), pair(time(1)), pair(time(2))]).toEqual([false, false, true]);
  });
  it("notices the same words over and over", () => {
    expect(repeats(Array.from({ length: 12 }, (_, i) => i % 3))).toBe(true);
    expect(repeats(Array.from({ length: 12 }, (_, i) => i))).toBe(false);
  });
});

describe("windows", () => {
  const read = (t: readonly number[]) => t.join(" ");
  it("hears a sentence the window cuts off again", () => {
    const written = [time(0), 1, time(4), time(4), 2];
    expect(readWindow(written, tokens, read, 30)).toEqual({ parts: [{ start: 0, end: 4, text: "1" }], next: 4 });
  });
  it("keeps the last sentence at the end of the recording", () => {
    const written = [time(0), 1, time(4), time(4), 2];
    expect(readWindow(written, tokens, read, 9)).toEqual({ parts: [{ start: 0, end: 4, text: "1" }, { start: 4, end: 9, text: "2" }], next: 9 });
  });
});

it("hears a tone in the band it belongs to", () => {
  const tone = Float32Array.from({ length: 16_000 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / 16_000));
  const features = speechFeatures(tone, 80);
  const at = (frame: number) => Array.from({ length: 80 }, (_, m) => features[m * 3000 + frame]!);
  const loudest = at(50).indexOf(Math.max(...at(50)));
  expect(loudest).toBeGreaterThan(22);
  expect(loudest).toBeLessThan(30);
  expect(Math.max(...at(2000))).toBeLessThan(at(50)[loudest]!);
});

it("cuts long parts into subtitles at the pauses", () => {
  const rate = 1000;
  const sound = Float32Array.from({ length: 10 * rate }, (_, i) => ((i > 1000 && i < 4000) || (i > 6000 && i < 9000) ? (i % 2 ? 0.5 : -0.5) : 0));
  const found = speechCaptions([{ start: 0, end: 10, text: "Everybody waited for the tide. The storm came in October." }], sound, rate);
  expect(found.map((c) => c.text)).toEqual(["Everybody waited for the tide.", "The storm came in October."]);
  expect(found[0]!.start).toBeCloseTo(1, 1);
  expect(found[1]!.start).toBeGreaterThan(3.9);
  expect(found[1]!.start).toBeLessThan(6.1);
  expect(found[1]!.end).toBeCloseTo(9, 1);
});
