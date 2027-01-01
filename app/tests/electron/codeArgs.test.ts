// What other programs pass to open files in the code editor. Godot's lines are what it really passes (4.7).
import path from "node:path";
import { describe, expect, it } from "vitest";
import { codeRequest, splitArgs } from "../../electron/codeArgs.js";

const cwd = path.resolve("/work/game");
const at = (...parts: string[]) => path.resolve(cwd, ...parts);
const there = new Set([at("a.gd"), at("sub dir")]);
const exists = (file: string) => there.has(file);
const asked = (...args: string[]) => codeRequest(["/usr/bin/makework", ...args], cwd, { exists })?.paths;

describe("codeRequest", () => {
  it("is nothing for a start of the app itself, or for a link", () => {
    expect(asked()).toBeUndefined();
    expect(asked("--hidden")).toBeUndefined();
    expect(asked("makework://a/1")).toBeUndefined();
    expect(asked("--code", "makework://a/1")).toEqual([]);
  });

  it("takes files and folders without --code, as Godot passes a script when nothing else is set", () => {
    expect(asked(`${cwd}/sub dir/a.gd`)).toEqual([{ path: at("sub dir/a.gd") }]);
    expect(asked(cwd, `${cwd}/a.gd`)).toEqual([{ path: cwd }, { path: at("a.gd") }]);
    expect(asked(cwd, "--goto", `${cwd}/a.gd:3:2`)).toEqual([{ path: cwd }, { path: at("a.gd"), line: 3, column: 2 }]);
    expect(asked(`${cwd}/a.gd`, "--line", "4")).toEqual([{ path: at("a.gd"), line: 4, column: 1 }]);
    expect(asked("file:///work/game/sub%20dir/a.gd")).toEqual([{ path: at("sub dir/a.gd") }]);
  });

  it("without --code takes a name only for something that is there", () => {
    expect(asked("a.gd", "sub dir")).toEqual([{ path: at("a.gd") }, { path: at("sub dir") }]);
    expect(asked("type=click&tag=1")).toBeUndefined();
  });

  it("leaves out the app's own folder in a dev run", () => {
    const dev = (...args: string[]) => codeRequest(["/usr/bin/electron", ".", "--no-sandbox", ...args], cwd, { exists: () => true, defaultApp: true })?.paths;
    expect(dev()).toBeUndefined();
    expect(dev("a.gd")).toEqual([{ path: at("a.gd") }]);
    expect(dev("--code")).toEqual([]);
  });

  it("opens the editor alone, a folder, and files from the working folder", () => {
    expect(asked("--code")).toEqual([]);
    expect(asked("--code", cwd, "a.gd", "../b.gd")).toEqual([{ path: cwd }, { path: at("a.gd") }, { path: at("../b.gd") }]);
  });

  it("leaves out what is the app's and Chromium's own", () => {
    expect(asked("--no-sandbox", "--code", "a.gd", "--ozone-platform=x11")).toEqual([{ path: at("a.gd") }]);
  });

  it("reads Godot's GDScript lines", () => {
    expect(asked("--code", cwd, "--goto", `${cwd}/sub dir/a.gd:3:2`)).toEqual([{ path: cwd }, { path: at("sub dir/a.gd"), line: 3, column: 2 }]);
    expect(asked("--code", cwd, "--goto", `${cwd}/a.gd:1:0`)).toEqual([{ path: cwd }, { path: at("a.gd") }]);
    expect(asked("--code", cwd, "--goto", `${cwd}/a.gd:12:0`)).toEqual([{ path: cwd }, { path: at("a.gd"), line: 12, column: 1 }]);
  });

  it("reads Godot's C# lines, which count from 0", () => {
    expect(asked("--code", cwd, "--zero-based", "--goto", `${cwd}/B.cs:2:1`)).toEqual([{ path: cwd }, { path: at("B.cs"), line: 3, column: 2 }]);
    expect(asked("--code", cwd, "--zero-based", "--goto", `${cwd}/B.cs:0:-1`)).toEqual([{ path: cwd }, { path: at("B.cs") }]);
    expect(asked("--code", cwd, "--zero-based", "--goto", `${cwd}/B.cs:0:0`)).toEqual([{ path: cwd }, { path: at("B.cs"), line: 1, column: 1 }]);
  });

  it("reads VS Code's short form, as Godot's VS Code choice passes it", () => {
    expect(asked("--code", cwd, "-g", `${cwd}/B.cs:3:2`)).toEqual([{ path: cwd }, { path: at("B.cs"), line: 3, column: 2 }]);
  });

  it("takes a colon in a name for a name without --goto, and a file without a position with it", () => {
    expect(asked("--code", "a:3")).toEqual([{ path: at("a:3") }]);
    expect(asked("--code", "--goto", "a.gd")).toEqual([{ path: at("a.gd") }]);
    expect(asked("--code", "--goto", "a.gd:7")).toEqual([{ path: at("a.gd"), line: 7, column: 1 }]);
  });

  it("takes a line and column of their own", () => {
    expect(asked("--code", "a.gd", "--line", "4", "--column", "2")).toEqual([{ path: at("a.gd"), line: 4, column: 2 }]);
  });

  it("takes file addresses", () => {
    expect(asked("--code", "file:///work/game/sub%20dir/a.gd")).toEqual([{ path: path.resolve("/work/game/sub dir/a.gd") }]);
  });

  it("reads Windows paths, as Godot writes them there", () => {
    const asked = (...args: string[]) => codeRequest(["C:\\Programs\\MakeWork\\MakeWork.exe", ...args], "C:\\proj", { paths: path.win32, exists: () => false })?.paths;
    expect(asked("C:/my proj/sub dir/a.gd")).toEqual([{ path: "C:\\my proj\\sub dir\\a.gd" }]);
    expect(asked("--code", "C:/my proj", "--goto", "C:/my proj/sub dir/a.gd:3:2")).toEqual([{ path: "C:\\my proj" }, { path: "C:\\my proj\\sub dir\\a.gd", line: 3, column: 2 }]);
    expect(asked("--code", "C:/proj", "--zero-based", "--goto", "C:/proj/B.cs:2:1")).toEqual([{ path: "C:\\proj" }, { path: "C:\\proj\\B.cs", line: 3, column: 2 }]);
    // A drive's colon is no position, and a file without one keeps its name.
    expect(asked("--code", "D:\\", "--goto", "D:\\a.gd")).toEqual([{ path: "D:\\" }, { path: "D:\\a.gd" }]);
    expect(asked("--code", "--goto", "src\\a.gd:7")).toEqual([{ path: "C:\\proj\\src\\a.gd", line: 7, column: 1 }]);
    expect(asked("--code", "--goto", "\\\\server\\share\\a.gd:7")).toEqual([{ path: "\\\\server\\share\\a.gd", line: 7, column: 1 }]);
    expect(asked("--code", "--goto", "file:///C:/proj/sub%20dir/a.gd:3:2")).toEqual([{ path: "C:\\proj\\sub dir\\a.gd", line: 3, column: 2 }]);
  });
});

describe("starting the app again", () => {
  it("keeps the app's own switches, not what the start before was to open", () => {
    const again = (...args: string[]) => splitArgs(["/usr/bin/makework", ...args]).own;
    expect(again("--ozone-platform=x11", "--code", cwd, "--zero-based", "--goto", `${cwd}/B.cs:2:1`, "--user-data-dir=/tmp/x")).toEqual(["--ozone-platform=x11", "--user-data-dir=/tmp/x"]);
    expect(again(`${cwd}/a.gd`, "--line", "4", "--hidden")).toEqual(["--hidden"]);
    expect(again("makework://a/1")).toEqual([]);
  });

  it("keeps the app's folder in a dev run", () => {
    expect(splitArgs(["/usr/bin/electron", "--no-sandbox", ".", "/work/game/a.gd"], true).own).toEqual(["--no-sandbox", "."]);
  });
});
