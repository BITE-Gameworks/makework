import { describe, expect, it } from "vitest";
import { changesCompileCommand, cmakeStandard, compileCommand } from "../../../../src/plugins/builtin/code/clangd";
import type { ProjectFiles } from "../../../../src/plugins/builtin/code/typescript/client";

// A run folder with these files (paths joined with "/") and their text.
const folderWith = (texts: Record<string, string>): ProjectFiles => ({
  async load(request) {
    const lists: Record<string, { name: string; dir: boolean }[] | null> = {};
    for (const segments of request.list) {
      const prefix = segments.length ? `${segments.join("/")}/` : "";
      const inside = Object.keys(texts).filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
      lists[segments.join("/")] = inside.length ? [...new Map(inside.map((path) => [path.split("/")[0], { name: path.split("/")[0], dir: path.includes("/") }])).values()] : null;
    }
    return { lists, files: Object.fromEntries(request.read.map((segments) => [segments.join("/"), texts[segments.join("/")] ?? null])) };
  },
});
const flags = async (path: string, texts: Record<string, string>, target?: string) =>
  (await compileCommand("/runs/w/1", path.split("/"), folderWith(texts), target))?.compilationCommand.slice(1, -1);

describe("how clangd compiles a C++ file", () => {
  it("reads the C++ version a CMakeLists.txt asks for", () => {
    expect(cmakeStandard("project(editor LANGUAGES CXX)\nset(CMAKE_CXX_STANDARD 20)\nset(CMAKE_CXX_STANDARD_REQUIRED ON)")).toBe("20");
    expect(cmakeStandard("target_compile_features(app PUBLIC cxx_std_17)")).toBe("17");
    expect(cmakeStandard("set_target_properties(app PROPERTIES CXX_STANDARD 23)")).toBe("23");
    expect(cmakeStandard("# set(CMAKE_CXX_STANDARD 11)\nset(CMAKE_CXX_STANDARD_REQUIRED ON)")).toBeNull();
  });

  it("takes the nearest CMakeLists.txt that names one, else C++20", async () => {
    const project = { "CMakeLists.txt": "set(CMAKE_CXX_STANDARD 17)", "tools/CMakeLists.txt": "set(CMAKE_CXX_STANDARD 23)", "editor/CMakeLists.txt": "add_executable(editor main.cpp)" };
    expect(await flags("editor/main.cpp", project)).toEqual(["-std=gnu++17"]);
    expect(await flags("tools/src/main.cpp", project)).toEqual(["-std=gnu++2b"]);
    expect(await flags("main.cpp", {})).toEqual(["-std=gnu++20"]);
  });

  it("leaves a project with its own commands alone, wherever clangd finds them", async () => {
    for (const file of ["compile_commands.json", "build/compile_commands.json", "src/compile_flags.txt"]) expect(await flags("src/main.cpp", { [file]: "[]" })).toBeUndefined();
    expect(await flags("src/main.cpp", { ".clangd": "CompileFlags:\n  CompilationDatabase: out/" })).toBeUndefined();
    // Not for another folder's, and clangd adds a .clangd file's flags itself.
    expect(await flags("src/main.cpp", { "other/compile_flags.txt": "", ".clangd": "CompileFlags:\n  Add: [-Wall]" })).toEqual(["-std=gnu++20"]);
  });

  it("names headers, the system to check for and the file as the computer writes it", async () => {
    expect(await flags("util.h", {}, "x86_64-w64-windows-gnu")).toEqual(["-std=gnu++20", "--target=x86_64-w64-windows-gnu", "-xc++-header"]);
    expect(await compileCommand("C:\\runs\\w\\1", ["src", "main.cpp"], folderWith({}))).toEqual({
      file: "C:\\runs\\w\\1\\src\\main.cpp", workingDirectory: "C:\\runs\\w\\1", compilationCommand: ["clang++", "-std=gnu++20", "C:\\runs\\w\\1\\src\\main.cpp"],
    });
  });

  it("knows which changes can change it", () => {
    expect(changesCompileCommand(["editor", "CMakeLists.txt"])).toBe(true);
    expect(changesCompileCommand(["build", "compile_commands.json"])).toBe(true);
    expect(changesCompileCommand(["editor", "main.cpp"])).toBe(false);
  });
});
