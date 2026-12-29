// How clangd compiles a C++ file when its project says nothing about it. clangd alone would take C++17, where what
// C++20 added (std::format, concepts) is an error. A compilation database or compile_flags.txt decides by itself; a
// .clangd file's flags are added to these by clangd, and win.
import type { ProjectFiles } from "./typescript/client";

export interface CompileCommand { file: string; workingDirectory: string; compilationCommand: string[] }

const databases = ["compile_commands.json", "compile_flags.txt"];
const deciding = new Set([...databases, "CMakeLists.txt", ".clangd"]);

// Whether a change in the run folder can change a file's command.
export const changesCompileCommand = (path: string[]) => deciding.has(path.at(-1) ?? "");

// The C++ version a CMakeLists.txt asks for.
export function cmakeStandard(text: string): string | null {
  const code = text.replaceAll(/#.*$/gm, "");
  return (/\bCMAKE_CXX_STANDARD\s+"?(\d\d)\b/i.exec(code) ?? /\bcxx_std_(\d\d)\b/i.exec(code) ?? /\bCXX_STANDARD\s+"?(\d\d)\b/i.exec(code))?.[1] ?? null;
}

// Older versions of clangd know the newest standards only by the names they had as drafts.
const drafts: Record<string, string> = { 23: "2b", 26: "2c" };

// The command for the C++ file at `path` in the run folder, or null when its project has its own. `target`: the system
// to check for, where it isn't the computer's usual one (electron/cHeaders.js).
export async function compileCommand(folder: string, path: string[], files: ProjectFiles, target?: string): Promise<CompileCommand | null> {
  // From the file's folder up to the run folder, the nearest first, as clangd looks; it also looks in build/.
  const folders = path.map((_, i) => path.slice(0, path.length - 1 - i));
  const found = (await files.load({
    list: folders.flatMap((at) => [at, [...at, "build"]]), deep: [], read: folders.flatMap((at) => [[...at, "CMakeLists.txt"], [...at, ".clangd"]]),
  }));
  const has = (at: string[], name: string) => !!found.lists[at.join("/")]?.some((entry) => !entry.dir && entry.name === name);
  const text = (at: string[], name: string) => found.files[[...at, name].join("/")] ?? "";
  if (folders.some((at) => databases.some((name) => has(at, name)) || has([...at, "build"], databases[0]) || /^\s*CompilationDatabase:/m.test(text(at, ".clangd")))) return null;
  const standard = folders.map((at) => cmakeStandard(text(at, "CMakeLists.txt"))).find(Boolean) ?? "20";
  const separator = folder.includes("\\") ? "\\" : "/";
  const file = [folder, ...path].join(separator);
  return {
    file, workingDirectory: folder,
    // A .h file is C to clangd unless told otherwise.
    compilationCommand: ["clang++", `-std=gnu++${drafts[standard] ?? standard}`, ...(target ? [`--target=${target}`] : []), ...(/\.h$/i.test(file) ? ["-xc++-header"] : []), file],
  };
}
