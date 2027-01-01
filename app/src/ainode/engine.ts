// The container engine web search runs in (docs/ai.md, Docker): one that runs already, else one brought up here for as
// long as this program runs. Podman needs only its service, started as this user. In a Flatpak the engines are outside
// the sandbox, and are reached through flatpak-spawn once the person allowed it.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { access, constants, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { hostCommand } from "../../electron/hostTerminal.js";
import { askEngine, runningEngine, type DockerEngine } from "./docker";

const startMs = 20_000;
const lookEveryMs = 100;
const endMs = 5000;
const notInstalled = 44;

// Says that it runs, since flatpak-spawn's own failures look like the program's. The input stays open as long as this
// program runs, however it ends: then Podman is stopped too.
const servePodman = `echo runs
command -v podman >/dev/null 2>&1 || exit ${notInstalled}
exec 3<&0 </dev/null
{ cat <&3; kill $$; } >/dev/null 2>&1 &
exec 3<&-
exec podman system service --time=0 "unix://$1"`;
// One connection to Docker's engine over the input and output, wherever its owner's settings say it is.
const reachDocker = `command -v docker >/dev/null 2>&1 || exit ${notInstalled}
exec docker system dial-stdio`;

export interface EngineToGet { name: string; url: string }

export interface FoundEngine {
  engine: DockerEngine | null;
  // Why containers can't run here, for the person. Null too when nothing runs yet but could be started.
  problem: string | null;
  // What to install, when that is why.
  get: EngineToGet[];
  // What allows it in a terminal, when that is why.
  command: string | null;
  // In a Flatpak: the person has to allow running containers outside its sandbox first.
  asks: boolean;
}

const podman: EngineToGet = { name: "Podman", url: "https://podman.io/docs/installation" };
const desktopEngines: EngineToGet[] = [
  { name: "Docker Desktop", url: "https://www.docker.com/products/docker-desktop/" },
  { name: "Podman Desktop", url: "https://podman-desktop.io/downloads" },
];

const none = (why: Partial<FoundEngine>): FoundEngine => ({ engine: null, problem: null, get: [], command: null, asks: false, ...why });
const found = (engine: DockerEngine): FoundEngine => ({ ...none({}), engine });

// Why a program ended, from what it printed: its last line that isn't a log's.
const lastWord = (said: string) => said.split("\n").filter((line) => line.trim() && !/\blevel=(debug|info|warning)\b/.test(line)).at(-1)?.trim().replace(/^Error: /, "");

interface Brought { socket: string; end(): Promise<void> }

interface EnginesOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export class Engines {
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private allowed: boolean;
  private brought: Brought | null = null;
  // One after another, so two that ask at once don't bring up two.
  private work: Promise<unknown> = Promise.resolve();

  constructor({ env = process.env, platform = process.platform }: EnginesOptions = {}) {
    this.env = env;
    this.platform = platform;
    this.allowed = !!env.MAKEWORK_OUTSIDE;
  }

  // Whether containers may run outside the Flatpak's sandbox.
  async allowOutside(allowed: boolean): Promise<void> {
    this.allowed = allowed;
    if (!allowed && this.env.FLATPAK_ID) await this.close();
  }

  // `start`: brings one up when none runs. Without it, only what runs already is looked at.
  find(start = false): Promise<FoundEngine> {
    return this.next(() => this.look(start));
  }

  // Ends what was brought up here.
  close(): Promise<void> {
    return this.next(() => this.end());
  }

  private next<T>(work: () => Promise<T>): Promise<T> {
    const result = this.work.then(work);
    this.work = result.catch(() => {});
    return result;
  }

  private async end(): Promise<void> {
    const { brought } = this;
    this.brought = null;
    await brought?.end();
  }

  private async look(start: boolean): Promise<FoundEngine> {
    if (this.brought) {
      const engine = await askEngine(this.brought.socket).catch(() => null);
      if (engine) return found(engine);
      await this.end();
    }
    const { engine, problem } = await runningEngine(this.env, this.platform);
    if (engine) return found(engine);
    if (this.platform !== "linux")
      return none({ problem: problem ?? "This needs Docker Desktop or Podman Desktop, and neither runs on this computer. Install one, or start it if you have it.", get: desktopEngines });
    if (this.env.FLATPAK_ID && !this.allowed) return none({ asks: true });
    const missing = none({ problem: problem ?? "This needs Podman or Docker, and neither is installed on this computer.", get: [podman] });
    if (!start) return this.env.FLATPAK_ID || await this.hasPodman() ? none({}) : missing;
    return await this.startPodman() ?? (this.env.FLATPAK_ID ? await this.bridgeDocker() : null) ?? missing;
  }

