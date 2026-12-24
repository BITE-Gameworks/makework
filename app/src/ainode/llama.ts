// llama.cpp for the AI Node (docs/ai.md, Text models): installs `llama-server` from llama.cpp's own releases, in the
// build for this computer's graphics, or uses one already installed; and runs one server per started model, here or
// in a container (runtime.ts).
import { execFile } from "node:child_process";
import { chmod, cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";
import { download } from "./huggingface";
import { cacheBytes, cacheTypes, gpuLayers, llamaBackend, type Hardware } from "./hardware";
import type { GgufInfo } from "./gguf";
import type { SamplingDefaults } from "./huggingface";
import { placementArgs, type Placement } from "./placement";
import type { Launched } from "./runtime";

const releases = "https://api.github.com/repos/ggml-org/llama.cpp/releases";
export const serverName = process.platform === "win32" ? "llama-server.exe" : "llama-server";

export interface LlamaInstall { build: string; backend: string; server: string }

async function github(path: string): Promise<any> {
  const response = await fetch(`${releases}${path}`, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for llama.cpp's releases.`);
  return response.json();
}

// The build the newest stable version of llama.cpp names (its builds are numbered prereleases; a stable version like
// v1.1.1 carries `nightly-tag.txt` with the build it is).
export async function stableBuild(): Promise<string> {
  const latest = await github("/latest");
  if (/^b\d+$/.test(latest.tag_name)) return latest.tag_name;
  const note = (latest.assets as { name: string; browser_download_url: string }[]).find((a) => a.name === "nightly-tag.txt");
  if (!note) throw new Error(`llama.cpp ${latest.tag_name} doesn't name its build.`);
  const tag = (await (await fetch(note.browser_download_url, { signal: AbortSignal.timeout(20_000) })).text()).trim();
  if (!/^b\d+$/.test(tag)) throw new Error(`llama.cpp ${latest.tag_name} names an unexpected build (${tag.slice(0, 40)}).`);
  return tag;
}

// The archives to unpack for a build and backend, in order. CUDA builds need the CUDA runtime's libraries, which come
// in an archive of their own; the build runs without it where the CUDA toolkit is installed.
export function assetsFor(names: string[], build: string, backend: string): string[] {
  const ext = backend.startsWith("win") ? "zip" : "tar.gz";
  const main = `llama-${build}-bin-${backend}.${ext}`;
  if (!names.includes(main)) return [];
  if (!backend.includes("cuda")) return [main];
  const runtime = backend.startsWith("win") ? `cudart-llama-bin-${backend}.zip` : `cudart-${main}`;
  return names.includes(runtime) ? [main, runtime] : [main];
}

export async function findFile(dir: string, name: string): Promise<string | null> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory()) {
      const found = await findFile(path, name);
      if (found) return found;
    }
  }
  return null;
}

// `tar` unpacks both kinds: Windows 10 and newer have one that reads zip files too.
function unpack(archive: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("tar", ["-xf", archive, "-C", into], { windowsHide: true }, (error) => (error ? reject(new Error(`Could not unpack ${archive}: ${error.message}`)) : resolve()));
  });
}

// Archives with one folder inside give its contents: the program and the CUDA runtime's libraries, from two archives
// on Windows, must end up side by side.
export async function unpackFlat(archive: string, target: string): Promise<void> {
  const scratch = `${archive}.unpacked`;
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { recursive: true });
  await unpack(archive, scratch);
  const entries = await readdir(scratch, { withFileTypes: true });
  const from = entries.length === 1 && entries[0].isDirectory() ? join(scratch, entries[0].name) : scratch;
  await cp(from, target, { recursive: true, verbatimSymlinks: true });
  await rm(scratch, { recursive: true, force: true });
}

export async function installLlama(dir: string, hardware: Hardware, onProgress: (text: string, done: number, total: number | null) => void,
  signal: AbortSignal): Promise<LlamaInstall> {
  const build = await stableBuild();
  const backend = llamaBackend(hardware);
  const release = await github(`/tags/${build}`);
  const assets = release.assets as { name: string; browser_download_url: string }[];
  const wanted = assetsFor(assets.map((a) => a.name), build, backend);
  if (!wanted.length) throw new Error(`llama.cpp ${build} has no ${backend} build.`);
  const target = join(dir, "llama.cpp", `${build}-${backend}`);
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  for (const name of wanted) {
    const archive = join(dir, "llama.cpp", name);
    const asset = assets.find((a) => a.name === name)!;
    await download(asset.browser_download_url, archive, (done, total) => onProgress(name, done, total), signal);
    onProgress(`Unpacking ${name}`, 0, null);
    await unpackFlat(archive, target);
    await rm(archive, { force: true });
  }
  const server = await findFile(target, serverName);
  if (!server) throw new Error(`The ${backend} build of llama.cpp ${build} has no ${serverName}.`);
  if (process.platform !== "win32") await chmod(server, 0o755);
  return { build, backend, server };
}

