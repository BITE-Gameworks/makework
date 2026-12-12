// AI Nodes for the desktop app (docs/ai.md, Being found): the one on this computer, read from its local.json without
// pairing, and those that announce themselves on the network. Also requests to model servers on the local network,
// which the page can't send itself: it is a secure origin, and Chromium blocks plain http to anything but localhost.
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isIP } from "node:net";
import { browse } from "./mdns.js";

export const aiServiceType = "_makework-ai._tcp.local";
const defaultPort = 41434;

async function ping(url) {
  try {
    const response = await fetch(`${url}/ping`, { signal: AbortSignal.timeout(1500) });
    const info = await response.json();
    return info?.app === "makework-ai" ? { name: String(info.name ?? ""), version: String(info.version ?? "") } : null;
  } catch {
    return null;
  }
}

// Where one started by hand keeps its data unless told otherwise.
const usualDir = () => process.env.MAKEWORK_AI_DATA || join(homedir(), ".makework-ai");

/** The folder of the AI Node's models on this computer (ainode/layout.ts) in its data folder `dir`, made when missing. */
export async function aiModelsFolder(dir) {
  const folder = join(dir, "models");
  await mkdir(folder, { recursive: true });
  return folder;
}

/** The AI Node on this computer, with a token for it, when it runs. `dir`: its data folder, if picked in the app. */
export async function localAiNode(dir) {
  const read = (from) => readFile(join(from, "local.json"), "utf8").then((t) => JSON.parse(t), () => null);
  const stored = (dir && await read(dir)) ?? await read(usualDir());
  const port = Number(stored?.port) || defaultPort;
  const url = `http://localhost:${port}`;
  const info = await ping(url);
  if (!info) return null;
  return { url, name: info.name, token: typeof stored?.token === "string" ? stored.token : null };
}

/** AI Nodes on the local network that answer within a moment. */
export async function findAiNodes() {
  const found = await browse(aiServiceType, 1500);
  const nodes = await Promise.all(found.map(async (f) => {
    const port = Number(f.fields.port) || defaultPort;
    const url = `http://${f.address}:${port}`;
    const info = await ping(url);
    return info ? { url, name: info.name || f.fields.name || f.instance } : null;
  }));
  return nodes.filter((n) => n !== null);
}

/** Whether an address is on this computer or the local network (private, link-local or .local). */
export function isLocalAddress(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local")) return true;
  if (isIP(host) === 4) {
    const [a, b] = host.split(".").map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(host) === 6) return host === "::1" || /^f[cd]/i.test(host) || /^fe[89ab]/i.test(host);
  return false;
}

const running = new Map();

/** A request to a local network server for the page; `id` lets the page stop it. */
export async function localFetch(id, address, init) {
  if (!isLocalAddress(address)) throw new Error("Only servers on this computer or the local network.");
  const stop = new AbortController();
  running.set(id, stop);
  try {
    const response = await fetch(address, {
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
      body: init?.body ?? undefined,
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15 * 60_000)]),
    });
    return { status: response.status, type: response.headers.get("content-type") ?? "", body: await response.text() };
  } finally {
    running.delete(id);
  }
}

export function stopLocalFetch(id) {
  running.get(id)?.abort();
}
