// Code channels on desktop: a run folder per channel (a one-way copy of its files, so build output never flows back
// into the channel), language servers from a fixed list, and terminals (node-pty) that run in that folder. A folder the
// person opened in the channel (codeFolders.js) takes the run folder's place in everything but the copying.
// The page names a workspace and channel, never a path; commands come from the user's own Run click.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createCHeaders, headersId } from "./cHeaders.js";
import { createCodeLibraries, msbuildXml } from "./codeLibraries.js";
import { isInside, safeSegment } from "./files.js";
import { watchFolder } from "./folderWatch.js";
import { createDownloads, createLspInstaller, neededSdk, newestSdk, oldestDotnet, sdkPage } from "./lspInstall.js";
import { coresToUse, onCores, yieldToApp } from "./spareCore.js";
import { findIn, maxHits, searchLimit } from "./textSearch.js";

// Language servers the app may start, by id. A path set in the code plugin's settings replaces the command only;
// the arguments stay these. `libraries`: whose linked libraries it is told of. Rust's and Go's build C code with their
// own packages.
const languageServers = {
  python: { label: "Python", commands: [["pyright-langserver", ["--stdio"]], ["basedpyright-langserver", ["--stdio"]], ["pylsp", []]], libraries: "python" },
  rust: { label: "Rust", commands: [["rust-analyzer", []]], libraries: "c" },
  go: { label: "Go", commands: [["gopls", []]], libraries: "c" },
  c: { label: "C and C++", commands: [["clangd", []]], libraries: "c" },
  java: { label: "Java", commands: [["jdtls", []]], libraries: "java" },
  csharp: { label: "C#", commands: [["csharp-ls", []]], libraries: "csharp" },
  shell: { label: "Shell", commands: [["bash-language-server", ["start"]]] },
};
// Servers that are part of a program the person runs, by the port of this computer they listen on. A port in the code
// plugin's settings takes its place.
const runningServers = { gdscript: { label: "GDScript", program: "Godot", port: 6005 } };
const connectWaitMs = 3000;

const windows = process.platform === "win32";
// What the code view's TypeScript may read from a run folder: entries listed in one request, and the size of a file.
const maxListed = 50_000;
const readLimit = 8 * 1024 * 1024;
// Folders a deep listing names but doesn't go into, as TypeScript's own "include" leaves them out.
const skippedFolders = new Set([".git", "node_modules"]);
export const tempFolder = path.join(".makework", "temp");

// The size of a workspace folder's temporary files, in bytes, and emptying them.
export async function tempSize(folder) {
  let total = 0;
  const walk = async (dir) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (entry.isFile()) total += (await fs.stat(at).catch(() => ({ size: 0 }))).size;
    }
  };
  await walk(path.join(folder, tempFolder));
  return total;
}
export const clearTemp = (folder) => fs.rm(path.join(folder, tempFolder), { recursive: true, force: true });

// Apps started from a launcher get a short PATH (macOS especially): where language tools usually live besides.
function toolFolders() {
  const home = os.homedir();
  return windows ? [] : [
    path.join(home, ".cargo", "bin"), path.join(home, "go", "bin"), path.join(home, ".local", "bin"),
    path.join(home, ".npm-global", "bin"), "/usr/local/bin", "/opt/homebrew/bin", "/usr/local/go/bin",
    path.join(home, ".dotnet"), path.join(home, ".dotnet", "tools"), path.join(home, ".local", "share", "dotnetup", "dotnet"),
  ];
}

function searchPath() {
  const parts = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  return [...parts, ...toolFolders().filter((dir) => !parts.includes(dir))].join(path.delimiter);
}

function findCommand(name) {
  const exts = windows ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of searchPath().split(path.delimiter)) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext.toLowerCase());
      try {
        if (statSync(file).isFile()) return file;
      } catch {
        // Not in this folder.
      }
    }
  }
  return null;
}

function cleanEnv() {
  const env = { ...process.env, PATH: searchPath() };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.MAKEWORK_DEV_URL;
  return env;
}

const projectFile = /\.(sln|slnx|csproj)$/i;
function hasProject(dir, depth = 3) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((e) => (e.isFile() ? projectFile.test(e.name)
    : e.isDirectory() && depth > 1 && !/^(bin|obj|node_modules|\.git)$/.test(e.name) && hasProject(path.join(dir, e.name), depth - 1)));
}

