// The lines the settings give for other programs, read back as Godot passes them on (it splits at spaces outside quotes).
import { describe, expect, it } from "vitest";
import { codeRequest } from "../../../../electron/codeArgs.js";
import { editorSetups } from "../../../../src/plugins/builtin/code/editorSetups";

const split = (text: string) => [...text.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(([, quoted, plain]) => plain ?? quoted.replaceAll('\\"', '"'));
const flatpak = { program: "flatpak", args: ["run", "com.makework.app", "--code"] };
const argsOf = (id: string, values: Record<string, string>, command = flatpak) => {
  const [, [, line]] = editorSetups.find((setup) => setup.id === id)!.fields(command);
  return split(line).map((part) => part.replaceAll(/\{(\w+)\}/g, (_, name: string) => values[name]));
};
// What the app is asked to open: Flatpak keeps `run` and the app's id to itself.
const opened = (id: string, values: Record<string, string>) => codeRequest(["makework", ...argsOf(id, values).slice(2)], "/")!.paths;

describe("the lines for other programs", () => {
  it("open Godot's scripts at their lines", () => {
    expect(opened("godot", { project: "/my game", file: "/my game/a.gd", line: "3", col: "2" })).toEqual([{ path: "/my game" }, { path: "/my game/a.gd", line: 3, column: 2 }]);
  });

  it("open Godot's C# files, whose lines it counts from 0", () => {
    expect(opened("godot-csharp", { project: "/game", file: "/game/B.cs", line: "2", col: "1" })).toEqual([{ path: "/game" }, { path: "/game/B.cs", line: 3, column: 2 }]);
  });

  it("quote a program's own arguments that have spaces", () => {
    expect(argsOf("godot", { project: "/g", file: "/g/a.gd", line: "1", col: "1" }, { program: "electron", args: ["/my apps/makework", "--code"] })[0]).toBe("/my apps/makework");
  });
});
