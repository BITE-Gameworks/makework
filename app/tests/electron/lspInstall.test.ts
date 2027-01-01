// Language servers the app downloads (electron/lspInstall.js), with downloads and tools faked: the version of
// csharp-ls each .NET SDK can run, clangd and rust-analyzer laid out as on Windows, and errors that say what went wrong
// (on Windows they all read "Could not reach the server" before 2026-10-30).
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toolFailure } from "../../electron/codeTools.js";
import { csharpLsVersion, newestSdk, programSystems } from "../../electron/lspInstall.js";

const real = { platform: process.platform, arch: process.arch };
const dirs: string[] = [];

afterEach(async () => {
  Object.defineProperty(process, "platform", { value: real.platform });
  Object.defineProperty(process, "arch", { value: real.arch });
  vi.resetModules();
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

// The installer as on 64-bit `system`, with `fetch` answering from `answers` (url -> body, or a status number). Its
// responses have an empty `url`, as Electron's net.fetch gives them.
type Run = (file: string, args: string[]) => Promise<string>;
type Answers = Record<string, Uint8Array | number>;
interface Setup { run?: Run; tools?: Record<string, string>; sandboxed?: boolean }
async function installerOn(system: "win32" | "linux", answers: Answers, { run = vi.fn(async () => ""), tools = {}, sandboxed = false }: Setup = {}) {
  Object.defineProperty(process, "platform", { value: system });
  Object.defineProperty(process, "arch", { value: "x64" });
  vi.resetModules();
  const { createLspInstaller } = await import("../../electron/lspInstall.js");
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), "mw-lsp-"));
  dirs.push(baseDir);
  const asked: string[] = [];
  const fetch = async (url: string, init?: { headers?: Record<string, string> }) => {
    asked.push(url);
    if (url === "https://github.com/clangd/clangd/releases/latest") {
      const asksJson = init?.headers?.Accept === "application/json";
      return { ok: true, status: 200, url: "", json: async () => (asksJson ? { tag_name: "23.1.0" } : JSON.parse("<!DOCTYPE html>")) };
    }
    const answer = answers[url];
    if (answer === undefined) throw new Error("getaddrinfo ENOTFOUND");
    if (typeof answer === "number") return { ok: false, status: answer, url: "" };
    return { ok: true, status: 200, url: "", arrayBuffer: async () => answer.slice().buffer };
  };
  const installer = createLspInstaller({ baseDir, findTool: async (name: string) => tools[name] ?? null, run, sandboxed: async () => sandboxed, fetch: fetch as never });
  return { installer, baseDir, asked, run };
}
const windowsInstaller = (answers: Answers, run?: Run) => installerOn("win32", answers, { run, tools: { dotnet: "C:\\dotnet\\dotnet.exe" } });

const text = (value: string) => new TextEncoder().encode(value);

// The start of a 64-bit program for Linux, or of one for Windows, with `label` in it.
function program(system: "linux" | "windows", label = "", machine = system === "linux" ? 0x3e : 0x8664) {
  const data = new Uint8Array(256);
  const view = new DataView(data.buffer);
  if (system === "linux") {
    view.setUint32(0, 0x7f454c46);
    view.setUint16(18, machine, true);
  } else {
    view.setUint16(0, 0x4d5a);
    view.setUint32(0x3c, 64, true);
    view.setUint32(64, 0x50450000);
    view.setUint16(68, machine, true);
  }
  data.set(text(label), 128);
  return data;
}

function tar(files: Record<string, string>) {
  const blocks = Object.entries(files).flatMap(([name, content]) => {
    const header = new Uint8Array(512);
    const body = text(content);
    header.set(text(name));
    header.set(text(body.length.toString(8).padStart(11, "0")), 124);
    header[156] = "0".charCodeAt(0);
    header.set(text("ustar"), 257);
    const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
    padded.set(body);
    return [...header, ...padded];
  });
  return new Uint8Array([...blocks, ...new Uint8Array(1024)]);
}

async function saved(name: string, data: Uint8Array) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mw-picked-"));
  dirs.push(dir);
  const file = path.join(dir, name);
  await fs.writeFile(file, data);
  return file;
}

describe("csharpLsVersion", () => {
  const sdks = (...versions: string[]) => versions.map((v) => `${v} [C:\\Program Files\\dotnet\\sdk]`).join("\r\n");

  it("picks the last csharp-ls the newest SDK can run", () => {
    expect(csharpLsVersion(sdks("8.0.404"))).toBe("0.16.0");
    expect(csharpLsVersion(sdks("8.0.404", "9.0.101"))).toBe("0.20.0");
    expect(csharpLsVersion(sdks("10.0.100"))).toBe("0.28.0");
    expect(csharpLsVersion(sdks("9.0.101", "11.0.100-preview.1"))).toBeNull();
  });

  it("asks for an SDK when there is none or only an old one", () => {
    expect(() => csharpLsVersion("")).toThrow(/needs the \.NET SDK 8 or newer/);
    expect(() => csharpLsVersion(sdks("6.0.428"))).toThrow(/needs the \.NET SDK 8 or newer/);
  });
});

