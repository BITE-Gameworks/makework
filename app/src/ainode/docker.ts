// Docker's Engine API over its socket (docs/ai.md, Docker), for the AI Node's containers: no `docker` program and no
// package. Podman answers the same API on its own socket. Only what the AI Node needs: finding a running engine (engine.ts
// starts one), pulling and removing images, and running containers it labels as its own.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Launched } from "./runtime";

// The oldest API with everything used here (device requests for NVIDIA cards); Podman answers it too. An engine that has
// given it up (Docker 29.0) is asked by the oldest one it still takes.
const wantedApi = 41;
// Keeping the files of a container that installed a lot.
const commitMs = 5 * 60_000;

// `api`: the version of its API to ask by, as its paths start ("/v1.41").
export interface DockerEngine { socket: string; api: string; engine: "docker" | "podman"; version: string }

export class DockerError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// The system's Podman, for root only. Everyone else runs a Podman of their own (engine.ts).
const rootPodman = "/run/podman/podman.sock";

// Where engines usually answer: Docker's sockets, then Podman's; on Windows, named pipes. The Desktop apps of both also
// answer at Docker's usual place, but on macOS only once their owner lets them.
function usualSockets(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const inFolder = (folder: string | undefined, ...paths: string[]) => (folder ? paths.map((path) => join(folder, path)) : []);
  switch (platform) {
    case "win32":
      return ["//./pipe/docker_engine", "//./pipe/podman-machine-default"];
    case "darwin":
      return [
        "/var/run/docker.sock",
        ...inFolder(env.HOME, ".docker/run/docker.sock"),
        ...inFolder(env.TMPDIR, "podman/podman-machine-default-api.sock"),
        ...inFolder(env.HOME, ".local/share/containers/podman/machine/podman.sock", ".local/share/containers/podman/machine/podman-machine-default/podman.sock"),
      ];
    default:
      return [
        "/var/run/docker.sock",
        ...inFolder(env.XDG_RUNTIME_DIR, "docker.sock"),
        ...inFolder(env.HOME, ".docker/desktop/docker.sock"),
        ...inFolder(env.XDG_RUNTIME_DIR, "podman/podman.sock"),
        rootPodman,
      ];
  }
}

// The sockets to try, the user's own choice first.
export function socketCandidates(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const own = /^(?:unix|npipe):\/\/(.+)$/.exec(env.DOCKER_HOST ?? "")?.[1];
  return [...(own ? [own] : []), ...usualSockets(env, platform)];
}

interface CallOptions { body?: unknown; timeoutMs?: number; signal?: AbortSignal }

type EngineAt = Pick<DockerEngine, "socket" | "api">;

function open({ socket, api }: EngineAt, method: string, path: string, { body, timeoutMs, signal }: CallOptions = {}): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest({
      socketPath: socket, method, path: `${api}${path}`, signal,
      headers: { Host: "docker", ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}) },
    }, resolve);
    if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error("Docker didn't answer in time.")));
    req.on("error", reject);
    req.end(payload);
  });
}

async function readAll(response: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of response) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
}

// One call that answers in full: its JSON (or null), and a DockerError with the engine's message for 4xx and 5xx.
async function call<T>(at: EngineAt, method: string, path: string, options: CallOptions = {}): Promise<T | null> {
  const response = await open(at, method, path, { timeoutMs: 30_000, ...options });
  const data = await readAll(response);
  const text = data.toString("utf8");
  const status = response.statusCode ?? 0;
  if (status >= 400) {
    const message = (() => {
      try {
        return String((JSON.parse(text) as { message?: string }).message ?? text);
      } catch {
        return text;
      }
    })();
    throw new DockerError(status, message.trim() || `Docker answered ${status}.`);
  }
  return text ? JSON.parse(text) as T : null;
}

