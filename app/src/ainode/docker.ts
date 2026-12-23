// Docker's Engine API over its socket (docs/ai.md, Docker), for the AI Node's containers: no `docker` program and no
// package. Podman answers the same API on its own socket. Only what the AI Node needs: finding the engine, pulling and
// removing images, and running containers it labels as its own.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Launched } from "./runtime";

// The oldest API with everything used here (device requests for NVIDIA cards); Podman answers it too.
const api = "/v1.41";

export interface DockerEngine { socket: string; engine: "docker" | "podman"; version: string }

export class DockerError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// The sockets to try, the user's own choice first.
export function socketCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const own = env.DOCKER_HOST?.startsWith("unix://") ? [env.DOCKER_HOST.slice("unix://".length)] : [];
  const runtimeDir = env.XDG_RUNTIME_DIR;
  return [...own, "/var/run/docker.sock", ...(runtimeDir ? [join(runtimeDir, "docker.sock"), join(runtimeDir, "podman", "podman.sock")] : []),
    "/run/podman/podman.sock"];
}

interface CallOptions { body?: unknown; timeoutMs?: number; signal?: AbortSignal }

function open(socket: string, method: string, path: string, { body, timeoutMs, signal }: CallOptions = {}): Promise<IncomingMessage> {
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
async function call<T>(socket: string, method: string, path: string, options: CallOptions = {}): Promise<T | null> {
  const response = await open(socket, method, path, { timeoutMs: 30_000, ...options });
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

// The engine on the first socket that answers. Null with why when none does.
export async function findDocker(env: NodeJS.ProcessEnv = process.env): Promise<{ engine: DockerEngine | null; problem: string | null }> {
  let problem: string | null = null;
  for (const socket of socketCandidates(env)) {
    if (!(await stat(socket).then((s) => s.isSocket(), () => false))) continue;
    try {
      const version = await call<{ Version?: string; Components?: { Name: string; Version: string }[] }>(socket, "GET", "/version", { timeoutMs: 3000 });
      const podman = version?.Components?.find((c) => /podman/i.test(c.Name));
      return { engine: { socket, engine: podman ? "podman" : "docker", version: podman?.Version ?? version?.Version ?? "" }, problem: null };
    } catch (e) {
      const denied = (e as NodeJS.ErrnoException).code === "EACCES";
      problem ??= denied ? `Docker runs here (${socket}), but this user may not use it: add it to the docker group, then sign in again.`
        : `Docker at ${socket} didn't answer: ${(e as Error).message}`;
    }
  }
  return { engine: null, problem: problem ?? "Docker isn't installed or isn't running (no socket found)." };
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
}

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
    ...(plan.port !== null ? { ExposedPorts: { [port]: {} } } : {}),
    HostConfig: {
      Binds: plan.mounts.map(([here, inside]) => `${here}:${inside}:ro`),
      ...(plan.port !== null ? { PortBindings: { [port]: [{ HostIp: "127.0.0.1", HostPort: String(plan.port) }] } } : {}),
      Devices: plan.devices.map((path) => ({ PathOnHost: path, PathInContainer: path, CgroupPermissions: "rwm" })),
      ...(plan.nvidia.length ? { DeviceRequests: [{ Driver: "nvidia", DeviceIDs: plan.nvidia.map(String), Capabilities: [["gpu"]] }] } : {}),
      GroupAdd: engine === "podman" ? [] : groups,
      // With SELinux, a container may otherwise open neither the cards nor the models folder; it reads what it's given.
      SecurityOpt: ["label=disable"],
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
    return call<T>(this.engine.socket, method, path, options);
  }

  // The image's id when it's here, else null.
  async imageId(image: string): Promise<string | null> {
    try {
      return (await this.call<{ Id: string }>("GET", `/images/${encodeURIComponent(image)}/json`))?.Id ?? null;
    } catch (e) {
      if (e instanceof DockerError && e.status === 404) return null;
      throw e;
    }
  }

  // Downloads an image, telling the bytes done of those known so far (each layer says its size once it starts).
  async pull(image: string, onProgress: (done: number, total: number | null) => void, signal: AbortSignal): Promise<void> {
    const { repo, tag } = splitImage(image);
    const response = await open(this.engine.socket, "POST", `/images/create?fromImage=${encodeURIComponent(repo)}&tag=${encodeURIComponent(tag)}`, { signal });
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

  async remove(id: string): Promise<void> {
    await this.call("DELETE", `/containers/${id}?force=1`).catch((e) => {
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
    const result = await call<{ StatusCode?: number }>(this.engine.socket, "POST", `/containers/${id}/wait`, { timeoutMs: 0 });
    return result?.StatusCode ?? null;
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
    void open(this.engine.socket, "GET", `/containers/${id}/logs?follow=1&stdout=1&stderr=1`, { signal: logs.signal }).then((response) => {
      response.on("data", demux((text) => {
        printed.push(text);
        printed.splice(0, Math.max(0, printed.length - 200));
        outputs.forEach((listener) => listener(text));
      }));
      response.on("error", () => {});
    }, () => {});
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
        await this.call("POST", `/containers/${id}/stop?t=5`).catch(() => {});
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
      const response = await open(this.engine.socket, "GET", `/containers/${id}/logs?stdout=1&stderr=1`);
      let text = "";
      demux((part) => (text += part))(await readAll(response));
      return text;
    } finally {
      await this.remove(id).catch(() => {});
    }
  }
}
