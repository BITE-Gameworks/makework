// What is recognized as a library, by language (electron/libraryFinders.js): one path is enough, whatever way the library
// lies on the disk.
import { existsSync, mkdirSync, symlinkSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { finders, namedFolders } from "../../electron/libraryFinders.js";
import { buildTree, clearDisk, disk, empty } from "./libraryDisk";

afterEach(clearDisk);

type Language = keyof typeof finders;
// What a path below `root` leads to, with folders as seen from there; null when no library is there.
async function found(language: Language, root: string, given = ".") {
  const library = await finders[language].find(await finders[language].root(path.join(root, given)));
  if (!library) return null;
  const short = (at: string) => (path.isAbsolute(at) ? path.relative(root, at).replaceAll("\\", "/") || "." : at);
  return { ...Object.fromEntries(Object.entries(library.lists).map(([kind, list]) => [kind, list.map(short)])), names: library.names } as Record<string, string[]>;
}

describe("a C or C++ library", () => {
  it("has the folders its build names, from its own folder, the build's or one of its files", async () => {
    const root = disk(buildTree);
    const headers = ["opencv/Builds", "opencv/include", "opencv/modules/core/include"];
    // CMake looks for package files in the folder it is given, not below it.
    expect(await found("c", root, "opencv")).toMatchObject({ headers, packages: ["opencv/Builds", "opencv"] });
    expect(await found("c", root, "opencv/Builds")).toMatchObject({ headers, packages: ["opencv/Builds"] });
    for (const given of ["opencv/Builds/lib/libopencv_core.so", "opencv/Builds/lib", "opencv/Builds/"]) {
      expect(await finders.c.root(path.join(root, given))).toBe(path.join(root, "opencv/Builds", given.endsWith("/") ? "/" : ""));
    }
  });

  it("is found below where it was installed, by CMake and by pkg-config", async () => {
    const root = disk({
      "include/opencv4/opencv2/core.hpp": "", "lib/cmake/opencv4/OpenCVConfig.cmake": `set(__OpenCV_INCLUDE_DIRS "\${OpenCV_INSTALL_PATH}/include/opencv4")`,
      "include/QtCore/QString": "", "lib/cmake/Qt6Core/Qt6CoreTargets.cmake": `  INTERFACE_INCLUDE_DIRECTORIES "\${_IMPORT_PREFIX}/include/QtCore;\${_IMPORT_PREFIX}/include"`,
      "include/SDL2/SDL.h": "", "lib/pkgconfig/sdl2.pc": "prefix=/somewhere\nincludedir=${prefix}/include\nCflags: -I${prefix}/include/SDL2 -D_REENTRANT",
    });
    const { headers, packages, pkgConfig } = (await found("c", root))!;
    expect(headers.sort()).toEqual(["include", "include/QtCore", "include/SDL2", "include/opencv4"]);
    expect(packages.sort()).toEqual([".", "lib/cmake/Qt6Core", "lib/cmake/opencv4"]);
    expect(pkgConfig).toEqual(["lib/pkgconfig"]);
  });

  it("has its include folders when it names none, else the folder itself", async () => {
    const glfw = disk({ "include/GLFW/glfw3.h": "", "deps/include/other.h": "", "src/glfw3.pc": "includedir=/not/installed/include" });
    // Its .pc file is for a place it wasn't installed to.
    expect(await found("c", glfw)).toMatchObject({ headers: ["include"], pkgConfig: [] });
    const modules = disk(empty("modules/core/include/core.h", "samples/include/sample.h"));
    expect((await found("c", modules))!.headers).toEqual([".", "modules/core/include"]);
    const headerOnly = disk(empty("Eigen/src/Core/Matrix.h", "Eigen/Dense"));
    expect((await found("c", headerOnly))!.headers).toEqual(["."]);
  });

  it.skipIf(process.platform === "win32" || !existsSync("/usr/include"))("doesn't name folders a compiler searches anyway", async () => {
    const root = disk({ "fltk/FL/Fl.H": "", "fltk/FLTKConfig.cmake": `set(FLTK_INCLUDE_DIRS "$ROOT/fltk;/usr/include")`, "fltk/fltk.pc": "includedir=/usr/include" });
    expect(await found("c", root, "fltk")).toMatchObject({ headers: ["fltk"], pkgConfig: [] });
  });

  it("is read from CMake and pkg-config files without running them", () => {
    expect(namedFolders("a.cmake", `set(X_INCLUDE_DIR "/a;/b")\nset(X_LIBRARY_DIRS "/c")\nfind_path(X_INCLUDE_DIRS NAMES "x.h")`)).toEqual(["/a", "/b"]);
    expect(namedFolders("a.pc", "libdir=/l\nincludedir=/a\nCflags: -DX -I/b")).toEqual(["/a", "/b"]);
  });
});

describe("a Python library", () => {
  it("is the nearest folder with a package, from its own folder, the build's or a file in it", async () => {
    const root = disk(buildTree);
    const loader = { folders: ["opencv/Builds/python_loader"], names: ["cv2"] };
    for (const given of ["opencv", "opencv/Builds", "opencv/Builds/python_loader/cv2", "opencv/Builds/python_loader/cv2/utils/__init__.py"]) {
      expect(await found("python", root, given)).toEqual(loader);
    }
  });

  it("is a module compiled for Python, not any other compiled library", async () => {
    const root = disk(empty("a/libfoo.so", "a/libfoo.so.1", "b/fast.cpython-313-x86_64-linux-gnu.so", "b/libfoo.so", "c/_core.abi3.so", "c/win.cp313-win_amd64.pyd"));
    expect(await found("python", root, "a")).toBeNull();
    expect(await found("python", root, "b")).toEqual({ folders: ["b"], names: ["fast"] });
    expect((await found("python", root, "c"))!.names.sort()).toEqual(["_core", "win"]);
  });

  it("starts where its project's imports do", async () => {
    const root = disk(empty(
      "sources/pyproject.toml", "sources/src/shapes/__init__.py", "sources/tools/__init__.py", "sources/tests/__init__.py",
      "flat/setup.py", "flat/shapes/__init__.py", "flat/shapes/parts/__init__.py", "flat/build/lib/shapes/__init__.py",
      // Without an __init__.py of their own, the folders above a package are part of its name.
      "cloud/pyproject.toml", "cloud/google/cloud/storage/__init__.py", "bare/pyproject.toml", "bare/src/acme/tools.py",
      "bound/pyproject.toml", "bound/python/shapes/__init__.py", "bound/src/lib.rs",
      "many/pyproject.toml", "many/packages/one/pyproject.toml", "many/packages/one/src/one/__init__.py", "many/packages/two/pyproject.toml", "many/packages/two/src/two/__init__.py",
    ));
    expect(await found("python", root, "sources")).toEqual({ folders: ["sources/src"], names: ["shapes"] });
    expect(await found("python", root, "flat")).toEqual({ folders: ["flat"], names: ["shapes"] });
    expect(await found("python", root, "cloud")).toEqual({ folders: ["cloud"], names: ["google"] });
    expect(await found("python", root, "bare")).toEqual({ folders: ["bare/src"], names: ["acme"] });
    expect(await found("python", root, "bound")).toEqual({ folders: ["bound/python"], names: ["shapes"] });
    const many = (await found("python", root, "many"))!;
    expect([many.folders.sort(), many.names.sort()]).toEqual([["many/packages/one/src", "many/packages/two/src"], ["one", "two"]]);
  });

  it("can be loose modules, but only those in the folder itself", async () => {
    const root = disk(empty("scripts/shapes.py", "scripts/colors.py", "scripts/setup.py", "scripts/conftest.py", "engine/src/main.cpp", "engine/build-tools/generate.py", "lonely/setup.py"));
    const scripts = (await found("python", root, "scripts"))!;
    expect([scripts.folders, scripts.names.sort()]).toEqual([["scripts"], ["colors", "shapes"]]);
    expect(await found("python", root, "engine")).toBeNull();
    expect(await found("python", root, "lonely")).toBeNull();
  });

  it("can be all of an environment, but a project's own environment isn't the project", async () => {
    const root = disk(empty(
      "envs/cv/pyvenv.cfg", "envs/cv/bin/python", "envs/cv/lib/python3.13/site-packages/numpy/__init__.py", "envs/cv/lib/python3.13/site-packages/six.py",
      "envs/cv/lib/python3.13/site-packages/numpy-2.1.dist-info/METADATA", "envs/cv/lib/python3.13/site-packages/_distutils_hack/__init__.py",
      "envs/win/pyvenv.cfg", "envs/win/Scripts/python.exe", "envs/win/Lib/site-packages/torch/__init__.py",
      // An environment of conda's has Python's own library beside the installed packages.
      "envs/conda/lib/python3.12/asyncio/__init__.py", "envs/conda/lib/python3.12/site-packages/scipy/__init__.py",
      "envs/new/pyvenv.cfg", "envs/new/lib/python3.13/site-packages/.keep",
      "app/main.py", "app/venv/pyvenv.cfg", "app/venv/lib/python3.13/site-packages/pip/__init__.py",
    ));
    const site = "envs/cv/lib/python3.13/site-packages";
    for (const given of ["envs/cv", "envs/cv/bin/python", "envs/cv/bin", site]) {
      const { folders, names } = (await found("python", root, given))!;
      expect([folders, names.sort()]).toEqual([[site], ["numpy", "six"]]);
    }
    expect(await found("python", root, "envs/win/Scripts/python.exe")).toEqual({ folders: ["envs/win/Lib/site-packages"], names: ["torch"] });
    expect(await found("python", root, "envs/conda")).toEqual({ folders: ["envs/conda/lib/python3.12/site-packages"], names: ["scipy"] });
    expect(await found("python", root, "envs/new")).toBeNull();
    // Some tools keep packages in one place and link them.
    if (process.platform !== "win32") {
      mkdirSync(path.join(root, "envs/linked/lib/python3.13/site-packages"), { recursive: true });
      symlinkSync(path.join(root, site, "numpy"), path.join(root, "envs/linked/lib/python3.13/site-packages/numpy"));
      expect((await found("python", root, "envs/linked"))!.names).toEqual(["numpy"]);
    }
    expect(await found("python", root, "app")).toEqual({ folders: ["app"], names: ["main"] });
  });
});

describe("a C# library", () => {
  it("is its .dll files, the last build first, and its packages", async () => {
    const root = disk(empty(
      "Shapes/bin/Debug/net10.0/Shapes.dll", "Shapes/bin/Release/net10.0/Shapes.dll", "Shapes/bin/Release/net10.0/Newtonsoft.Json.dll",
      "Shapes/bin/Release/net10.0/de/Shapes.resources.dll", "Shapes/bin/Release/net10.0/System.Text.Json.dll", "Shapes/bin/Release/Shapes.1.2.0.nupkg",
      "Shapes/obj/Release/net10.0/Shapes.dll", "Shapes/obj/Release/net10.0/ref/Shapes.dll", "Shapes/.godot/mono/Shapes.dll",
    ));
    const old = new Date(Date.now() - 60_000);
    utimesSync(path.join(root, "Shapes/bin/Debug/net10.0/Shapes.dll"), old, old);
    const { folders, feeds, references, names } = (await found("csharp", root, "Shapes"))!;
    expect(folders).toEqual(["Shapes/bin/Release/net10.0", "Shapes/bin/Debug/net10.0"]);
    expect(feeds).toEqual(["Shapes/bin/Release"]);
    // .NET's own files are in every project.
    expect(references.sort()).toEqual(["Newtonsoft.Json", "Shapes"]);
    expect(names).toContain("Shapes 1.2.0");
  });

  it("can be one file", async () => {
    const root = disk(empty("Managed/UnityEngine.dll", "Managed/UnityEditor.dll", "feed/Shapes.1.2.0-beta.1.nupkg", "docs/readme.txt", "native/System.Private.CoreLib.dll"));
    expect(await found("csharp", root, "Managed/UnityEngine.dll")).toEqual({ folders: ["Managed"], feeds: [], references: ["UnityEngine"], names: ["UnityEngine"] });
    expect(await found("csharp", root, "feed/Shapes.1.2.0-beta.1.nupkg")).toEqual({ folders: [], feeds: ["feed"], references: [], names: ["Shapes 1.2.0-beta.1"] });
    expect(await found("csharp", root, "docs")).toBeNull();
    expect(await found("csharp", root, "native")).toBeNull();
  });
});

describe("a Java library", () => {
  it("is the folders with its .jar files, or one of them", async () => {
    const root = disk(empty(
      "shapes/build/libs/shapes-1.0.jar", "shapes/build/libs/shapes-1.0-sources.jar", "shapes/gradle/wrapper/gradle-wrapper.jar", "shapes/lib/gson.jar",
      "tool/jre/lib/jrt-fs.jar", "sources/lib/shapes-1.0-sources.jar",
    ));
    const { jars, names } = (await found("java", root, "shapes"))!;
    expect(jars.sort()).toEqual(["shapes/build/libs/*", "shapes/lib/*"]);
    expect(names.sort()).toEqual(["gson", "shapes-1.0"]);
    expect(await found("java", root, "shapes/lib/gson.jar")).toEqual({ jars: ["shapes/lib/gson.jar"], names: ["gson"] });
    expect(await found("java", root, "tool")).toBeNull();
    expect(await found("java", root, "sources")).toBeNull();
  });
});
