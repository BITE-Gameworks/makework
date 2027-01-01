// Language servers the app downloads for members who don't want to install them: each into its own folder under
// `baseDir`, with a server.json naming the program and its arguments. Downloads come from the projects' own
// releases (GitHub, npm); the rest go through the language's own tool (go, npm, dotnet), which must be installed.
// A server can also come from a file the person downloaded.
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync, unzipSync } from "fflate";
import { isInside } from "./files.js";

const windows = process.platform === "win32";
const exe = (name) => (windows ? `${name}.exe` : name);

const rustTargets = {
  "linux-x64": "x86_64-unknown-linux-gnu.gz", "linux-arm64": "aarch64-unknown-linux-gnu.gz",
  "darwin-x64": "x86_64-apple-darwin.gz", "darwin-arm64": "aarch64-apple-darwin.gz",
  "win32-x64": "x86_64-pc-windows-msvc.zip", "win32-arm64": "aarch64-pc-windows-msvc.zip",
};
const clangdPlatforms = { "linux-x64": "linux", "darwin-x64": "mac", "darwin-arm64": "mac", "win32-x64": "windows" };
const platform = `${process.platform}-${process.arch}`;
const systemNames = {
  "linux-x64": "Linux (x64)", "linux-arm64": "Linux (ARM)", "darwin-x64": "macOS (Intel)", "darwin-arm64": "macOS (Apple silicon)",
  "win32-x64": "Windows (x64)", "win32-arm64": "Windows (ARM)",
};
const maxImportBytes = 512 * 1024 * 1024;

const toolNames = { go: "Go", npm: "Node.js with npm", dotnet: "the .NET SDK" };
const sandboxHelp = "The app looks only inside its Flatpak sandbox. To let it use this computer's programs, run this in a terminal and "
  + "restart the app: flatpak override --user --talk-name=org.freedesktop.Flatpak com.makework.app";

// The last csharp-ls for each .NET it was built on (the newest needs .NET 10). An SDK newer than these
// gets the latest; add a line when csharp-ls moves to a newer .NET.
const csharpLsByDotnet = { 8: "0.16.0", 9: "0.20.0", 10: "0.28.0" };
const knownDotnets = Object.keys(csharpLsByDotnet).map(Number);
export const oldestDotnet = Math.min(...knownDotnets);
export const neededSdk = `the .NET SDK ${oldestDotnet} or newer`;
export const sdkPage = "dotnet.microsoft.com/download";

// The newest SDK in `dotnet --list-sdks` output ("9.0.101 [C:\Program Files\dotnet\sdk]" per line): its major version
// and the folder of the .NET it belongs to. Null when there is none (only the .NET runtime).
export function newestSdk(sdkList) {
  const sdks = String(sdkList).split(/\r?\n/).flatMap((line) => {
    const [, major, folder] = /^\s*(\d+)\.\S+\s+\[(.+)\]/.exec(line) ?? [];
    return major ? [{ major: Number(major), root: folder.replace(/[\\/]sdk[\\/]?$/, "") }] : [];
  });
  return sdks.reduce((newest, sdk) => (newest && newest.major > sdk.major ? newest : sdk), null);
}

// The csharp-ls version to install for `dotnet --list-sdks` output: null for the latest. Throws when no SDK can run any
// of them.
export function csharpLsVersion(sdkList) {
  const newest = newestSdk(sdkList)?.major ?? 0;
  if (newest < oldestDotnet) throw new Error(`Installing csharp-ls needs ${neededSdk} (${sdkPage}).`);
  return newest > Math.max(...knownDotnets) ? null : csharpLsByDotnet[newest];
}

// Where a download went wrong, said with its host rather than the whole address.
function downloadError(url, cause) {
  return new Error(`Couldn't download from ${new URL(url).host}: ${cause}`);
}

export async function folderSize(dir) {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await folderSize(file);
    else if (entry.isFile()) total += (await fs.stat(file).catch(() => null))?.size ?? 0;
  }
  return total;
}

export async function writeFiles(dir, files, strip = 0) {
  for (const [name, data] of files) {
    if (name.endsWith("/")) continue;
    // Either slash separates: Windows reads "..\x.exe" as leaving the folder.
    const parts = name.split(/[/\\]/).filter(Boolean).slice(strip);
    if (!parts.length || parts.includes("..")) continue;
    const file = path.join(dir, ...parts);
    if (!isInside(dir, file)) continue;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
  }
}

