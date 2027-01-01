// The C and C++ headers the app downloads for clangd (electron/cHeaders.js), with clangd and the downloads faked: only
// what the computer lacks is offered, and nothing is used before it is whole.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { zstdCompressSync } from "node:zlib";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { libcxxFor } from "../../electron/cHeaders.js";

const real = { platform: process.platform, arch: process.arch };
const dirs: string[] = [];
afterEach(async () => {
  Object.defineProperty(process, "platform", { value: real.platform });
  Object.defineProperty(process, "arch", { value: real.arch });
  vi.unstubAllEnvs();
  vi.resetModules();
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const text = (value: string) => new TextEncoder().encode(value);
function tar(files: Record<string, string>) {
  const blocks = Object.entries(files).flatMap(([name, content]) => {
    const header = new Uint8Array(512);
    header.set(text(name));
    header.set(text(content.length.toString(8).padStart(11, "0")), 124);
    header[156] = "0".charCodeAt(0);
    header.set(text("ustar"), 257);
    const padded = new Uint8Array(Math.ceil(content.length / 512) * 512);
    padded.set(text(content));
    return [...header, ...padded];
  });
  return new Uint8Array([...blocks, ...new Uint8Array(1024)]);
}

const conda = zipSync({
  "metadata.json": text("{}"),
  "pkg-libcxx-headers-23.1.7-h1_0.tar.zst": new Uint8Array(zstdCompressSync(tar({ "include/c++/v1/iostream": "// iostream", "include/c++/v1/__fwd/span.h": "// span", "lib/other": "x" }))),
});
const release = (version: string, build_number = 0, labels = ["main"]) =>
  ({ version, labels, attrs: { build_number }, basename: `noarch/libcxx-headers-${version}-h1_${build_number}.conda`, sha256: createHash("sha256").update(conda).digest("hex") });

// The headers as on 64-bit `system` with a clangd `version` that misses `lacks`. `starts`: what it was started with.
async function headersOn(system: "linux" | "win32", lacks: string[], { version = "23.1.0", files = [release("23.1.7")], body = conda } = {}) {
  Object.defineProperty(process, "platform", { value: system });
  Object.defineProperty(process, "arch", { value: "x64" });
  vi.resetModules();
  const { createCHeaders } = await import("../../electron/cHeaders.js");
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "mw-headers-"));
  dirs.push(baseDir);
  const asked: string[] = [];
  const missing = new Set(lacks);
  const start = (_clangd: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
    const checked = args[0].startsWith("--check=") ? /<(.+)>/.exec(readFileSync(args[0].slice("--check=".length), "utf8"))![1] : null;
    if (checked) child.stderr.end(missing.has(checked) ? `E[1] [pp_file_not_found] Line 1: '${checked}' file not found\n` : "All checks completed, 0 errors\n");
    else child.stdout.end(`Debian clangd version ${version}\n`);
    setTimeout(() => child.emit("close", 0), 5);
    return child as never;
  };
  const headers = createCHeaders<string>({
    baseDir, start,
    get: async (url) => (asked.push(url), { ok: true, status: 200, url: "", json: async () => ({ files }) }) as never,
    download: async (url) => (asked.push(url), body),
  });
  return { headers, baseDir, asked, missing };
}

describe("libcxxFor", () => {
  it("takes the last release of clangd's own version, else the nearest that fits", () => {
    const files = [release("23.1.7"), release("22.1.8", 1), release("22.1.8", 0), release("22.1.10"), release("19.1.7"), release("19.1.0"), release("24.0.0.dev1"), release("23.2.0", 0, ["libcxx_debug"])];
    expect(libcxxFor(files, 23)?.version).toBe("23.1.7");
    expect(libcxxFor(files, 22)?.version).toBe("22.1.10");
    expect(libcxxFor(files, 21)?.version).toBe("19.1.7");
    expect(libcxxFor(files, 30)?.version).toBe("23.1.7");
    expect(libcxxFor(files, 16)?.version).toBe("19.1.7");
    expect(libcxxFor(files.slice(1, 3), 22)?.attrs.build_number).toBe(1);
    expect(libcxxFor([], 23)).toBeNull();
  });
});