// Docker's frames for a container's output without a terminal: a header (stream, 3 zero bytes, length) then the text.
export function demux(onText: (text: string) => void): (chunk: Buffer) => void {
  let pending: Buffer = Buffer.alloc(0);
  return (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= 8) {
      const size = pending.readUInt32BE(4);
      if (pending.length < 8 + size) return;
      onText(pending.subarray(8, 8 + size).toString("utf8"));
      pending = pending.subarray(8 + size);
    }
  };
}

// What answers on a socket. The version is the one question every engine takes without a version of the API.
export async function askEngine(socket: string): Promise<DockerEngine> {
  const version = await call<{ Version?: string; MinAPIVersion?: string; Components?: { Name: string; Version: string }[] }>({ socket, api: "" }, "GET", "/version", { timeoutMs: 3000 });
  const podman = version?.Components?.find((c) => /podman/i.test(c.Name));
  const oldest = Number(/^1\.(\d+)$/.exec(version?.MinAPIVersion ?? "")?.[1] ?? 0);
  return { socket, api: `/v1.${Math.max(wantedApi, oldest)}`, engine: podman ? "podman" : "docker", version: podman?.Version ?? version?.Version ?? "" };
}

// Why the engine on `socket` can't be used, or null when that says nothing is wrong: nobody listens there, or it is root's.
export function socketProblem(socket: string, { code, message }: Pick<NodeJS.ErrnoException, "code" | "message">, platform: NodeJS.Platform): string | null {
  if (code === "ENOENT" || code === "ECONNREFUSED") return null;
  if (code !== "EACCES" && code !== "EPERM") return `Docker at ${socket} didn't answer: ${message}`;
  if (socket === rootPodman) return null;
  return `Docker runs here (${socket}), but this user may not use it: add it to the ${platform === "win32" ? "docker-users" : "docker"} group, then sign in again.`;
}

