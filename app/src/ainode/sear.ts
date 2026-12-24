// Web search on the AI Node (docs/ai.md, Web search): SearXNG's own image in a container only this computer reaches,
// and pages read as text. Off until the owner turns it on. What is searched for is never logged or kept.
import { randomBytes } from "node:crypto";
import { connectPublic, createLookup } from "../../electron/webLookup.js";
import { fromHere, searxngAddress, searxngReply, type SafeSearch } from "../core/searxng";
import type { SearchQuery, SearchReply, WebPageText } from "../core/searchResults";
import type { AiNodeConfig } from "./config";
import { containerName, ownLabel, portInside } from "./containers";
import { Docker, DockerError, type ContainerPlan } from "./docker";
import type { Engines, FoundEngine } from "./engine";
import { freePort } from "./llama";
import type { Launched } from "./runtime";

export const searImage = "ghcr.io/searxng/searxng:latest";
const versionLabel = "org.opencontainers.image.version";
const memoryLimit = 1024 ** 3;
const moderate: SafeSearch = 1;
const startMs = 90_000;
const searchMs = 20_000;
// One that stopped or couldn't start is tried again this long after, once someone asks. A missing engine is looked for more
// often: the person may be installing it.
const retryMs = 60_000;
const findAgainMs = 5000;

export interface SearStatus {
  on: boolean;
  state: "off" | "getting" | "starting" | "ready" | "failed";
  error: string | null;
  // Why this computer can't run it, null when it can; what to install or run in a terminal then, and whether the person's
  // permission is missing (engine.ts).
  problem: string | null;
  get: FoundEngine["get"];
  command: string | null;
  asks: boolean;
  version: string | null;
  progress: { text: string; done: number; total: number | null; error: string | null } | null;
  safe: SafeSearch;
}

export class SearchOff extends Error {
  constructor() {
    super("Web search is off on this AI Node.");
  }
}

// SearXNG's settings.yml. Only its JSON API answers; Wikipedia's and OpenStreetMap's engines want an address that says
// which program is asking.
export const searSettings = () => `use_default_settings: true
general:
  instance_name: "Sear"
  enable_metrics: false
  contact_url: "https://github.com/BITE-Gameworks/makework"
search:
  safe_search: ${moderate}
  autocomplete: ""
  formats:
    - json
server:
  limiter: false
  public_instance: false
  image_proxy: false
`;

// Its settings go in as text and are written inside: on Windows and macOS containers run in a virtual machine, which may
// not see a folder of this computer.
const writeSettings = 'printf %s "$SEAR_SETTINGS" > /etc/searxng/settings.yml && exec "$@"';

export function searPlan(tag: string, port: number, secret: string): ContainerPlan {
  return {
    name: containerName(tag, "search"), image: searImage, labels: { [ownLabel]: searchTag(tag) },
    entrypoint: ["/bin/sh", "-c", writeSettings, "sh", "/usr/local/searxng/entrypoint.sh"], cmd: [],
    env: { SEARXNG_SECRET: secret, SEAR_SETTINGS: searSettings() },
    mounts: [], nvidia: [], devices: [], port, containerPort: portInside,
    locked: { user: "searxng:searxng", memory: memoryLimit, processes: 256, writable: { "/etc/searxng": 1, "/var/cache/searxng": 64, "/tmp": 64 } },
  };
}

// Its label value is its own, so changing how models run doesn't take its container for one a model left.
const searchTag = (tag: string) => `${tag}-search`;

type SearchSettings = Pick<AiNodeConfig, "search">;

interface SearOptions {
  tag: string;
  engines: Pick<Engines, "find">;
  settings: () => SearchSettings;
  change: (edit: (config: SearchSettings) => void) => Promise<void>;
  // Replaced in tests.
  read?: (address: string) => Promise<WebPageText>;
}

type Phase = "getting" | "starting" | "ready" | "failed";

