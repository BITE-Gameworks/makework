import { expect, it } from "vitest";
import { around } from "../../src/core/files";

it("steps through a list, stopping at its ends", () => {
  const opened: string[] = [];
  const list = ["a", "b", "c"];
  const at = (item: string) => around(list, item, (x) => void opened.push(x));
  expect(at("a").previous).toBeUndefined();
  at("a").next!();
  at("c").previous!();
  expect(at("c").next).toBeUndefined();
  expect(opened).toEqual(["b", "b"]);
  expect(around(list, "gone", () => {})).toEqual({ previous: undefined, next: undefined });
});
