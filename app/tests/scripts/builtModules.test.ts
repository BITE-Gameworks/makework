import { describe, expect, it } from "vitest";
import { changedModules, isOwn, moduleName } from "../../scripts/builtModules.mjs";

describe("the parts' built modules", () => {
  it("names a module alike in every checkout", () => {
    expect(moduleName("/a", "/a/app/src/node/main.ts?x")).toBe("app/src/node/main.ts");
    expect(moduleName("/tmp/b", "/a/app/node_modules/ws/index.js")).toBe("node_modules/ws/index.js");
    expect(moduleName("/tmp/b", "/a/app/vendor/core/lib/room.mjs")).toBe("app/vendor/core/lib/room.mjs");
  });

  it("lists what changed, without the bundler's own numbering", () => {
    const before = { "a.ts": "// ../old folder/a.ts\nsend$1(x);", "b.ts": "one\ntwo\n", "gone.ts": "old\n" };
    const now = { "a.ts": "// a.ts\nsend$2(x);", "b.ts": "one\nthree\nfour\n" };
    expect(changedModules(before, now).map(({ name, added, removed }) => [name, added, removed])).toEqual([["b.ts", 2, 1], ["gone.ts", 0, 1]]);
  });

  it("tells a part's own code and packages from code it shares", () => {
    const own = ["app/src/node/", "app/src/p2p/"];
    expect(["app/src/p2p/policy.ts", "node_modules/ws/index.js"].every((name) => isOwn(name, own))).toBe(true);
    expect(isOwn("app/src/api/client.ts", own)).toBe(false);
  });
});
