import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { demux, Docker, findDocker, runningEngine, socketCandidates, socketProblem, type ContainerPlan } from "../../src/ainode/docker";

// A frame of a container's output as Docker sends it.
const frame = (text: string, stream = 1) => {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
};

interface FakeContainer { id: string; name: string; body: { Labels: Record<string, string>; Cmd: string[] }; ended: () => void; done: Promise<void> }

// Docker's Engine API, as much of it as the AI Node uses, on a socket in a temporary folder. `oldest`: the oldest version of
// the API it still takes.
function fakeEngine(socket: string, oldest = 24) {
  const containers = new Map<string, FakeContainer>();
  const images = new Set<string>();
  const removed: string[] = [];
  const kept: { container: string; image: string; changes: string }[] = [];
  let next = 1;
  const read = async (request: IncomingMessage) => {
    const parts: Buffer[] = [];
    for await (const chunk of request) parts.push(chunk as Buffer);
    return parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : null;
  };
  const json = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const server: Server = createServer((request, response) => void (async () => {
    const url = new URL(request.url!, "http://docker");
    const [, asked, path] = /^(?:\/v1\.(\d+))?(\/.*)$/.exec(url.pathname)!;
    const method = request.method;
    if (asked && Number(asked) < oldest) return json(response, 400, { message: `client version 1.${asked} is too old. Minimum supported API version is 1.${oldest}` });
    const container = /^\/containers\/([^/]+)(?:\/(\w+))?$/.exec(path);
    if (path === "/version") return json(response, 200, { Version: "5.0.0", MinAPIVersion: `1.${oldest}`, Components: [{ Name: "Podman Engine", Version: "6.2.1" }] });
    if (path === "/images/create" && method === "POST") {
      const image = `${url.searchParams.get("fromImage")}:${url.searchParams.get("tag")}`;
      response.writeHead(200, { "Content-Type": "application/json" });
      const events = [
        { status: "Pulling from x", id: image },
        { status: "Downloading", id: "l1", progressDetail: { current: 50, total: 100 } },
        { status: "Downloading", id: "l2", progressDetail: { current: 0, total: 300 } },
        { status: "Download complete", id: "l1" },
        { status: "Pull complete", id: "l2" },
      ];
      // A line split over two writes, as engines send them.
      const text = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
      response.write(text.slice(0, 40));
      images.add(image);
      return response.end(text.slice(40));
    }
    if (path === "/commit" && method === "POST") {
      const asked = (name: string) => url.searchParams.get(name) ?? "";
      kept.push({ container: asked("container"), image: `${asked("repo")}:${asked("tag")}`, changes: asked("changes") });
      images.add(`${asked("repo")}:${asked("tag")}`);
      return json(response, 201, { Id: "sha256:kept" });
    }
    const image = /^\/images\/(.+)\/json$/.exec(path);
    if (image) return images.has(decodeURIComponent(image[1])) ? json(response, 200, { Id: "sha256:abc" }) : json(response, 404, { message: "no such image" });
    if (path === "/containers/create" && method === "POST") {
      const name = url.searchParams.get("name")!;
      const body = await read(request);
      if ([...containers.values()].some((c) => c.name === name)) return json(response, 409, { message: `name ${name} is in use` });
      const id = `c${next++}`;
      let ended = () => {};
      const done = new Promise<void>((resolve) => (ended = resolve));
      containers.set(id, { id, name, body, ended, done });
      // Containers that only list cards or install something end on their own.
      if (body.Cmd.some((part: string) => /^(--list-devices|install|break)$/.test(part))) setTimeout(ended, 20);
      return json(response, 201, { Id: id });
    }
    if (path === "/containers/json") {
      const [label] = JSON.parse(url.searchParams.get("filters")!).label as string[];
      const [key, value] = label.split("=");
      return json(response, 200, [...containers.values()].filter((c) => c.body.Labels[key] === value).map((c) => ({ Id: c.id })));
    }
    if (container) {
      const found = containers.get(container[1]) ?? [...containers.values()].find((c) => c.name === container[1]);
      if (!found) return json(response, 404, { message: "no such container" });
      const action = container[2];
      if (!action && method === "DELETE") {
        containers.delete(found.id);
        removed.push(found.id);
        found.ended();
        response.writeHead(204);
        return response.end();
      }
      if (action === "start" || action === "stop" || action === "kill") {
        if (action !== "start") found.ended();
        response.writeHead(204);
        return response.end();
      }
      if (action === "wait") {
        await found.done;
        return json(response, 200, { StatusCode: found.body.Cmd.includes("break") ? 100 : 0 });
      }
      if (action === "logs") {
        response.writeHead(200, { "Content-Type": "application/vnd.docker.raw-stream" });
        if (found.body.Cmd.includes("--list-devices")) return response.end(Buffer.concat([frame("Available devices:\n"), frame("  Vulkan0: Card (8192 MiB, 6000 MiB free)\n", 2)]));
        response.write(frame(found.body.Cmd.includes("break") ? "E: Unable to locate package\n" : "server is listening\n"));
        if (url.searchParams.get("follow") !== "1") return response.end();
        await found.done;
        return response.end();
      }
    }
    json(response, 404, { message: `no route ${method} ${path}` });
  })());
  return {
    containers, removed, kept,
    listen: () => new Promise<void>((resolve) => server.listen(socket, resolve)),
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

const plan = (name: string, cmd: string[], port: number | null = 41000): ContainerPlan => ({
  name, image: "llama:server", cmd, env: {}, labels: { "makework.ai-node": "abc" }, mounts: [["/srv/models", "/models"]],
  nvidia: [], devices: [], port, containerPort: 8080,
});

describe("Docker", () => {
  let dir: string;
  let engine: ReturnType<typeof fakeEngine>;
  let docker: Docker;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "mw-docker-"));
    engine = fakeEngine(join(dir, "docker.sock"));
    await engine.listen();
    const found = await findDocker({ DOCKER_HOST: `unix://${join(dir, "docker.sock")}` });
    docker = new Docker(found.engine!);
  });
  afterEach(async () => {
    await engine.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("says why an engine can't be used, but not for one that is off or the system's Podman", () => {
    const denied = { code: "EACCES", message: "connect EACCES" };
    expect(socketProblem("/var/run/docker.sock", denied, "linux")).toContain("add it to the docker group");
    expect(socketProblem("/run/podman/podman.sock", denied, "linux")).toBeNull();
    expect(socketProblem("/var/run/docker.sock", { code: "ECONNREFUSED", message: "" }, "linux")).toBeNull();
    expect(socketProblem("/var/run/docker.sock", { code: "ECONNRESET", message: "reset" }, "linux")).toContain("didn't answer: reset");
  });

  it("finds the engine on the user's socket first, and tells Podman from Docker", async () => {
    expect(socketCandidates({ DOCKER_HOST: "unix:///own.sock", XDG_RUNTIME_DIR: "/run/user/1", HOME: "/home/me" }, "linux")).toEqual([
      "/own.sock", "/var/run/docker.sock", "/run/user/1/docker.sock", "/home/me/.docker/desktop/docker.sock", "/run/user/1/podman/podman.sock", "/run/podman/podman.sock",
    ]);
    expect(docker.engine).toEqual({ socket: join(dir, "docker.sock"), api: "/v1.41", engine: "podman", version: "6.2.1" });
  });

  it("knows where Docker Desktop and Podman Desktop answer on Windows and macOS", async () => {
    expect(socketCandidates({ DOCKER_HOST: "npipe:////./pipe/own" }, "win32")).toEqual(["//./pipe/own", "//./pipe/docker_engine", "//./pipe/podman-machine-default"]);
    const onMac = socketCandidates({ HOME: "/Users/me", TMPDIR: "/var/folders/x/T/" }, "darwin");
    expect(onMac).toEqual(expect.arrayContaining(["/var/run/docker.sock", "/Users/me/.docker/run/docker.sock", "/var/folders/x/T/podman/podman-machine-default-api.sock"]));
    // Windows has no file to look at for a pipe: it is asked right away.
    expect((await runningEngine({ DOCKER_HOST: `npipe://${join(dir, "docker.sock")}` }, "win32")).engine?.engine).toBe("podman");
  });

  it("asks an engine that gave up older versions of its API by one it takes", async () => {
    const newer = fakeEngine(join(dir, "newer.sock"), 44);
    await newer.listen();
    try {
      const { engine: found } = await runningEngine({ DOCKER_HOST: `unix://${join(dir, "newer.sock")}` }, "linux");
      expect(found?.api).toBe("/v1.44");
      expect(await new Docker(found!).containers("makework.ai-node", "abc")).toEqual([]);
    } finally {
      await newer.close();
    }
  });

  it.skipIf(process.getuid?.() === 0)("says when this user may not use the engine", async () => {
    const closed = fakeEngine(join(dir, "closed.sock"));
    await closed.listen();
    await chmod(join(dir, "closed.sock"), 0);
    const { engine: found, problem } = await runningEngine({ DOCKER_HOST: `npipe://${join(dir, "closed.sock")}` }, "win32").finally(() => closed.close());
    expect(found).toBeNull();
    expect(problem).toContain("docker-users group");
  });

  it("pulls an image, telling the bytes of the layers known so far", async () => {
    const progress: [number, number | null][] = [];
    await docker.pull("ghcr.io/x/llama:server-b1", (done, total) => progress.push([done, total]), new AbortController().signal);
    expect(progress).toContainEqual([50, 100]);
    expect(progress.at(-1)).toEqual([400, 400]);
    expect(await docker.imageId("ghcr.io/x/llama:server-b1")).toBe("sha256:abc");
    expect(await docker.imageId("ghcr.io/x/llama:other")).toBeNull();
  });

  it("runs a container to its end and gives what it printed", async () => {
    const listed = await docker.runToEnd(plan("cards", ["--list-devices"]));
    expect(listed).toBe("Available devices:\n  Vulkan0: Card (8192 MiB, 6000 MiB free)\n");
    expect(engine.containers.size).toBe(0);
  });

  it("serves from a container until stopped, then removes it", async () => {
    const server = await docker.launch(plan("m", ["-m", "/models/a.gguf"]));
    expect([server.host, server.port]).toEqual(["127.0.0.1", 41000]);
    const printed: string[] = [];
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Output printed before a listener came is given to it.
    server.onOutput((text) => printed.push(text));
    expect(printed).toEqual(["server is listening\n"]);
    const exited = new Promise<number | null>((resolve) => server.onExit((code) => resolve(code)));
    expect(await docker.containers("makework.ai-node", "abc")).toEqual(["c1"]);
    await server.stop();
    expect(await exited).toBe(0);
    expect(engine.removed).toEqual(["c1"]);
    expect(await docker.containers("makework.ai-node", "abc")).toEqual([]);
  });

  it("keeps what an installation leaves as an image", async () => {
    let printed = "";
    const options = { onText: (text: string) => void (printed += text), labels: () => ({ version: `1"${printed.length > 0}` }), signal: new AbortController().signal };
    await docker.bake(plan("install", ["install"], null), "localhost/made:latest", options);
    expect(printed).toBe("server is listening\n");
    expect(engine.kept).toEqual([{ container: "c1", image: "localhost/made:latest", changes: 'LABEL version="1\\"true"' }]);
    expect(engine.containers.size).toBe(0);
    await expect(docker.bake(plan("install", ["break"], null), "localhost/made:latest", options)).rejects.toThrow("code 100: E: Unable to locate package");
    expect(engine.kept).toHaveLength(1);
    expect(engine.containers.size).toBe(0);
  });

  it("stops an installation on request", async () => {
    const stop = new AbortController();
    const baking = docker.bake(plan("install", ["wait"], null), "localhost/made:latest", { onText: () => {}, labels: () => ({}), signal: stop.signal });
    await vi.waitFor(() => expect(engine.containers.size).toBe(1));
    stop.abort();
    await expect(baking).rejects.toThrow();
    expect(engine.kept).toEqual([]);
    expect(engine.containers.size).toBe(0);
  });

  it("replaces a container left with the same name", async () => {
    const first = await docker.launch(plan("m", ["-m", "/models/a.gguf"]));
    const second = await docker.launch(plan("m", ["-m", "/models/a.gguf"]));
    expect(engine.removed).toContain("c1");
    expect([...engine.containers.keys()]).toEqual(["c2"]);
    await Promise.all([first.stop(), second.stop()]);
  });
});

describe("container output", () => {
  it("reads frames split anywhere", () => {
    const out: string[] = [];
    const feed = demux((text) => out.push(text));
    const both = Buffer.concat([frame("one\n"), frame("two\n", 2)]);
    feed(both.subarray(0, 5));
    feed(both.subarray(5, 14));
    feed(both.subarray(14));
    expect(out).toEqual(["one\n", "two\n"]);
  });
});