export class Sear {
  private docker: Docker | null = null;
  private found: FoundEngine | null = null;
  // When the last look for an engine ended; null while one is on.
  private foundAt: number | null = 0;
  private run: Launched | null = null;
  // The image the last container ran from: another one here now means an update to change over to.
  private runs: string | null = null;
  private phase: Phase = "failed";
  private error: string | null = null;
  private failedAt = 0;
  private version: string | null = null;
  private job: { text: string; done: number; total: number | null; error: string | null; stop: AbortController } | null = null;
  // Starts, stops and updates one after another; `turn` changes with each, so an overtaken start gives up.
  private work: Promise<void> = Promise.resolve();
  private turn = 0;
  private readonly readPage: (address: string) => Promise<WebPageText>;

  constructor(private readonly options: SearOptions) {
    this.readPage = options.read ?? createLookup({ fetch: connectPublic }).read;
  }

  get on(): boolean {
    return !!this.options.settings().search?.on;
  }

  private get safe(): SafeSearch {
    return this.options.settings().search?.safe ?? moderate;
  }

  // With the AI Node: starts it in the background when it's on.
  open(): void {
    if (this.on) void this.start();
    else void this.look();
  }

  // Whether searches can be sent here: a short wait while it starts is fine.
  get offered(): boolean {
    this.retry();
    return this.on && (this.phase === "ready" || this.phase === "starting");
  }

  private retry(): void {
    if (!this.docker) {
      if (this.foundAt !== null && Date.now() - this.foundAt > findAgainMs) void this.lookAgain();
    } else if (this.on && this.phase === "failed" && Date.now() - this.failedAt > retryMs) void this.start();
  }

  // Where SearXNG answers on this computer, while it runs.
  get address(): string | null {
    return this.run && this.phase === "ready" ? `http://${this.run.host}:${this.run.port}` : null;
  }

  status(): SearStatus {
    this.retry();
    // What was missing isn't known while it tries again.
    const missing = this.on && this.phase === "starting" ? null : this.found;
    return {
      on: this.on,
      state: this.on ? this.phase : "off",
      // Said once: a problem is also why it failed.
      error: this.on && this.error !== missing?.problem ? this.error : null,
      problem: missing?.problem ?? null,
      get: missing?.get ?? [],
      command: missing?.command ?? null,
      asks: missing?.asks ?? false,
      version: this.version,
      progress: this.job && { text: this.job.text, done: this.job.done, total: this.job.total, error: this.job.error },
      safe: this.safe,
    };
  }

  // `start`: starts what runs containers when nothing does yet.
  private async look(start = false): Promise<Docker | null> {
    this.foundAt = null;
    this.found = await this.options.engines.find(start).finally(() => (this.foundAt = Date.now()));
    const { engine } = this.found;
    this.docker = engine && new Docker(engine);
    this.version ??= (await this.docker?.image(searImage).catch(() => null))?.labels[versionLabel] ?? null;
    return this.docker;
  }

  private async needDocker(): Promise<Docker> {
    const docker = await this.look(true);
    if (docker) return docker;
    throw new Error(this.found?.problem ?? (this.found?.asks ? "MakeWork may not run it outside the Flatpak's sandbox. Turn it off and on again to be asked." : "Docker isn't reachable."));
  }

  // Goes on by itself once Docker or Podman, missing before, is there.
  private async lookAgain(): Promise<void> {
    if (await this.look(this.on) && this.on && this.phase === "failed") void this.start();
  }

  async setOn(on: boolean): Promise<void> {
    if (on === this.on) return;
    if (on) await this.needDocker();
    await this.options.change((c) => {
      c.search = { ...c.search, on };
    });
    if (on) void this.start();
    else await this.stop();
  }

  setSafe(safe: SafeSearch): Promise<void> {
    return this.options.change((c) => {
      c.search = { on: false, ...c.search, safe };
    });
  }

  // Gets the newest image, and changes over to it when it is another one than here now.
  update(): void {
    if (!this.on || (this.job && !this.job.error)) return;
    void this.start(true);
  }

  private start(newest = false): Promise<void> {
    const turn = ++this.turn;
    if (!this.run) this.phase = "starting";
    this.error = null;
    this.job = null;
    this.work = this.work.then(() => this.launch(turn, newest)).catch((e: Error) => {
      if (turn !== this.turn) return;
      this.failedAt = Date.now();
      // An update that failed leaves the running one as it was.
      if (this.run) this.job = { text: "Update", done: 0, total: null, error: e.message, stop: new AbortController() };
      else {
        this.job = null;
        this.phase = "failed";
        this.error = e.message;
      }
    });
    return this.work;
  }