// The engine on the first socket that answers. Null when none does, with why when one is there and can't be used.
export async function runningEngine(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<{ engine: DockerEngine | null; problem: string | null }> {
  let problem: string | null = null;
  for (const socket of socketCandidates(env, platform)) {
    // A named pipe is no file to look at first.
    if (platform !== "win32" && !(await stat(socket).then((s) => s.isSocket(), () => false))) continue;
    try {
      return { engine: await askEngine(socket), problem: null };
    } catch (e) {
      problem ??= socketProblem(socket, e as NodeJS.ErrnoException, platform);
    }
  }
  return { engine: null, problem };
}

export async function findDocker(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<{ engine: DockerEngine | null; problem: string | null }> {
  const { engine, problem } = await runningEngine(env, platform);
  return { engine, problem: engine ? null : problem ?? "Docker isn't installed or isn't running (no socket found)." };
}

// "ghcr.io/ggml-org/llama.cpp:server-vulkan-b1" -> its repository and tag.
export function splitImage(image: string): { repo: string; tag: string } {
  const at = image.lastIndexOf(":");
  return at > image.lastIndexOf("/") ? { repo: image.slice(0, at), tag: image.slice(at + 1) } : { repo: image, tag: "latest" };
}

// What a container is given and runs. `nvidia`: NVIDIA cards by nvidia-smi index (through the NVIDIA Container
// Toolkit); `devices`: device files, for the other cards.
export interface ContainerPlan {
  name: string;
  image: string;
  entrypoint?: string[];
  cmd: string[];
  env: Record<string, string>;
  labels: Record<string, string>;
  // Folders from this computer, read-only: [here, in the container].
  mounts: [string, string][];
  nvidia: number[];
  devices: string[];
  // Published on this computer's 127.0.0.1 at `port`, from `containerPort` inside; null for none.
  port: number | null;
  containerPort: number;
  // For what talks to the internet and needs nothing of this computer: no privileges and a read-only system.
  locked?: Lock;
}

// `user`: who it runs as inside. `memory`: bytes. `writable`: folders kept in memory only, with the MB each may hold. Its
// output isn't kept. `browser`: no network, and what a browser needs to shut its pages in as well: a list of system calls
// (seccomp.ts) and shared memory in bytes.
export interface Lock {
  user: string;
  memory: number;
  processes: number;
  writable: Record<string, number>;
  browser?: { calls: string; sharedMemory: number };
}

const lockBody = ({ memory, processes, writable, browser }: Lock) => ({
  CapDrop: ["ALL"],
  ReadonlyRootfs: true,
  Tmpfs: Object.fromEntries(Object.entries(writable).map(([path, mb]) => [path, `rw,noexec,nosuid,nodev,size=${mb}m,mode=1777`])),
  Memory: memory,
  MemorySwap: memory,
  PidsLimit: processes,
  LogConfig: { Type: "none", Config: {} },
  ...(browser ? { NetworkMode: "none", ShmSize: browser.sharedMemory } : {}),
});

// The engine's request body for a plan. `groups`: the host's groups owning the device files, so the container may open
// them. Podman's Docker API can't keep a rootless user's groups, so there the cards' files must be the user's to open.
export function createBody(plan: ContainerPlan, engine: DockerEngine["engine"], groups: string[]): Record<string, unknown> {
  const port = `${plan.containerPort}/tcp`;
  return {
    Image: plan.image,
    ...(plan.entrypoint ? { Entrypoint: plan.entrypoint } : {}),
    Cmd: plan.cmd,
    Env: Object.entries(plan.env).map(([key, value]) => `${key}=${value}`),
    Labels: plan.labels,
    ...(plan.locked ? { User: plan.locked.user } : {}),
    ...(plan.port !== null ? { ExposedPorts: { [port]: {} } } : {}),
    HostConfig: {
      Binds: plan.mounts.map(([here, inside]) => `${here}:${inside}:ro`),
      ...(plan.port !== null ? { PortBindings: { [port]: [{ HostIp: "127.0.0.1", HostPort: String(plan.port) }] } } : {}),
      Devices: plan.devices.map((path) => ({ PathOnHost: path, PathInContainer: path, CgroupPermissions: "rwm" })),
      ...(plan.nvidia.length ? { DeviceRequests: [{ Driver: "nvidia", DeviceIDs: plan.nvidia.map(String), Capabilities: [["gpu"]] }] } : {}),
      GroupAdd: engine === "podman" ? [] : groups,
      // With SELinux, a container may otherwise open neither the cards nor the models folder; it reads what it's given.
      SecurityOpt: ["label=disable", ...(plan.locked ? ["no-new-privileges"] : []), ...(plan.locked?.browser ? [`seccomp=${plan.locked.browser.calls}`] : [])],
      ...(plan.locked ? lockBody(plan.locked) : {}),
    },
  };
}

// The groups owning `paths` here, as numbers (what Docker takes when the names inside the image differ).
async function groupsOf(paths: string[]): Promise<string[]> {
  const gids = await Promise.all(paths.map((p) => stat(p).then((s) => String(s.gid), () => null)));
  return [...new Set(gids.filter((g): g is string => !!g && g !== "0"))];
}

export class Docker {
  constructor(readonly engine: DockerEngine) {}

  private call<T>(method: string, path: string, options?: CallOptions): Promise<T | null> {
    return call<T>(this.engine, method, path, options);
  }

  // An image that's here, with its labels, else null.
  async image(image: string): Promise<{ id: string; labels: Record<string, string> } | null> {
    try {
      const found = await this.call<{ Id: string; Config?: { Labels?: Record<string, string> | null } }>("GET", `/images/${encodeURIComponent(image)}/json`);
      return found ? { id: found.Id, labels: found.Config?.Labels ?? {} } : null;
    } catch (e) {
      if (e instanceof DockerError && e.status === 404) return null;
      throw e;
    }
  }

  async imageId(image: string): Promise<string | null> {
    return (await this.image(image))?.id ?? null;
  }

  // Downloads an image, telling the bytes done of those known so far (each layer says its size once it starts).
  async pull(image: string, onProgress: (done: number, total: number | null) => void, signal: AbortSignal): Promise<void> {
    const { repo, tag } = splitImage(image);
    const response = await open(this.engine, "POST", `/images/create?fromImage=${encodeURIComponent(repo)}&tag=${encodeURIComponent(tag)}`, { signal });
    if ((response.statusCode ?? 0) >= 400) {
      const text = (await readAll(response)).toString("utf8");
      throw new DockerError(response.statusCode ?? 0, `Docker couldn't get ${image}: ${text.trim()}`);
    }
    const layers = new Map<string, { done: number; total: number }>();
    let rest = "";
    let failed: string | null = null;
    for await (const chunk of response) {
      const lines = (rest + String(chunk)).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines.filter(Boolean)) {
        let event: { id?: string; status?: string; error?: string; progressDetail?: { current?: number; total?: number } };
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.error) failed = event.error;
        const detail = event.progressDetail;
        if (event.id && event.status === "Downloading" && detail?.total) layers.set(event.id, { done: detail.current ?? 0, total: detail.total });
        if (event.id && /^(Download complete|Pull complete|Already exists)$/.test(event.status ?? "") && layers.has(event.id))
          layers.get(event.id)!.done = layers.get(event.id)!.total;
        const sum = [...layers.values()].reduce((a, l) => ({ done: a.done + l.done, total: a.total + l.total }), { done: 0, total: 0 });
        onProgress(sum.done, sum.total || null);
      }
    }
    if (failed) throw new Error(`Docker couldn't get ${image}: ${failed}`);
    if (!(await this.imageId(image))) throw new Error(`Docker didn't keep ${image}.`);
  }

  async removeImage(image: string): Promise<void> {
    await this.call("DELETE", `/images/${encodeURIComponent(image)}`).catch((e) => {
      if (!(e instanceof DockerError && e.status === 404)) throw e;
    });
  }

  // The ids of containers with this label value, running or not.
  async containers(label: string, value: string): Promise<string[]> {
    const filters = encodeURIComponent(JSON.stringify({ label: [`${label}=${value}`] }));
    return ((await this.call<{ Id: string }[]>("GET", `/containers/json?all=1&filters=${filters}`)) ?? []).map((c) => c.Id);
  }

  // With the volumes made for it alone.
  async remove(id: string): Promise<void> {
    await this.call("DELETE", `/containers/${id}?force=1&v=1`).catch((e) => {
      if (!(e instanceof DockerError && e.status === 404)) throw e;
    });
  }

  // Makes a container from a plan, in place of one left with its name.
  private async create(plan: ContainerPlan): Promise<string> {
    const body = createBody(plan, this.engine.engine, await groupsOf(plan.devices));
    const make = () => this.call<{ Id: string }>("POST", `/containers/create?name=${encodeURIComponent(plan.name)}`, { body });
    try {
      return (await make())!.Id;
    } catch (e) {
      if (!(e instanceof DockerError && e.status === 409)) throw e;
      await this.remove(plan.name);
      return (await make())!.Id;
    }
  }

  // Waits for a container to end and gives its exit code.
  private async ended(id: string): Promise<number | null> {
    const result = await call<{ StatusCode?: number }>(this.engine, "POST", `/containers/${id}/wait`, { timeoutMs: 0 });
    return result?.StatusCode ?? null;
  }

  // What a container prints, as it comes.
  private async follow(id: string, onText: (text: string) => void, signal: AbortSignal): Promise<void> {
    const response = await open(this.engine, "GET", `/containers/${id}/logs?follow=1&stdout=1&stderr=1`, { signal });
    response.on("data", demux(onText));
    response.on("error", () => {});
  }

  // Runs a container to its end and keeps its files, as it left them, as `image`. `labels` are read once it ended.
  async bake(plan: ContainerPlan, image: string, options: { onText: (text: string) => void; labels: () => Record<string, string>; signal: AbortSignal }): Promise<void> {
    const { signal } = options;
    const id = await this.create(plan);
    const stop = () => void this.remove(id).catch(() => {});
    try {
      signal.throwIfAborted();
      signal.addEventListener("abort", stop, { once: true });
      await this.call("POST", `/containers/${id}/start`);
      let last = "";
      await this.follow(id, (text) => {
        last = (last + text).slice(-2000);
        options.onText(text);
      }, signal);
      const code = await this.ended(id);
      signal.throwIfAborted();
      if (code !== 0) throw new Error(`It ended with code ${code ?? "unknown"}: ${last.trim().split("\n").slice(-3).join(" ")}`);
      const { repo, tag } = splitImage(image);
      const changes = Object.entries(options.labels()).map(([name, value]) => `LABEL ${name}=${JSON.stringify(value)}`).join("\n");
      const asked = new URLSearchParams({ container: id, repo, tag, changes });
      await this.call("POST", `/commit?${asked}`, { body: {}, timeoutMs: commitMs });
    } finally {
      signal.removeEventListener("abort", stop);
      await this.remove(id).catch(() => {});
    }
  }

  // Starts a container from a plan; it is removed once it ends or is stopped.
  async launch(plan: ContainerPlan): Promise<Launched> {
    const id = await this.create(plan);
    try {
      await this.call("POST", `/containers/${id}/start`);
    } catch (e) {
      await this.remove(id).catch(() => {});
      throw e;
    }
    // What it printed and how it ended are kept for listeners that come later.
    const printed: string[] = [];
    const outputs: ((text: string) => void)[] = [];
    let end: { code: number | null; error?: string } | null = null;
    const exits: ((code: number | null, error?: string) => void)[] = [];
    const logs = new AbortController();
    if (!plan.locked) void this.follow(id, (text) => {
      printed.push(text);
      printed.splice(0, Math.max(0, printed.length - 200));
      outputs.forEach((listener) => listener(text));
    }, logs.signal).catch(() => {});
    const gone = this.ended(id).then((code): { code: number | null; error?: string } => ({ code }), (e: Error) => ({ code: null, error: e.message })).then(async (ended) => {
      logs.abort();
      await this.remove(id).catch(() => {});
      end = ended;
      exits.forEach((listener) => listener(ended.code, ended.error));
    });
    const pid = await this.call<{ State?: { Pid?: number } }>("GET", `/containers/${id}/json`).then((c) => c?.State?.Pid || null, () => null);
    return {
      pid,
      host: "127.0.0.1",
      port: plan.port ?? plan.containerPort,
      onOutput: (listener) => {
        printed.forEach((text) => listener(text));
        outputs.push(listener);
      },
      onExit: (listener) => {
        if (end) listener(end.code, end.error);
        else exits.push(listener);
      },
      stop: async () => {
        await this.call("POST", `/containers/${id}/stop?t=${plan.locked?.browser ? 0 : 5}`).catch(() => {});
        await gone;
      },
    };
  }

  // Runs a container to its end and gives what it printed.
  async runToEnd(plan: ContainerPlan, timeoutMs = 120_000): Promise<string> {
    const id = await this.create({ ...plan, port: null });
    try {
      await this.call("POST", `/containers/${id}/start`);
      const timer = setTimeout(() => void this.call("POST", `/containers/${id}/kill`).catch(() => {}), timeoutMs);
      await this.ended(id).finally(() => clearTimeout(timer));
      const response = await open(this.engine, "GET", `/containers/${id}/logs?stdout=1&stderr=1`);
      let text = "";
      demux((part) => (text += part))(await readAll(response));
      return text;
    } finally {
      await this.remove(id).catch(() => {});
    }
  }
}
