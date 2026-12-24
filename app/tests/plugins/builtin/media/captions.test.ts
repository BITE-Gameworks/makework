import { expect, it } from "vitest";
import { parseCaptions, splitCaption, writeSrt, writeVtt } from "../../../../src/plugins/builtin/media/video/captions";

it("ignores ids, notes, settings and markup and sorts cues", () => {
  const text = "\uFEFFWEBVTT\r\n\r\nNOTE skip\n\nid\n01:02.500 --> 01:04.000 align:start\n<v Name><i>Hi</i>\n\n"
    + "1\n00:00:00,000 --> 00:00:02,000\n{\\an8}<b>First</b>";
  expect(parseCaptions(text)).toEqual([{ start: 0, end: 2, text: "First" }, { start: 62.5, end: 64, text: "Hi" }]);
});

it("round trips multiline cues and rounds across an hour", () => {
  const cues = [{ start: 3599.9999, end: 3601.25, text: "One\nTwo" }];
  for (const write of [writeSrt, writeVtt]) expect(parseCaptions(write(cues))).toEqual([{ ...cues[0], start: 3600 }]);
});

it("wraps words and shares time in proportion to visible characters", () => {
  expect(splitCaption("abcd ef gh", 2, 10, { characters: 4 })).toEqual([
    { start: 2, end: 8, text: "abcd\nef" }, { start: 8, end: 10, text: "gh" },
  ]);
});