// A `llama-server` installed some other way, on the PATH.
export async function foundLlama(): Promise<string | null> {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const path = join(dir, serverName);
    if ((await stat(path).catch(() => null))?.isFile()) return path;
  }
  return null;
}

export interface RunSettings {
  id: string;
  // Paths as the server sees them.
  files: string[];
  mmproj: string | null;
  context: number;
  embeddings: boolean;
  sampling: SamplingDefaults;
  info: GgufInfo | null;
  size: number;
}

// Where a server listens, and on which cards a model runs: `placement` from the cards llama.cpp lists (null: none of
// them, the processor only), or undefined when it couldn't list them (a build too old to), which leaves the cards to it.
export interface Listening { host: string; port: number; placement?: Placement | null }

// The command line a model runs with.
export function serverArgs(settings: RunSettings, hardware: Hardware, { host, port, placement }: Listening): string[] {
  const cache = settings.info ? cacheBytes(hardware, settings.info, settings.context) : 0;
  const layers = placement === undefined ? gpuLayers(hardware, settings.size, cache, settings.info?.layers ?? 0)
    : placement ? Math.min(placement.layers, (settings.info?.layers ?? 998) + 1) : 0;
  const cards = placement === undefined ? ["-ngl", String(settings.info ? layers : 999)] : placementArgs(placement);
  const args = [
    "-m", settings.files[0], "--alias", settings.id, "--host", host, "--port", String(port),
    "-c", String(settings.context), "--parallel", "1", ...cards,
  ];
  if (settings.embeddings) args.push("--embeddings");
  else args.push("--jinja", ...cacheTypes(hardware));
  if (settings.mmproj) {
    args.push("--mmproj", settings.mmproj);
    // A projector stays in RAM unless the whole model fits on the card; llama.cpp aborts when it can't place it there.
    if (layers <= (settings.info?.layers ?? 0)) args.push("--no-mmproj-offload");
  }
  const s = settings.sampling;
  if (s.temperature !== undefined) args.push("--temp", String(s.temperature));
  if (s.topP !== undefined) args.push("--top-p", String(s.topP));
  if (s.topK !== undefined) args.push("--top-k", String(s.topK));
  if (s.minP !== undefined) args.push("--min-p", String(s.minP));
  return args;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

export type RunState = "loading" | "ready" | "failed";

const problemLine = /error|failed|unable|out of memory|GGML_ASSERT|abort|terminate/i;
// What gdb prints when llama.cpp dumps a backtrace on a crash.
const backtraceLine = /^#\d+\s|^\[(Inferior|New LWP|Thread debugging)|libthread_db|^0x[0-9a-f]+ in /;

// One running `llama-server`, as a process or a container. `placement`: the cards it was put on (undefined: llama.cpp's
// own choice).
export class LlamaRun {
  state: RunState = "loading";
  error: string | null = null;
  private readonly log: string[] = [];
  // Lines that say why it stopped, kept apart: a crash prints a long backtrace after them.
  private readonly problems: string[] = [];
  private stopped = false;

  constructor(private readonly server: Launched, readonly settings: RunSettings, readonly placement: Placement | null | undefined, onChange: () => void) {
    server.onOutput((text) => {
      const lines = text.split("\n").filter(Boolean);
      this.log.push(...lines);
      this.log.splice(0, Math.max(0, this.log.length - 40));
      this.problems.push(...lines.filter((l) => problemLine.test(l) && !backtraceLine.test(l)));
      this.problems.splice(0, Math.max(0, this.problems.length - 3));
    });
    server.onExit((code, error) => {
      if (this.state === "failed" || this.stopped) return;
      this.fail(error ?? `llama-server stopped (${code ?? "signal"}): ${this.lastLines()}`, onChange);
    });
    void this.waitReady(onChange);
  }

  get pid(): number | null {
    return this.server.pid;
  }

  get host(): string {
    return this.server.host;
  }

  get port(): number {
    return this.server.port;
  }

  get url(): string {
    return `http://${this.server.host}:${this.server.port}`;
  }

  private lastLines(): string {
    return this.problems.join(" ") || this.log.filter((l) => !backtraceLine.test(l)).slice(-2).join(" ");
  }

  private fail(message: string, onChange: () => void) {
    this.state = "failed";
    this.error = message;
    onChange();
  }

  // Loading a large model takes minutes from a slow disk.
  private async waitReady(onChange: () => void) {
    const until = Date.now() + 10 * 60_000;
    while (this.state === "loading" && Date.now() < until) {
      const ok = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
      if (ok && this.state === "loading") {
        this.state = "ready";
        onChange();
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (this.state === "loading") {
      this.stop();
      this.fail("The model took more than 10 minutes to load.", onChange);
    }
  }

  stop(): Promise<void> {
    this.stopped = true;
    return this.server.stop();
  }
}
