import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { demux, Docker, findDocker, socketCandidates, type ContainerPlan } from "../../src/ainode/docker";

// A frame of a container's output as Docker sends it.
const frame = (text: string, stream = 1) => {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
};

interface FakeContainer { id: string; name: string; body: { Labels: Record<string, string>; Cmd: string[] }; ended: () => void; done: Promise<void> }

// Docker's Engine API, as much of it as the AI Node uses, on a socket in a temporary folder.
function fakeEngine(socket: string) {
  const containers = new Map<string, FakeContainer>();
  const images = new Set<string>();
  const removed: string[] = [];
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
    const path = url.pathname.replace(/^\/v1\.41/, "");
    const method = request.method;
    const container = /^\/containers\/([^/]+)(?:\/(\w+))?$/.exec(path);
    if (path === "/version") return json(response, 200, { Version: "5.0.0", Components: [{ Name: "Podman Engine", Version: "6.2.1" }] });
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
      // Containers that only list cards end on their own.
      if (body.Cmd.includes("--list-devices")) setTimeout(ended, 20);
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
        return json(response, 200, { StatusCode: 0 });
      }
      if (action === "logs") {
        response.writeHead(200, { "Content-Type": "application/vnd.docker.raw-stream" });
        if (found.body.Cmd.includes("--list-devices")) return response.end(Buffer.concat([frame("Available devices:\n"), frame("  Vulkan0: Card (8192 MiB, 6000 MiB free)\n", 2)]));
        response.write(frame("server is listening\n"));
        if (url.searchParams.get("follow") !== "1") return response.end();
        await found.done;
        return response.end();
      }
    }
    json(response, 404, { message: `no route ${method} ${path}` });
  })());
  return {
    containers, removed,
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

  it("finds the engine on the user's socket first, and tells Podman from Docker", async () => {
    expect(socketCandidates({ DOCKER_HOST: "unix:///own.sock", XDG_RUNTIME_DIR: "/run/user/1" })).toEqual([
      "/own.sock", "/var/run/docker.sock", "/run/user/1/docker.sock", "/run/user/1/podman/podman.sock", "/run/podman/podman.sock",
    ]);
    expect(docker.engine).toEqual({ socket: join(dir, "docker.sock"), engine: "podman", version: "6.2.1" });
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
