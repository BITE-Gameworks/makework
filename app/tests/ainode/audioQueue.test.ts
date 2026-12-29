import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiNodeAudio } from "../../src/ainode/audio";
import type { AiNodeConfig } from "../../src/ainode/config";
import type { Hardware } from "../../src/ainode/hardware";
import { launchProcess } from "../../src/ainode/runtime";

// Stands in for audiocpp_server: ignores the normal stop signal and hang-ups, and "stuck" prompts never end.
const program = `#!${process.execPath}
if (process.argv.includes("--list-devices")) { console.log("{}"); process.exit(0); }
process.on("SIGTERM", () => {});
const { port } = JSON.parse(require("fs").readFileSync(process.argv[process.argv.indexOf("--config") + 1], "utf8"));
require("http").createServer((request, response) => {
  if (request.url === "/health") return response.end("{}");
  let body = "";
  request.on("data", (part) => (body += part)).on("end", () => {
    if (!body.includes("stuck")) response.end(JSON.stringify({ audio: Buffer.from(String(process.pid)).toString("base64") }));
  });
}).listen(port, "127.0.0.1");
`;
const id = "moss-soundeffect-v2-q8";
let dir: string;
let audio: AiNodeAudio;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mw-sounds-"));
  const server = join(dir, "server.cjs");
  await writeFile(server, program);
  await chmod(server, 0o755);
  const config = { audio: [id], audiocpp: { build: "v1", backend: "vulkan", server } } as unknown as AiNodeConfig;
  audio = new AiNodeAudio({
    dir, models: dir, settings: () => config, change: async (edit) => edit(config), hardware: async () => ({ gpus: [] }) as unknown as Hardware,
    makeRoom: async () => {}, track() {}, untrack() {}, tracked: () => false,
  });
});
afterEach(async () => {
  await audio.close();
  await rm(dir, { recursive: true, force: true });
});

const make = (prompt: string, signal = new AbortController().signal, stages: string[] = []) =>
  audio.make(id, { action: "make", prompt }, signal, ({ stage }) => void stages.push(stage));

it.skipIf(process.platform === "win32")("goes on with the next sound when one that doesn't end is stopped", async () => {
  const stop = new AbortController();
  const stages: string[] = [];
  const stuck = make("stuck", stop.signal, stages);
  await vi.waitFor(() => expect(stages).toContain("making"), 5000);
  const old = audio.server()!.pid!;
  const next = make("rain");
  const since = Date.now();
  stop.abort();
  await expect(stuck).rejects.toThrow("Stopped.");
  expect(Date.now() - since).toBeLessThan(1000);
  const [made] = await next;
  expect(Number(String(made!.data))).not.toBe(old);
  expect(alive(old)).toBe(false);
}, 20_000);

it.skipIf(process.platform === "win32")("ends a sound being made when its model is stopped, and is gone by then", async () => {
  const stages: string[] = [];
  const stuck = make("stuck", undefined, stages);
  const ended = expect(stuck).rejects.toThrow("Stopped.");
  await vi.waitFor(() => expect(stages).toContain("making"), 5000);
  const { pid } = audio.server()!;
  await audio.stop();
  await ended;
  expect(alive(pid!)).toBe(false);
  expect(audio.busy).toBe(false);
}, 20_000);

it("lets a waiting sound go at once", async () => {
  const stages: string[] = [];
  const stuck = make("stuck", undefined, stages);
  stuck.catch(() => {});
  await vi.waitFor(() => expect(stages).toContain("making"), 5000);
  const stop = new AbortController();
  const waiting = make("rain", stop.signal);
  stop.abort();
  await expect(waiting).rejects.toThrow("Stopped.");
}, 20_000);

it.skipIf(process.platform === "win32")("ends a program by force when it doesn't stop by itself", async () => {
  const run = launchProcess(process.execPath, ["-e", "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)"], 1, { endMs: 200 });
  await new Promise<void>((up) => run.onOutput(() => up()));
  await run.stop();
  expect(alive(run.pid!)).toBe(false);
});
