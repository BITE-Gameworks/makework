import { expect, it } from "vitest";
import { typedNumber } from "../../src/core/typedNumber";

it("reads numbers with units, decimal commas and sums", () => {
  const read = (...texts: string[]) => texts.map((text) => typedNumber(text));
  expect(read("12", " -3.5 ", "+7", "1e3", ".5")).toEqual([12, -3.5, 7, 1000, 0.5]);
  expect(read("12px", "50 %", "45°", "-6 dB", "1.5x")).toEqual([12, 50, 45, -6, 1.5]);
  expect(read("1,5", "1,920", "1,920,000.5", "0,125")).toEqual([1.5, 1920, 1920000.5, 0.125]);
  expect(read("1920/2+10", "2*(3+4)", "10--2", "100*2+5", "1920px / 2")).toEqual([970, 14, 12, 205, 960]);
});

it("converts times to the field's unit and refuses units of another kind", () => {
  const read = (unit: string, ...texts: string[]) => texts.map((text) => typedNumber(text, unit));
  expect(read("s", "500 ms", "1s + 250ms", "2", "20%", "5px")).toEqual([0.5, 1.25, 2, null, null]);
  expect(read("ms", "1.5 s", "300ms")).toEqual([1500, 300]);
  expect(read("°", "45deg", "45°", "1s")).toEqual([45, 45, null]);
  expect(typedNumber("500ms")).toBeNull();
});

it("takes nothing else for a number", () => {
  expect(["", "abc", "1/0", "2+", "(1", "12abc", "1 2", "1.2.3", "1920x2", "5s3"].map((text) => typedNumber(text))).toEqual(Array(10).fill(null));
});