// csharp-ls stops at once in a folder without a project or solution. For loose .cs files the app writes a solution
// and project into `dir` (never into the folder itself) that compile every .cs file there, for .NET `major`, with all
// linked libraries (`references`), since no project says which it uses.
function looseCSharpSolution(root, dir, major, references) {
  const include = path.join(msbuildXml(root), "**", "*.cs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "Channel.csproj"), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net${major}.0</TargetFramework>
    <OutputType>Exe</OutputType>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <EnableDefaultCompileItems>false</EnableDefaultCompileItems>
  </PropertyGroup>
  <ItemGroup>
    <Compile Include="${include}" />${references.map((name) => `\n    <Reference Include="${msbuildXml(name)}" />`).join("")}
  </ItemGroup>
</Project>
`);
  writeFileSync(path.join(dir, "Channel.sln"), `Microsoft Visual Studio Solution File, Format Version 12.00
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Channel", "Channel.csproj", "{6F1D1B5E-0D8A-4C2B-9B1E-1A2B3C4D5E6F}"
EndProject
Global
EndGlobal
`);
  return path.join(dir, "Channel.sln");
}

// cmd.exe reads a batch file's command line itself: an argument with spaces or its own characters (& | < > ( ) ^)
// goes in double quotes, where they are plain text. % would still expand there, and " can't be in a Windows path,
// so those are refused rather than passed wrong.
export function cmdArg(arg) {
  const text = String(arg);
  if (/["%]/.test(text)) throw new Error(`This can't be passed to a batch file: ${text}`);
  return text === "" || /[\s&|<>()^!,;=]/.test(text) ? `"${text}"` : text;
}

// Batch files can only start through a shell on Windows.
const start = (spawn, file, args, options) => (windows && /\.(cmd|bat)$/i.test(file)
  ? spawn(`"${file}"`, args.map(cmdArg), { ...options, shell: true, windowsHide: true })
  : spawn(file, args, { ...options, windowsHide: true }));

// What a failed tool said: its first line naming an error, else one saying what failed (dotnet ends with a list of
// generic causes), else its last line.
export function toolFailure(output) {
  const lines = String(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => /\berror\b/i.test(line)) ?? lines.find((line) => /\bfailed\b/i.test(line)) ?? lines.at(-1) ?? "";
}

// rustup puts a proxy for rust-analyzer on PATH (~/.cargo/bin) even when the component isn't installed; that proxy
// only says "Unknown binary". A program next to rustup counts only when rustup knows it.
const rustupChecked = new Map();
function usableCommand(name, file) {
  if (!file) return null;
  const rustup = path.join(path.dirname(file), windows ? "rustup.exe" : "rustup");
  if (!existsSync(rustup) || path.resolve(rustup) === path.resolve(file)) return file;
  if (!rustupChecked.has(file)) {
    try {
      execFileSync(rustup, ["which", name], { env: cleanEnv(), stdio: "ignore", timeout: 5000, windowsHide: true });
      rustupChecked.set(file, true);
    } catch {
      rustupChecked.set(file, false);
    }
  }
  return rustupChecked.get(file) ? file : null;
}

// `host`: inside Flatpak, the host's shells, terminals and programs (hostTerminal.js); terminals and language servers
// fall back to the sandbox's own when the app may not run programs on the host.
// `terminalEnv(workspaceId)`: more variables for the workspace's terminals (the connector's address and token).
// `folders`: the folders opened in channels (codeFolders.js). `librariesFile`: where linked libraries are kept.
export function createCodeTools({ baseDir, serversDir, librariesFile = null, findContent, spawn, loadPty, fetch, host = null, folders = null, terminalEnv: moreEnv = async () => ({}) }) {
  // Whether language servers and the tools that install them run on the host, which has the person's compilers, headers
  // and SDKs; the sandbox has none.
  const usesHost = async () => !!host && !!(await onHost());
  const sandboxed = async () => !!host && !(await onHost());

  // The programs of `names` that work, by name.
  async function findPrograms(names) {
    if (await usesHost()) return (await host.programs(names, toolFolders())) ?? {};
    return Object.fromEntries(names.map((name) => [name, usableCommand(name, findCommand(name))]).filter(([, file]) => file));
  }
  const findTool = async (name) => ((await usesHost()) ? (await host.programs([name], toolFolders()))?.[name] ?? null : findCommand(name));

  // Starts a language server or an installer's tool, on the host when `there`. The app's own runtime, which servers
  // written for Node use, is only in the sandbox. Not async: a program that can't start says so in an "error" event
  // right after, so the caller has to be listening by then.
  function launch(there, file, args, { cwd, env = {}, stdio }) {
    if (there && file !== process.execPath) return host.start({ program: file, args, cwd: cwd ?? os.homedir(), env, folders: toolFolders(), stdio });
    return start(spawn, file, args, { ...(cwd ? { cwd } : {}), env: { ...cleanEnv(), ...env }, stdio });
  }

  // Runs an installer's tool (go, npm, dotnet) to its end; resolves with what it printed.
  async function run(file, args, env = {}) {
    const there = await usesHost();
    return new Promise((resolve, reject) => {
      const child = launch(there, file, args, { env, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      let errors = "";
      child.stdout.on("data", (chunk) => (output = (output + chunk.toString()).slice(-20_000)));
      child.stderr.on("data", (chunk) => (errors = (errors + chunk.toString()).slice(-4000)));
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve(output)
        : reject(new Error(toolFailure(errors) || toolFailure(output) || `${path.basename(file)} failed.`))));
    });
  }
  const installer = createLspInstaller({ baseDir: serversDir, findTool, sandboxed, run, fetch });
  const headers = createCHeaders({
    baseDir: serversDir, ...createDownloads(fetch),
    start: ({ there, file, env }, args, options) => launch(there, file, args, { ...options, env }),
  });
  // Prints the first of these places that is there, which the sandbox doesn't see.
  const hostHasScript = `for at in "$@"; do [ -e "$at" ] && { printf %s "$at"; exit 0; }; done; exit 1`;
  const libraries = createCodeLibraries({
    file: librariesFile,
    hostHas: host && (async (places) => ((await usesHost()) ? run("sh", ["-c", hostHasScript, "sh", ...places]) : null)),
  });

  // The newest SDK of the .NET that `dotnet` in a terminal is, or null.
  async function dotnetSdk() {
    const dotnet = await findTool("dotnet");
    return dotnet ? newestSdk(await run(dotnet, ["--list-sdks"]).catch(() => "")) : null;
  }

  const runFolderOf = (workspaceId, channelId) => {
    const channel = Number(channelId);
    if (!Number.isSafeInteger(channel)) throw new Error("Not a channel.");
    return path.join(baseDir, safeSegment(String(workspaceId)), String(channel));
  };
  // Where a channel's tools work. Only `sync` always means the run folder: it overwrites and deletes what is there.
  const openFolderOf = (workspaceId, channelId) => folders?.folder(workspaceId, channelId) ?? null;
  const rootOf = (workspaceId, channelId) => openFolderOf(workspaceId, channelId) ?? runFolderOf(workspaceId, channelId);
  const manifestOf = (root) => `${root}.json`;
  const inside = (root, segments) => {
    const file = path.join(root, ...segments.map(safeSegment));
    if (!isInside(root, file)) throw new Error("A file path left the run folder.");
    return file;
  };
  const syncing = new Map();

  // Writes the channel's files into its run folder: changed ones again, removed ones away. Files the app didn't
  // write (build output, installed packages) are left alone. Returns the folder and how many weren't on this device.
  async function sync(workspaceId, channelId, entries) {
    if (openFolderOf(workspaceId, channelId)) throw new Error("A folder of this computer is open here, so the channel's files aren't written.");
    const root = runFolderOf(workspaceId, channelId);
    const previous = syncing.get(root) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(() => write(root, Array.isArray(entries) ? entries : []));
    syncing.set(root, task);
    return task;
  }

  async function write(root, entries) {
    await fs.mkdir(root, { recursive: true });
    let manifest = {};
    try {
      manifest = JSON.parse(await fs.readFile(manifestOf(root), "utf8"));
    } catch {
      // A first sync.
    }
    const next = {};
    let missing = 0;
    for (const entry of entries) {
      if (!Array.isArray(entry?.path) || !entry.path.length) continue;
      const file = inside(root, entry.path.map(String));
      const relative = path.relative(root, file);
      const sig = typeof entry.text === "string" ? `text:${createHash("sha256").update(entry.text).digest("hex")}` : String(entry.hash ?? "");
      const known = manifest[relative];
      const stats = await fs.stat(file).catch(() => null);
      if (known?.sig === sig && stats && stats.size === known.size && stats.mtimeMs === known.mtimeMs) {
        next[relative] = known;
        continue;
      }
      if (typeof entry.text !== "string") {
        const source = entry.hash ? await findContent(String(entry.hash)) : null;
        if (!source) {
          missing++;
          if (known) next[relative] = known;
          continue;
        }
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.copyFile(source, file);
      } else {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, entry.text);
      }
      const written = await fs.stat(file);
      next[relative] = { sig, size: written.size, mtimeMs: written.mtimeMs };
    }
    for (const relative of Object.keys(manifest)) {
      if (next[relative]) continue;
      const file = path.join(root, relative);
      await fs.rm(file, { force: true }).catch(() => {});
      for (let dir = path.dirname(file); dir.startsWith(root) && dir !== root; dir = path.dirname(dir)) {
        if (await fs.rmdir(dir).then(() => false, () => true)) break;
      }
    }
    await fs.writeFile(manifestOf(root), JSON.stringify(next));
    return { folder: root, missing };
  }

  // Find in files over the run folder: only the files the app wrote there (its manifest), never build output or
  // installed packages; in an open folder, the files git doesn't ignore. A newer search of the same folder ends an older one, which resolves to null. Hit paths are
  // relative to the folder, in segments.
  const searches = new Map();
  async function search(workspaceId, channelId, query) {
    const root = rootOf(workspaceId, channelId);
    const mine = {};
    searches.set(root, mine);
    const needle = String(query ?? "").toLowerCase();
    const opened = !!openFolderOf(workspaceId, channelId);
    let names = [];
    if (opened) names = needle ? (await folders.files(workspaceId, channelId)).map((segments) => segments.join(path.sep)) : [];
    else {
      const manifest = await fs.readFile(manifestOf(root), "utf8").then(JSON.parse).catch(() => ({})); // Not synced yet: nothing to search.
      names = Object.keys(manifest).filter((relative) => manifest[relative]?.size <= searchLimit);
    }
    const hits = [];
    for (const relative of names) {
      if (searches.get(root) !== mine) return null;
      if (!needle || hits.length >= maxHits) break;
      const file = path.join(root, relative);
      if (!isInside(root, file)) continue;
      if (opened && !((await fs.stat(file).catch(() => null))?.size <= searchLimit)) continue;
      const bytes = await fs.readFile(file).catch(() => null);
      if (!bytes || bytes.subarray(0, 8192).includes(0)) continue;
      // Text read in the page loses its byte order mark, and offsets count from after it.
      const read = bytes.toString("utf8").replace(/^\uFEFF/, "");
      // The editor has an open folder's files with \n alone (codeFolders.js), which offsets have to match.
      const text = opened ? read.replaceAll("\r\n", "\n") : read;
      for (const hit of findIn(text, needle, maxHits - hits.length)) hits.push({ path: relative.split(path.sep), ...hit });
    }
    if (searches.get(root) === mine) searches.delete(root);
    return hits;
  }

  // Folders and text files of a run folder, for the code view's TypeScript (typescript/projects.ts in the page):
  // `list` gives folders' entries, `deep` the same for every folder below them too (except .git and node_modules),
  // `read` text files. Paths are segments inside the folder and come back joined with "/"; what isn't there is null.
  async function load(workspaceId, channelId, request) {
    const root = rootOf(workspaceId, channelId);
    const at = (segments) => {
      if (!Array.isArray(segments) || segments.some((part) => typeof part !== "string" || !part || part === "." || part === ".." || /[\\/\0]/.test(part))) return null;
      const file = path.join(root, ...segments);
      return !segments.length || isInside(root, file) ? file : null;
    };
    const lists = {};
    const files = {};
    let budget = maxListed;
    const entriesOf = async (dir) => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
      if (!entries) return null;
      budget -= entries.length;
      return Promise.all(entries.map(async (entry) => ({
        name: entry.name,
        dir: entry.isDirectory() || (entry.isSymbolicLink() && !!(await fs.stat(path.join(dir, entry.name)).catch(() => null))?.isDirectory()),
      })));
    };
    for (const segments of request?.list ?? []) {
      const dir = at(segments);
      lists[segments.join("/")] = dir ? await entriesOf(dir) : null;
    }
    for (const segments of request?.deep ?? []) {
      const walk = async (parts) => {
        const entries = budget > 0 ? await entriesOf(path.join(root, ...parts)) : null;
        lists[parts.join("/")] = entries;
        for (const entry of entries ?? []) if (entry.dir && !skippedFolders.has(entry.name)) await walk([...parts, entry.name]);
      };
      if (at(segments)) await walk(segments);
      else lists[segments.join("/")] = null;
    }
    for (const segments of request?.read ?? []) {
      const file = at(segments);
      const stats = file ? await fs.stat(file).catch(() => null) : null;
      const bytes = stats?.isFile() && stats.size <= readLimit ? await fs.readFile(file).catch(() => null) : null;
      files[segments.join("/")] = bytes && !bytes.subarray(0, 8192).includes(0) ? bytes.toString("utf8").replace(/^\uFEFF/, "") : null;
    }
    return { lists, files };
  }

  // Run folder watches, one per page and channel; a page's watches end with it.
  const watches = new Map();
  let nextWatch = 1;
  function watchRun(sender, workspaceId, channelId) {
    const id = nextWatch++;
    const watcher = watchFolder(rootOf(workspaceId, channelId), (changes) => {
      if (!sender.isDestroyed()) sender.send("code:changed", id, changes);
    });
    watches.set(id, { watcher, owner: sender });
    watchPage(sender);
    return id;
  }
  function unwatchRun(id) {
    watches.get(id)?.watcher.close();
    watches.delete(id);
  }

  // Failures go to the app's log as well as to the person.
  async function noted(what, work) {
    try {
      return await work();
    } catch (e) {
      console.warn(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
      throw e;
    }
  }

  // Language servers: one process per start, messages framed as LSP over stdio and passed through as JSON text.
  const servers = new Map();
  let nextId = 1;

  async function serverCommand(serverId, override) {
    const known = languageServers[serverId];
    if (!known) throw new Error("Unknown language server.");
    if (typeof override === "string" && override.trim()) {
      const file = override.trim();
      const exists = async () => ((await usesHost()) ? !!(await host.programs([file]))?.[file] : existsSync(file));
      if (!path.isAbsolute(file) || !(await exists())) throw new Error(`${file} isn't a program on this computer.`);
      const base = path.basename(file).replace(/\.(exe|cmd|bat)$/i, "");
      return [file, (known.commands.find(([name]) => name === base) ?? known.commands[0])[1], {}];
    }
    const found = await findPrograms(known.commands.map(([name]) => name));
    const command = known.commands.find(([name]) => found[name]);
    return command ? [found[command[0]], command[1], {}] : installer.installed(serverId);
  }

  // Whether the server runs in Flatpak's sandbox while terminals run on the host: it can't read what only the host has.
  const inSandbox = async (serverId) => (await usesHost()) && (await serverCommand(serverId).catch(() => null))?.[0] === process.execPath;

  // The clangd that code channels use: this computer's, the app's own, or the last one a path in the settings named.
  let usedClangd = null;
  async function clangd() {
    const command = await serverCommand("c");
    return command ? { there: await usesHost(), file: command[0], env: command[2] } : usedClangd;
  }

  async function installHeaders() {
    const program = await clangd();
    if (!program) throw new Error("Install the C and C++ language server first.");
    await headers.install(program);
  }

  // The C++ standard library as clangd here gets it: from this computer's compiler or from the app. Null while there is
  // neither a clangd to ask nor a copy of the app's.
  async function standardLibrary() {
    const program = await clangd().catch(() => null);
    const [size, from] = await Promise.all([headers.size(), program ? headers.source(program).catch(() => null) : null]);
    if (!program && size === null) return null;
    return { id: headersId, by: program && !from ? "compiler" : size === null ? null : "app", from, size, installing: headers.installing() };
  }

  // `confirm` rejects unless the user agrees: the run folder holds files other members wrote.
  // Reads messages framed as LSP from what a server sends.
  function lspReader(onMessage) {
    let buffer = Buffer.alloc(0);
    return (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const length = Number(/content-length:\s*(\d+)/i.exec(buffer.subarray(0, end).toString("ascii"))?.[1]);
        if (!Number.isFinite(length)) {
          buffer = buffer.subarray(end + 4);
          continue;
        }
        if (buffer.length < end + 4 + length) return;
        onMessage(buffer.subarray(end + 4, end + 4 + length).toString("utf8"));
        buffer = buffer.subarray(end + 4 + length);
      }
    };
  }

  // Connects to a server that runs already, only ever on this computer.
  async function joinServer(sender, serverId, override) {
    const { program, port: usual } = runningServers[serverId];
    const port = Number(override || usual);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`"${override}" isn't a port: it is a number like ${usual}.`);
    const socket = net.connect({ host: "127.0.0.1", port });
    const connected = await new Promise((resolve) => {
      socket.setTimeout(connectWaitMs, () => resolve(false));
      socket.once("connect", () => resolve(true));
      socket.on("error", () => resolve(false));
    });
    if (!connected || sender.isDestroyed()) {
      socket.destroy();
      return { ok: false, missing: [program], install: null, manual: null };
    }
    socket.setTimeout(0);
    const id = nextId++;
    const send = (channel, ...args) => !sender.isDestroyed() && sender.send(channel, id, ...args);
    socket.on("data", lspReader((text) => send("lsp:message", text)));
    socket.on("close", () => {
      servers.delete(id);
      send("lsp:exit", null, "");
    });
    servers.set(id, { input: socket, owner: sender, serverId });
    watchPage(sender);
    return { ok: true, id, command: program };
  }

  async function startServer(sender, serverId, workspaceId, channelId, override, confirm) {
    if (Object.hasOwn(runningServers, serverId)) return joinServer(sender, serverId, override);
    const command = await serverCommand(serverId, override);
    const known = languageServers[serverId];
    if (!command) return { ok: false, missing: known.commands.map(([name]) => name), install: installer.source(serverId), manual: installer.manual(serverId) };
    await confirm({ label: known.label, program: command[0] });
    const root = rootOf(workspaceId, channelId);
    const there = await usesHost();
    // A server works without the libraries too.
    const linked = known.libraries ? await noted("Finding the linked libraries", () => libraries.tell(known.libraries, !there)).catch(() => null) : null;
    const sdk = serverId === "csharp" ? await dotnetSdk() : null;
    // It is tried without an SDK too: the computer can have one in a place only its own settings name.
    const lacking = serverId === "csharp" && !(sdk?.major >= oldestDotnet) ? `It needs ${neededSdk}, which wasn't found on this computer (${sdkPage}).` : "";
    if (serverId === "csharp" && !hasProject(root)) {
      const solution = looseCSharpSolution(root, `${runFolderOf(workspaceId, channelId)}.csharp`, sdk?.major ?? oldestDotnet, linked?.references ?? []);
      command[1] = [...command[1], "--solution", solution];
    }
    let library = null;
    if (serverId === "c") {
      usedClangd = { there, file: command[0], env: command[2] };
      library = await headers.setup(usedClangd, !there, linked?.headers).catch(() => null);
      if (library?.offer && libraries.standardRemoved("c")) library.offer.removed = true;
    }
    // .NET programs look for it in this variable and the system's own places, never on PATH.
    const env = { ...command[2], ...(sdk && { DOTNET_ROOT: sdk.root }), ...linked?.env, ...library?.env };
    const child = launch(there, command[0], command[1], { cwd: existsSync(root) ? root : os.homedir(), env, stdio: ["pipe", "pipe", "pipe"] });
    const id = nextId++;
    let errors = "";
    const send = (channel, ...args) => !sender.isDestroyed() && sender.send(channel, id, ...args);
    child.stdout.on("data", lspReader((text) => send("lsp:message", text)));
    let crash = "";
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      crash ||= /^.*(unhandled exception|panicked|fatal error).*$/im.exec(text)?.[0].trim() ?? "";
      errors = (errors + text).slice(-2000);
    });
    child.on("error", (e) => (errors += e.message));
    // Writing to a server that is exiting fails with EPIPE; unheard, that error would take the whole main process down.
    child.stdin.on("error", (e) => (errors += e.message));
    child.on("exit", (code) => {
      servers.delete(id);
      send("lsp:exit", code, lacking || crash || errors);
    });
    servers.set(id, { input: child.stdin, child, owner: sender, serverId });
    watchPage(sender);
    return { ok: true, id, command: command[0], ...(library && { target: library.target, library: library.offer }), ...(linked?.settings && { settings: linked.settings }) };
  }

  function sendServer(id, text) {
    const server = servers.get(id);
    if (!server) return;
    const body = Buffer.from(String(text), "utf8");
    server.input.write(`Content-Length: ${body.length}\r\n\r\n`);
    server.input.write(body);
  }

  function stopServer(id) {
    const server = servers.get(id);
    if (!server) return;
    servers.delete(id);
    server.input.end();
    if (server.child) setTimeout(() => server.child.exitCode === null && server.child.kill(), 2000);
  }

  // Terminals: a shell in the run folder, or one command through the shell (a Run). Each is shown by one page, its
  // owner: the page that started it (its origin), or a terminal window it was popped out into. The last output is
  // kept (`backlog`) so a page taking the terminal over shows what was there. When a terminal window closes, its
  // terminal returns to its origin; when no page is left to show it, it ends.
  const terminals = new Map();
  const backlogLimit = 256 * 1024;
  // Output is kept as a list of pieces of about this size: cutting one long text down with every piece takes long.
  const backlogPiece = 4 * 1024;
  // Output that comes within this time of the last goes to the page together.
  const gatherMs = 8;
  const watchedPages = new WeakSet();

  // A shell its user left (`exit`, Ctrl+D) closes its terminal, whatever the exit code: `exit` passes on the last
  // command's. One that fails before anyone used it stays, to show why, and so does one that something killed.
  const shellLeft = (t, { exitCode, signal }) => t.options.command === null && !signal && (exitCode === 0 || t.used);
  // Leaving a shell takes Enter or Ctrl+D. What a terminal answers a program by itself (its size, its colors) has neither.
  const usesShell = (data) => ["\r", "\n", "\x04"].some((key) => data.includes(key));

  function defaultShell() {
    if (windows) return findCommand("pwsh") ?? findCommand("powershell") ?? process.env.COMSPEC ?? "cmd.exe";
    return process.env.SHELL || (existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh");
  }

  const shellNames = windows ? ["pwsh", "powershell", "cmd", "bash"] : ["bash", "zsh", "fish", "sh", "dash", "ksh", "nu", "pwsh"];
  // The host's shells, asked again whenever the shells are listed; null outside Flatpak or without the permission.
  let hostShells = null;
  const askHost = () => (hostShells = host ? host.shells(shellNames) : Promise.resolve(null));
  const onHost = () => hostShells ?? askHost();

  const sendTo = (page, channel, id, ...args) => page && !page.isDestroyed() && page.send(channel, id, ...args);

  function keepOutput(t, data) {
    if (t.backlog.length && t.backlog.at(-1).length < backlogPiece) t.backlog[t.backlog.length - 1] += data;
    else t.backlog.push(data);
    t.kept += data.length;
    while (t.kept - t.backlog[0].length >= backlogLimit) t.kept -= t.backlog.shift().length;
  }

  // At once after a pause, so typing shows without delay.
  function showOutput(id, t, data) {
    t.gathered += data;
    if (!t.gatherTimer) sendGathered(id, t);
  }
  function sendGathered(id, t) {
    clearTimeout(t.gatherTimer);
    t.gatherTimer = null;
    if (!t.gathered) return;
    sendTo(t.owner, "term:data", id, t.gathered);
    t.gathered = "";
    t.gatherTimer = setTimeout(() => sendGathered(id, t), gatherMs);
  }

  // What a page needs to show the terminal: where it belongs, its tab, its state and its last output.
  const stateOf = (t) => ({
    workspaceId: t.options.workspaceId, channelId: t.options.channelId, title: t.options.title, command: t.options.command,
    running: t.process !== null, exitCode: t.exitCode, backlog: t.backlog.join("").slice(-backlogLimit), program: t.program ?? null, project: t.options.project ?? null,
  });

  // A page gone: its folder watches and servers end. Terminals it showed go back to their origin if they were away, else
  // they end; terminals that started there and sit in a terminal window stay with that window, which then has nowhere to
  // return them.
  function watchPage(page) {
    if (watchedPages.has(page)) return;
    watchedPages.add(page);
    page.once("destroyed", () => {
      for (const [id, watch] of watches) if (watch.owner === page) unwatchRun(id);
      for (const [id, server] of servers) if (server.owner === page) stopServer(id);
      for (const [id, t] of terminals) {
        if (t.owner === page && t.origin && t.origin !== page && !t.origin.isDestroyed()) {
          t.owner = t.origin;
          // Part of the state sent here.
          t.gathered = "";
          sendTo(t.origin, "term:returned", id, stateOf(t));
        } else if (t.owner === page) closeTerminal(id);
        else if (t.origin === page) t.origin = null;
      }
    });
  }

  async function spawnTerminal(id) {
    const t = terminals.get(id);
    const pty = await loadPty();
    if (!pty) throw new Error("Terminals aren't available in this build.");
    const { workspaceId, channelId, command, shell, folder, project, spareCore } = t.options;
    const root = folder ?? rootOf(workspaceId, channelId);
    const hostShell = await onHost();
    const program = typeof shell === "string" && shell.trim() ? shell.trim() : hostShell?.login || defaultShell();
    const powershell = /(pwsh|powershell)(\.exe)?$/i.test(program);
    const cmd = /cmd(\.exe)?$/i.test(program);
    const args = typeof command !== "string" || !command.trim() ? []
      : powershell ? ["-NoLogo", "-Command", command] : cmd ? ["/d", "/s", "/c", command] : ["-c", command];
    const cwd = existsSync(root) ? root : os.homedir();
    const isConsole = !!folder && !project;
    const linked = isConsole ? {} : await noted("Finding the linked libraries", () => libraries.variables(!hostShell)).catch(() => ({}));
    // MAKEWORK_TERMINAL lets the workspace connector tell which terminal an agent runs in (connector.js).
    const terminalEnv = { ...linked, ...(await moreEnv(workspaceId).catch(() => ({}))), TERM: "xterm-256color", COLORTERM: "truecolor", MAKEWORK_TERMINAL: t.token };
    // Folders under the home folder have the same path on the host.
    const start = onCores(spareCore ? coresToUse() : null, program, args);
    const proc = hostShell
      ? host.terminal({ ...start, cwd, env: terminalEnv, cols: t.cols, rows: t.rows })
      : pty.spawn(start.program, start.args, { name: "xterm-256color", cols: t.cols, rows: t.rows, cwd, env: { ...cleanEnv(), ...terminalEnv } });
    if (spareCore) yieldToApp(proc.pid);
    t.process = proc;
    t.exitCode = null;
    proc.onData((data) => {
      if (t.process !== proc) return;
      keepOutput(t, data);
      showOutput(id, t, data);
      checkProgram(id, t, proc);
    });
    proc.onExit((end) => {
      if (t.process !== proc) return;
      t.process = null;
      t.exitCode = end.exitCode;
      const closes = shellLeft(t, end);
      sendGathered(id, t);
      sendTo(t.owner, "term:exit", id, end.exitCode, closes);
      // The panel a popped-out terminal came from still has its tab.
      if (closes && t.origin !== t.owner) sendTo(t.origin, "term:exit", id, end.exitCode, closes);
    });
  }

  // The program in the foreground (node-pty knows it on Linux and macOS), looked at shortly after output comes, so a
  // tab can be named after an agent started in the shell. Output right after Enter is often the shell's own echo,
  // before the program has started, so the look waits a moment and repeats while output keeps coming.
  const programCheckMs = 150;
  function checkProgram(id, t, proc) {
    if (t.programTimer) return;
    t.programTimer = setTimeout(() => {
      t.programTimer = null;
      if (t.process !== proc) return;
      let name = null;
      try {
        name = typeof proc.process === "string" ? path.basename(proc.process) : null;
      } catch {
        return;
      }
      if (name === t.program) return;
      t.program = name;
      t.programSince = Date.now();
      sendTo(t.owner, "term:program", id, name);
    }, programCheckMs);
  }

  // A file the terminal's program names, for the page to show: only inside the folder it runs in.
  const shownFileLimit = 32 * 1024 * 1024;
  async function readTerminalFile(id, name) {
    const t = terminals.get(id);
    if (!t) throw new Error("That terminal has ended.");
    const root = t.options.folder ?? rootOf(t.options.workspaceId, t.options.channelId);
    const file = path.resolve(root, String(name).replace(/^~(?=\/)/, os.homedir()));
    if (!isInside(root, file)) throw new Error("Only files in the terminal's folder can be shown.");
    const info = await fs.stat(file);
    if (!info.isFile()) throw new Error("That isn't a file.");
    if (info.size > shownFileLimit) throw new Error("That file is too large to show.");
    return { name: path.basename(file), path: path.relative(root, file), bytes: await fs.readFile(file) };
  }

  // A console's temporary files (pictures pasted into it), in its workspace folder's `.makework/temp`, which the
  // workspace doesn't sync. Returns the path from the terminal's folder, null for other terminals: a project's folder is
  // the member's own repository, which gets no files of the app's.
  async function saveTempFile(id, name, bytes) {
    const { folder, project } = terminals.get(id)?.options ?? {};
    if (!folder || project) return null;
    const dir = path.join(folder, tempFolder);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${Date.now()}-${safeSegment(String(name))}`);
    await fs.writeFile(file, Buffer.from(bytes));
    return path.relative(folder, file);
  }

  // `folder`: where it runs instead of the channel's run folder; main resolves it, never the page. `project`: the name
  // of the project whose folder that is, none for a workspace's console.
  // `coderId`: the Coder an agent started in it works as (a sub agent's own). `spareCore`: its programs leave a processor
  // core to the app.
  async function startTerminal(sender, { workspaceId, channelId, command, shell, title, cols, rows, folder, project, coderId, spareCore }) {
    const id = nextId++;
    terminals.set(id, {
      owner: sender, origin: sender, process: null, exitCode: null, used: false, backlog: [], kept: 0, gathered: "", gatherTimer: null, token: randomBytes(18).toString("base64url"),
      coderId: Number.isFinite(coderId) ? coderId : undefined,
      cols: Math.max(2, Number(cols) || 80), rows: Math.max(1, Number(rows) || 24),
      options: { workspaceId, channelId, command: typeof command === "string" && command.trim() ? command : null, shell, title: String(title ?? "Terminal"), folder, project, spareCore: spareCore === true },
    });
    watchPage(sender);
    try {
      await spawnTerminal(id);
    } catch (e) {
      terminals.delete(id);
      throw e;
    }
    return id;
  }

  // A terminal window's page takes the terminal over; returns what it needs to show it.
  function adoptTerminal(sender, id) {
    const t = terminals.get(id);
    if (!t) throw new Error("That terminal has ended.");
    sendGathered(id, t);
    t.owner = sender;
    watchPage(sender);
    return stateOf(t);
  }

  // Hands the terminals a page shows to another one, which takes that page's channel over: they would end with it.
  function handTerminals(from, to) {
    for (const [id, t] of terminals) {
      if (t.owner !== from) continue;
      sendGathered(id, t);
      Object.assign(t, { owner: to, origin: to, handed: true });
    }
    watchPage(to);
  }
  // The ones handed to a page, once: what it needs to show them.
  function handedTerminals(page) {
    const handed = [...terminals].filter(([, t]) => t.handed && t.owner === page);
    return handed.map(([id, t]) => {
      t.handed = false;
      sendGathered(id, t);
      return { id, state: stateOf(t) };
    });
  }

  // Runs a Run's command (or the shell) again under the same id.
  async function restartTerminal(id, approve) {
    const t = terminals.get(id);
    if (!t) return;
    await approve(t.options);
    if (terminals.get(id) !== t) return;
    killTerminal(id);
    // Let go of the stopped process at once: if the new one can't start, the terminal shows as stopped, not running.
    t.process = null;
    sendGathered(id, t);
    t.backlog = [];
    t.kept = 0;
    await spawnTerminal(id);
  }

  // Stops the terminal's program (its exit is reported as usual); the terminal stays, so it can run again.
  function killTerminal(id) {
    const proc = terminals.get(id)?.process;
    if (!proc) return;
    try {
      proc.kill();
    } catch {
      // Already gone.
    }
  }

  function closeTerminal(id) {
    killTerminal(id);
    terminals.delete(id);
  }

  return {
    sync, search, load, watchRun, unwatchRun,
    folder: (workspaceId, channelId) => rootOf(workspaceId, channelId),
    startServer, sendServer, stopServer,
    installServer: (serverId) => (serverId === headersId
      ? noted("Installing the C++ standard library", async () => {
        await installHeaders();
        await libraries.setStandardRemoved("c", false);
      })
      : noted(`Installing the ${serverId} language server`, async () => {
        await installer.install(serverId);
        // clangd works without the library too: when that fails, it is offered again where C++ is open.
        if (serverId === "c" && !libraries.standardRemoved("c")) await noted("Installing the C++ standard library", installHeaders).catch(() => {});
      })),
    // Installs a server from a file the person downloaded.
    importServer: (serverId, file) => noted(`Importing the ${serverId} language server`, () => installer.importFile(serverId, file)),
    // Installed servers, and which program on this computer is used before the installed one.
    async installedServers() {
      const names = (id) => languageServers[id].commands.map(([name]) => name);
      const list = await installer.list();
      const found = await findPrograms(list.flatMap(({ id }) => names(id)));
      return list.map((server) => ({
        ...server, label: languageServers[server.id].label, found: names(server.id).map((name) => found[name]).find(Boolean) ?? null,
      }));
    },
    async uninstallServer(serverId) {
      const used = serverId === headersId ? "c" : serverId;
      for (const server of servers.values()) if (server.serverId === used) server.child?.kill();
      if (serverId === headersId) {
        // A copy the compiler's own library stands in front of isn't missed, so it may come again when that goes.
        if ((await standardLibrary())?.by === "app") await libraries.setStandardRemoved("c", true);
      } else await installer.uninstall(serverId);
      if (used === "c") await headers.uninstall();
    },
    // What the person linked for a server, beside the standard library.
    linkedLibraries: async (serverId) => {
      const [standard, linked] = await Promise.all([serverId === "c" ? standardLibrary() : null, libraries.list(serverId)]);
      const unseen = linked.some(({ holds }) => holds === "unseen") && await inSandbox(serverId);
      return { standard, linked: unseen ? linked.map((library) => (library.holds === "unseen" ? { ...library, holds: "terminals" } : library)) : linked };
    },
    // The servers that are told of a language's linked libraries.
    librariesUsedBy: (language) => Object.keys(languageServers).filter((id) => languageServers[id].libraries === language),
    // Links the library at a path the person typed or picked, once `confirm` agrees to it; resolves with whether it did.
    async linkLibrary(serverId, typed, confirm = async () => true) {
      if (!libraries.has(serverId)) throw new Error("Libraries can't be linked for this language.");
      const root = await libraries.check(serverId, typed);
      if (!(await confirm(root))) return false;
      await libraries.link(serverId, root);
      return true;
    },
    unlinkLibrary: (serverId, folder) => libraries.unlink(serverId, String(folder)),
    async terminalShells() {
      const hostShell = await askHost();
      return hostShell ? hostShell.shells : shellNames.filter((name) => findCommand(name));
    },
    // Whether terminals run inside the Flatpak sandbox, with only its own shells, because the app may not run programs
    // on the host.
    terminalsSandboxed: sandboxed,
    startTerminal, adoptTerminal, handTerminals, handedTerminals, restartTerminal, killTerminal, closeTerminal,
    // The page that shows the terminal now (a terminal window's, or its origin's).
    terminalOwner: (id) => terminals.get(id)?.owner ?? null,
    terminalOrigin: (id) => terminals.get(id)?.origin ?? null,
    readTerminalFile, saveTempFile,
    // Where the terminal runs and since when its foreground program has, for finding that program's logs.
    terminalInfo(id) {
      const t = terminals.get(id);
      if (!t) return null;
      return { cwd: t.options.folder ?? rootOf(t.options.workspaceId, t.options.channelId), since: t.programSince ?? 0 };
    },
    terminalProgram: (id) => terminals.get(id)?.program ?? null,
    // The terminal whose MAKEWORK_TERMINAL is `token`.
    terminalByToken(token) {
      for (const [id, t] of terminals) if (token && t.token === token) return { id, workspaceId: t.options.workspaceId, coderId: t.coderId };
      return null;
    },
    // Agents started in the terminal from now on work as this Coder. Only for the page the terminal belongs to.
    setTerminalCoder(sender, id, workspaceId, coderId) {
      const t = terminals.get(id);
      if (!t || t.origin !== sender || t.options.workspaceId !== workspaceId) throw new Error("This terminal has ended.");
      t.coderId = coderId;
    },
    writeTerminal(id, data) {
      const t = terminals.get(id);
      if (!t?.process) return;
      t.used ||= usesShell(String(data));
      t.process.write(String(data));
    },
    resizeTerminal(id, cols, rows) {
      const t = terminals.get(id);
      if (!t) return;
      t.cols = Math.max(2, Number(cols) || 80);
      t.rows = Math.max(1, Number(rows) || 24);
      t.process?.resize(t.cols, t.rows);
    },
  };
}