describe("newestSdk", () => {
  it("gives the newest SDK's major version and the folder of its .NET", () => {
    expect(newestSdk("9.0.308 [/usr/lib64/dotnet/sdk]\n10.0.404 [/home/ada/.dotnet/sdk]\n")).toEqual({ major: 10, root: "/home/ada/.dotnet" });
    expect(newestSdk("11.0.100-preview.1.26104.118 [C:\\Program Files\\dotnet\\sdk]\r\n")).toEqual({ major: 11, root: "C:\\Program Files\\dotnet" });
  });

  it("finds none where only the runtime is installed", () => {
    expect(newestSdk("")).toBeNull();
  });
});

describe("installing on Windows", () => {
  it("writes rust-analyzer.exe from the Windows zip", async () => {
    const zip = zipSync({ "rust-analyzer.exe": new Uint8Array([1, 2, 3]), "rust_analyzer.pdb": new Uint8Array([4]) });
    const { installer, baseDir } = await windowsInstaller({
      "https://github.com/rust-lang/rust-analyzer/releases/latest/download/rust-analyzer-x86_64-pc-windows-msvc.zip": zip,
    });
    await installer.install("rust");
    expect(readFileSync(path.join(baseDir, "rust", "rust-analyzer.exe"))).toEqual(Buffer.from([1, 2, 3]));
    expect(installer.installed("rust")?.[0]).toBe(path.join(baseDir, "rust", "rust-analyzer.exe"));
  });

  it("finds clangd's version on the latest release's page, without GitHub's API", async () => {
    const zip = zipSync({ "clangd_23.1.0/bin/clangd.exe": new Uint8Array([7]), "clangd_23.1.0/lib/clang/23/include/stddef.h": new Uint8Array([8]) });
    const { installer, baseDir, asked } = await windowsInstaller({
      "https://github.com/clangd/clangd/releases/download/23.1.0/clangd-windows-23.1.0.zip": zip,
    });
    await installer.install("c");
    expect(existsSync(path.join(baseDir, "c", "bin", "clangd.exe"))).toBe(true);
    expect(asked.some((url) => url.includes("api.github.com"))).toBe(false);
  });

  it("installs the csharp-ls the SDK can run", async () => {
    const run = vi.fn<Run>(async (_file, args) => (args[0] === "--list-sdks" ? "9.0.101 [C:\\dotnet\\sdk]\r\n" : ""));
    const { installer } = await windowsInstaller({}, run);
    await installer.install("csharp");
    expect(run).toHaveBeenLastCalledWith("C:\\dotnet\\dotnet.exe", expect.arrayContaining(["tool", "install", "csharp-ls", "--version", "0.20.0"]));
  });

  it("says which host failed and why, and leaves nothing behind", async () => {
    const { installer, baseDir } = await windowsInstaller({
      "https://github.com/rust-lang/rust-analyzer/releases/latest/download/rust-analyzer-x86_64-pc-windows-msvc.zip": 403,
    });
    await expect(installer.install("rust")).rejects.toThrow("Couldn't download from github.com: the server answered 403.");
    expect(existsSync(path.join(baseDir, "rust"))).toBe(false);
    await expect(installer.install("python")).rejects.toThrow("Couldn't download from registry.npmjs.org: getaddrinfo ENOTFOUND");
  });
});

describe("tools a server is installed with", () => {
  it("says which one is missing, and in a closed sandbox how to open it", async () => {
    const { installer } = await installerOn("linux", {});
    await expect(installer.install("shell")).rejects.toThrow("Installing this server needs Node.js with npm, which wasn't found on this computer.");
    const { installer: closed } = await installerOn("linux", {}, { sandboxed: true });
    await expect(closed.install("go")).rejects.toThrow(/needs Go\. .*flatpak override --user --talk-name=org\.freedesktop\.Flatpak com\.makework\.app/);
  });
});

describe("programSystems", () => {
  it("tells which system a program is for", () => {
    expect(programSystems(program("linux"))).toEqual(["linux-x64"]);
    expect(programSystems(program("linux", "", 0xb7))).toEqual(["linux-arm64"]);
    expect(programSystems(program("windows"))).toEqual(["win32-x64"]);
    const universal = new Uint8Array(64);
    [0xcafebabe, 2, 0x01000007, 0, 0, 0, 0, 0x0100000c].forEach((value, i) => new DataView(universal.buffer).setUint32(i * 4, value));
    expect(programSystems(universal)).toEqual(["darwin-x64", "darwin-arm64"]);
    expect(programSystems(text("not a program".repeat(10)))).toEqual([]);
  });
});