// Files of a tar archive (ustar, with pax and GNU long names), directories left out.
export function untar(data) {
  const files = [];
  // Fields end at their first NUL.
  const untilNul = (value) => (value.includes("\0") ? value.slice(0, value.indexOf("\0")) : value);
  const text = (start, length) => untilNul(new TextDecoder().decode(data.subarray(start, start + length)));
  let longName = null;
  for (let at = 0; at + 512 <= data.length;) {
    if (data[at] === 0) break;
    const size = Number.parseInt(text(at + 124, 12).trim(), 8) || 0;
    const type = String.fromCodePoint(data[at + 156] || 48);
    const prefix = text(at + 345, 155);
    const own = text(at, 100);
    const body = data.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      longName = /(?:^|\n)\d+ path=([^\n]*)/.exec(new TextDecoder().decode(body))?.[1] ?? null;
      continue;
    }
    if (type === "L") {
      longName = untilNul(new TextDecoder().decode(body));
      continue;
    }
    const name = longName ?? (prefix ? `${prefix}/${own}` : own);
    longName = null;
    if (type === "0" || type === "7") files.push([name, body]);
  }
  return files;
}

// The systems a program file runs on, named like `platform`; none when it isn't a program (ELF, PE or Mach-O).
export function programSystems(data) {
  if (data.length < 64) return [];
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const named = (system, x64, arm64) => (machine) => (machine === x64 ? [`${system}-x64`] : machine === arm64 ? [`${system}-arm64`] : []);
  const mac = named("darwin", 0x01000007, 0x0100000c);
  const magic = view.getUint32(0);
  if (magic === 0x7f454c46) return named("linux", 0x3e, 0xb7)(view.getUint16(18, true));
  if (magic === 0xcffaedfe) return mac(view.getUint32(4, true));
  if (magic === 0xcafebabe) {
    // One file for several processors: 20 bytes about each after the header.
    const count = Math.min(view.getUint32(4), 8);
    return Array.from({ length: count }, (_, i) => 8 + i * 20).filter((at) => at + 4 <= data.length).flatMap((at) => mac(view.getUint32(at)));
  }
  if (view.getUint16(0) === 0x4d5a) {
    const header = view.getUint32(0x3c, true);
    if (header + 6 <= data.length && view.getUint32(header) === 0x50450000) return named("win32", 0x8664, 0xaa64)(view.getUint16(header + 4, true));
  }
  return [];
}

function checkSystem(data) {
  const systems = programSystems(data);
  if (systems.includes(platform)) return;
  if (!systems.length) throw new Error("The program in this file is damaged, or of a kind the app doesn't know.");
  throw new Error(`This file is for ${systems.map((s) => systemNames[s]).join(" and ")}. This computer needs the one for ${systemNames[platform] ?? platform}.`);
}

// What a downloaded file holds: an archive's files, or the one program in it (packed or not).
function readDownload(data) {
  const starts = (...bytes) => bytes.every((byte, i) => data[i] === byte);
  try {
    if (starts(0x50, 0x4b, 3, 4)) return { files: Object.entries(unzipSync(data)), program: null };
    if (!starts(0x1f, 0x8b)) return { files: [], program: data };
    const inner = gunzipSync(data);
    const isTar = new TextDecoder().decode(inner.subarray(257, 262)) === "ustar";
    return isTar ? { files: untar(inner), program: null } : { files: [], program: inner };
  } catch {
    throw new Error("This file couldn't be unpacked. It may be damaged, or only part of it was downloaded.");
  }
}

// Fetches files, with errors that name the host. `fetch`: the app passes Electron's net.fetch, which goes through the
// system's proxy and certificates (Node's fetch doesn't, and failed on Windows). Its responses have an empty `url`.
export function createDownloads(fetch = globalThis.fetch) {
  const get = async (url, headers = {}) => {
    let response;
    try {
      response = await fetch(url, { headers: { "User-Agent": "MakeWork", ...headers } });
    } catch (e) {
      throw downloadError(url, e instanceof Error ? e.message : String(e));
    }
    if (!response.ok) throw downloadError(url, `the server answered ${response.status}.`);
    return response;
  };
  return { get, download: async (url) => new Uint8Array(await (await get(url)).arrayBuffer()) };
}

