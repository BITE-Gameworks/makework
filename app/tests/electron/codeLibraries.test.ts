// The libraries linked for code channels (electron/codeLibraries.js): the list, and what each language's tools are told.
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodeLibraries, csharpTargets, libraryName, msbuildText, pathVariables, typedPath } from "../../electron/codeLibraries.js";
import { buildTree, clearDisk, disk, empty } from "./libraryDisk";

afterEach(() => {
  vi.unstubAllEnvs();
  clearDisk();
});

describe("a typed path", () => {
  const home = path.resolve("/home/me");
  it("may start at the home folder, be quoted and end with a slash", () => {
    expect(typedPath(" ~/libs/opencv/ ", home)).toBe(path.join(home, "libs", "opencv"));
    expect(typedPath(`"${path.join(home, "my libs")}"`, home)).toBe(path.join(home, "my libs"));
    expect(typedPath("~", home)).toBe(home);
  });

  it("says what is wrong with it, by language", async () => {
    const root = disk({ "notes/readme.txt": "" });
    const libraries = createCodeLibraries();
    expect(() => typedPath("libs/opencv", home)).toThrow("Give the library's whole path");
    expect(() => typedPath("", home)).toThrow("Give the library's whole path");
    await expect(libraries.check("c", path.join(root, "none"))).rejects.toThrow("There is no file or folder");
    const lacking = { c: "No C or C++ headers were found", python: "No Python package was found", csharp: "No .dll or .nupkg files", java: "No .jar files" };
    for (const [language, message] of Object.entries(lacking)) await expect(libraries.check(language, path.join(root, "notes"))).rejects.toThrow(message);
  });

  it("is named after the library, not after a folder of its build", () => {
    const names = {
      "libs/opencv/Builds": "opencv", "libs/glfw/cmake-build-debug": "glfw", "libs/fltk": "fltk", "libs/Shapes/bin/Release/net10.0": "Shapes",
      "envs/cv/lib/python3.13/site-packages": "cv", "app/.venv": "app", "libs/gson-2.1.jar": "gson-2.1.jar", src: "src",
    };
    for (const [at, name] of Object.entries(names)) expect(libraryName(path.join(home, at), home)).toBe(name);
    expect(libraryName(path.resolve("/opt/x/include"), home)).toBe("x");
  });
});

describe("linked libraries", () => {
  it("stay linked, and say what they hold or that they are gone", async () => {
    const root = disk({ ...buildTree, "glfw/include/GLFW/glfw3.h": "" });
    const at = (name: string) => path.join(root, name);
    const file = path.join(root, "kept", "code-libraries.json");
    const libraries = createCodeLibraries({ file });
    for (const name of ["opencv", "glfw", "opencv"]) await libraries.link("c", await libraries.check("c", at(name)));
    await libraries.link("python", await libraries.check("python", at("opencv")));
    expect(await libraries.list("c")).toEqual([
      { path: at("opencv"), name: "opencv", holds: { folders: 3 } }, { path: at("glfw"), name: "glfw", holds: { folders: 1 } },
    ]);
    expect(await libraries.list("python")).toEqual([{ path: at("opencv"), name: "opencv", holds: { names: ["cv2"], more: 0 } }]);
    rmSync(at("opencv"), { recursive: true });
    const again = createCodeLibraries({ file });
    expect((await again.list("c")).map(({ holds }) => holds)).toEqual([null, { folders: 1 }]);
    const glfw = path.join(at("glfw"), "include");
    expect(await again.variables(false)).toEqual({ CMAKE_PREFIX_PATH: at("glfw"), CPLUS_INCLUDE_PATH: glfw, C_INCLUDE_PATH: glfw });
    await again.unlink("c", at("opencv"));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ c: { linked: [at("glfw")] }, python: { linked: [at("opencv")] } });
  });

  it("show the first names of a library with many", async () => {
    const root = disk(empty(...["a", "b", "c", "d", "e"].map((name) => `libs/${name}.jar`)));
    const libraries = createCodeLibraries();
    await libraries.link("java", root);
    const [{ holds }] = await libraries.list("java");
    expect(holds).toMatchObject({ more: 2 });
    expect((holds as { names: string[] }).names).toHaveLength(3);
  });

  it.skipIf(process.platform === "win32")("ask the host for what Flatpak's sandbox doesn't have, or has as its own", async () => {
    const asked: string[] = [];
    const host = ["/usr/include/opencv4/include/", "/opt/python/", "/opt/Shapes.dll", "/opt/jars"];
    const libraries = createCodeLibraries({ hostHas: async (places) => (asked.push(...places), places.find((place) => host.includes(place)) ?? null) });
    await expect(libraries.check("c", "/opt/none")).rejects.toThrow("There is no file or folder /opt/none.");
    for (const [language, given] of [["c", "/usr/include/opencv4"], ["python", "/opt/python"], ["csharp", "/opt/Shapes.dll"], ["java", "/opt/jars"]]) await libraries.link(language, await libraries.check(language, given));
    expect(await libraries.tell("c", false)).toMatchObject({ headers: ["/usr/include/opencv4/include"], env: { CMAKE_PREFIX_PATH: "/usr/include/opencv4" } });
    expect((await libraries.tell("python", false)).env).toEqual({ PYTHONPATH: "/opt/python" });
    expect((await libraries.tell("csharp", false)).references).toEqual(["Shapes"]);
    expect((await libraries.tell("java", false)).env).toEqual({ CLASSPATH: ".:/opt/jars/*" });
    expect((await libraries.list("python"))[0].holds).toBe("unseen");
    expect((await libraries.list("csharp"))[0].holds).toEqual({ names: ["Shapes"], more: 0 });
    expect(asked).toContain("/opt/none/");
    const root = disk({ "include/x.h": "" });
    asked.length = 0;
    await libraries.check("c", root);
    expect(asked).toEqual([]);
  });
});