describe("importing a downloaded file", () => {
  const clangd = (data = program("linux")) => zipSync({ "clangd_23.1.0/bin/clangd": data, "clangd_23.1.0/lib/clang/23/include/stddef.h": text("header") });

  it("installs clangd from its zip, with its headers and without asking the network", async () => {
    const { installer, baseDir, asked } = await installerOn("linux", {});
    await installer.importFile("c", await saved("clangd-linux-23.1.0.zip", clangd()));
    expect(installer.installed("c")?.[0]).toBe(path.join(baseDir, "c", "bin", "clangd"));
    expect(existsSync(path.join(baseDir, "c", "lib", "clang", "23", "include", "stddef.h"))).toBe(true);
    expect((await fs.stat(path.join(baseDir, "c", "bin", "clangd"))).mode & 0o100).toBe(0o100);
    expect(asked).toEqual([]);
  });

  it("installs rust-analyzer, pyright and jdtls from their files", async () => {
    const { installer, baseDir } = await installerOn("linux", {});
    await installer.importFile("rust", await saved("rust-analyzer.gz", gzipSync(program("linux", "rust-analyzer"))));
    expect(installer.installed("rust")?.[0]).toBe(path.join(baseDir, "rust", "rust-analyzer"));
    await installer.importFile("python", await saved("pyright.tgz", gzipSync(tar({ "package/langserver.index.js": "1", "package/package.json": "{}" }))));
    expect(installer.installed("python")?.[1]).toEqual([path.join(baseDir, "python", "langserver.index.js"), "--stdio"]);
    await installer.importFile("java", await saved("jdtls.tar.gz", gzipSync(tar({ "bin/jdtls": "#!/bin/sh", "plugins/org.eclipse.equinox.launcher_1.8.0.jar": "jar" }))));
    expect(installer.installed("java")?.[0]).toBe(path.join(baseDir, "java", "bin", "jdtls"));
  });

  it("installs csharp-ls from its package with dotnet, which gets no other feed", async () => {
    let config = "";
    const run = vi.fn<Run>(async (_file, args) => {
      const file = args[args.indexOf("--configfile") + 1];
      config = readFileSync(file, "utf8");
      expect(existsSync(path.join(path.dirname(file), "csharp-ls.0.28.0.nupkg"))).toBe(true);
      return "";
    });
    const { installer, baseDir } = await installerOn("linux", {}, { run, tools: { dotnet: "/usr/bin/dotnet" } });
    const nuspec = text("<package><metadata><id>csharp-ls</id><version>0.28.0</version></metadata></package>");
    await installer.importFile("csharp", await saved("csharp-ls.nupkg", zipSync({ "csharp-ls.nuspec": nuspec })));
    expect(run).toHaveBeenCalledWith("/usr/bin/dotnet", expect.arrayContaining(["tool", "install", "csharp-ls", "--version", "0.28.0"]));
    expect(config).toContain("<clear />");
    expect(existsSync(path.join(baseDir, "csharp", "feed"))).toBe(false);
  });

  it("refuses another file, a damaged one and one for another system, and keeps the server that is there", async () => {
    const { installer } = await installerOn("linux", {});
    await installer.importFile("c", await saved("clangd.zip", clangd()));
    await expect(installer.importFile("c", await saved("photos.zip", zipSync({ "a.jpg": text("a") }))))
      .rejects.toThrow("This isn't the right file. Pick clangd-linux-<version>.zip from github.com.");
    await expect(installer.importFile("c", await saved("half.zip", clangd().slice(0, 200)))).rejects.toThrow("only part of it was downloaded");
    await expect(installer.importFile("c", await saved("clangd-windows.zip", zipSync({ "clangd_23.1.0/bin/clangd.exe": program("windows") }))))
      .rejects.toThrow("This file is for Windows (x64). This computer needs the one for Linux (x64).");
    await expect(installer.importFile("rust", await saved("tool.gz", gzipSync(program("linux", "ripgrep"))))).rejects.toThrow("This isn't the right file.");
    expect(installer.installed("c")).not.toBeNull();
    expect(installer.installed("rust")).toBeNull();
  });

  it("writes nothing outside the server's folder", async () => {
    const { installer, baseDir } = await installerOn("linux", {});
    const files = { "clangd_23.1.0/bin/clangd": program("linux"), "clangd_23.1.0/../../../escaped": text("x"), "x/..\\..\\escaped": text("x") };
    await installer.importFile("c", await saved("clangd.zip", zipSync(files)));
    expect(installer.installed("c")).not.toBeNull();
    expect(await fs.readdir(baseDir)).toEqual(["c"]);
    expect((await fs.readdir(path.join(baseDir, "c"))).sort()).toEqual(["bin", "server.json"]);
    expect(existsSync(path.join(baseDir, "..", "escaped"))).toBe(false);
  });
});

describe("toolFailure", () => {
  it("takes the line naming an error over dotnet's list of generic causes", () => {
    expect(toolFailure("Tool 'csharp-ls' failed to install. This failure may have been caused by:\r\n\r\n* You mistyped the name of the tool.\r\n"))
      .toBe("Tool 'csharp-ls' failed to install. This failure may have been caused by:");
    expect(toolFailure("Restoring...\nerror NU1101: Unable to find package csharp-ls.\nTool 'csharp-ls' failed to install."))
      .toBe("error NU1101: Unable to find package csharp-ls.");
    expect(toolFailure("one\ntwo\n")).toBe("two");
  });
});
