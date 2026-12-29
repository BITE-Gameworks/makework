import { expect, it } from "vitest";
import { copyName } from "../../src/core/fileNames";

it("names copies in order, before the extension but never inside a folder's name", () => {
  expect([0, 1, 2, 3].map((n) => copyName("player.cs", n))).toEqual(["player.cs", "player (copy).cs", "player (copy) (2).cs", "player (copy) (3).cs"]);
  expect([0, 1, 2].map((n) => copyName("v1.2", n, true))).toEqual(["v1.2", "v1.2 (copy)", "v1.2 (copy) (2)"]);
  expect(copyName(".env", 1)).toBe(".env (copy)");
});
