// MakeWork AI Node: runs local models on a computer with a graphics card for the app and nodes (docs/ai.md). Built
// with `npm run build:ainode` into dist-ainode/; run `node dist-ainode/makework-ai.mjs <command>`.
import { readFile, writeFile } from "node:fs/promises";
import { aiServiceType } from "../../electron/aiNode.js";
import { announce } from "../../electron/mdns.js";
import { watchReachable } from "../../electron/dataFolder.js";
import { aiDataDir, configFile, localFile, newPairCode, newToken, readAiConfig, tokenHash, tokenUses, writeAiConfig } from "./config";
import { dockerBackend, ownTag } from "./containers";
import { findDocker } from "./docker";
import { Engines } from "./engine";
import { cardsFor, detectHardware, graphicsMemory, pickBackend, type Gpu } from "./hardware";
import { Sear } from "./sear";
import { startAiServer } from "./server";
import { AiNodeService, awayMessage } from "./service";

const localDevice = "This computer";
const tellEveryMs = 250;

const usage = `MakeWork AI Node

  start [--port 41434] [--lan | --no-lan] [--name NAME] [--runtime local | docker] [--search | --no-search]
        [--pages | --no-pages]
        Runs the AI Node and prints its pairing code. With --lan other computers on the network reach it and find it;
        without, only this computer. With --runtime docker it runs models in Docker containers (Linux), with
        llama.cpp's images for the graphics cards. With --search it also searches the web for agents, with SearXNG in a
        container. --pages does the same, and opens the pages it finds in a private browser beside it (Linux), for the web
        and phone apps, which can't show them themselves. The options are saved for the next start.
  code [--new]
        Prints the code a device pairs with (Settings > AI > AI Nodes). Each code works once.
  token <name> [--models | --search]
        Pairs a MakeWork node (or another program) by hand and prints its token, for
        \`makework-node ai add <name> --kind openai --url http://this-computer:41434 --key-env VAR\`.
        With --models the token only uses the text models, for any program that takes an OpenAI-compatible server
        (http://this-computer:41434/v1). With --search it only searches the web, for a coding agent's MCP settings
        (http://this-computer:41434/mcp).
  devices
        The devices and nodes paired with this AI Node.
  forget <name>
        Unpairs a device: its token stops working.
  hardware
        What this computer has for running models: each graphics card, and the build that reaches them.
  search [--remove]
        Runs web search alone, without an AI Node, until it is stopped; the desktop app does this for its search plugins.
        With --remove it deletes SearXNG's download instead.

  --data DIR    where the AI Node keeps its settings and models (default ~/.makework-ai, or MAKEWORK_AI_DATA)
`;

type Flags = Record<string, string | true>;

function parseArgs(argv: string[]): { command: string; args: string[]; flags: Flags } {
  const args: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      args.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split("=", 2);
    if (inline !== undefined) flags[name] = inline;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) flags[name] = argv[++i];
    else flags[name] = true;
  }
  return { command: args.shift() ?? "help", args, flags };
}

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

