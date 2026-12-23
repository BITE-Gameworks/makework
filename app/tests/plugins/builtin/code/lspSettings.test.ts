import { describe, expect, it } from "vitest";
import { changesSettings, serverSettings } from "../../../../src/plugins/builtin/code/lspSettings";
import type { ProjectFiles } from "../../../../src/plugins/builtin/code/typescript/client";

// A run folder with these files (paths joined with "/").
const folderWith = (paths: string[]): ProjectFiles => ({
  async load(request) {
    const lists: Record<string, { name: string; dir: boolean }[] | null> = {};
    const files: Record<string, string | null> = {};
    for (const segments of request.list) {
      const prefix = `${segments.join("/")}/`;
      const names = paths.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length).split("/")[0]);
      lists[segments.join("/")] = names.length ? [...new Set(names)].map((name) => ({ name, dir: false })) : null;
    }
    for (const segments of request.read) files[segments.join("/")] = paths.includes(segments.join("/")) ? "home = /usr/bin" : null;
    return { lists, files };
  },
});

describe("language server settings", () => {
  it("gives Python the project's virtual environment as its interpreter, as VS Code's Python extension does", async () => {
    const settings = await serverSettings("python", "/runs/w/1", folderWith([".venv/pyvenv.cfg", ".venv/bin/python", "app/main.py"]), false);
    expect(settings("python")).toEqual({ pythonPath: "/runs/w/1/.venv/bin/python" });
    expect(settings("python.analysis")).toBeNull();
    const windows = await serverSettings("python", "C:\\runs\\w\\1", folderWith(["venv/pyvenv.cfg", "venv/Scripts/python.exe"]), true);
    expect(windows("python")).toEqual({ pythonPath: "C:\\runs\\w\\1\\venv\\Scripts\\python.exe" });
  });

  it("keeps the servers' own defaults otherwise", async () => {
    expect((await serverSettings("python", "/r", folderWith([".venv/bin/python"]), false))("python")).toBeNull();
    expect((await serverSettings("rust", "/r", folderWith([]), false))("rust-analyzer")).toBeNull();
  });

  it("knows which changes can change the answers", () => {
    expect(changesSettings("python", [".venv", "pyvenv.cfg"])).toBe(true);
    expect(changesSettings("python", ["app", "main.py"])).toBe(false);
    expect(changesSettings("rust", [".venv", "pyvenv.cfg"])).toBe(false);
  });
});
