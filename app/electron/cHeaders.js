// The headers clangd reads for C and C++. It has only the compiler's own and takes the standard libraries' from the
// computer: a C++ library comes with a compiler (g++, Visual Studio), and many computers have none. For those the app
// downloads LLVM's C++ library, as conda-forge packs it, and where C's headers are missing too, those the Zig project
// packs for every system. clangd gets the folders in its environment, so nothing is written into a project.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { unzipSync } from "fflate";
import { pathVariables } from "./codeLibraries.js";
import { folderSize, untar, writeFiles } from "./lspInstall.js";

const windows = process.platform === "win32";
const platform = `${process.platform}-${process.arch}`;

// Listed with the servers in the settings, under an id of its own: any clangd on the computer uses it.
export const headersId = "c-library";

const libcxxPackage = "https://api.anaconda.org/package/conda-forge/libcxx-headers";
// The oldest clangd that reads the oldest libc++ conda-forge has (19): 14 fails on it, 16 doesn't.
const oldestClangd = 16;
// One package has the headers for every system, so all get this one; a newer one can lay its folders out differently.
const cPackage = {
  url: "https://files.pythonhosted.org/packages/59/e3/2a34676370a11c36b7cd04ffb2439c1089c0530cf4b01408c77cf7f8d9c3/ziglang-0.17.1-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.musllinux_1_1_x86_64.whl",
  sha256: "ea6cc5d87b033cf0aedfbc8f9549a908cae6c50ac31f1698188fa48a74524b54",
  folder: "ziglang/lib/libc/include/",
};
// The folders of it for each system, in the order they are searched.
const cFolders = {
  "linux-x64": ["x86-linux-gnu", "generic-glibc", "x86-linux-any", "any-linux-any"],
  "linux-arm64": ["aarch64-linux-gnu", "generic-glibc", "aarch64-linux-any", "any-linux-any"],
  "win32-x64": ["any-windows-any"], "win32-arm64": ["any-windows-any"],
}[platform];
// These headers are for MinGW, while clangd on Windows checks for Visual Studio unless told otherwise.
const target = { "win32-x64": "x86_64-w64-windows-gnu", "win32-arm64": "aarch64-w64-windows-gnu" }[platform];
// Zig's compiler names the glibc it builds for; without that its headers leave out what newer ones added.
const glibcMinor = "#ifndef __GLIBC_MINOR__\n#define __GLIBC_MINOR__ 42\n#endif\n";

// The libc++ for clangd `major` among conda-forge's files: of its own version, else the newest before it, else the
// oldest there is; the last release of that.
export function libcxxFor(files, major) {
  const releases = files.flatMap((file) => {
    const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(file.version)?.slice(1).map(Number);
    if (!version || !file.labels?.includes("main") || !/^noarch\/[\w.-]+\.conda$/.test(file.basename)) return [];
    return [{ file, order: [...version, file.attrs?.build_number ?? 0] }];
  }).sort((a, b) => a.order.map((part, i) => part - b.order[i]).find((difference) => difference) ?? 0);
  const fitting = releases.filter(({ order }) => order[0] <= major);
  const oldest = releases[0]?.order[0];
  return (fitting.at(-1) ?? releases.findLast(({ order }) => order[0] === oldest))?.file ?? null;
}