  private async launch(turn: number, newest: boolean): Promise<void> {
    if (turn !== this.turn || !this.on) return;
    const docker = await this.needDocker();
    this.runs ??= await docker.imageId(searImage);
    if (newest || !(await docker.imageId(searImage))) await this.pull(docker);
    const image = await docker.image(searImage);
    if (turn !== this.turn || (this.run && image?.id === this.runs)) return;

    await this.end();
    this.phase = "starting";
    for (const id of await docker.containers(ownLabel, searchTag(this.options.tag))) await docker.remove(id);
    const run = await docker.launch(searPlan(this.options.tag, await freePort(), randomBytes(32).toString("base64url")));
    const old = this.runs;
    this.run = run;
    this.runs = image?.id ?? null;
    this.version = image?.labels[versionLabel] ?? null;
    let ended = false;
    run.onExit((code, error) => {
      ended = true;
      if (this.run !== run) return;
      this.run = null;
      this.phase = "failed";
      this.failedAt = Date.now();
      this.error = `SearXNG stopped (${error ?? `code ${code ?? "unknown"}`}).`;
    });
    const until = Date.now() + startMs;
    while (!(await this.answers(run))) {
      if (turn !== this.turn || ended) return;
      if (Date.now() > until) {
        await this.end();
        throw new Error("SearXNG didn't start in time.");
      }
      await new Promise((done) => setTimeout(done, 300));
    }
    if (this.run === run) this.phase = "ready";
    if (old && old !== this.runs) await docker.removeImage(old).catch(() => {});
  }

  private async pull(docker: Docker): Promise<void> {
    const job = { text: "SearXNG", done: 0, total: null as number | null, error: null, stop: new AbortController() };
    this.job = job;
    if (!this.run) this.phase = "getting";
    await docker.pull(searImage, (done, total) => Object.assign(job, { done, total }), job.stop.signal);
    if (this.job === job) this.job = null;
  }

  private answers(run: Launched): Promise<boolean> {
    return fetch(`http://${run.host}:${run.port}/healthz`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  }

  private async end(): Promise<void> {
    const run = this.run;
    this.run = null;
    await run?.stop();
  }

  // Deletes the image, while it is off. One another container uses stays.
  async removeImage(): Promise<void> {
    const docker = await this.needDocker();
    await docker.removeImage(searImage).catch((e: Error) => {
      throw e instanceof DockerError && e.status === 409 ? new Error("Another program on this computer uses this download, so it stays.") : e;
    });
    this.version = null;
  }

  // Stops the container, which removes it; the image stays for the next time.
  async stop(): Promise<void> {
    this.turn++;
    this.job?.stop.abort();
    this.job = null;
    this.work = this.work.then(() => this.end());
    await this.work;
    // Looked for anew the next time: what runs containers may have stopped by then, or the permission is taken back.
    this.docker = null;
  }

  // Where SearXNG answers, waiting for it when it is starting.
  private async server(): Promise<Launched> {
    if (!this.on) throw new SearchOff();
    this.retry();
    if (this.phase === "getting") throw new Error("Web search is being set up on this AI Node. Try again in a minute.");
    if (this.phase === "starting") await this.work;
    if (this.run && this.phase === "ready") return this.run;
    throw new Error(this.error ?? "Web search didn't start on this AI Node.");
  }

  async search(query: SearchQuery, signal?: AbortSignal): Promise<SearchReply> {
    const { host, port } = await this.server();
    const stop = AbortSignal.timeout(searchMs);
    const response = await fetch(searxngAddress(`http://${host}:${port}`, query, this.safe), {
      headers: fromHere, signal: signal ? AbortSignal.any([signal, stop]) : stop,
    }).catch(() => {
      throw new Error("The search took too long or was stopped.");
    });
    return searxngReply(response);
  }

  // A public page's text. Addresses on this computer or a private network are refused, on every redirect too.
  read(address: string): Promise<WebPageText> {
    if (!this.on) return Promise.reject(new SearchOff());
    return this.readPage(address);
  }
}