  private async hasPodman(): Promise<boolean> {
    const places = (this.env.PATH ?? "").split(delimiter).filter(Boolean);
    const there = await Promise.all(places.map((folder) => access(join(folder, "podman"), constants.X_OK).then(() => true, () => false)));
    return there.includes(true);
  }

  // A shell script on this computer, outside the Flatpak's sandbox when in one.
  private run(script: string, ...args: string[]): ChildProcessWithoutNullStreams {
    const command = ["-c", script, "sh", ...args];
    return this.env.FLATPAK_ID ? spawn("flatpak-spawn", hostCommand("sh", command, homedir()), { env: this.env })
      : spawn("sh", command, { env: this.env });
  }

  // A new folder for a socket, which a Flatpak and the computer around it both see at the same path.
  private socketFolder(): Promise<string> {
    const { XDG_RUNTIME_DIR: runtime, FLATPAK_ID: id } = this.env;
    return mkdtemp(join(runtime ? (id ? join(runtime, "app", id) : runtime) : tmpdir(), "makework-"));
  }

  // Podman's service, or why it didn't start; null when Podman isn't installed.
  private async startPodman(): Promise<FoundEngine | null> {
    const folder = await this.socketFolder();
    const socket = join(folder, "podman.sock");
    const child = this.run(servePodman, socket);
    let runs = false;
    let said = "";
    child.stdout.on("data", () => (runs = true));
    child.stderr.on("data", (text: Buffer) => (said = (said + String(text)).slice(-1000)));
    child.stdin.on("error", () => {});
    const ended = new Promise<number | string | null>((resolve) => {
      child.on("error", (e) => resolve(e.message));
      child.on("close", resolve);
    });
    const end = async () => {
      child.stdin.end();
      const force = setTimeout(() => child.kill("SIGKILL"), endMs);
      await ended;
      clearTimeout(force);
      await rm(folder, { recursive: true, force: true });
    };
    const until = Date.now() + startMs;
    let code: number | string | null | undefined;
    while (code === undefined && Date.now() < until) {
      const engine = await askEngine(socket).catch(() => null);
      if (engine) {
        this.brought = { socket, end };
        return found(engine);
      }
      code = await Promise.race([ended, new Promise<undefined>((resolve) => setTimeout(resolve, lookEveryMs))]);
    }
    await end();
    if (code === notInstalled) return null;
    if (!runs && this.env.FLATPAK_ID) return none({
      problem: "This computer doesn't let MakeWork's Flatpak run programs outside its sandbox. Allow it in a terminal, then start MakeWork again.",
      command: `flatpak override --user --talk-name=org.freedesktop.Flatpak ${this.env.FLATPAK_ID}`,
    });
    return none({ problem: `Podman's service didn't start: ${lastWord(said) ?? "it said nothing"}` });
  }

  // Docker outside the Flatpak's sandbox, behind a socket in it: each connection goes through a `docker` of its own. Null
  // when Docker isn't installed.
  private async bridgeDocker(): Promise<FoundEngine | null> {
    const folder = await this.socketFolder();
    const socket = join(folder, "docker.sock");
    const running = new Set<ChildProcessWithoutNullStreams>();
    let code: number | null = null;
    let said = "";
    const server = createServer((client) => {
      const child = this.run(reachDocker);
      running.add(child);
      client.pipe(child.stdin);
      // The connection ends after the exit code is known, since that says why.
      child.stdout.pipe(client, { end: false });
      child.stderr.on("data", (text: Buffer) => (said = String(text)));
      for (const end of [client, child.stdin, child.stdout]) end.on("error", () => {});
      client.on("close", () => child.kill());
      child.on("error", () => client.destroy());
      child.on("close", (ended) => {
        running.delete(child);
        code ??= ended;
        client.end();
      });
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
    const end = async () => {
      server.close();
      for (const child of running) child.kill();
      await rm(folder, { recursive: true, force: true });
    };
    try {
      const engine = await askEngine(socket);
      this.brought = { socket, end };
      return found(engine);
    } catch {
      await end();
      return code === notInstalled ? null : none({ problem: `Docker didn't answer: ${lastWord(said) ?? "it may not be running."}`, get: [podman] });
    }
  }
}
