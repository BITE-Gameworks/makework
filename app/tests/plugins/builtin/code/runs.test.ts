import { describe, expect, it } from "vitest";
import type { CodeFile } from "../../../../src/plugins/builtin/code/data";
import { runFolderEntries } from "../../../../src/plugins/builtin/code/runs";

const file = (id: number, name: string, parentId: number | null, kind: CodeFile["kind"] = "file", hash: string | null = null): CodeFile =>
  ({ id, name, parentId, kind, hash, size: 0, language: null });

describe("run folder", () => {
  it("writes each file under its folders, from its plain copy or newer text", () => {
    const files = [file(1, "src", null, "folder"), file(2, "game.js", 1, "file", `mwc:${"b".repeat(64)}`), file(3, "notes.txt", null), file(4, "open.js", 1)];
    expect(runFolderEntries(files, (f) => (f.id === 4 ? "let x = 1;" : undefined))).toEqual([
      { path: ["src", "game.js"], hash: "b".repeat(64) },
      { path: ["notes.txt"], text: "" },
      { path: ["src", "open.js"], text: "let x = 1;" },
    ]);
  });
});
