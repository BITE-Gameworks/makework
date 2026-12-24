import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSearchHost, type SearchHostStatus } from "../../electron/searchHost.js";

const sear = "makework.sear";
const ready = { state: "ready", address: "http://127.0.0.1:5000", version: "2026.12.1" };

// Stands in for the AI Node's program with its `search` command: tells what the file `says` in its folder lists, each `after`
// so many ms, notes how it is started and what it hears, and leaves when asked.
const program = `import { appendFileSync, readFileSync } from "node:fs";
  import { join } from "node:path";
  const args = process.argv.slice(2);
  const dir = args[args.indexOf("--data") + 1];
  const note = (text) => appendFileSync(join(dir, "log"), text + "\\n");
  note([args.filter((a) => a !== dir).join(" "), ...(process.env.MAKEWORK_OUTSIDE ? ["outside"] : [])].join(" "));
  if (args.includes("--remove")) {
    if (readFileSync(join(dir, "says"), "utf8").includes("in use")) { console.error("Error: Another program uses it."); process.exit(1); }
    process.exit(0);
  }
  console.log("Web search started.");
  for (const { after = 0, ...status } of JSON.parse(readFileSync(join(dir, "says"), "utf8"))) setTimeout(() => process.send(status), after);
  process.on("message", (m) => (m === "stop" ? process.exit(0) : (note(JSON.stringify(m)), m.then && process.send(m.then))));
  setInterval(() => {}, 1000);`;

type Host = ReturnType<typeof createSearchHost>;
let dir = "";
let script = "";
const hosts: Host[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "search-host-"));
  script = join(dir, "fake.mjs");
  await writeFile(script, program);
  await says(ready);
});
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((h) => h.stop()));
  await rm(dir, { recursive: true, force: true });
});

const says = (...statuses: object[]) => writeFile(join(dir, "says"), JSON.stringify(statuses));
const log = async () => (await readFile(join(dir, "log"), "utf8").catch(() => "")).split("\n").filter(Boolean);

function hostOf({ answer = true, ...options }: { answer?: boolean; sandboxed?: boolean; unusedMs?: number; lookMs?: number; waitMs?: number } = {}) {
  const asked: string[] = [];
  const heard: SearchHostStatus[] = [];
  const heardAt: number[] = [];
  const host = createSearchHost({
    dir, script, sandboxed: false, onChange: (status) => void (heard.push(status), heardAt.push(Date.now())),
    ask: async (_event, { message }) => (asked.push(message), answer), ...options,
  });
  hosts.push(host);
  return { host, asked, heard, heardAt };
}
const isReady = (host: Host) => vi.waitFor(async () => expect((await host.status()).state).toBe("ready"));

