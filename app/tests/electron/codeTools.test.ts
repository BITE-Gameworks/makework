// Terminals of code channels in the main process (electron/codeTools.js), with a fake pty and fake windows: a
// terminal popped out into a terminal window keeps running, its output follows it, and closing that window returns it
// to the page it came from (2026-10-30).
import { spawn as spawnNode } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cmdArg, createCodeTools } from "../../electron/codeTools.js";
import { coresToUse, onCores } from "../../electron/spareCore.js";

type Sent = [string, ...unknown[]];

// A window's page as the main process sees it: what was sent to it, and its end.
function page() {
  const sent: Sent[] = [];
  const ends: (() => void)[] = [];
  let destroyed = false;
  return {
    sent,
    send: (...message: Sent) => void sent.push(message),
    isDestroyed: () => destroyed,
    once: (event: string, handler: () => void) => void (event === "destroyed" && ends.push(handler)),
    listening: () => ends.length,
    destroy() {
      destroyed = true;
      ends.splice(0).forEach((end) => end());
    },
  };
}

// A pty module whose processes are driven by the test.
function fakePty() {
  const spawned: { args: string[]; data: (text: string) => void; exit: (code: number, signal?: number) => void; killed: boolean }[] = [];
  return {
    spawned,
    module: {
      spawn(_program: string, args: string[]) {
        const listeners = { data: [] as ((text: string) => void)[], exit: [] as ((e: { exitCode: number; signal?: number }) => void)[] };
        const proc = {
          args, killed: false,
          data: (text: string) => listeners.data.forEach((l) => l(text)),
          exit: (code: number, signal?: number) => listeners.exit.forEach((l) => l({ exitCode: code, signal })),
        };
        spawned.push(proc);
        return {
          onData: (l: (text: string) => void) => void listeners.data.push(l),
          onExit: (l: (e: { exitCode: number; signal?: number }) => void) => void listeners.exit.push(l),
          write() {},
          resize() {},
          kill() {
            proc.killed = true;
            proc.exit(1);
          },
        };
      },
    },
  };
}

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// `host`: as inside Flatpak, the host's shells (null: the app may not run programs there) and its terminals.
function tools(host: { shells: { login: string | null; shells: string[] } | null } | null = null) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mw-code-"));
  dirs.push(dir);
  const pty = fakePty();
  const onHost: { program: string; args: string[]; cwd: string; env: Record<string, string> }[] = [];
  const hostTerminals = host && {
    shells: async () => host.shells,
    terminal(options: { program: string; args: string[]; cwd: string; env: Record<string, string> }) {
      onHost.push(options);
      return pty.module.spawn(options.program, options.args);
    },
  };
  const code = createCodeTools({ baseDir: dir, serversDir: dir, findContent: () => null, spawn: () => null, loadPty: async () => pty.module, host: hostTerminals });
  return { dir, code, pty, onHost };
}

const options = { workspaceId: "w1", channelId: 5, title: "Terminal", cols: 80, rows: 24 };

it("offers installed shells for workspace consoles", async () => {
  const { code } = tools();
  const shells = await code.terminalShells();
  expect(shells).toContain(process.platform === "win32" ? "cmd" : "sh");
  expect(new Set(shells).size).toBe(shells.length);
  expect(await code.terminalsSandboxed()).toBe(false);
});

describe("terminals inside Flatpak", () => {
  it("run on the host, with its shells and its user's login shell by default", async () => {
    const { code, pty, onHost } = tools({ shells: { login: "/usr/bin/fish", shells: ["bash", "fish"] } });
    expect(await code.terminalShells()).toEqual(["bash", "fish"]);
    await code.startTerminal(page(), options);
    await code.startTerminal(page(), { ...options, shell: "bash", command: "make" });
    expect(onHost.map((t) => [t.program, ...t.args])).toEqual([["/usr/bin/fish"], ["bash", "-c", "make"]]);
    // The host keeps its own environment: only the terminal's variables go along.
    expect(onHost[0].env).toEqual({ TERM: "xterm-256color", COLORTERM: "truecolor", MAKEWORK_TERMINAL: expect.any(String) });
    expect(pty.spawned).toHaveLength(2);
    expect(await code.terminalsSandboxed()).toBe(false);
  });

  it.runIf(coresToUse())("leave a core to the app when asked to, also when run again", async () => {
    const { code, onHost } = tools({ shells: { login: "/usr/bin/fish", shells: ["fish"] } });
    const id = await code.startTerminal(page(), { ...options, command: "make", spareCore: true });
    await code.restartTerminal(id, async () => {});
    const kept = onCores(coresToUse(), "/usr/bin/fish", ["-c", "make"]);
    expect(onHost.map(({ program, args }) => ({ program, args }))).toEqual([kept, kept]);
  });

  it("stay in the sandbox when the app may not run programs on the host", async () => {
    const { code, pty, onHost } = tools({ shells: null });
    await code.startTerminal(page(), options);
    expect(onHost).toHaveLength(0);
    expect(pty.spawned).toHaveLength(1);
    expect(await code.terminalsSandboxed()).toBe(true);
  });
});