async function start(dir: string, flags: Flags): Promise<void> {
  const stored = await readAiConfig(dir);
  if (typeof flags.port === "string") {
    const port = Number(flags.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port takes a port number.");
    stored.port = port;
  }
  // The desktop app keeps its own choice and leaves the standalone command's setting alone.
  const lan = flags["no-lan"] !== true && (flags.lan === true || stored.lan);
  if (!process.send) stored.lan = lan;
  if (typeof flags.name === "string" && flags.name.trim()) stored.name = flags.name.trim().slice(0, 80);
  if (flags.runtime === "docker") stored.runtime = "docker";
  else if (flags.runtime === "local") delete stored.runtime;
  else if (flags.runtime !== undefined) throw new Error("--runtime takes local or docker.");
  if (flags.search === true) stored.search = { ...stored.search, on: true };
  if (flags["no-search"] === true && stored.search) stored.search.on = false;
  if (flags.pages === true) stored.search = { ...stored.search, on: true, pages: true };
  if (flags["no-pages"] === true && stored.search) stored.search.pages = false;
  // The app on this computer reads a token of its own from local.json instead of pairing.
  const kept = await readFile(localFile(dir), "utf8").then((t) => String(JSON.parse(t).token ?? ""), () => "");
  const token = kept && stored.devices.some((d) => d.hash === tokenHash(kept)) ? kept : newToken();
  stored.devices = [...stored.devices.filter((d) => d.name !== localDevice), { name: localDevice, hash: tokenHash(token), created: new Date().toISOString() }];
  await writeAiConfig(dir, stored);
  await writeFile(localFile(dir), JSON.stringify({ port: stored.port, token }), { mode: 0o600 });

  const service = new AiNodeService(dir, __APP_VERSION__);
  await service.open();
  const config = service.settings();
  const server = startAiServer(service, (name) => console.info(`Paired with ${name}. The next code is ${service.settings().pairCode}.`));
  server.on("error", (e) => {
    console.error(`Could not listen on port ${config.port}: ${e.message}`);
    process.exit(1);
  });
  server.listen(config.port, lan ? "0.0.0.0" : "127.0.0.1", () => {
    console.info(`MakeWork AI Node "${config.name}" on port ${config.port}${lan ? ", reached from the network" : ", this computer only (--lan to share it)"}.`);
    console.info(`Pairing code: ${config.pairCode}`);
    process.send?.({ lan });
  });
  // On a drive that goes away, it keeps answering (with that) and goes on when the drive is back.
  const stopWatching = watchReachable(configFile(dir), {
    onLost: () => {
      console.warn(awayMessage);
      service.setAway(true);
      process.send?.({ unreachable: true });
    },
    onBack: () => {
      console.info("The drive is connected again.");
      service.setAway(false);
      process.send?.({ unreachable: false });
    },
  });
  const announced = lan ? announce({ type: aiServiceType, instance: config.name, fields: { port: String(config.port), name: config.name } }) : null;
  // Models running in containers are stopped before it goes.
  stopWhenTold(async () => {
    stopWatching();
    announced?.stop();
    server.close();
    await service.close();
  }, (message) => {
    if (typeof message.outside === "boolean") void service.engines.allowOutside(message.outside);
  });
}

// Ends when told to in the terminal, or by the desktop app that runs it (electron/nodeHost.js), which may go away without
// a word too. `onTold` hears what else the app says.
function stopWhenTold(close: () => Promise<void>, onTold: (message: Record<string, unknown>) => void): void {
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void close().finally(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (!process.send) return;
  process.on("message", (message) => (message === "stop" ? stop() : onTold((message ?? {}) as Record<string, unknown>)));
  process.on("disconnect", stop);
}

// Web search alone, for the desktop app's search plugins (electron/searchHost.js). It tells the app how far it is and
// where SearXNG answers.
async function search(dir: string, flags: Flags): Promise<void> {
  const settings = { search: { on: flags.remove !== true } };
  const engines = new Engines();
  const sear = new Sear({ tag: ownTag(dir), engines, settings: () => settings, change: async (edit) => edit(settings) });
  if (flags.remove === true) return sear.removeImage().finally(() => engines.close());

  console.info("Web search started.");
  sear.open();
  let told = "";
  let address: string | null = null;
  const telling = setInterval(() => {
    const status = { ...sear.status(), address: sear.address };
    if (status.address && status.address !== address) console.info(`SearXNG answers at ${status.address}.`);
    address = status.address;
    const text = JSON.stringify(status);
    if (text !== told) process.send?.(status);
    told = text;
  }, tellEveryMs);
  stopWhenTold(async () => {
    clearInterval(telling);
    await sear.stop();
    await engines.close();
  }, (message) => {
    if (message.search === "update") sear.update();
    if (message.search === "again" && sear.status().state === "failed") sear.open();
  });
}

async function main() {
  const { command, args, flags } = parseArgs(process.argv.slice(2));
  const dir = aiDataDir(typeof flags.data === "string" ? flags.data : undefined);
  switch (command) {
    case "start":
      return start(dir, flags);
    case "search":
      return search(dir, flags);
    case "code": {
      const config = await readAiConfig(dir);
      if (flags.new === true) config.pairCode = newPairCode();
      await writeAiConfig(dir, config);
      console.log(config.pairCode);
      return;
    }
    case "token": {
      const uses = tokenUses.filter((use) => flags[use] !== undefined);
      if (uses.length > 1) throw new Error("A token is for one use: --models or --search.");
      const only = uses[0];
      // In `token --models my program` the first word was read as the flag's value.
      const name = [only && flags[only] !== true ? flags[only] : "", ...args].join(" ").trim();
      if (!name) throw new Error("Name what the token is for, like `token home-node`.");
      const config = await readAiConfig(dir);
      if (config.devices.some((d) => d.name === name && (!only || !d.only || d.only === only))) throw new Error(`"${name}" is paired already; \`forget\` it first for a new token.`);
      const token = newToken();
      config.devices.push({ name, hash: tokenHash(token), created: new Date().toISOString(), ...(only ? { only } : {}) });
      await writeAiConfig(dir, config);
      console.log(token);
      return;
    }
    case "devices": {
      const config = await readAiConfig(dir);
      if (!config.devices.length) console.log("No paired devices.");
      for (const d of config.devices) console.log(`${d.name}  (paired ${d.created.slice(0, 10)}${d.only ? `, only ${d.only}` : ""})`);
      return;
    }
    case "forget": {
      const name = args.join(" ").trim();
      const config = await readAiConfig(dir);
      const left = config.devices.filter((d) => d.name !== name);
      if (left.length === config.devices.length) throw new Error(`No paired device "${name}". See \`devices\`.`);
      config.devices = left;
      await writeAiConfig(dir, config);
      console.log(`Forgot ${name}. A running AI Node stops taking its token at once.`);
      return;
    }
    case "hardware": {
      const h = await detectHardware(dir);
      const where = (g: Gpu) => [g.index !== undefined ? `index ${g.index}` : null, g.slot, g.render, g.gfx].filter(Boolean).join(", ");
      for (const g of h.gpus) console.log(`Graphics: ${g.name}, ${gb(g.memory)}${g.free !== null ? ` (${gb(g.free)} free)` : ""}${where(g) ? ` [${where(g)}]` : ""}`);
      if (!h.gpus.length) console.log("Graphics: none found; models run on the CPU.");
      if (h.cuda) console.log(`CUDA: ${h.cuda}`);
      console.log(`Memory: ${gb(h.ram)} (${gb(h.freeRam)} free)`);
      console.log(`CPU: ${h.cpu.name}, ${h.cpu.cores} threads${h.cpu.avx2 ? ", AVX2" : ""}${h.cpu.avx512 ? ", AVX-512" : ""}`);
      if (h.freeDisk !== null) console.log(`Free disk: ${gb(h.freeDisk)}`);
      // What one model can spread over: the cards each build reaches, and their free memory together.
      const local = pickBackend(h);
      console.log(`Installed llama.cpp: the ${local} build, on ${cardsFor(h, local).length} of the cards, ${gb(graphicsMemory({ ...h, backend: local }))} free`);
      const { engine, problem } = await findDocker();
      const docker = dockerBackend(h);
      console.log(engine
        ? `In ${engine.engine === "podman" ? "Podman" : "Docker"} ${engine.version}: the ${docker} image, on ${cardsFor(h, docker).length} of the cards, ${gb(graphicsMemory({ ...h, backend: docker }))} free`
        : `Docker: ${problem}`);
      return;
    }
    default:
      console.log(usage);
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
