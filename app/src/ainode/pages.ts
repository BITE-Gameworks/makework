// Web pages on the AI Node (docs/ai.md, Web pages): a private browser beside SearXNG, for devices that can't show a search
// result's page themselves. Off until the owner turns it on. Each window is a container of its own, gone with all it held
// once its view closes. What is opened is never logged or kept.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, isIP, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicProxy } from "../../electron/publicProxy.js";
import { isPublicAddress } from "../../electron/webLookup.js";
import type { PageAnswer, PageAsk, PageSize } from "../core/pageStream";
import { baseImage, browserImage, callsText, installPlan, installProgress, noSandboxCode, phoneAgent, versionLabel, windowPlan, writeWindowFolder } from "./browser";
import type { AiNodeConfig } from "./config";
import { ownLabel } from "./containers";
import { DevTools } from "./devtools";
import { Docker } from "./docker";
import type { Engines } from "./engine";
import { PageWindow, screenScale } from "./pageWindow";
import type { Launched } from "./runtime";

const maxWindows = 4;
const startMs = 20_000;
const findAgainMs = 10_000;
// One whose app stopped asking (closed without a word, no network), and one whose view is hidden.
const unusedMs = 60_000;
const restingMs = 10 * 60_000;
const sweepMs = 10_000;
// A Unix socket's path has room for 107 characters.
const maxFolder = 80;

export interface PagesStatus {
  on: boolean;
  // Whether other members may open pages here too.
  shared: boolean;
  state: "off" | "getting" | "ready" | "failed";
  error: string | null;
  // Why this computer can't run it, null when it can.
  problem: string | null;
  version: string | null;
  progress: { text: string; done: number; total: number | null; error: string | null } | null;
}

// Something to tell whoever asked: pages are off, or can't be opened now.
export class NoPages extends Error {}

interface Running {
  window: PageWindow;
  // Whose token opened it: no other may use it.
  owner: string;
  run: Launched;
  usedAt: number;
  resting: boolean;
  close(): Promise<void>;
}

interface PagesOptions {
  dir: string;
  tag: string;
  engines: Pick<Engines, "find">;
  settings: () => AiNodeConfig;
  change: (edit: (config: AiNodeConfig) => void) => Promise<void>;
  // Replaced in tests.
  platform?: string;
}

// The browser's containers carry a label value of their own, so other parts of the AI Node don't take them for theirs.
const pagesTag = (tag: string) => `${tag}-pages`;