describe("linked libraries in terminals", () => {
  it("are found by compilers and CMake in code channels, not in a workspace's console", async () => {
    const { dir, code, onHost } = tools({ shells: { login: "/bin/bash", shells: ["bash"] } });
    const library = path.join(realpathSync(dir), "libs", "glfw");
    mkdirSync(path.join(library, "include"), { recursive: true });
    writeFileSync(path.join(library, "include", "glfw3.h"), "");
    const place = { workspaceId: "w1", channelId: 5, cols: 80, rows: 24 };
    const window = page();
    await code.startTerminal(window, place);
    expect(await code.linkLibrary("c", library, async () => false)).toBe(false);
    expect((await code.linkedLibraries("c")).linked).toEqual([]);
    const asked: string[] = [];
    expect(await code.linkLibrary("c", `${library}/`, async (folder) => (asked.push(folder), true))).toBe(true);
    expect(asked).toEqual([library]);
    await code.startTerminal(window, { ...place, command: "make" });
    await code.startTerminal(window, { ...place, folder: dir, project: "app" });
    await code.startTerminal(window, { ...place, folder: dir });
    await code.unlinkLibrary("c", library);
    await code.startTerminal(window, place);
    const headers = path.join(library, "include");
    const variables = { CMAKE_PREFIX_PATH: library, CPLUS_INCLUDE_PATH: headers, C_INCLUDE_PATH: headers };
    expect(onHost.map(({ env }) => Object.fromEntries(Object.entries(env).filter(([name]) => name.endsWith("_PATH"))))).toEqual([{}, variables, variables, {}, {}]);
    await expect(code.linkLibrary("rust", library)).rejects.toThrow("can't be linked for this language");
  });

  it("are those of every language, as a Run can use several", async () => {
    const { dir, code, onHost } = tools({ shells: { login: "/bin/bash", shells: ["bash"] } });
    const libs = path.join(realpathSync(dir), "libs");
    for (const file of ["py/shapes/__init__.py", "java/shapes.jar", "cs/Shapes.dll", "cs/Shapes.1.0.0.nupkg", "c/include/shapes.h"]) {
      mkdirSync(path.dirname(path.join(libs, file)), { recursive: true });
      writeFileSync(path.join(libs, file), "");
    }
    for (const [language, name] of [["python", "py"], ["java", "java"], ["csharp", "cs"], ["c", "c"]]) await code.linkLibrary(language, path.join(libs, name));
    await code.startTerminal(page(), { workspaceId: "w1", channelId: 5, command: "make", cols: 80, rows: 24 });
    expect(onHost[0].env).toMatchObject({
      PYTHONPATH: path.join(libs, "py"), CLASSPATH: [".", path.join(libs, "java", "*")].join(path.delimiter),
      RestoreAdditionalProjectSources: path.join(libs, "cs"), CPLUS_INCLUDE_PATH: path.join(libs, "c", "include"),
    });
  });
});

