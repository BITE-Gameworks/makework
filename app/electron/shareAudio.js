// System audio for screen sharing on Linux. Chromium's loopback records the whole output, the call included, so
// others would hear themselves. Instead a virtual source (a PipeWire null sink shown as a microphone) gets every
// app's playback linked into it except this app's own, and the page records that source. Needs PipeWire (pactl
// through pipewire-pulse, pw-dump, pw-link; in Flatpak also the `xdg-run/pipewire-0` permission). Everything is
// removed again when sharing stops.
import { app } from "electron";
import { execFile, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
// A PipeWire that stopped answering must not leave sharing waiting.
const run = (command, args, options = {}) => exec(command, args, { timeout: 5000, ...options });
const sinkName = "makework_screen_audio";
export const shareAudioLabel = "MakeWork screen audio";
const flatpakId = process.env.FLATPAK_ID ?? null;

let moduleId = null;
let timer = null;
let linking = false;
// Counts starts and stops, so a start that a stop overtook removes what it made.
let session = 0;

export async function startShareAudio() {
  if (process.platform !== "linux") return null;
  if (moduleId !== null) return shareAudioLabel;
  const started = ++session;
  try {
    await unloadLeftovers();
    const { stdout } = await run("pactl", [
      "load-module", "module-null-sink", "media.class=Audio/Source/Virtual", `sink_name=${sinkName}`,
      `sink_properties='device.description="${shareAudioLabel}"'`, "channel_map=front-left,front-right",
    ]);
    moduleId = stdout.trim();
    if (started !== session) return stopShareAudio();
    // The first pass also tells whether PipeWire can be read at all: pactl can make the source without it, which then
    // records silence. Apps are linked into it as they show up.
    if (!(await linkApps())) throw new Error("PipeWire couldn't be read");
    if (started !== session) return stopShareAudio();
    timer = setInterval(() => void linkApps(), 1500);
    return shareAudioLabel;
  } catch (e) {
    console.warn("Screen share audio unavailable:", e.message);
    if (started === session) stopShareAudio();
    return null;
  }
}

export function stopShareAudio() {
  session++;
  clearInterval(timer);
  timer = null;
  if (moduleId === null) return null;
  try {
    execFileSync("pactl", ["unload-module", moduleId], { timeout: 3000 });
  } catch (e) {
    console.warn("Screen share audio not removed:", e.message);
  }
  moduleId = null;
  return null;
}

// A source left behind by a crash.
async function unloadLeftovers() {
  const { stdout } = await run("pactl", ["list", "short", "modules"]);
  for (const line of stdout.split("\n")) {
    if (line.includes(`sink_name=${sinkName}`)) await run("pactl", ["unload-module", line.split("\t")[0]]).catch(() => {});
  }
}

// Inside Flatpak, WirePlumber may let a client read the graph but not link other apps' ports; a client that says it
// manages the graph may. pw-dump and pw-link say so through a client config of their own.
const managerConfig = `context.properties = { media.category = Manager }
context.spa-libs = { support.* = support/libspa-support }
context.modules = [
    { name = libpipewire-module-protocol-native }
    { name = libpipewire-module-metadata flags = [ ifexists nofail ] }
]
`;
let pipewireEnv = null;

function pipewireOptions() {
  if (!flatpakId) return {};
  if (!pipewireEnv) {
    const file = path.join(app.getPath("userData"), "pipewire-links.conf");
    writeFileSync(file, managerConfig);
    pipewireEnv = { ...process.env, PIPEWIRE_CONFIG_NAME: file };
  }
  return { env: pipewireEnv };
}

// Links what isn't linked yet; false when PipeWire couldn't be read.
async function linkApps() {
  if (linking || moduleId === null) return true;
  linking = true;
  try {
    const { stdout } = await run("pw-dump", [], { maxBuffer: 64 * 1024 * 1024, ...pipewireOptions() });
    const ownPids = new Set(app.getAppMetrics().map((m) => m.pid));
    for (const [output, input] of linksToMake(JSON.parse(stdout), { ownPids, flatpakId })) {
      await run("pw-link", [String(output), String(input)], pipewireOptions()).catch((e) => console.warn("pw-link failed:", e.message));
    }
    return true;
  } catch (e) {
    console.warn("Linking screen share audio failed:", e.message);
    return false;
  } finally {
    linking = false;
  }
}

const left = new Set(["FL", "RL", "SL"]);
const right = new Set(["FR", "RR", "SR"]);
const both = new Set(["MONO", "FC"]);

// The links (output port id, input port id) that put each playing app's output into the source's matching inputs,
// leaving out those that exist and this app's own playback. Apps in a Flatpak sandbox report process ids from inside
// it, which collide with ours when this app runs in one too: there its own playback is told by the app id instead.
export function linksToMake(objects, { ownPids, flatpakId }) {
  const ofType = (type) => objects.filter((o) => o.type === `PipeWire:Interface:${type}`);
  const nodes = ofType("Node");
  const ports = ofType("Port");
  const appIds = new Map(ofType("Client").map((c) => [c.id, c.info?.props?.["pipewire.access.portal.app_id"] ?? null]));
  const linked = new Set(ofType("Link").map((o) => `${o.info?.["output-port-id"]}:${o.info?.["input-port-id"]}`));
  const target = nodes.find((n) => n.info?.props?.["node.name"] === sinkName);
  if (!target) return [];
  const inputs = ports.filter((p) => p.info?.direction === "input" && p.info?.props?.["node.id"] === target.id);
  const input = (channel) => inputs.find((p) => p.info.props["audio.channel"] === channel)?.id;
  const outputs = new Map();
  for (const port of ports) {
    if (port.info?.direction !== "output") continue;
    const node = port.info.props?.["node.id"];
    (outputs.get(node) ?? outputs.set(node, []).get(node)).push(port);
  }
  const own = (props) => {
    const appId = appIds.get(props["client.id"]) ?? null;
    return flatpakId ? appId === flatpakId : appId === null && ownPids.has(Number(props["application.process.id"]));
  };
  const links = [];
  for (const node of nodes) {
    const props = node.info?.props;
    if (props?.["media.class"] !== "Stream/Output/Audio" || own(props)) continue;
    for (const port of outputs.get(node.id) ?? []) {
      const channel = port.info.props["audio.channel"];
      const to = left.has(channel) ? [input("FL")] : right.has(channel) ? [input("FR")] : both.has(channel) ? [input("FL"), input("FR")] : [];
      for (const id of to) if (id !== undefined && !linked.has(`${port.id}:${id}`)) links.push([port.id, id]);
    }
  }
  return links;
}