export class Pages {
  private docker: Docker | null = null;
  private problem: string | null = null;
  private foundAt = 0;
  private error: string | null = null;
  private version: string | null = null;
  private job: (NonNullable<PagesStatus["progress"]> & { stop: AbortController }) | null = null;
  private readonly windows = new Map<string, Running>();
  // Windows on their way count too.
  private opening = 0;
  // Images a newer one took the place of. One can't be removed while a window still runs it.
  private readonly replaced = new Set<string>();
  // What an AI Node that stopped left behind is gone; no window opens before.
  private cleared: Promise<unknown> = Promise.resolve();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: PagesOptions) {}

  // It opens what SearXNG finds, so it goes with web search.
  get on(): boolean {
    const { search } = this.options.settings();
    return !!search?.on && !!search.pages;
  }

  get shared(): boolean {
    return !!this.options.settings().search?.sharedPages;
  }

  get offered(): boolean {
    return this.on && !!this.version && !!this.docker;
  }

  // With the AI Node.
  async open(): Promise<void> {
    this.cleared = this.clear();
    await this.cleared;
    if (this.on && this.docker && !this.version) void this.install(this.docker);
  }

  private async clear(): Promise<void> {
    const docker = await this.look(this.on);
    for (const id of await docker?.containers(ownLabel, pagesTag(this.options.tag)).catch((): string[] => []) ?? []) await docker!.remove(id).catch(() => {});
    const { base, prefix } = this.folders();
    for (const name of await readdir(base).catch((): string[] => [])) if (name.startsWith(prefix)) await rm(join(base, name), { recursive: true, force: true }).catch(() => {});
  }

  // Where windows have their folders. Only they are named with `prefix`.
  private folders(): { base: string; prefix: string } {
    const own = join(this.options.dir, "pages");
    return own.length <= maxFolder ? { base: own, prefix: "w-" } : { base: tmpdir(), prefix: `makework-${this.options.tag}-` };
  }

  status(): PagesStatus {
    if (!this.docker && Date.now() - this.foundAt > findAgainMs) void this.look();
    const { job } = this;
    return {
      on: !!this.options.settings().search?.pages, shared: this.shared,
      state: !this.on ? "off" : this.version ? "ready" : job && !job.error ? "getting" : "failed",
      error: this.on && !this.version ? this.error : null, problem: this.problem, version: this.version,
      progress: job && { text: job.text, done: job.done, total: job.total, error: job.error },
    };
  }

  // `start`: starts what runs containers when nothing does yet.
  private async look(start = false): Promise<Docker | null> {
    this.foundAt = Date.now();
    if ((this.options.platform ?? process.platform) !== "linux") {
      this.problem = "It runs in Docker on Linux only for now.";
      return null;
    }
    const { engine, problem } = await this.options.engines.find(start);
    this.docker = engine && new Docker(engine);
    this.problem = engine ? null : problem;
    this.version = (await this.docker?.image(browserImage).catch(() => null))?.labels[versionLabel] ?? null;
    return this.docker;
  }

  async setOn(on: boolean): Promise<void> {
    const docker = await this.look(on);
    if (on && !docker) throw new Error(this.problem ?? "Docker isn't reachable.");
    await this.options.change((c) => {
      c.search = { on: false, ...c.search, pages: on };
    });
    if (!this.on) await this.stop();
    else if (!this.version) void this.install(docker!);
  }

  setShared(sharedPages: boolean): Promise<void> {
    return this.options.change((c) => {
      c.search = { on: false, ...c.search, sharedPages };
    });
  }

  // Web search was turned on or off, and what runs containers may have started or ended with it.
  async follow(): Promise<void> {
    if (!this.on) return this.stop();
    const docker = await this.look(true);
    if (docker && !this.version) void this.install(docker);
  }

  // Makes the image anew, with the newest Chromium. Open windows keep the one they have.
  update(): void {
    if (this.on && this.docker) void this.install(this.docker);
  }

  private async install(docker: Docker): Promise<void> {
    if (this.job && !this.job.error) return;
    const job = this.job = { text: "Debian, for Chromium", done: 0, total: null as number | null, error: null as string | null, stop: new AbortController() };
    const progress = (done: number, total: number | null) => Object.assign(job, { done, total });
    this.error = null;
    try {
      const old = await docker.imageId(browserImage);
      await docker.pull(baseImage, progress, job.stop.signal);
      Object.assign(job, { text: "Chromium", done: 0, total: null });
      const apt = installProgress((done, total) => Object.assign(job, { text: total ? "Chromium" : "Setting up Chromium", done, total }));
      await docker.bake(installPlan(pagesTag(this.options.tag)), browserImage, { onText: apt.onText, labels: () => ({ [versionLabel]: apt.version() }), signal: job.stop.signal });
      const image = await docker.image(browserImage);
      this.version = image?.labels[versionLabel] ?? null;
      if (old && old !== image?.id) this.replaced.add(old);
      await this.dropReplaced();
      this.job = null;
    } catch (e) {
      if (job.stop.signal.aborted) return void (this.job = null);
      // The one here before goes on working.
      job.error = this.error = e instanceof Error ? e.message : String(e);
    }
  }

  private async dropReplaced(): Promise<void> {
    for (const image of this.replaced) await this.docker?.removeImage(image).then(() => this.replaced.delete(image), () => {});
  }

  // Closes every window; the image stays for the next time.
  async stop(): Promise<void> {
    this.job?.stop.abort();
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    await Promise.all([...this.windows.values()].map((w) => w.close()));
    this.docker = null;
  }

  // `owner`: whose token asks. A window's id works for the one who opened it only.
  async ask(ask: PageAsk, owner: string, signal?: AbortSignal): Promise<PageAnswer> {
    if (!this.on) throw new NoPages("Opening web pages is off on this AI Node.");
    if (ask.do === "open") return { id: await this.openWindow(ask.size, ask.language ?? "en-US", owner) };
    const running = this.windows.get(ask.id);
    if (!running || running.owner !== owner) return { closed: true };
    running.usedAt = Date.now();
    running.resting = ask.do === "rest" || ask.do === "leave";
    const { window } = running;
    switch (ask.do) {
      case "go":
        try {
          await window.go(ask.url);
          break;
        } catch {
          // Its browser hangs, crashed or is gone. The app opens another window then.
          await running.close();
          return { closed: true };
        }
      case "size": window.resize(ask.size); break;
      case "act": window.act(ask.acts); break;
      case "copy": return { text: await window.copy() };
      case "rest": window.rest(); break;
      case "leave": window.leave(); break;
      case "close": await running.close(); break;
      case "next": {
        const answer = await window.next(ask.picture, ask.news, signal);
        running.usedAt = Date.now();
        return answer;
      }
    }
    return {};
  }

  private async openWindow(size: PageSize, language: string, owner: string): Promise<string> {
    await this.cleared;
    // What runs containers may be another one than for the last window.
    const docker = await this.look(true);
    if (!docker || !this.version) throw new NoPages(this.job ? "The browser is being set up on this AI Node. Try again in a minute." : this.error ?? this.problem ?? "The browser isn't set up on this AI Node.");
    if (this.windows.size + this.opening >= maxWindows) await this.makeRoom();
    this.opening++;
    try {
      const id = randomBytes(24).toString("base64url");
      const running = await this.launch(docker, size, language, owner);
      const { close } = running;
      running.close = async () => {
        this.windows.delete(id);
        await close();
        await this.dropReplaced();
      };
      running.run.onExit(() => void running.close());
      this.windows.set(id, running);
      this.sweeper ??= setInterval(() => this.sweep(), sweepMs);
      this.sweeper.unref();
      return id;
    } finally {
      this.opening--;
    }
  }

  // Closes the window left alone the longest, if any is.
  private async makeRoom(): Promise<void> {
    const [resting] = [...this.windows.values()].filter((w) => w.resting).sort((a, b) => a.usedAt - b.usedAt);
    if (!resting) throw new NoPages("This AI Node has as many pages open as it can show. Try again later.");
    await resting.close();
  }

  private sweep(): void {
    const now = Date.now();
    for (const w of this.windows.values()) if (now - w.usedAt > (w.resting ? restingMs : unusedMs)) void w.close();
  }

  private async launch(docker: Docker, size: PageSize, language: string, owner: string): Promise<Running> {
    const { base, prefix } = this.folders();
    await mkdir(base, { recursive: true, mode: 0o700 });
    const folder = await mkdtemp(join(base, prefix));
    const servers: Server[] = [];
    const sockets = new Set<Socket>();
    let run: Launched | null = null;
    let devtools: DevTools | null = null;
    const close = async () => {
      devtools?.end();
      for (const server of servers) server.close();
      for (const socket of sockets) socket.destroy();
      await run?.stop().catch(() => {});
      await rm(folder, { recursive: true, force: true });
    };
    try {
      await writeWindowFolder(folder, { version: this.version!, language, scale: screenScale(size) });
      // The container's own user connects to them; the folder around them is closed to other users of this computer.
      const listen = async (server: Server, name: string) => {
        servers.push(server);
        server.on("connection", (socket) => {
          sockets.add(socket);
          socket.on("close", () => sockets.delete(socket));
        });
        const path = join(folder, name);
        await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
        await chmod(path, 0o666);
      };
      const refused = new Set<string>();
      await listen(publicProxy((host) => refused.add(host)), "web.sock");
      const connected = new Promise<Socket>((resolve) => servers.push(createServer((socket) => resolve(socket))));
      await listen(servers.pop()!, "devtools.sock");
      run = await docker.launch(windowPlan(pagesTag(this.options.tag), folder.slice(-6), folder, await this.calls(docker)));
      const failed = new Promise<never>((_, reject) => {
        run!.onExit((code, error) => reject(new NoPages(code === noSandboxCode
          ? "This computer lets no program in a container make user namespaces, which Chromium needs to keep pages apart. See docs/ai.md, Web pages."
          : `The browser stopped (${error ?? `code ${code ?? "unknown"}`}).`)));
        setTimeout(() => reject(new NoPages("The browser didn't start in time.")), startMs).unref();
      });
      failed.catch(() => {});
      devtools = new DevTools(await Promise.race([connected, failed]));
      const window = new PageWindow(devtools, size, {
        agent: phoneAgent(this.version!, size),
        isRefused: (host) => {
          const address = host.replace(/^\[|\]$/g, "");
          return refused.has(host) || (isIP(address) !== 0 && !isPublicAddress(address));
        },
      });
      await Promise.race([window.start(), failed]);
      return { window, owner, run, usedAt: Date.now(), resting: false, close: async () => {
        window.end();
        await close();
      } };
    } catch (e) {
      await close();
      throw e;
    }
  }

  // The browser's system calls as the engine takes them: Docker the list itself, Podman a file with it.
  private async calls(docker: Docker): Promise<string> {
    if (docker.engine.engine === "docker") return callsText();
    const file = join(this.options.dir, "pages", "calls.json");
    await mkdir(join(this.options.dir, "pages"), { recursive: true, mode: 0o700 });
    await writeFile(file, callsText());
    return file;
  }
}