describe("language servers inside Flatpak", () => {
  // A server that answers its first message with where it ran, and ends when its input does.
  const answer = `const send = (m) => { const t = JSON.stringify(m); process.stdout.write("Content-Length: " + t.length + "\\r\\n\\r\\n" + t); };
    process.stdin.once("data", () => send({ cwd: process.cwd() })).on("end", () => process.exit(0));`;
  type Start = { program: string; args: string[]; cwd: string; env?: Record<string, string>; folders?: string[] };

  // What a clangd says that is asked to check a file, and ends: it misses the headers in `lacks`.
  const check = (lacks: string[]) => `const header = /<(.+)>/.exec(require("fs").readFileSync(process.argv[1].slice(8), "utf8"))[1];
    if (${JSON.stringify(lacks)}.includes(header)) console.error("'" + header + "' file not found");`;

  // `onHost`: programs the host has; null when the app may not run any there. `sdks`: what its dotnet lists. `hosted`
  // leaves out clangd's checks and questions to dotnet and a shell.
  function flatpak(onHost: Record<string, string> | null, lacks: string[] = [], sdks = "") {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-lsp-host-")));
    dirs.push(dir);
    const hosted: Start[] = [], inside: string[][] = [];
    const run = (options: object) => spawnNode(process.execPath, ["-e", answer], { ...options, stdio: ["pipe", "pipe", "pipe"] });
    const start = (options: Start) => {
      if (options.args[0]?.startsWith("--check=")) return spawnNode(process.execPath, ["-e", check(lacks), "--", ...options.args], { cwd: options.cwd }) as never;
      if (options.args[0] === "--list-sdks") return spawnNode(process.execPath, ["-e", "process.stdout.write(process.argv[1])", sdks]) as never;
      if (options.program === "sh") return spawnNode("sh", options.args, { cwd: options.cwd }) as never;
      hosted.push(options);
      return run({ cwd: options.cwd }) as never;
    };
    const code = createCodeTools({
      baseDir: path.join(dir, "code"), serversDir: path.join(dir, "servers"), findContent: () => null, loadPty: async () => null,
      spawn: ((file: string, args: string[], options: { cwd?: string }) => (inside.push([file, ...args]), run({ cwd: options.cwd }))) as never,
      host: {
        shells: async () => (onHost ? { login: null, shells: ["sh"] } : null), terminal: () => null,
        programs: async (names: string[]) => onHost && Object.fromEntries(names.filter((name) => onHost[name]).map((name) => [name, onHost[name]])),
        start,
      },
    });
    const install = (id: string, server: { file: string; args: string[]; node?: boolean }) => {
      mkdirSync(path.join(dir, "servers", id), { recursive: true });
      writeFileSync(path.join(dir, "servers", id, server.file), "");
      writeFileSync(path.join(dir, "servers", id, "server.json"), JSON.stringify(server));
    };
    return { dir, code, hosted, inside, install };
  }
  const agree = async () => {};
  const until = async (done: () => boolean) => {
    while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
  };

  it("run on the host in the run folder, and talk through pipes until they are stopped", async () => {
    const { dir, code, hosted, inside } = flatpak({ clangd: "/usr/bin/clangd" });
    const { folder } = await code.sync("w1", 5, [{ path: ["main.cpp"], text: "int main() {}" }]);
    const window = page();
    const asked: object[] = [];
    const started = await code.startServer(window, "c", "w1", 5, undefined, async (what) => void asked.push(what));
    expect(asked).toEqual([{ label: "C and C++", program: "/usr/bin/clangd" }]);
    expect(started).toMatchObject({ ok: true, command: "/usr/bin/clangd" });
    expect(hosted).toMatchObject([{ program: "/usr/bin/clangd", args: [], cwd: folder, env: {} }]);
    expect(folder.startsWith(dir)).toBe(true);
    expect(inside).toEqual([]);
    const { id } = started as { id: number };
    code.sendServer(id, "{}");
    await until(() => window.sent.some(([channel]) => channel === "lsp:message"));
    expect(window.sent[0]).toEqual(["lsp:message", id, JSON.stringify({ cwd: folder })]);
    code.stopServer(id);
    await until(() => window.sent.some(([channel]) => channel === "lsp:exit"));
  });

  it("downloaded ones run on the host too, but those for the app's own runtime in the sandbox", async () => {
    const { dir, code, hosted, inside, install } = flatpak({});
    install("c", { file: "clangd", args: [] });
    install("python", { file: "langserver.index.js", args: ["--stdio"], node: true });
    const window = page();
    const ids = [await code.startServer(window, "c", "w1", 5, undefined, agree), await code.startServer(window, "python", "w1", 5, undefined, agree)].map((s) => (s as { id: number }).id);
    expect(hosted.map((h) => h.program)).toEqual([path.join(dir, "servers/c/clangd")]);
    expect(inside).toEqual([[process.execPath, path.join(dir, "servers/python/langserver.index.js"), "--stdio"]]);
    ids.forEach((id) => code.stopServer(id));
    await until(() => window.sent.filter(([channel]) => channel === "lsp:exit").length === 2);
  });

  it("clangd gets the C++ library the app downloaded where the host has none, and the page hears when it is missing", async () => {
    const { dir, code, hosted } = flatpak({ clangd: "/usr/bin/clangd" }, ["cstddef"]);
    const window = page();
    const row = async () => (await code.linkedLibraries("c")).standard;
    const first = await code.startServer(window, "c", "w1", 5, undefined, agree) as { id: number };
    expect(first).toMatchObject({ ok: true, library: { from: "LLVM's C++ library (1 MB)", c: false } });
    expect(hosted[0].env).toEqual({});
    expect(await row()).toMatchObject({ by: null, from: "LLVM's C++ library (1 MB)", size: null });
    expect((await code.installedServers()).some((server) => server.id === "c-library")).toBe(false);
    const library = path.join(dir, "servers", "c-library");
    mkdirSync(path.join(library, "c++"), { recursive: true });
    writeFileSync(path.join(library, "headers.json"), JSON.stringify({ cpp: "c++", c: [] }));
    const second = await code.startServer(window, "c", "w1", 5, undefined, agree) as { id: number };
    expect(second).toMatchObject({ ok: true, library: null });
    expect(hosted[1].env).toEqual({ CPLUS_INCLUDE_PATH: path.join(library, "c++") });
    expect((await row())?.by).toBe("app");
    expect((await row())?.size).toBeGreaterThan(0);
    await code.uninstallServer("c-library");
    expect(existsSync(library)).toBe(false);
    // Removed by the person: offered, and marked so that it doesn't come back by itself.
    const third = await code.startServer(window, "c", "w1", 5, undefined, agree) as { id: number };
    expect(third).toMatchObject({ library: { from: "LLVM's C++ library (1 MB)", removed: true } });
    code.stopServer(third.id);
    await until(() => window.sent.filter(([channel]) => channel === "lsp:exit").length === 3);
  });

  it("clangd gets the linked libraries, and the compiler's standard library is listed as its own", async () => {
    const { dir, code, hosted } = flatpak({ clangd: "/usr/bin/clangd" });
    const library = path.join(dir, "opencv");
    mkdirSync(path.join(library, "include", "opencv2"), { recursive: true });
    writeFileSync(path.join(library, "include", "opencv2", "opencv.hpp"), "");
    await code.linkLibrary("c", library);
    const window = page();
    const started = await code.startServer(window, "c", "w1", 5, undefined, agree) as { id: number };
    const headers = path.join(library, "include");
    expect(hosted[0].env).toEqual({ CMAKE_PREFIX_PATH: library, CPLUS_INCLUDE_PATH: headers, C_INCLUDE_PATH: headers });
    expect(await code.linkedLibraries("c")).toEqual({
      standard: { id: "c-library", by: "compiler", from: null, size: null, installing: false }, linked: [{ path: library, name: "opencv", holds: { folders: 1 } }],
    });
    code.stopServer(started.id);
    await until(() => window.sent.some(([channel]) => channel === "lsp:exit"));
  });

  // Files of a library below a test's folder.
  const place = (dir: string, ...files: string[]) => files.forEach((file) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), "");
  });
  const stopAll = async (code: ReturnType<typeof flatpak>["code"], window: ReturnType<typeof page>, ids: number[]) => {
    ids.forEach((id) => code.stopServer(id));
    await until(() => window.sent.filter(([channel]) => channel === "lsp:exit").length === ids.length);
  };

  it("Rust's and Go's get the libraries linked for C, which their packages build with", async () => {
    const { dir, code, hosted } = flatpak({ "rust-analyzer": "/usr/bin/rust-analyzer", gopls: "/usr/bin/gopls" });
    const library = path.join(dir, "shapes");
    place(library, "include/shapes.h");
    writeFileSync(path.join(library, "shapes.pc"), `includedir=${path.join(library, "include")}`);
    await code.linkLibrary("c", library);
    const window = page();
    const ids: number[] = [];
    for (const id of ["rust", "go"]) ids.push((await code.startServer(window, id, "w1", 5, undefined, agree) as { id: number }).id);
    const headers = path.join(library, "include");
    const variables = { CMAKE_PREFIX_PATH: library, CPLUS_INCLUDE_PATH: headers, C_INCLUDE_PATH: headers, PKG_CONFIG_PATH: library };
    expect(hosted.map(({ env }) => env)).toEqual([variables, variables]);
    expect(code.librariesUsedBy("c").sort()).toEqual(["c", "go", "rust"]);
    expect(code.librariesUsedBy("python")).toEqual(["python"]);
    await stopAll(code, window, ids);
  });

  it("C#'s gets the linked libraries, and for loose files a project that names them", async () => {
    const { dir, code, hosted } = flatpak({ "csharp-ls": "/usr/bin/csharp-ls" });
    place(path.join(dir, "Shapes"), "Shapes.dll", "System.Text.Json.dll");
    await code.linkLibrary("csharp", path.join(dir, "Shapes"));
    const { folder } = await code.sync("w1", 5, [{ path: ["Main.cs"], text: "using Shapes;" }]);
    const window = page();
    const loose = await code.startServer(window, "csharp", "w1", 5, undefined, agree) as { id: number };
    const project = path.join(`${folder}.csharp`, "Channel.csproj");
    expect(hosted[0].args).toEqual(["--solution", path.join(`${folder}.csharp`, "Channel.sln")]);
    expect(readFileSync(project, "utf8").match(/<Reference .*/g)).toEqual(['<Reference Include="Shapes" />']);
    await code.sync("w1", 5, [{ path: ["Main.cs"], text: "using Shapes;" }, { path: ["App.csproj"], text: "<Project />" }]);
    const own = await code.startServer(window, "csharp", "w1", 5, undefined, agree) as { id: number };
    expect(hosted[1].args).toEqual([]);
    await stopAll(code, window, [loose.id, own.id]);
  });

  it("C#'s gets the .NET that the computer's dotnet is from", async () => {
    const programs = { "csharp-ls": "/usr/bin/csharp-ls", dotnet: "/opt/dotnet/dotnet" };
    const { code, hosted } = flatpak(programs, [], "9.0.308 [/opt/dotnet/sdk]\n10.0.404 [/opt/dotnet/sdk]\n");
    const { folder } = await code.sync("w1", 5, [{ path: ["Main.cs"], text: "" }]);
    const window = page();
    const { id } = await code.startServer(window, "csharp", "w1", 5, undefined, agree) as { id: number };
    expect(hosted[0].env).toEqual({ DOTNET_ROOT: "/opt/dotnet" });
    expect(readFileSync(path.join(`${folder}.csharp`, "Channel.csproj"), "utf8")).toContain("<TargetFramework>net10.0</TargetFramework>");
    await stopAll(code, window, [id]);
    expect(window.sent.find(([channel]) => channel === "lsp:exit")?.[3]).toBe("");
  });

  it("C#'s is tried without an SDK, and its end says that one is needed", async () => {
    const { code, hosted } = flatpak({ "csharp-ls": "/usr/bin/csharp-ls" });
    await code.sync("w1", 5, [{ path: ["Main.cs"], text: "" }]);
    const window = page();
    const { id } = await code.startServer(window, "csharp", "w1", 5, undefined, agree) as { id: number };
    expect(hosted[0].env).toEqual({});
    await stopAll(code, window, [id]);
    expect(window.sent.find(([channel]) => channel === "lsp:exit")?.[3]).toMatch(/needs the \.NET SDK 8 or newer, which wasn't found/);
  });

  it.skipIf(process.platform === "win32")("Python's in the sandbox doesn't see what only the host has, which its row says", async () => {
    const { dir, code, install, inside } = flatpak({});
    install("python", { file: "langserver.index.js", args: ["--stdio"], node: true });
    place(path.join(dir, "libs"), "shapes/__init__.py");
    await code.linkLibrary("python", path.join(dir, "libs"));
    // As the sandbox sees it, /usr is its own.
    await code.linkLibrary("python", "/usr/lib");
    const holds = async () => (await code.linkedLibraries("python")).linked.map((library) => library.holds);
    expect(await holds()).toEqual([{ names: ["shapes"], more: 0 }, "terminals"]);
    const window = page();
    const started = await code.startServer(window, "python", "w1", 5, undefined, agree);
    expect(started).toMatchObject({ settings: { python: { analysis: { extraPaths: [path.join(dir, "libs"), "/usr/lib"] } } } });
    expect(inside).toHaveLength(1);
    await stopAll(code, window, [(started as { id: number }).id]);
  });

  it("run in the sandbox when the app may not run programs on the host", async () => {
    const { code, hosted, inside, install } = flatpak(null);
    install("rust", { file: "mw-rust-analyzer", args: [] });
    const window = page();
    const started = await code.startServer(window, "rust", "w1", 5, undefined, agree) as { id: number };
    expect(hosted).toEqual([]);
    expect(inside).toHaveLength(1);
    code.stopServer(started.id);
    await until(() => window.sent.some(([channel]) => channel === "lsp:exit"));
  });

  it("take a path from the settings when the host has that program", async () => {
    const { code, hosted } = flatpak({ "/opt/llvm/bin/clangd": "/opt/llvm/bin/clangd" });
    const window = page();
    await expect(code.startServer(window, "c", "w1", 5, "/opt/none/clangd", agree)).rejects.toThrow("isn't a program on this computer");
    const started = await code.startServer(window, "c", "w1", 5, "/opt/llvm/bin/clangd", agree) as { id: number };
    expect(hosted[0].program).toBe("/opt/llvm/bin/clangd");
    code.stopServer(started.id);
    await until(() => window.sent.some(([channel]) => channel === "lsp:exit"));
  });

  it("show in the settings which programs the host has, and what to download by hand", async () => {
    const { code } = flatpak({ gopls: "/home/me/go/bin/gopls" });
    const servers = Object.fromEntries((await code.installedServers()).map((server) => [server.id, server]));
    expect(servers.go).toMatchObject({ found: "/home/me/go/bin/gopls", manual: null });
    expect(servers.java).toMatchObject({ from: null, found: null, manual: { file: "jdt-language-server-latest.tar.gz" } });
  });
});