// `findTool(name)` resolves with a program's file or null, `run(file, args, env)` with its output. `sandboxed()`: whether
// programs are looked for only in Flatpak's sandbox. `fetch` as for createDownloads.
export function createLspInstaller({ baseDir, findTool, run, sandboxed = async () => false, fetch }) {
  const dirOf = (id) => path.join(baseDir, id);
  const { get, download } = createDownloads(fetch);
  const needs = async (tool) => {
    const file = await findTool(tool);
    if (file) return file;
    if (await sandboxed()) throw new Error(`Installing this server needs ${toolNames[tool]}. ${sandboxHelp}`);
    throw new Error(`Installing this server needs ${toolNames[tool]}, which wasn't found on this computer. Install it, then try again.`);
  };

  // Each unpacks its server into `dir` and says how it starts.
  const unpackPyright = async (dir, files) => {
    await writeFiles(dir, files, 1);
    return { node: true, file: "langserver.index.js", args: ["--stdio"] };
  };
  const unpackRustAnalyzer = async (dir, { files, program }) => {
    if (program) await fs.writeFile(path.join(dir, exe("rust-analyzer")), program, { mode: 0o700 });
    else await writeFiles(dir, files);
    return { file: exe("rust-analyzer"), args: [] };
  };
  const unpackClangd = async (dir, files) => {
    await writeFiles(dir, files, 1);
    if (!windows) await fs.chmod(path.join(dir, "bin", "clangd"), 0o700);
    return { file: path.join("bin", exe("clangd")), args: [] };
  };

  // `install` downloads a server into its folder. `manual`: the file to download by hand and the page it is on;
  // `open(download, data)` checks such a file and gives what puts it into the folder, or null when it is another file.
  const recipes = {
    python: {
      from: "pyright from npm",
      async install(dir) {
        const meta = await (await get("https://registry.npmjs.org/pyright/latest")).json();
        return unpackPyright(dir, untar(gunzipSync(await download(meta.dist.tarball))));
      },
      manual: { file: "the .tgz it names as \"tarball\"", page: "https://registry.npmjs.org/pyright/latest" },
      open: ({ files }) => (files.some(([name]) => name === "package/langserver.index.js") ? (dir) => unpackPyright(dir, files) : null),
    },
    rust: rustTargets[platform] && {
      from: "rust-analyzer from GitHub",
      async install(dir) {
        return unpackRustAnalyzer(dir, readDownload(await download(`https://github.com/rust-lang/rust-analyzer/releases/latest/download/rust-analyzer-${rustTargets[platform]}`)));
      },
      manual: { file: `rust-analyzer-${rustTargets[platform]}`, page: "https://github.com/rust-lang/rust-analyzer/releases/latest" },
      open(download) {
        const program = download.program ?? download.files.find(([name]) => /^rust-analyzer(\.exe)?$/.test(name))?.[1];
        // A packed program has no name of its own to go by, but rust-analyzer's text names it.
        if (!program || !Buffer.from(program.buffer, program.byteOffset, program.byteLength).includes("rust-analyzer")) return null;
        checkSystem(program);
        return (dir) => unpackRustAnalyzer(dir, download);
      },
    },
    c: clangdPlatforms[platform] && {
      from: "clangd from GitHub",
      async install(dir) {
        // Asked for JSON, the latest release's page names its version; GitHub's API would allow only 60 asks an hour from
        // one address.
        const latest = await (await get("https://github.com/clangd/clangd/releases/latest", { Accept: "application/json" })).json().catch(() => null);
        const version = String(latest?.tag_name ?? "");
        if (!/^\w[\w.-]*$/.test(version)) throw new Error("The latest clangd version wasn't found on GitHub.");
        const name = `clangd-${clangdPlatforms[platform]}-${version}.zip`;
        return unpackClangd(dir, Object.entries(unzipSync(await download(`https://github.com/clangd/clangd/releases/download/${version}/${name}`))));
      },
      manual: { file: `clangd-${clangdPlatforms[platform]}-<version>.zip`, page: "https://github.com/clangd/clangd/releases/latest" },
      open({ files }) {
        const program = files.find(([name]) => /^[^/]+\/bin\/clangd(\.exe)?$/.test(name))?.[1];
        if (!program) return null;
        checkSystem(program);
        return (dir) => unpackClangd(dir, files);
      },
    },
    go: {
      from: "gopls with go install",
      async install(dir) {
        await run(await needs("go"), ["install", "golang.org/x/tools/gopls@latest"], { GOBIN: dir });
        return { file: exe("gopls"), args: [] };
      },
    },
    shell: {
      from: "bash-language-server with npm",
      async install(dir) {
        await run(await needs("npm"), ["install", "--prefix", dir, "--no-save", "--no-audit", "--no-fund", "bash-language-server"]);
        return { file: path.join("node_modules", ".bin", windows ? "bash-language-server.cmd" : "bash-language-server"), args: ["start"] };
      },
    },
    csharp: {
      from: "csharp-ls with dotnet",
      async install(dir) {
        const dotnet = await needs("dotnet");
        const version = csharpLsVersion(await run(dotnet, ["--list-sdks"]).catch(() => ""));
        await run(dotnet, ["tool", "install", "csharp-ls", "--tool-path", dir, ...(version ? ["--version", version] : [])]);
        return { file: exe("csharp-ls"), args: [] };
      },
      manual: { file: "csharp-ls.<version>.nupkg", page: "https://www.nuget.org/packages/csharp-ls" },
      open({ files }, data) {
        const spec = files.find(([name]) => name.toLowerCase() === "csharp-ls.nuspec")?.[1];
        const version = spec && /<version>\s*(\d[\w.+-]*)\s*<\/version>/.exec(new TextDecoder().decode(spec))?.[1];
        if (!version) return null;
        return async (dir) => {
          const dotnet = await needs("dotnet");
          // dotnet installs from a feed: this folder, and no other, so nothing is downloaded.
          const feed = path.join(dir, "feed");
          const config = path.join(feed, "nuget.config");
          await fs.mkdir(feed);
          await fs.writeFile(path.join(feed, `csharp-ls.${version}.nupkg`), data);
          await fs.writeFile(config, `<configuration><packageSources><clear /><add key="feed" value="." /></packageSources></configuration>\n`);
          await run(dotnet, ["tool", "install", "csharp-ls", "--tool-path", dir, "--version", version, "--configfile", config]);
          await remove(feed);
          return { file: exe("csharp-ls"), args: [] };
        };
      },
    },
    // Only from a file: it needs Java, which the person installs as well.
    java: {
      from: null,
      manual: { file: "jdt-language-server-latest.tar.gz", page: "https://download.eclipse.org/jdtls/snapshots/" },
      open({ files }) {
        const has = (pattern) => files.some(([name]) => pattern.test(name));
        if (!has(/^(\.\/)?bin\/jdtls$/) || !has(/^(\.\/)?plugins\/org\.eclipse\.equinox\.launcher_[^/]+\.jar$/)) return null;
        return async (dir) => {
          await writeFiles(dir, files);
          if (!windows) await fs.chmod(path.join(dir, "bin", "jdtls"), 0o700);
          return { file: path.join("bin", windows ? "jdtls.bat" : "jdtls"), args: [] };
        };
      },
    },
  };

  const installing = new Map();
  // Windows keeps a program just written busy for a moment (virus scanners read it), so removing it is tried again.
  const remove = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

  const installed = (id) => {
    try {
      const dir = dirOf(id);
      const server = JSON.parse(readFileSync(path.join(dir, "server.json"), "utf8"));
      const file = path.join(dir, server.file);
      if (!existsSync(file)) return null;
      // Node servers run on the app's own runtime.
      return server.node ? [process.execPath, [file, ...server.args], { ELECTRON_RUN_AS_NODE: "1" }] : [file, server.args, {}];
    } catch {
      return null;
    }
  };

  // Puts a server into its folder: `prepare` gives what writes it there, or fails while the folder is still untouched.
  function place(id, prepare) {
    if (installing.has(id)) return installing.get(id);
    const dir = dirOf(id);
    const task = (async () => {
      const write = await prepare();
      await remove(dir);
      await fs.mkdir(dir, { recursive: true });
      try {
        const server = await write(dir);
        await fs.writeFile(path.join(dir, "server.json"), JSON.stringify(server));
      } catch (e) {
        await remove(dir).catch(() => {});
        throw e;
      }
    })().finally(() => installing.delete(id));
    installing.set(id, task);
    return task;
  }

  return {
    installed,
    // Every server the app can install here (`from`) or take from a file (`manual`), with the space an installed one takes.
    async list() {
      return Promise.all(Object.keys(recipes).filter((id) => recipes[id]).map(async (id) => ({
        id, from: recipes[id].from, manual: recipes[id].manual ?? null, installing: installing.has(id),
        size: installed(id) ? await folderSize(dirOf(id)) : null,
      })));
    },
    async uninstall(id) {
      if (!recipes[id]) return;
      await remove(dirOf(id));
    },
    // What would be installed, or null when the app can't install this server here.
    source: (id) => recipes[id]?.from ?? null,
    // The file to download by hand and where, or null when the app can't take one.
    manual: (id) => recipes[id]?.manual ?? null,
    async install(id) {
      const recipe = recipes[id];
      if (!recipe?.install) throw new Error("The app can't install this language server here.");
      return place(id, async () => (dir) => recipe.install(dir));
    },
    // Installs a server from a file the person downloaded, once it is known to hold that server for this system.
    async importFile(id, file) {
      const recipe = recipes[id];
      if (!recipe?.open) throw new Error("The app can't take this language server from a file.");
      return place(id, async () => {
        if ((await fs.stat(file)).size > maxImportBytes) throw new Error("This file is too large to be a language server.");
        const data = new Uint8Array(await fs.readFile(file));
        const write = recipe.open(readDownload(data), data);
        if (!write) throw new Error(`This isn't the right file. Pick ${recipe.manual.file} from ${new URL(recipe.manual.page).host}.`);
        return write;
      });
    },
  };
}
