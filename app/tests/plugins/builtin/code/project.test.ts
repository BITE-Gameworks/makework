// The project a code channel was imported from, as the page finds it in the imported entries.
import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, unknown>();
// What the desktop app answers, by the file's name.
const projects: Record<string, string> = { "a.ts": "game", "b.ts": "site" };
const asked: [string, number][] = [];
let broken = false;

vi.mock("../../../../src/core/desktop", () => ({
  desktop: { code: { projectOf: async (file: File, levels: number) => {
    if (broken) throw new Error("No path");
    asked.push([file.name, levels]);
    return projects[file.name] ?? null;
  } } },
}));
vi.mock("../../../../src/core/storage", () => ({
  readJson: (key: string, fallback: unknown) => stored.get(key) ?? fallback,
  writeJson: (key: string, value: unknown) => stored.set(key, value),
}));

const { importedProject, projectOf, rememberProject } = await import("../../../../src/plugins/builtin/code/project");
const entry = (path: string) => ({ path: path.split("/"), file: new File([], path.split("/").at(-1)!) });

beforeEach(() => {
  stored.clear();
  asked.length = 0;
  broken = false;
});

describe("the project of an import", () => {
  it("is asked for once per imported folder, with how deep the file is in it", async () => {
    expect(await importedProject([entry("game/c.ts"), entry("game/src/a.ts"), entry("other/x.ts")])).toBe("game");
    expect(asked).toEqual([["a.ts", 2], ["x.ts", 1]]);
  });

  it("is the last one of several, and none for loose files or when the path isn't known", async () => {
    expect(await importedProject([entry("game/a.ts"), entry("site/b.ts"), entry("other/x.ts")])).toBe("site");
    expect(await importedProject([entry("a.ts")])).toBeNull();
    broken = true;
    expect(await importedProject([entry("game/a.ts")])).toBeNull();
  });

  it("is remembered per channel", () => {
    rememberProject("w1:5", "game");
    expect(projectOf("w1:5")).toBe("game");
    expect(projectOf("w1:6")).toBeUndefined();
  });
});