describe("what tools are told", () => {
  it("comes after what the program has from the app, and only where it gets that", () => {
    vi.stubEnv("CPLUS_INCLUDE_PATH", "/mine");
    expect(pathVariables({ CPLUS_INCLUDE_PATH: ["/a", "/b"], C_INCLUDE_PATH: [] }, true)).toEqual({ CPLUS_INCLUDE_PATH: ["/mine", "/a", "/b"].join(path.delimiter) });
    expect(pathVariables({ CPLUS_INCLUDE_PATH: ["/a"] }, false)).toEqual({ CPLUS_INCLUDE_PATH: "/a" });
  });

  it("is a variable for Python, and a setting for Pyright on a computer without one", async () => {
    const root = disk(empty("shapes/__init__.py"));
    const libraries = createCodeLibraries();
    expect(await libraries.tell("python", false)).toEqual({ env: {} });
    await libraries.link("python", root);
    expect(await libraries.tell("python", false)).toEqual({ env: { PYTHONPATH: root }, settings: { python: { analysis: { extraPaths: [root] } } } });
  });

  it("is a class path and a setting for Java, which keep the project's own places", async () => {
    const root = disk(empty("libs/shapes.jar"));
    const libraries = createCodeLibraries();
    // A list without libraries too: Java's server remembers the last one.
    expect(await libraries.tell("java", false)).toEqual({ env: {}, settings: { java: { project: { referencedLibraries: ["lib/**/*.jar"] } } } });
    await libraries.link("java", root);
    await libraries.link("java", path.join(root, "libs", "shapes.jar"));
    const [folder, one] = [path.join(root, "libs", "*"), path.join(root, "libs", "shapes.jar")];
    expect(await libraries.tell("java", false)).toEqual({
      env: { CLASSPATH: [".", folder, one].join(path.delimiter) }, settings: { java: { project: { referencedLibraries: ["lib/**/*.jar", `${folder}.jar`, one] } } },
    });
  });

  it("is a file for MSBuild, written again when the libraries change", async () => {
    const root = disk(empty("One/One.dll", "Two & (x86);/Two.dll", "Two & (x86);/Two.1.0.0.nupkg"));
    const file = path.join(root, "code-libraries.json"), targets = path.join(root, "code-libraries.targets");
    const libraries = createCodeLibraries({ file });
    expect(await libraries.tell("csharp", false)).toEqual({ env: {}, references: [] });
    expect(existsSync(targets)).toBe(false);
    await libraries.link("csharp", path.join(root, "One"));
    expect(await libraries.tell("csharp", false)).toEqual({ env: { CustomBeforeMicrosoftCommonTargets: targets }, references: ["One"] });
    expect(readFileSync(targets, "utf8")).toBe(csharpTargets([path.join(root, "One")]));
    const two = path.join(root, "Two & (x86);");
    await libraries.link("csharp", two);
    expect((await libraries.tell("csharp", false)).env.RestoreAdditionalProjectSources).toBe(msbuildText(two));
    // The characters of a path that mean something to MSBuild or XML.
    expect(readFileSync(targets, "utf8")).toContain("Two &amp; %28x86%29%3B</AssemblySearchPaths>");
    // Packages alone need no file.
    const packages = createCodeLibraries({ file: path.join(root, "other", "code-libraries.json") });
    await packages.link("csharp", path.join(two, "Two.1.0.0.nupkg"));
    expect(Object.keys((await packages.tell("csharp", false)).env)).toEqual(["RestoreAdditionalProjectSources"]);
  });
});
