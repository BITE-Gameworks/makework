import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installProgress, noSandboxCode, versionLabel } from "../../src/ainode/browser";
import { tokenHash, type AiNodeConfig } from "../../src/ainode/config";
import { createBody, Docker, type ContainerPlan } from "../../src/ainode/docker";
import { Pages } from "../../src/ainode/pages";
import type { Launched } from "../../src/ainode/runtime";
import { browserCalls } from "../../src/ainode/seccomp";
import { startAiServer } from "../../src/ainode/server";
import { AiNodeService } from "../../src/ainode/service";
import type { PageAsk } from "../../src/core/pageStream";
import { FakeChromium } from "./fakeChromium";

const size = { width: 1000, height: 800, scale: 1, touch: false };
let dir = "";
let made: Pages[] = [];
const servers: Server[] = [];
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), "pages-"))));
afterEach(async () => {
  await Promise.all(made.splice(0).map((p) => p.stop()));
  servers.splice(0).forEach((s) => s.close());
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

// A Docker whose containers are stand-ins for Chromium on the socket their window's folder has.
async function setUp({ version = "156.0.1.2" as string | null, exits = null as number | null, platform = "linux", engine = "docker" as "docker" | "podman" } = {}) {
  const state = { version, socket: "/one", plans: [] as ContainerPlan[], browsers: [] as FakeChromium[], running: 0, removed: [] as string[], left: [] as string[] };
  vi.spyOn(Docker.prototype, "image").mockImplementation(async () => (state.version ? { id: `image-${state.version}`, labels: { [versionLabel]: state.version } } : null));
  vi.spyOn(Docker.prototype, "containers").mockImplementation(async () => state.left);
  vi.spyOn(Docker.prototype, "remove").mockImplementation(async (id) => void state.removed.push(id));
  vi.spyOn(Docker.prototype, "removeImage").mockImplementation(async (id) => {
    if (state.running) throw new Error("the image is in use");
    state.removed.push(id);
  });
  vi.spyOn(Docker.prototype, "pull").mockResolvedValue();
  const bake = vi.spyOn(Docker.prototype, "bake").mockImplementation(async (_plan, _image, { onText, labels }) => {
    onText("makework-version 157.0.3.4-1~deb13u1\n");
    state.version = labels()[versionLabel];
  });
  vi.spyOn(Docker.prototype, "launch").mockImplementation(async (plan): Promise<Launched> => {
    state.plans.push(plan);
    state.running++;
    const browser = exits === null ? FakeChromium.at(join(plan.mounts[0][0], "devtools.sock")) : null;
    if (browser) state.browsers.push(browser);
    return {
      host: "", port: 0, pid: null, onOutput: () => {},
      onExit: (listener) => void (exits !== null && listener(exits)),
      stop: async () => {
        browser?.end();
        state.running--;
      },
    };
  });
  const config = { name: "Box", pairCode: "ABCD2345", devices: [], search: { on: true, pages: true } } as unknown as AiNodeConfig;
  const pages = new Pages({ dir, tag: "tag", settings: () => config, change: async (edit) => edit(config), platform,
    engines: { find: async () => ({ engine: { socket: state.socket, api: "/v1.41", engine, version: "1" }, problem: null, get: [], command: null, asks: false }) } });
  made.push(pages);
  let began: Promise<void> | null = null;
  const open = async (owner = "me", more = {}) => {
    await (began ??= pages.open());
    return (await pages.ask({ do: "open", size, ...more }, owner)).id!;
  };
  return { pages, config, state, bake, open };
}

describe("web pages on the AI Node", () => {
  it("are off until web search and they are turned on", async () => {
    const { pages, config, open } = await setUp();
    config.search = { on: true };
    await pages.open();
    expect(pages.status()).toMatchObject({ on: false, shared: false, state: "off" });
    await expect(open()).rejects.toThrow("off");
    await pages.setOn(true);
    expect(pages.offered).toBe(true);
    config.search!.on = false;
    expect(pages.offered).toBe(false);
    await expect(open()).rejects.toThrow("off");
  });

  it("can't be turned on where containers of its kind don't run", async () => {
    const { pages, config } = await setUp({ platform: "darwin" });
    config.search = { on: true };
    await expect(pages.setOn(true)).rejects.toThrow("Linux");
    expect(config.search).toEqual({ on: true });
  });

  it("gets Chromium when it isn't there, and a newer one when asked", async () => {
    const { pages, state, bake } = await setUp({ version: null });
    await pages.open();
    await vi.waitFor(() => expect(pages.status()).toMatchObject({ state: "ready", version: "157.0.3.4", progress: null }));
    expect(bake).toHaveBeenCalledOnce();
    state.version = "156.0.1.2";
    pages.update();
    await vi.waitFor(() => expect(state.removed).toContain("image-156.0.1.2"));
  });

  it("keeps the image an open window runs until it closes", async () => {
    const { pages, open, state } = await setUp();
    const id = await open();
    pages.update();
    await vi.waitFor(() => expect(pages.status()).toMatchObject({ version: "157.0.3.4", progress: null }));
    expect(state.removed).toEqual([]);
    await pages.ask({ do: "close", id }, "me");
    expect(state.removed).toEqual(["image-156.0.1.2"]);
  });

  it("gives every window a browser of its own, with no network and no rights", async () => {
    const { pages, open, state } = await setUp();
    await open();
    const [plan] = state.plans;
    const [folder] = plan.mounts[0];
    const body = createBody(plan, "docker", []) as { User: string; HostConfig: { SecurityOpt: string[] } & Record<string, unknown> };
    expect(body.HostConfig).toMatchObject({ NetworkMode: "none", CapDrop: ["ALL"], ReadonlyRootfs: true, LogConfig: { Type: "none" } });
    expect(body.HostConfig.SecurityOpt).toContain("no-new-privileges");
    expect(body.HostConfig).not.toHaveProperty("PortBindings");
    expect(body.User).not.toMatch(/^(0|root)/);
    const browser = await readFile(join(folder, "browser.sh"), "utf8");
    expect(browser).not.toContain("no-sandbox");
    expect(browser).toContain("'--component-updater=url-source=https://127.0.0.1/'");
    expect(browser).toContain("Chrome/156.0.0.0 Safari");
    expect(JSON.parse(await readFile(join(folder, "policy", "makework.json"), "utf8"))).toMatchObject({ VideoCaptureAllowed: false, PasswordManagerEnabled: false, BrowserNetworkTimeQueriesEnabled: false, URLBlocklist: expect.arrayContaining(["file://*", "chrome://*"]) });
    // Only this window's folder and its settings are shared, and nothing of it stays.
    expect(plan.mounts.map(([here]) => here)).toEqual([folder, join(folder, "policy")]);
    await pages.stop();
    expect(existsSync(folder)).toBe(false);
    expect(state.running).toBe(0);
  });

  it("lets Chromium make what its own sandbox needs, and nothing else", () => {
    const calls = browserCalls() as { defaultAction: string; syscalls: { names: string[]; action: string; args?: unknown[]; includes?: object }[] };
    expect(calls.defaultAction).toBe("SCMP_ACT_ERRNO");
    const free = calls.syscalls.filter((rule) => rule.action === "SCMP_ACT_ALLOW" && !rule.args?.length && !Object.keys(rule.includes ?? {}).length).flatMap((rule) => rule.names);
    expect(free).toEqual(expect.arrayContaining(["clone", "unshare", "chroot"]));
    for (const name of ["mount", "ptrace", "bpf", "keyctl", "init_module", "reboot", "setns", "pivot_root"]) expect(free).not.toContain(name);
  });

  it("asks for pages in the person's language, on a phone as one", async () => {
    const { pages, open, state } = await setUp();
    const id = await open("me", { language: "pl-PL", size: { width: 390, height: 700, scale: 3, touch: true } });
    const browser = await readFile(join(state.plans[0].mounts[0][0], "browser.sh"), "utf8");
    expect(browser).toContain("'--accept-lang=pl-PL'");
    expect(browser).toContain("'--force-device-scale-factor=2'");
    await pages.ask({ do: "go", id, url: "https://example.com/" }, "me");
    await vi.waitFor(() => expect(state.browsers[0].count("Emulation.setUserAgentOverride")).toBe(1));
    expect(state.browsers[0].last("Emulation.setUserAgentOverride")!.params).toMatchObject({ userAgent: expect.stringContaining("Mobile"), userAgentMetadata: { mobile: true } });
  });

  it("answers only whoever opened a window", async () => {
    const { pages, open, state } = await setUp();
    const id = await open("me");
    await pages.ask({ do: "go", id, url: "https://example.com/" }, "me");
    const { news } = await pages.ask({ do: "next", id, picture: 0, news: 0 }, "me");
    expect(news!.url).toBe("https://example.com/");
    for (const ask of [{ do: "copy", id }, { do: "close", id }, { do: "go", id, url: "https://example.net/" }] as PageAsk[]) expect(await pages.ask(ask, "other")).toEqual({ closed: true });
    expect(state.running).toBe(1);
    await pages.ask({ do: "close", id }, "me");
    expect(await pages.ask({ do: "copy", id }, "me")).toEqual({ closed: true });
    expect(state.running).toBe(0);
  });

  it("closes a browser that hangs, so the app opens another", async () => {
    const { pages, open, state } = await setUp();
    const id = await open();
    state.browsers[0].answers["Target.createTarget"] = () => "silence";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const asked = pages.ask({ do: "go", id, url: "https://example.com/" }, "me");
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    expect(await asked).toEqual({ closed: true });
    expect(state.running).toBe(0);
  });

  it("holds a few windows and makes room by closing one that rests", async () => {
    const { pages, open, state } = await setUp();
    const ids = [await open("a"), await open("b"), await open("c"), await open("d")];
    await expect(open("e")).rejects.toThrow("as many pages");
    await pages.ask({ do: "rest", id: ids[2] }, "c");
    await open("e");
    expect(await pages.ask({ do: "copy", id: ids[2] }, "c")).toEqual({ closed: true });
    expect(state.running).toBe(4);
  });

  it("closes windows whose app is gone, and hidden ones later", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const { pages, open, state } = await setUp();
    await open("gone");
    const hidden = await open("hidden");
    await pages.ask({ do: "rest", id: hidden }, "hidden");
    await vi.advanceTimersByTimeAsync(80_000);
    expect(state.running).toBe(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(state.running).toBe(0);
    vi.useRealTimers();
    await vi.waitFor(async () => expect((await readdir(join(dir, "pages"))).filter((name) => name.startsWith("w-"))).toEqual([]));
  });

  it("clears what an AI Node that stopped left behind", async () => {
    const { pages, state } = await setUp();
    state.left = ["old"];
    await mkdir(join(dir, "pages", "w-old"), { recursive: true });
    await pages.open();
    expect(state.removed).toEqual(["old"]);
    expect(await readdir(join(dir, "pages"))).toEqual([]);
  });

  it("opens windows in what runs containers now", async () => {
    const { pages, config, state, open } = await setUp();
    const used = () => (vi.mocked(Docker.prototype.launch).mock.contexts.at(-1) as Docker | undefined)?.engine.socket;
    await open();
    expect(used()).toBe("/one");
    state.socket = "/two";
    await open();
    expect(used()).toBe("/two");
    config.search!.on = false;
    await pages.follow();
    expect(state.running).toBe(0);
    state.socket = "/three";
    config.search!.on = true;
    await pages.follow();
    expect(pages.offered).toBe(true);
    await open();
    expect(used()).toBe("/three");
  });

  it("says so when this computer lets no container make a sandbox", async () => {
    const { open, state } = await setUp({ exits: noSandboxCode });
    await expect(open()).rejects.toThrow(/user namespaces/);
    expect(state.running).toBe(0);
    expect((await readdir(join(dir, "pages"))).filter((name) => name.startsWith("w-"))).toEqual([]);
  });

  it("gives Podman the list of calls as a file, which it can't take in the request", async () => {
    const { open, state } = await setUp({ engine: "podman" });
    await open();
    const { calls } = state.plans[0].locked!.browser!;
    expect(JSON.parse(await readFile(calls, "utf8"))).toHaveProperty("syscalls");
  });
});

describe("getting Chromium", () => {
  it("reads how far apt is, and the version, from what it prints", () => {
    const progress: [number, number | null][] = [];
    const { onText, version } = installProgress((done, total) => progress.push([done, total]));
    onText("makework-size 200000000\nReading package lists...\ndlsta");
    onText("tus:1:50.0:Retrieving file 1 of 2\npmstatus:chromium:60.0:Unpacking chromium\nmakework-version 156.0.8078.159-1~deb13u1\n");
    expect(progress).toEqual([[100_000_000, 200_000_000], [0, null]]);
    expect(version()).toBe("156.0.8078.159");
  });
});

describe("web pages over the network", () => {
  async function served() {
    const setup = await setUp();
    const { config, pages } = setup;
    await pages.open();
    config.devices.push({ name: "App", hash: tokenHash("app"), created: "" }, { name: "Claude Code", hash: tokenHash("bot"), created: "", only: "search" });
    const service = {
      version: "1", settings: () => config, change: async (edit: (c: AiNodeConfig) => void) => edit(config), pages, sear: { offered: true, setOn: async () => {} },
      engines: { close: async () => {} }, setSearch: AiNodeService.prototype.setSearch,
    } as unknown as AiNodeService;
    const server = startAiServer(service, () => {});
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ask = (path: string, body?: unknown, token = "app") => fetch(url + path, { headers: { Authorization: `Bearer ${token}` }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    return { ...setup, ask };
  }

  it("opens pages for paired devices, not for programs that only search", async () => {
    const { ask } = await served();
    expect(await (await ask("/v1/search/status")).json()).toEqual({ offered: true, pages: true, sharedPages: false });
    const open = { ask: { do: "open", size } };
    expect((await ask("/v1/page", open, "nope")).status).toBe(401);
    expect((await ask("/v1/page", open, "bot")).status).toBe(403);
    expect((await ask("/v1/page", { ask: { do: "go", id: "x", url: "file:///etc/passwd" } })).status).toBe(400);
    const { id } = await (await ask("/v1/page", open)).json();
    expect(await (await ask("/v1/page", { ask: { do: "go", id, url: "https://example.com/" } })).json()).toEqual({});
    expect(await (await ask("/v1/page", { ask: { do: "close", id } })).json()).toEqual({});
  });

  it("opens them for other members only when the owner allows it", async () => {
    const { ask, config } = await served();
    const open = { ask: { do: "open", size }, others: true };
    expect((await ask("/v1/page", open)).status).toBe(403);
    await ask("/api/pages", { shared: true });
    expect(config.search).toMatchObject({ on: true, pages: true, sharedPages: true });
    expect((await ask("/v1/page", open)).status).toBe(200);
  });

  it("closes them with web search", async () => {
    const { ask, state, config } = await served();
    await ask("/v1/page", { ask: { do: "open", size } });
    expect(state.running).toBe(1);
    config.search!.on = false;
    await ask("/api/search", { on: false });
    expect(state.running).toBe(0);
    const refused = await ask("/v1/page", { ask: { do: "open", size } });
    expect([refused.status, (await refused.json()).error.message]).toEqual([503, "Opening web pages is off on this AI Node."]);
  });
});