// `start(clangd, args, options)` starts the clangd it is given, where that runs; `get` and `download` fetch
// (lspInstall.js).
export function createCHeaders({ baseDir, start, get, download }) {
  const dir = path.join(baseDir, headersId);
  const checks = path.join(baseDir, "c-check");
  const remove = () => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

  // What a finished clangd printed; empty when it couldn't start or took too long.
  const say = (clangd, args, cwd) => new Promise((resolve) => {
    let output = "";
    const child = start(clangd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      output = "";
      child.kill();
    }, 10_000);
    const done = () => {
      clearTimeout(timer);
      resolve(output);
    };
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output = (output + chunk.toString()).slice(-100_000)));
    child.on("error", done);
    child.on("close", done);
  });

  // Which headers `clangd` doesn't find by itself. It is asked, rather than the usual folders searched: it knows every
  // place a compiler can be in.
  async function missing(clangd) {
    await fs.mkdir(checks, { recursive: true });
    const lacks = async (name, header) => {
      const file = path.join(checks, name);
      await fs.writeFile(file, `#include <${header}>\n`, { flag: "wx" }).catch(() => {});
      return (await say(clangd, [`--check=${file}`], checks)).includes(`'${header}' file not found`);
    };
    const [cpp, c] = await Promise.all([lacks("cstddef.cpp", "cstddef"), lacks("stdlib.c", "stdlib.h")]);
    // Visual Studio's C headers and this C++ library don't go together.
    return { cpp, c: c || (windows && cpp) };
  }

  // The downloaded folders: { cpp, c: [...] }, without what isn't there, and the version of `clangd` they were for.
  function installed() {
    try {
      const { cpp, c, clangd } = JSON.parse(readFileSync(path.join(dir, "headers.json"), "utf8"));
      return { cpp: cpp ? path.join(dir, cpp) : null, c: (c ?? []).map((name) => path.join(dir, "c", name)), clangd };
    } catch {
      return { cpp: null, c: [] };
    }
  }

  const checked = async (url, sha256) => {
    const data = await download(url);
    if (createHash("sha256").update(data).digest("hex") !== sha256) throw new Error(`The file from ${new URL(url).host} isn't the one that was published. Try again.`);
    return data;
  };

  async function addCpp(major) {
    const { files } = await (await get(libcxxPackage)).json();
    const file = libcxxFor(files ?? [], major);
    if (!file) throw new Error("LLVM's C++ library wasn't found at conda-forge.");
    const parts = unzipSync(await checked(`https://conda.anaconda.org/conda-forge/${file.basename}`, file.sha256));
    const packed = Object.entries(parts).find(([name]) => /^pkg-.*\.tar\.zst$/.test(name))?.[1];
    const headers = packed ? untar(zstdDecompressSync(packed)).filter(([name]) => name.startsWith("include/c++/v1/")) : [];
    if (!headers.length) throw new Error("The package from conda-forge holds no C++ library.");
    await writeFiles(path.join(dir, "c++"), headers, 3);
  }

  async function addC() {
    const wanted = cFolders.map((name) => `${cPackage.folder}${name}/`);
    const files = unzipSync(await checked(cPackage.url, cPackage.sha256), { filter: ({ name }) => wanted.some((folder) => name.startsWith(folder)) });
    await writeFiles(path.join(dir, "c"), Object.entries(files), cPackage.folder.split("/").length - 1);
    if (!cFolders.includes("generic-glibc")) return;
    const features = path.join(dir, "c", "generic-glibc", "features.h");
    await fs.writeFile(features, glibcMinor + await fs.readFile(features, "utf8"));
  }

  // What the app would download for `needs`, or null when nothing is missing or it has nothing for this system.
  const offer = (needs) => {
    if (needs.c) return cFolders ? "LLVM's C++ library and the Zig project's C headers (102 MB)" : null;
    return needs.cpp ? "LLVM's C++ library (1 MB)" : null;
  };

  let installing = null;
  return {
    // What `clangd` would need downloaded, or null when the computer has it.
    source: async (clangd) => offer(await missing(clangd)),
    // Downloads what `clangd` doesn't find by itself, unless it is there: every open code view asks for it.
    install(clangd) {
      installing ??= (async () => {
        const needs = await missing(clangd);
        if (!offer(needs)) return;
        const major = Number(/clangd version (\d+)/.exec(await say(clangd, ["--version"]))?.[1]);
        if (major < oldestClangd) throw new Error(`The C++ standard library needs clangd ${oldestClangd} or newer. The one on this computer is ${major}.`);
        const here = installed();
        if (here.clangd === (major || null) && (!needs.cpp || here.cpp) && (!needs.c || here.c.length)) return;
        await remove();
        try {
          await Promise.all([needs.cpp && addCpp(major || Infinity), needs.c && addC()]);
          await fs.writeFile(path.join(dir, "headers.json"), JSON.stringify({ cpp: needs.cpp ? "c++" : null, c: needs.c ? cFolders : [], clangd: major || null }));
        } catch (e) {
          await remove().catch(() => {});
          throw e;
        }
      })().finally(() => (installing = null));
      return installing;
    },
    installing: () => installing !== null,
    uninstall: remove,
    size: async () => (installed().cpp || installed().c.length ? folderSize(dir) : null),
    // How `clangd` finds what it lacks: variables for it, the system its fallback command is for, and what to offer the
    // person when it isn't here (`c`: C files miss theirs too). `inherits`: whether it gets the app's own environment.
    // `linked`: header folders of the person's own libraries.
    async setup(clangd, inherits, linked = []) {
      const needs = await missing(clangd);
      const here = installed();
      const c = needs.c ? here.c : [];
      const lacks = { cpp: needs.cpp && !here.cpp, c: needs.c && !c.length };
      const from = lacks.cpp || lacks.c ? offer(needs) : null;
      // Not one without the other: C++ headers read C's, and end in errors of their own without them.
      const own = lacks.cpp || lacks.c ? { cpp: [], c: [] } : { cpp: needs.cpp ? [here.cpp] : [], c };
      const env = pathVariables({ CPLUS_INCLUDE_PATH: [...linked, ...own.cpp, ...own.c], C_INCLUDE_PATH: [...linked, ...own.c] }, inherits);
      return { env, target: needs.c && !lacks.c ? target : undefined, offer: from ? { from, c: needs.c } : null };
    },
  };
}