describe("where a terminal starts", () => {
  const folder = () => {
    const made = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-folder-")));
    dirs.push(made);
    return made;
  };
  const bytes = new Uint8Array([1]);

  it("is the project's folder for a channel imported from one, and the run folder otherwise", async () => {
    const { code, onHost } = tools({ shells: { login: "/bin/bash", shells: ["bash"] } });
    const { folder: runFolder } = await code.sync("w1", 5, []);
    const project = folder();
    await code.startTerminal(page(), { ...options, folder: project, project: "game" });
    await code.startTerminal(page(), options);
    expect(onHost.map((t) => t.cwd)).toEqual([project, runFolder]);
  });

  it("keeps the project when the terminal moves and when it runs again", async () => {
    const { code } = tools();
    const id = await code.startTerminal(page(), { ...options, folder: folder(), project: "game" });
    expect(code.adoptTerminal(page(), id).project).toBe("game");
    await code.restartTerminal(id, async (again) => { expect(again.project).toBe("game"); });
    expect(code.adoptTerminal(page(), await code.startTerminal(page(), options)).project).toBeNull();
  });

  it("gets pasted pictures as files in a workspace's console, never in a project", async () => {
    const { code } = tools();
    const [workspace, project] = [folder(), folder()];
    const inConsole = await code.startTerminal(page(), { ...options, folder: workspace });
    const inProject = await code.startTerminal(page(), { ...options, folder: project, project: "game" });
    const saved = await code.saveTempFile(inConsole, "pasted-1.png", bytes);
    expect(existsSync(path.join(workspace, saved!))).toBe(true);
    expect(await code.saveTempFile(inProject, "pasted-1.png", bytes)).toBeNull();
    expect(existsSync(path.join(project, ".makework"))).toBe(false);
  });
});

