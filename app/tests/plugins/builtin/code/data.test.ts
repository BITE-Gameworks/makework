import { describe, expect, it } from "vitest";
import { freeCopyName, freeName, textChange } from "../../../../src/plugins/builtin/code/data";

const apply = (before: string, after: string) => {
  const edit = textChange(before, after);
  return before.slice(0, edit.start) + edit.insert + before.slice(edit.start + edit.remove);
};

describe("textChange", () => {
  it("replaces only the changed middle", () => {
    expect(textChange("hello brave world", "hello new world")).toEqual({ start: 6, remove: 5, insert: "new" });
  });
  it("reproduces the new text", () => {
    for (const [a, b] of [["", "abc"], ["abc", ""], ["aaa", "aaaa"], ["abcabc", "abc"], ["x", "x"]]) expect(apply(a, b)).toBe(b);
  });
});

describe("freeName", () => {
  it("keeps a name nothing else has", () => {
    expect(freeName("New file", ["New folder", "main.cpp"])).toBe("New file");
  });
  it("takes the lowest free number", () => {
    expect(freeName("New file", ["New file"])).toBe("New file 2");
    expect(freeName("New file", ["New file", "New file 2", "New file 4"])).toBe("New file 3");
  });
  it("ignores case, as folders do", () => {
    expect(freeName("New folder", ["new FOLDER", "NEW folder 2"])).toBe("New folder 3");
  });
  it("numbers before the extension, and takes a leading dot as part of the name", () => {
    expect(freeName("main.cpp", ["main.cpp"])).toBe("main 2.cpp");
    expect(freeName(".env", [".env"])).toBe(".env 2");
  });
});

it("gives a copy its own name where that is free, else the next one that is", () => {
  const file = { name: "player.cs", kind: "file" as const };
  expect(freeCopyName(file, ["main.cs"])).toBe("player.cs");
  expect(freeCopyName(file, ["Player.cs"])).toBe("player (copy).cs");
  expect(freeCopyName(file, ["player.cs", "PLAYER (copy).cs"])).toBe("player (copy) (2).cs");
  expect(freeCopyName({ name: "v1.2", kind: "folder" }, ["v1.2"])).toBe("v1.2 (copy)");
});