describe("web search on this computer", () => {
  it("does nothing until a plugin turns it on, then starts and tells how far it is", async () => {
    const { host, asked, heard } = hostOf();
    expect(await host.status()).toMatchObject({ on: [], kept: [], state: "resting", address: null });
    await expect(host.start(sear)).rejects.toThrow("is off");
    await expect(host.address(sear)).rejects.toThrow("is off");
    expect(await log()).toEqual([]);
    expect((await host.setOn({}, sear, "Sear", true)).on).toEqual([sear]);
    await isReady(host);
    expect(await host.status()).toMatchObject({ on: [sear], kept: [sear], address: ready.address, version: ready.version, error: null });
    expect(heard.at(-1)).toEqual(await host.status());
    expect(asked).toEqual([]);
    expect(await log()).toEqual(["search --data"]);
  });

  it("is still on after a restart of the app, and starts with the next search", async () => {
    const first = hostOf().host;
    await first.setOn({}, sear, "Sear", true);
    await isReady(first);
    await first.stop();
    const { host } = hostOf();
    expect(await host.status()).toMatchObject({ on: [sear], kept: [sear], state: "resting" });
    expect(await Promise.all([host.address(sear), host.address(sear)])).toEqual([ready.address, ready.address]);
    expect(await log()).toHaveLength(2);
    await expect(host.address("makework.other")).rejects.toThrow("is off");
  });

  it("asks before it leaves a Flatpak's sandbox: a no keeps it off, and turning it off takes the yes back", async () => {
    const no = hostOf({ sandboxed: true, answer: false });
    expect((await no.host.setOn({}, sear, "Sear", true)).on).toEqual([]);
    expect(no.asked).toEqual(["Allow Sear to run on this computer, outside the sandbox?"]);
    expect(await log()).toEqual([]);
    const yes = hostOf({ sandboxed: true });
    await yes.host.setOn({}, sear, "Sear", true);
    await isReady(yes.host);
    expect(await log()).toEqual(["search --data outside"]);
    await yes.host.setOn({}, sear, "Sear", false);
    expect(await yes.host.status()).toMatchObject({ on: [], kept: [sear], state: "resting" });
    await yes.host.setOn({}, sear, "Sear", true);
    expect(yes.asked).toHaveLength(2);
  });

  it("stops once nobody used it for a while, which begins when it is up", async () => {
    const unusedMs = 300;
    const lookMs = 20;
    await says({ state: "getting", progress: { text: "SearXNG", done: 1, total: 2, error: null } }, { ...ready, progress: null, after: 2 * unusedMs });
    const { host, heard, heardAt } = hostOf({ unusedMs, lookMs });
    await host.setOn({}, sear, "Sear", true);
    const isUp = (status: SearchHostStatus) => status.state === "ready";
    await vi.waitFor(() => expect(heard.some(isUp)).toBe(true), 5000);
    await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ state: "resting", error: null }), 5000);
    expect(heard.filter(({ state }) => state === "resting")).toHaveLength(1);
    expect(heardAt.at(-1)! - heardAt[heard.findIndex(isUp)]).toBeGreaterThanOrEqual(unusedMs - 2 * lookMs);
    await says(ready);
    expect(await host.address(sear)).toBe(ready.address);
  });

  it("tells a search why there is no answer yet", async () => {
    const problem = { state: "failed", error: null, problem: "This needs Podman or Docker.", get: [{ name: "Podman", url: "https://podman.io" }] };
    const cases: [object, RegExp][] = [
      [{ state: "getting" }, /still being downloaded/], [problem, /needs Podman or Docker/], [{ state: "failed", error: "SearXNG didn't start in time." }, /in time/],
      [{ state: "starting" }, /still starting/],
    ];
    for (const [status, why] of cases) {
      await says(status);
      const { host } = hostOf({ waitMs: 1500 });
      await host.setOn({}, sear, "Sear", true);
      await expect(host.address(sear)).rejects.toThrow(why);
      await host.stop();
    }
  });

  it("passes on what the person asks of it", async () => {
    const { host } = hostOf();
    await host.setOn({}, sear, "Sear", true);
    await isReady(host);
    await host.update(sear);
    await host.again(sear);
    await vi.waitFor(async () => expect(await log()).toEqual(["search --data", '{"search":"update"}', '{"search":"again"}']));
  });

  it("deletes its download only while it is off", async () => {
    const { host, asked } = hostOf({ sandboxed: true });
    await host.setOn({}, sear, "Sear", true);
    await isReady(host);
    await expect(host.remove({})).rejects.toThrow("Turn it off first");
    await host.setOn({}, sear, "Sear", false);
    await says({ state: "in use" });
    await expect(host.remove({})).rejects.toThrow("Another program uses it.");
    expect((await host.status()).kept).toEqual([sear]);
    await says(ready);
    await host.remove({});
    expect((await host.status()).kept).toEqual([]);
    expect((await log()).at(-1)).toBe("search --data --remove outside");
    expect(asked.at(-1)).toMatch(/^Delete SearXNG/);
  });

  it("goes with the last plugin that has it", async () => {
    const { host } = hostOf();
    await host.setOn({}, sear, "Sear", true);
    await host.setOn({}, "makework.other", "Other", true);
    await isReady(host);
    await host.drop({}, sear);
    expect(await host.status()).toMatchObject({ on: ["makework.other"], state: "ready" });
    await host.drop({}, "makework.unknown");
    await host.drop({}, "makework.other");
    expect(await host.status()).toMatchObject({ on: [], kept: [], state: "resting" });
    expect((await log()).filter((line) => line.includes("--remove"))).toHaveLength(1);
  });

  it("starts from nothing when its file can't be read", async () => {
    await writeFile(join(dir, "search.json"), '{"on":"everything","kept":[1');
    expect(await hostOf().host.status()).toMatchObject({ on: [], kept: [] });
    await writeFile(join(dir, "search.json"), '{"on":"everything","kept":[1,"a"]}');
    expect(await hostOf().host.status()).toMatchObject({ on: [], kept: ["a"] });
  });
});
