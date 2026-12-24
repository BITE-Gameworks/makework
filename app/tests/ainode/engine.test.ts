import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DockerEngine } from "../../src/ainode/docker";

// Engines that run on this computer already would be found first.
const running = vi.hoisted(() => ({ engine: null as DockerEngine | null, problem: null as string | null }));
vi.mock("../../src/ainode/docker", async (original) => ({ ...await original<object>(), runningEngine: async () => ({ ...running }) }));

import { Engines } from "../../src/ainode/engine";

const id = "com.makework.app";
const exampleEngine: DockerEngine = { socket: "/run/docker.sock", api: "/v1.41", engine: "docker", version: "29" };
const answers = (version: object) => `import("node:http").then(({ createServer }) => createServer((q, r) => r.end(${JSON.stringify(JSON.stringify(version))}))`;

// Stand-ins for the programs on this computer. Podman's service answers its version on the socket it is told; one
// `docker system dial-stdio` answers one request over its input and output.
const programs = {
  podman: `require("node:fs").appendFileSync(process.env.LOG, process.pid + "\\n");
    ${answers({ Version: "5.0.0", Components: [{ Name: "Podman Engine", Version: "6.2.1" }] })}.listen(process.argv.at(-1).slice("unix://".length)));`,
  brokenPodman: `console.error('time="2026-12-24" level=warning msg="not a shared mount"\\nError: no subuid ranges found\\n'); process.exit(125);`,
  docker: `const body = ${JSON.stringify(JSON.stringify({ Version: "29.10.2", MinAPIVersion: "1.40" }))};
    process.stdin.once("data", () => process.stdout.end("HTTP/1.1 200 OK\\r\\nContent-Length: " + body.length + "\\r\\nConnection: close\\r\\n\\r\\n" + body));`,
  dockerOff: `console.error("Cannot connect to the Docker daemon. Is the docker daemon running?"); process.exit(1);`,
  // Runs what it is given with the programs outside the sandbox.
  spawn: `const { spawn } = require("node:child_process"); const args = process.argv.slice(2);
    while (args[0].startsWith("--")) args.shift();
    const child = spawn(args[0], args.slice(1), { stdio: "inherit", env: { ...process.env, PATH: process.env.OUTSIDE } });
    process.on("SIGTERM", () => child.kill()); child.on("exit", (code) => process.exit(code ?? 1));`,
  refusedSpawn: `console.error("Portal call failed: org.freedesktop.DBus.Error.ServiceUnknown"); process.exit(1);`,
};

let dir = "";
const made: Engines[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mw-engine-"));
  Object.assign(running, { engine: null, problem: null });
});
afterEach(async () => {
  await Promise.all(made.splice(0).map((e) => e.close()));
  await rm(dir, { recursive: true, force: true });
});

// A folder of programs with a shell and what its scripts need, and nothing else of this computer.
async function folderOf(name: string, has: Partial<Record<"podman" | "docker" | "flatpak-spawn", string>>): Promise<string> {
  const folder = join(dir, name);
  await mkdir(folder);
  for (const tool of ["sh", "cat"]) await symlink(await realpath(`/bin/${tool}`), join(folder, tool));
  for (const [program, code] of Object.entries(has)) {
    await writeFile(join(folder, program), `#!${process.execPath}\n${code}\n`);
    await chmod(join(folder, program), 0o755);
  }
  return folder;
}

