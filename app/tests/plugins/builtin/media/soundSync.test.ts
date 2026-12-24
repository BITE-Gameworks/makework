import { expect, it } from "vitest";
import { loudness, soundOffset } from "../../../../src/plugins/builtin/media/video/soundSync";

const rate = 16000;

function noise(seed: number) {
  const data = new Float32Array(rate * 8);
  for (let i = 0; i < data.length; i++) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    data[i] = seed / 2147483648 - 1;
  }
  return data;
}

it.each([1.234, -0.75])("finds a start at %s seconds with gain and noise", seconds => {
  const a = noise(17), b = noise(91);
  for (let i = 0; i < a.length; i++) {
    const t = i / rate;
    if (!(t > 2 && t < 2.14 || t > 3.7 && t < 4.2 || t > 6 && t < 6.25)) a[i] = 0;
  }
  for (let i = 0; i < b.length; i++) b[i] = 0.05 * b[i]! + 0.4 * (a[i + Math.round(seconds * rate)] ?? 0);
  const result = soundOffset(a, b, rate);
  expect(Math.abs(result.seconds - seconds)).toBeLessThan(0.001);
  expect(result.confidence).toBeGreaterThan(0.7);
});

it("rejects silence and unrelated noise", () => {
  const silence = new Float32Array(rate);
  expect(loudness(silence, rate)).toHaveLength(100);
  expect(soundOffset(silence, silence, rate).confidence).toBe(0);
  expect(soundOffset(noise(1), noise(2), rate).confidence).toBeLessThan(0.2);
});