describe("terminals that move between windows", () => {
  it("sends the output to the terminal window that took the terminal, and returns it when that window closes", async () => {
    const { code, pty } = tools();
    const origin = page();
    const id = await code.startTerminal(origin, options);
    pty.spawned[0].data("before ");

    const away = page();
    const taken = code.adoptTerminal(away, id);
    expect(taken).toMatchObject({ workspaceId: "w1", channelId: 5, title: "Terminal", running: true, backlog: "before " });
    pty.spawned[0].data("while away");
    expect(away.sent).toContainEqual(["term:data", id, "while away"]);
    expect(origin.sent.filter(([channel]) => channel === "term:data")).toEqual([["term:data", id, "before "]]);

    away.destroy();
    expect(pty.spawned[0].killed).toBe(false);
    expect(origin.sent).toContainEqual(["term:returned", id, expect.objectContaining({ backlog: "before while away", running: true })]);
    pty.spawned[0].data("back");
    await vi.waitFor(() => expect(origin.sent).toContainEqual(["term:data", id, "back"]));
  });

  it("keeps a popped-out terminal running when its origin goes, and ends it when its window closes then", async () => {
    const { code, pty } = tools();
    const origin = page();
    const id = await code.startTerminal(origin, options);
    const away = page();
    code.adoptTerminal(away, id);

    origin.destroy();
    expect(pty.spawned[0].killed).toBe(false);
    away.destroy();
    expect(pty.spawned[0].killed).toBe(true);
    expect(() => code.adoptTerminal(page(), id)).toThrow("That terminal has ended.");
  });

  it("ends a terminal with the page that started it", async () => {
    const { code, pty } = tools();
    const origin = page();
    await code.startTerminal(origin, options);
    origin.destroy();
    expect(pty.spawned[0].killed).toBe(true);
  });

  it("go on in the window that takes their page's channel over, which asks for them once", async () => {
    const { code, pty } = tools();
    const [view, other, editor] = [page(), page(), page()];
    const id = await code.startTerminal(view, { ...options, title: "Server", command: "npm start" });
    await code.startTerminal(other, options);
    pty.spawned[0].data("listening");

    code.handTerminals(view, editor);
    view.destroy();
    expect(pty.spawned[0].killed).toBe(false);
    pty.spawned[0].data(" on 80");
    expect(code.handedTerminals(other)).toEqual([]);
    expect(code.handedTerminals(editor)).toEqual([{ id, state: expect.objectContaining({ channelId: 5, title: "Server", command: "npm start", running: true, backlog: "listening on 80" }) }]);
    expect(code.handedTerminals(editor)).toEqual([]);

    editor.destroy();
    expect(pty.spawned.map((each) => each.killed)).toEqual([true, false]);
  });

  it("keeps only the last 256 KB of output for a page taking the terminal over", async () => {
    const { code, pty } = tools();
    const id = await code.startTerminal(page(), options);
    pty.spawned[0].data("x".repeat(300 * 1024));
    pty.spawned[0].data("end");
    const { backlog } = code.adoptTerminal(page(), id);
    expect(backlog).toHaveLength(256 * 1024);
    expect(backlog.endsWith("end")).toBe(true);
  });

  it("shows output at once after a pause, and what follows right after it together", async () => {
    const { code, pty } = tools();
    const shown = page();
    const id = await code.startTerminal(shown, options);
    const output = () => shown.sent.filter(([channel]) => channel === "term:data").map(([, , data]) => data);
    vi.useFakeTimers();
    try {
      for (const text of ["a", "b", "c"]) pty.spawned[0].data(text);
      expect(output()).toEqual(["a"]);
      vi.advanceTimersByTime(20);
      expect(output()).toEqual(["a", "bc"]);
      vi.advanceTimersByTime(20);
      pty.spawned[0].data("d");
      expect(output()).toEqual(["a", "bc", "d"]);
      // The end comes after all output.
      pty.spawned[0].data("last");
      pty.spawned[0].exit(1);
      expect(shown.sent.slice(-2)).toEqual([["term:data", id, "last"], ["term:exit", id, 1, false]]);
      vi.advanceTimersByTime(20);
      expect(output().join("")).toBe("abcdlast");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows gathered output once when the terminal moves", async () => {
    const { code, pty } = tools();
    const origin = page(), away = page();
    const id = await code.startTerminal(origin, options);
    const output = (of: typeof origin) => of.sent.filter(([channel]) => channel === "term:data").map(([, , data]) => data).join("");
    vi.useFakeTimers();
    try {
      for (const text of ["one ", "two "]) pty.spawned[0].data(text);
      expect(code.adoptTerminal(away, id).backlog).toBe("one two ");
      expect(output(origin)).toBe("one two ");
      for (const text of ["three ", "four "]) pty.spawned[0].data(text);
      away.destroy();
      expect(origin.sent).toContainEqual(["term:returned", id, expect.objectContaining({ backlog: "one two three four " })]);
      vi.advanceTimersByTime(20);
      expect(output(away)).not.toContain("one");
      expect(output(origin)).toBe("one two ");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps exactly the last 256 KB of output that came in small pieces", async () => {
    const { code, pty } = tools();
    const id = await code.startTerminal(page(), options);
    let all = "";
    for (let i = 0; i < 9000; i++) {
      const text = `line ${i} of many more lines than are kept\r\n`;
      all += text;
      pty.spawned[0].data(text);
    }
    expect(code.adoptTerminal(page(), id).backlog === all.slice(-256 * 1024)).toBe(true);
  });

  it("runs a Run again under the same terminal, and reports a stop as an exit", async () => {
    const { code, pty } = tools();
    const origin = page();
    const id = await code.startTerminal(origin, { ...options, command: "npm test" });
    code.killTerminal(id);
    expect(origin.sent).toContainEqual(["term:exit", id, 1, false]);

    await expect(code.restartTerminal(id, async () => { throw new Error("Cancelled"); })).rejects.toThrow("Cancelled");
    expect(pty.spawned).toHaveLength(1);
    await code.restartTerminal(id, async (options) => { expect(options.command).toBe("npm test"); });
    expect(pty.spawned).toHaveLength(2);
    expect(pty.spawned[1].args.at(-1)).toBe("npm test");
    pty.spawned[1].data("again");
    expect(origin.sent).toContainEqual(["term:data", id, "again"]);
    expect(code.adoptTerminal(page(), id)).toMatchObject({ running: true, backlog: "again" });
  });
});

describe("a terminal whose program ended", () => {
  // Starts a terminal, sends it `input`, and ends its program; returns whether its page is told to close it.
  async function closesAfter(input: string[], code: number, { signal, command }: { signal?: number; command?: string } = {}) {
    const { code: codeTools, pty } = tools();
    const origin = page();
    const id = await codeTools.startTerminal(origin, { ...options, command });
    for (const data of input) codeTools.writeTerminal(id, data);
    pty.spawned[0].exit(code, signal);
    const [, , exitCode, closes] = origin.sent.find(([channel, sentId]) => channel === "term:exit" && sentId === id)!;
    expect(exitCode).toBe(code);
    return closes;
  }

  it("closes when its shell was left, also after a command that failed", async () => {
    expect(await closesAfter(["exit", "\r"], 0)).toBe(true);
    expect(await closesAfter(["nope\r", "exit\r"], 127)).toBe(true);
    expect(await closesAfter(["\x03", "\x04"], 130)).toBe(true);
  });

  it("stays when the shell failed before it was used, or was killed, and after a Run", async () => {
    const answer = "\x1b[?1;2c";
    expect(await closesAfter([], 127)).toBe(false);
    expect(await closesAfter([answer], 1)).toBe(false);
    expect(await closesAfter(["ls\r"], 0, { signal: 9 })).toBe(false);
    expect(await closesAfter(["y\r"], 0, { command: "npm test" })).toBe(false);
  });

  it("tells the terminal window and the page it came from, while that is there", async () => {
    const { code, pty } = tools();
    const [origin, away, lonelyOrigin, lonelyAway] = [page(), page(), page(), page()];
    const id = await code.startTerminal(origin, options);
    code.adoptTerminal(away, id);
    pty.spawned[0].exit(0);
    expect(away.sent).toContainEqual(["term:exit", id, 0, true]);
    expect(origin.sent).toContainEqual(["term:exit", id, 0, true]);

    const lonely = await code.startTerminal(lonelyOrigin, options);
    code.adoptTerminal(lonelyAway, lonely);
    lonelyOrigin.destroy();
    pty.spawned[1].exit(0);
    expect(lonelyAway.sent).toContainEqual(["term:exit", lonely, 0, true]);
    expect(lonelyOrigin.sent).toEqual([]);
  });

  it("tells only the terminal window when a popped-out Run ends", async () => {
    const { code, pty } = tools();
    const [origin, away] = [page(), page()];
    const id = await code.startTerminal(origin, { ...options, command: "npm test" });
    code.adoptTerminal(away, id);
    pty.spawned[0].exit(1);
    expect(away.sent).toContainEqual(["term:exit", id, 1, false]);
    expect(origin.sent).toEqual([]);
  });
});

describe("cmdArg", () => {
  it("quotes what cmd.exe would split or read as its own", () => {
    expect(cmdArg("install")).toBe("install");
    expect(cmdArg("C:\\Users\\John Smith\\AppData")).toBe('"C:\\Users\\John Smith\\AppData"');
    expect(cmdArg("a&b")).toBe('"a&b"');
    expect(cmdArg("")).toBe('""');
    expect(() => cmdArg("50%")).toThrow();
  });
});

// Find in files reads the run folder in the main process instead of every file's content in the page.
describe("find in files", () => {
  function searchable() {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mw-code-"));
    dirs.push(dir);
    const binary = path.join(dir, "content.bin");
    writeFileSync(binary, Buffer.concat([Buffer.from("needle"), Buffer.from([0])]));
    const code = createCodeTools({ baseDir: path.join(dir, "code"), serversDir: dir, findContent: async (hash: string) => (hash === "bin" ? binary : null), spawn: () => null, loadPty: async () => null });
    return code;
  }

  it("searches the channel's files in the run folder, ignoring case, and skips binary files", async () => {
    const code = searchable();
    const { folder } = await code.sync("w1", 5, [
      { path: ["src", "main.ts"], text: "\uFEFFconst Needle = 1;\nneedle();\n" },
      { path: ["data.bin"], hash: "bin" },
      { path: ["notes.md"], text: "nothing here" },
    ]);
    // Build output: in the folder, but not one of the channel's files.
    writeFileSync(path.join(folder, "build.js"), "needle");
    expect(await code.search("w1", 5, "NEEDLE")).toEqual([
      { path: ["src", "main.ts"], offset: 6, length: 6, line: 1, before: "const ", match: "Needle", after: " = 1;" },
      { path: ["src", "main.ts"], offset: 18, length: 6, line: 2, before: "", match: "needle", after: "();" },
    ]);
    expect(await code.search("w2", 5, "needle")).toEqual([]);
  });

  it("ends an older search of the same folder", async () => {
    const code = searchable();
    await code.sync("w1", 5, [{ path: ["a.txt"], text: "needle" }]);
    const older = code.search("w1", 5, "need");
    const newer = code.search("w1", 5, "needle");
    expect(await older).toBeNull();
    expect(await newer).toHaveLength(1);
  });
});

// A folder of this computer open in a channel takes the run folder's place (electron/codeFolders.js).
describe("with an open folder", () => {
  function opened(files: string[][]) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mw-code-"));
    dirs.push(dir);
    const project = path.join(dir, "project");
    mkdirSync(project);
    const pty = fakePty();
    const code = createCodeTools({
      baseDir: path.join(dir, "code"), serversDir: dir, findContent: () => null, spawn: () => null, loadPty: async () => pty.module,
      folders: { folder: (_workspace: string, channel: number) => (channel === 5 ? project : null), files: async () => files },
    });
    return { dir, project, code, pty };
  }

  it("never writes the channel's files into it, or anything beside it", async () => {
    const { dir, project, code } = opened([]);
    writeFileSync(path.join(project, "a.ts"), "mine");
    await expect(code.sync("w1", 5, [{ path: ["a.ts"], text: "theirs" }])).rejects.toThrow("open here");
    await expect(code.sync("w1", 5, [])).rejects.toThrow("open here");
    expect(readFileSync(path.join(project, "a.ts"), "utf8")).toBe("mine");
    expect(readdirSync(dir)).toEqual(["project"]);
    const other = await code.sync("w1", 6, [{ path: ["a.ts"], text: "shared" }]);
    expect(other.folder.startsWith(path.join(dir, "code"))).toBe(true);
    expect(code.folder("w1", 5)).toBe(project);
  });

  it("searches the files it is given, with offsets as the editor counts them", async () => {
    const { project, code } = opened([["win.txt"], ["gone.txt"]]);
    writeFileSync(path.join(project, "win.txt"), "one\r\ntwo needle\r\n");
    writeFileSync(path.join(project, "ignored.txt"), "needle");
    expect(await code.search("w1", 5, "needle")).toEqual([
      { path: ["win.txt"], offset: 8, length: 6, line: 2, before: "two ", match: "needle", after: "" },
    ]);
  });
});

// Godot is its own language server (electron/codeTools.js `runningServers`): a server here stands in for it.
describe("a language server that is part of a running program", () => {
  const framed = (message: object) => {
    const body = JSON.stringify(message);
    return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
  };
  const refuse = async () => { throw new Error("nothing is started, so nothing is asked"); };

  it("is reached over its port, and says when the program closes", async () => {
    const { code } = tools();
    const heard: string[] = [];
    let client: net.Socket | undefined;
    const godot = net.createServer((socket) => {
      client = socket;
      socket.on("data", (data) => heard.push(data.toString()));
    });
    const port = await new Promise<number>((resolve) => godot.listen(0, "127.0.0.1", () => resolve((godot.address() as net.AddressInfo).port)));
    const window = page();
    const started = await code.startServer(window as never, "gdscript", "w1", 5, String(port), refuse);
    if (!started.ok) throw new Error("not connected");
    expect(started.command).toBe("Godot");
    code.sendServer(started.id, "{\"id\":1}");
    await vi.waitFor(() => expect(heard.join("")).toBe("Content-Length: 8\r\n\r\n{\"id\":1}"));
    // Two messages, cut in the middle of the first.
    const both = framed({ id: 1, text: "é" }) + framed({ id: 2 });
    client!.write(both.slice(0, 25));
    client!.write(both.slice(25));
    await vi.waitFor(() => expect(window.sent).toEqual([["lsp:message", started.id, '{"id":1,"text":"é"}'], ["lsp:message", started.id, '{"id":2}']]));
    client!.destroy();
    await vi.waitFor(() => expect(window.sent.at(-1)).toEqual(["lsp:exit", started.id, null, ""]));
    godot.close();
  });

  it("ends with its page, which is listened to once however often it connects", async () => {
    const { code } = tools();
    const connected = new Set<net.Socket>();
    const godot = net.createServer((socket) => {
      connected.add(socket);
      socket.resume();
      socket.on("close", () => connected.delete(socket));
    });
    const port = await new Promise<number>((resolve) => godot.listen(0, "127.0.0.1", () => resolve((godot.address() as net.AddressInfo).port)));
    const window = page(), other = page();
    for (const shownIn of [window, window, window, other]) expect((await code.startServer(shownIn as never, "gdscript", "w1", 5, String(port), refuse)).ok).toBe(true);
    await vi.waitFor(() => expect(connected.size).toBe(4));
    expect(window.listening()).toBe(1);
    window.destroy();
    await vi.waitFor(() => expect(connected.size).toBe(1));
    other.destroy();
    await vi.waitFor(() => expect(connected.size).toBe(0));
    godot.close();
  });

  it("is missing while the program isn't running, and takes nothing but a port", async () => {
    const { code } = tools();
    const free = net.createServer();
    const port = await new Promise<number>((resolve) => free.listen(0, "127.0.0.1", () => resolve((free.address() as net.AddressInfo).port)));
    await new Promise((resolve) => free.close(resolve));
    expect(await code.startServer(page() as never, "gdscript", "w1", 5, String(port), refuse)).toEqual({ ok: false, missing: ["Godot"], install: null, manual: null });
    await expect(code.startServer(page() as never, "gdscript", "w1", 5, "example.com:6005", refuse)).rejects.toThrow("isn't a port");
  });
});