const pidsOf = async () => (await readFile(join(dir, "log"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number);
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const leftovers = async (folder = dir) => (await readdir(folder)).filter((name) => name.startsWith("makework-"));

async function enginesWith(has: Parameters<typeof folderOf>[1], platform: NodeJS.Platform = "linux") {
  const engines = new Engines({ platform, env: { PATH: await folderOf("bin", has), XDG_RUNTIME_DIR: dir, LOG: join(dir, "log") } });
  made.push(engines);
  return engines;
}

describe.skipIf(process.platform === "win32")("an engine for containers", () => {
  it("is the one that runs already", async () => {
    running.engine = exampleEngine;
    const engines = await enginesWith({ podman: programs.podman });
    expect(await engines.find(true)).toEqual({ engine: exampleEngine, problem: null, get: [], command: null, asks: false });
    expect(await pidsOf()).toEqual([]);
  });

  it("is Podman, whose service is started when asked for, once, and stopped again", async () => {
    const engines = await enginesWith({ podman: programs.podman });
    // Only looked at, nothing is started, and nothing is wrong.
    expect(await engines.find()).toMatchObject({ engine: null, problem: null });
    expect(await pidsOf()).toEqual([]);
    const [first, second] = await Promise.all([engines.find(true), engines.find(true)]);
    expect(first.engine).toMatchObject({ engine: "podman", version: "6.2.1" });
    expect(second.engine).toEqual(first.engine);
    const [pid, ...more] = await pidsOf();
    expect(more).toEqual([]);
    expect(alive(pid)).toBe(true);
    await engines.close();
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
    expect(await leftovers()).toEqual([]);
    expect(existsSync(first.engine!.socket)).toBe(false);
  });

  it("comes back after Podman's service died", async () => {
    const engines = await enginesWith({ podman: programs.podman });
    await engines.find(true);
    process.kill((await pidsOf())[0]);
    await vi.waitFor(async () => expect(alive((await pidsOf())[0])).toBe(false));
    expect((await engines.find(true)).engine?.engine).toBe("podman");
    expect(await pidsOf()).toHaveLength(2);
  });

  it("is missing with what to install, or why it didn't start", async () => {
    expect(await (await enginesWith({})).find()).toMatchObject({ engine: null, problem: expect.stringContaining("Podman or Docker"), get: [{ name: "Podman" }] });
    expect(await made[0].find(true)).toMatchObject({ engine: null, problem: expect.stringContaining("Podman or Docker"), get: [{ name: "Podman" }] });
    const broken = new Engines({ platform: "linux", env: { PATH: await folderOf("broken", { podman: programs.brokenPodman }), XDG_RUNTIME_DIR: dir } });
    expect((await broken.find(true)).problem).toBe("Podman's service didn't start: no subuid ranges found");
    expect(await leftovers()).toEqual([]);
    running.problem = "Docker runs here, but this user may not use it.";
    expect(await made[0].find(true)).toMatchObject({ problem: running.problem, get: [{ name: "Podman" }] });
  });

  it.each(["win32", "darwin"] as const)("comes with Docker Desktop or Podman Desktop on %s, which the person starts", async (platform) => {
    const engines = await enginesWith({ podman: programs.podman }, platform);
    expect(await engines.find(true)).toMatchObject({ engine: null, problem: expect.stringContaining("Docker Desktop or Podman Desktop"), get: [{ name: "Docker Desktop" }, { name: "Podman Desktop" }] });
    expect(await pidsOf()).toEqual([]);
    running.engine = exampleEngine;
    expect((await engines.find()).engine).toEqual(exampleEngine);
  });
});

describe.skipIf(process.platform === "win32")("an engine outside a Flatpak's sandbox", () => {
  // `outside`: the programs on the computer around it.
  async function inFlatpak(outside: Parameters<typeof folderOf>[1], { spawn = programs.spawn, allowed = true } = {}) {
    const shared = join(dir, "app", id);
    await mkdir(shared, { recursive: true });
    const engines = new Engines({
      platform: "linux",
      env: {
        PATH: await folderOf("bin", { "flatpak-spawn": spawn }), OUTSIDE: await folderOf("outside", outside), XDG_RUNTIME_DIR: dir, FLATPAK_ID: id, LOG: join(dir, "log"),
        ...(allowed ? { MAKEWORK_OUTSIDE: "1" } : {}),
      },
    });
    made.push(engines);
    return { engines, shared };
  }

  it("isn't touched until the person allows it, nor once they take that back", async () => {
    const { engines } = await inFlatpak({ podman: programs.podman }, { allowed: false });
    expect(await engines.find(true)).toMatchObject({ engine: null, problem: null, asks: true });
    expect(await pidsOf()).toEqual([]);
    await engines.allowOutside(true);
    expect((await engines.find(true)).engine?.engine).toBe("podman");
    const [pid] = await pidsOf();
    await engines.allowOutside(false);
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
    expect(await engines.find(true)).toMatchObject({ engine: null, asks: true });
  });

  it("is Podman, over a socket that both sides see", async () => {
    const { engines, shared } = await inFlatpak({ podman: programs.podman, docker: programs.docker });
    const { engine } = await engines.find(true);
    expect(engine?.engine).toBe("podman");
    expect(engine!.socket.startsWith(shared)).toBe(true);
    await engines.close();
    expect(await leftovers(shared)).toEqual([]);
  });

  it("is Docker without Podman, a connection at a time", async () => {
    const { engines, shared } = await inFlatpak({ docker: programs.docker });
    expect((await engines.find(true)).engine).toMatchObject({ engine: "docker", version: "29.10.2", api: "/v1.41" });
    expect((await engines.find(true)).engine).toMatchObject({ engine: "docker" });
    await engines.close();
    expect(await leftovers(shared)).toEqual([]);
  });

  it("is missing with why: nothing there, Docker off, or a Flatpak that may not run programs", async () => {
    const nothing = await inFlatpak({});
    expect(await nothing.engines.find(true)).toMatchObject({ engine: null, problem: expect.stringContaining("Podman or Docker"), get: [{ name: "Podman" }], command: null });
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir);
    const off = await inFlatpak({ docker: programs.dockerOff });
    expect((await off.engines.find(true)).problem).toContain("Is the docker daemon running?");
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir);
    const refused = await inFlatpak({ podman: programs.podman }, { spawn: programs.refusedSpawn });
    expect(await refused.engines.find(true)).toMatchObject({
      engine: null, problem: expect.stringContaining("outside its sandbox"), get: [], command: `flatpak override --user --talk-name=org.freedesktop.Flatpak ${id}`,
    });
  });
});