describe("headers for clangd", () => {
  it("leaves a computer that has a C++ library alone", async () => {
    const { headers, asked } = await headersOn("linux", []);
    expect(await headers.setup("clangd", true)).toEqual({ env: {}, target: undefined, offer: null });
    await headers.install("clangd");
    expect(asked).toEqual([]);
    expect(await headers.size()).toBeNull();
  });

  it("offers the C++ library where only that is missing, and hands it to clangd once it is there", async () => {
    vi.stubEnv("CPLUS_INCLUDE_PATH", "/my/headers");
    const { headers, baseDir, asked, missing } = await headersOn("linux", ["cstddef"]);
    expect(await headers.setup("clangd", true)).toEqual({ env: {}, target: undefined, offer: { from: "LLVM's C++ library (1 MB)", c: false } });
    await headers.install("clangd");
    const folder = path.join(baseDir, "c-library", "c++");
    expect(readFileSync(path.join(folder, "iostream"), "utf8")).toBe("// iostream");
    expect(existsSync(path.join(folder, "__fwd", "span.h"))).toBe(true);
    expect((await headers.setup("clangd", true)).env).toEqual({ CPLUS_INCLUDE_PATH: `/my/headers${path.delimiter}${folder}` });
    // Asked again, by another code view, it stays as it is.
    const before = asked.length;
    await headers.install("clangd");
    expect(asked.length).toBe(before);
    // On the host, outside Flatpak's sandbox, the app's own environment doesn't count.
    expect(await headers.setup("clangd", false)).toEqual({ env: { CPLUS_INCLUDE_PATH: folder }, target: undefined, offer: null });
    expect(await headers.size()).toBeGreaterThan(0);
    // A compiler installed since brings its own library, and that is what programs are built with.
    missing.clear();
    expect((await headers.setup("clangd", false)).env).toEqual({});
    await headers.uninstall();
    expect(await headers.size()).toBeNull();
  });

  it("hands clangd the person's own libraries before it, also while it is missing", async () => {
    vi.stubEnv("CPLUS_INCLUDE_PATH", "");
    const { headers, baseDir } = await headersOn("linux", ["cstddef"]);
    const linked = ["/libs/opencv/include", "/libs/fltk"];
    const own = linked.join(path.delimiter);
    expect((await headers.setup("clangd", true, linked)).env).toEqual({ CPLUS_INCLUDE_PATH: own, C_INCLUDE_PATH: own });
    await headers.install("clangd");
    const env = { CPLUS_INCLUDE_PATH: [...linked, path.join(baseDir, "c-library", "c++")].join(path.delimiter), C_INCLUDE_PATH: own };
    expect(await headers.setup("clangd", true, linked)).toEqual({ env, target: undefined, offer: null });
  });

  it("uses none of it while C's headers are still missing", async () => {
    const { headers, missing } = await headersOn("linux", ["cstddef"]);
    await headers.install("clangd");
    missing.add("stdlib.h");
    expect(await headers.setup("clangd", false)).toEqual({
      env: {}, target: undefined, offer: { from: "LLVM's C++ library and the Zig project's C headers (102 MB)", c: true },
    });
  });

  it("refuses a file that isn't the published one, and leaves nothing behind", async () => {
    const { headers, baseDir } = await headersOn("linux", ["cstddef"], { body: text("something else") });
    await expect(headers.install("clangd")).rejects.toThrow("The file from conda.anaconda.org isn't the one that was published.");
    expect(existsSync(path.join(baseDir, "c-library"))).toBe(false);
    expect(headers.installing()).toBe(false);
    // The C headers are one known file.
    const { headers: both } = await headersOn("win32", ["cstddef"]);
    await expect(both.install("clangd")).rejects.toThrow("The file from files.pythonhosted.org isn't the one that was published.");
  });

  it("says when clangd is too old for it", async () => {
    const { headers, asked } = await headersOn("linux", ["cstddef"], { version: "14.0.6" });
    await expect(headers.install("clangd")).rejects.toThrow("The C++ standard library needs clangd 16 or newer. The one on this computer is 14.");
    expect(asked).toEqual([]);
  });

  it("brings C's headers along on Windows, and checks for the system they are for", async () => {
    const { headers, baseDir } = await headersOn("win32", ["cstddef"]);
    expect((await headers.setup("clangd", false)).offer).toEqual({ from: "LLVM's C++ library and the Zig project's C headers (102 MB)", c: true });
    await fs.mkdir(path.join(baseDir, "c-library"), { recursive: true });
    await fs.writeFile(path.join(baseDir, "c-library", "headers.json"), JSON.stringify({ cpp: "c++", c: ["any-windows-any"] }));
    const c = path.join(baseDir, "c-library", "c", "any-windows-any");
    expect(await headers.setup("clangd", false)).toEqual({
      env: { CPLUS_INCLUDE_PATH: [path.join(baseDir, "c-library", "c++"), c].join(path.delimiter), C_INCLUDE_PATH: c },
      target: "x86_64-w64-windows-gnu", offer: null,
    });
  });
});
